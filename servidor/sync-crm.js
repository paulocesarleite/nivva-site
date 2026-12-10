// Squad rt-*: sincronia CRM (GHL) -> Google Ads + Meta + GA4. Chamado por /api/sync (cron externo ou manual).
// Agendado: opp numa etapa de "agendou" -> Google conv agendado (valor 1) + GA4 qualify_lead.
// Venda: opp com status "won" -> Google conv venda (valor real) + Meta Purchase + GA4 close_convert_lead.
// Guardrails: dry_run, limite por rodada (LIMITE), flag SYNC_ENABLED desligada por padrão, KV marca o que já foi.
import { googleOffline, metaEvento, ga4Evento, motivoDefinitivo } from './conversoes.js';

const GHL = 'https://services.leadconnectorhq.com';
const LIMITE = 20; // guardrail NO MASS DISPATCH: acima disso a rodada aborta
const TTL = 120 * 86400;

async function ghl(env, caminho) {
  const r = await fetch(GHL + caminho, { headers: { authorization: 'Bearer ' + env.GHL_PIT, version: '2021-07-28', accept: 'application/json' } });
  if (!r.ok) throw new Error(`GHL ${r.status} ${caminho}`);
  return r.json();
}

// Valor: o da oportunidade; sem ele, o campo "Valor do Tratamento"; sem ele, programa (se há protocolo/nome de programa) ou consulta.
function valorVenda(o, cfg) {
  const campo = id => (o.customFields || []).find(f => f.id === id);
  const v = f => f ? f.fieldValueString ?? f.fieldValue ?? f.value ?? '' : '';
  const doCampo = Number(String(v(campo(cfg.campoValorTratamento))).replace(/[^\d,]/g, '').replace(',', '.'));
  const programa = v(campo(cfg.campoProtocolo)) || /programa|tratamento|protocolo/i.test(o.name || '');
  return Number(o.monetaryValue) || doCampo || (programa ? cfg.valorPrograma : cfg.valorConsulta);
}

// cfg: { pipelines: [ids que entram], pipelineId, etapasAgendou: [], campoGclid, campoGaClientId, convAgendado, convVenda, valorPadrao,
//        etapasValor: { <stageId>: { conv, valor, evento } } }  (perfil b2b: MQL/SQL com valor estimado, conversão secundária)
export async function syncCrm(env, cfg, { dryRun = true } = {}) {
  if (!dryRun && String(env.SYNC_ENABLED).toLowerCase() !== 'true') return { erro: 'SYNC_ENABLED desligado. Setar true para enviar de verdade.' };
  if (!env.KV) return { erro: 'KV não configurado no Worker (ver wrangler.jsonc).' };
  // Agendados: pipeline de captação. Vendas: oportunidades won em QUALQUER pipeline (decisão do Alex, 09/12/2026).
  const buscar = async filtro => {
    const lista = [];
    for (let pagina = 1; pagina <= 5; pagina++) {
      const d = await ghl(env, `/opportunities/search?location_id=${env.GHL_LOCATION}&${filtro}&limit=100&page=${pagina}`);
      lista.push(...(d.opportunities || [])); if ((d.opportunities || []).length < 100) break;
    }
    return lista;
  };
  // Só os funis listados em cfg.pipelines (por ID). Busca já filtrada para o teto de páginas não cortar oportunidade.
  const porId = new Map();
  const buscas = cfg.pipelines.map(p => `pipeline_id=${p}&status=won`).concat(cfg.etapasAgendou.map(e => `pipeline_id=${cfg.pipelineId}&pipeline_stage_id=${e}`));
  for (const f of buscas) for (const o of await buscar(f)) if (cfg.pipelines.includes(o.pipelineId)) porId.set(o.id, o);
  let ops = [...porId.values()];
  // Allowlist herdada: com ALLOWLIST_PHONES setada, só esses telefones entram.
  if (env.ALLOWLIST_PHONES) {
    const ok = new Set(env.ALLOWLIST_PHONES.split(',').map(p => p.replace(/\D/g, '')));
    ops = ops.filter(o => ok.has(String(o.contact?.phone || '').replace(/\D/g, '')));
  }
  const agendados = [], vendas = [], etapas = [];
  const EV = cfg.etapasValor || {};
  for (const o of ops) {
    const venda = o.status === 'won' && cfg.convVenda && cfg.modelo !== 'agenda'; // no perfil agenda a venda é o comparecimento
    const agendou = cfg.etapasAgendou.includes(o.pipelineStageId) || venda;
    // Venda fica na fila enquanto faltar o Google OU o Meta; cada um tem a sua marca.
    if (venda && (!(await env.KV.get('venda:' + o.id)) || !(await env.KV.get('meta:venda:' + o.id)))) vendas.push(o);
    if (agendou && cfg.convAgendado && !(await env.KV.get('upl:' + o.id))) agendados.push(o);
    const ev = EV[o.pipelineStageId];
    if (ev && !(await env.KV.get('etapa:' + o.id + ':' + o.pipelineStageId))) etapas.push({ o, ev, stage: o.pipelineStageId });
  }
  const total = agendados.length + vendas.length + etapas.length;
  const porFunil = {};
  for (const [tipo, lista] of [['agendados', agendados], ['vendas', vendas]]) for (const o of lista) (porFunil[o.pipelineId] ||= { agendados: 0, vendas: 0 })[tipo]++;
  if (total > LIMITE) return { erro: `ABORT: ${total} conversões numa rodada, limite ${LIMITE}. Conferir antes.`, agendados: agendados.length, vendas: vendas.length, porFunil };
  if (dryRun) return { dry_run: true, porFunil, agendados: agendados.map(o => o.id), vendas: vendas.map(o => ({ id: o.id, valor: valorVenda(o, cfg) })), etapas: etapas.map(e => ({ id: e.o.id, etapa: e.stage, valor: e.ev.valor })) };

  async function dados(o) {
    const c = (await ghl(env, '/contacts/' + o.contactId).catch(() => ({}))).contact || {};
    const campos = c.customFields || [];
    return {
      contato: c,
      clique: campos.find(f => f.id === cfg.campoGclid)?.value || '',
      clientId: campos.find(f => f.id === cfg.campoGaClientId)?.value || '',
      ctwa: (cfg.campos?.ctwa_clid && campos.find(f => f.id === cfg.campos.ctwa_clid)?.value) || '',
      quando: o.lastStatusChangeAt || o.lastStageChangeAt || o.updatedAt || new Date().toISOString(),
    };
  }

  const res = { agendado: null, venda: null, meta: [], ga4: 0 };
  const filaAg = [];
  for (const o of agendados) {
    const d = await dados(o);
    if (d.clientId && !(await env.KV.get('mp:' + o.id + ':qualify_lead')) && await ga4Evento(env, d.clientId, 'qualify_lead', { currency: 'BRL', value: Number(o.monetaryValue) || cfg.valorConsulta })) { await env.KV.put('mp:' + o.id + ':qualify_lead', '1', { expirationTtl: TTL }); res.ga4++; }
    if (!d.clique) { await env.KV.put('upl:' + o.id, 'sem-click-id', { expirationTtl: TTL }); continue; }
    filaAg.push({ id: o.id, clique: d.clique, quando: d.quando, telefone: d.contato.phone, valor: Number(o.monetaryValue) || cfg.valorConsulta });
  }
  res.agendado = await googleOffline(env, cfg.convAgendado, 'opp-', filaAg);
  if (res.agendado.ok) for (const p of filaAg) await env.KV.put('upl:' + p.id, 'enviado ' + new Date().toISOString(), { expirationTtl: TTL });

  const filaVd = [];
  for (const o of vendas) {
    const d = await dados(o);
    const valor = valorVenda(o, cfg);
    // Sem origem guardada não há prova de consentimento: com ADS_REQUIRE_CONSENT=true o Meta não recebe (LGPD).
    let origem = JSON.parse((await env.KV.get('origem:' + o.contactId)) || 'null') || {};
    if (d.ctwa) origem = { ...origem, ctwa_clid: d.ctwa }; // lead de Click-to-WhatsApp: Purchase vai como evento de mensagem
    // Meta marca à parte: se o Google falhar e a venda voltar na próxima rodada, o Purchase não sai de novo.
    if (!(await env.KV.get('meta:venda:' + o.id))) {
      const m = await metaEvento(env, 'Purchase', { pessoa: { nome: d.contato.name || d.contato.firstName, telefone: d.contato.phone, email: d.contato.email, contactId: o.contactId }, origem, eventId: 'venda-' + o.id, valor, quando: d.quando });
      res.meta.push(m);
      if (m.ok || motivoDefinitivo(m.motivo)) await env.KV.put('meta:venda:' + o.id, m.ok ? 'enviado' : 'bloqueado: ' + m.motivo, { expirationTtl: TTL });
    }
    if (d.clientId && !(await env.KV.get('mp:' + o.id + ':close_convert_lead')) && await ga4Evento(env, d.clientId, 'close_convert_lead', { currency: 'BRL', value: valor })) { await env.KV.put('mp:' + o.id + ':close_convert_lead', '1', { expirationTtl: TTL }); res.ga4++; }
    if (await env.KV.get('venda:' + o.id)) continue; // Google já resolvido
    if (d.clique) filaVd.push({ id: o.id, clique: d.clique, quando: d.quando, telefone: d.contato.phone, valor });
    else await env.KV.put('venda:' + o.id, 'sem-click-id', { expirationTtl: TTL });
  }
  res.venda = await googleOffline(env, cfg.convVenda, 'venda-', filaVd);
  if (res.venda.ok) for (const p of filaVd) await env.KV.put('venda:' + p.id, 'enviado ' + new Date().toISOString(), { expirationTtl: TTL });
  // b2b: uma conversão por etapa alcançada, valor estimado fixo por etapa
  res.etapas = [];
  for (const e of etapas) {
    const d = await dados(e.o);
    const marca = 'etapa:' + e.o.id + ':' + e.stage;
    if (d.clientId && e.ev.evento && !(await env.KV.get('mp:' + marca)) && await ga4Evento(env, d.clientId, e.ev.evento, { currency: 'BRL', value: Number(e.ev.valor) || 0 })) await env.KV.put('mp:' + marca, '1', { expirationTtl: TTL });
    if (!d.clique || !e.ev.conv) { await env.KV.put(marca, 'sem-click-id', { expirationTtl: TTL }); continue; }
    const r = await googleOffline(env, e.ev.conv, 'etapa-' + e.stage.slice(0, 8) + '-', [{ id: e.o.id, clique: d.clique, quando: d.quando, telefone: d.contato.phone, valor: Number(e.ev.valor) || 1 }]);
    res.etapas.push({ id: e.o.id, etapa: e.stage, ok: r.ok });
    if (r.ok) await env.KV.put(marca, 'enviado ' + new Date().toISOString(), { expirationTtl: TTL });
  }
  return res;
}

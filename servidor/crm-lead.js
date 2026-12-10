// Squad rt-* (A6): lead entra no GHL com a origem do clique. Origem: atp-painel crmRegistrarLead (out/2026).
// Dois caminhos:
//  - formulário do site (/api/clique metodo=form): upsert do contato na hora, com os campos de origem;
//  - WhatsApp: o GHL cria o contato ao receber a 1ª mensagem; um workflow do GHL ("Customer replied" > Webhook)
//    chama /api/crm/mensagem e o código "(cód. X-XXXXX)" do texto liga o contato ao clique guardado em KV.
// Sem disparo de mensagem: só grava no CRM. Sem consentimento de cookies, não grava gclid (Google não pode usar).
import { foneBR, podeEnviarAds, metaEvento } from './conversoes.js';

const GHL = 'https://services.leadconnectorhq.com';
export const REF_RE = /c[óo]d\.?\s*([GDMU])-([A-Z0-9]{5})/i;

export async function ghl(env, metodo, caminho, corpo) {
  const r = await fetch(GHL + caminho, {
    method: metodo,
    headers: { authorization: 'Bearer ' + env.GHL_PIT, version: '2021-07-28', accept: 'application/json', 'content-type': 'application/json' },
    body: corpo ? JSON.stringify(corpo) : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`GHL ${r.status}: ${String(d.message || JSON.stringify(d)).slice(0, 160)}`);
  return d;
}

// Origem legível e tag a partir do clique guardado
export function origemDe(o) {
  if (!o) return { nome: 'Direto', tag: 'origem-direto' };
  if (o.gclid || o.gbraid || o.wbraid) return { nome: 'Google Ads', tag: 'origem-google' };
  if (o.fbclid || /facebook|instagram|meta/i.test(o.utm_source || '')) return { nome: 'Meta Ads', tag: 'origem-meta' };
  if (o.utm_source) return { nome: String(o.utm_source).slice(0, 40), tag: 'origem-' + String(o.utm_source).toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20) };
  if (o.referrer && /google\./.test(o.referrer)) return { nome: 'Google orgânico', tag: 'origem-organico' };
  return { nome: 'Direto', tag: 'origem-direto' };
}

// cfg.campos: { gclid, ga_client_id, origem, campanha, codigo, pagina } (ids de custom fields do contato; vazio = não grava)
function camposDe(env, cfg, o, ref) {
  const C = cfg.campos || {};
  const clique = !podeEnviarAds(env, o) ? '' : o.gclid || (o.gbraid ? 'gbraid:' + o.gbraid : o.wbraid ? 'wbraid:' + o.wbraid : '');
  return [
    [C.gclid, clique], [C.ga_client_id, podeEnviarAds(env, o) ? o.ga_client_id : ''], [C.origem, origemDe(o).nome], [C.campanha, o.utm_campaign],
    [C.codigo, ref], [C.pagina, o.landing || o.page],
  ].filter(([id, v]) => id && v).map(([id, v]) => ({ id, field_value: String(v).slice(0, 250) }));
}

async function abrirOportunidade(env, cfg, contactId, nome, origem) {
  if (!cfg.pipelineId || !cfg.etapaNovo) return null;
  const ex = await ghl(env, 'GET', `/opportunities/search?location_id=${env.GHL_LOCATION}&pipeline_id=${cfg.pipelineId}&contact_id=${contactId}&status=open`);
  if ((ex.opportunities || []).length) return 'já existia';
  const op = await ghl(env, 'POST', '/opportunities/', {
    pipelineId: cfg.pipelineId, locationId: env.GHL_LOCATION, pipelineStageId: cfg.etapaNovo, status: 'open', contactId,
    name: `${nome || 'Lead'} · ${origem.nome}`.slice(0, 100), source: origem.nome,
  });
  return op.opportunity?.id || null;
}

// Guarda a origem por contato: o sync de venda usa (consentimento, fbp, IP) para o Purchase no Meta.
async function guardarOrigem(env, contactId, o) {
  await env.KV.put('origem:' + contactId, JSON.stringify(o), { expirationTtl: 400 * 86400 });
}

// Formulário: { nome, telefone, email } + clique (o)
export async function leadFormulario(env, cfg, pessoa, o) {
  if (!env.GHL_PIT) return { ok: false, motivo: 'sem GHL_PIT' };
  if (!pessoa.telefone && !pessoa.email) return { ok: false, motivo: 'sem telefone nem email' };
  const origem = origemDe(o);
  const c = await ghl(env, 'POST', '/contacts/upsert', {
    locationId: env.GHL_LOCATION, name: pessoa.nome || undefined, email: pessoa.email || undefined,
    phone: pessoa.telefone ? '+' + foneBR(pessoa.telefone) : undefined,
    source: origem.nome, tags: cfg.tags ? ['lead-site', 'lead-form', origem.tag] : undefined, customFields: camposDe(env, cfg, o, o.ref),
  });
  const contactId = c.contact?.id;
  if (!contactId) return { ok: false, motivo: 'contato sem id' };
  await guardarOrigem(env, contactId, o);
  return { ok: true, contactId, oportunidade: await abrirOportunidade(env, cfg, contactId, pessoa.nome, origem) };
}

// WhatsApp: corpo do webhook do workflow do GHL. Aceita { contact_id, phone, message: { body } } ou { contactId, telefone, texto }.
export async function leadMensagem(env, cfg, d) {
  if (!env.GHL_PIT) return { ok: false, motivo: 'sem GHL_PIT' };
  const contactId = d.contact_id || d.contactId || d.contact?.id;
  const texto = d.message?.body || d.texto || d.body || '';
  if (!contactId) return { ok: false, motivo: 'sem contactId' };
  const m = String(texto).match(REF_RE);
  // Click-to-WhatsApp (A12): sem código do site, mas com ctwa_clid do anúncio (o GHL/Stevo recebe no referral da 1ª mensagem).
  const ctwa = d.ctwa_clid || d.ctwaClid || d.referral?.ctwa_clid;
  if (!m && ctwa) {
    if (await env.KV.get('vinculo:' + contactId + ':ctwa')) return { ok: true, ignorado: 'já vinculado' };
    if (cfg.pipelinesFora?.length) {
      const ops = (await ghl(env, 'GET', `/opportunities/search?location_id=${env.GHL_LOCATION}&contact_id=${contactId}`)).opportunities || [];
      if (ops.some(op => cfg.pipelinesFora.includes(op.pipelineId))) return { ok: true, ignorado: 'funil fora da conversão' };
    }
    const o = { ctwa_clid: ctwa, utm_source: 'meta-ctwa', ts: Date.now() };
    await guardarOrigem(env, contactId, o);
    if (cfg.campos?.ctwa_clid) await ghl(env, 'PUT', '/contacts/' + contactId, { customFields: [{ id: cfg.campos.ctwa_clid, field_value: String(ctwa).slice(0, 250) }] });
    if (cfg.tags) await ghl(env, 'POST', `/contacts/${contactId}/tags`, { tags: ['lead-whatsapp', 'origem-meta-ctwa'] });
    const meta = await metaEvento(env, 'Lead', { pessoa: { nome: d.full_name || d.nome, telefone: d.phone || d.telefone, contactId }, origem: o, eventId: 'ctwa-' + contactId });
    await env.KV.put('vinculo:' + contactId + ':ctwa', '1', { expirationTtl: 400 * 86400 });
    return { ok: true, contactId, origem: 'Meta CTWA', meta: meta.ok, oportunidade: await abrirOportunidade(env, cfg, contactId, d.full_name || d.nome, { nome: 'Meta CTWA' }) };
  }
  if (!m) return { ok: true, ignorado: 'mensagem sem código' };
  const ref = (m[1] + '-' + m[2]).toUpperCase();
  if (await env.KV.get('vinculo:' + contactId + ':' + ref)) return { ok: true, ignorado: 'já vinculado' };
  const o = JSON.parse((await env.KV.get('clique:' + ref)) || 'null');
  if (!o) return { ok: true, ignorado: 'código sem clique guardado', ref };
  const origem = origemDe(o);
  await ghl(env, 'PUT', '/contacts/' + contactId, { customFields: camposDe(env, cfg, o, ref), source: origem.nome });
  if (cfg.tags) await ghl(env, 'POST', `/contacts/${contactId}/tags`, { tags: ['lead-whatsapp', origem.tag] });
  await guardarOrigem(env, contactId, o);
  await env.KV.put('vinculo:' + contactId + ':' + ref, '1', { expirationTtl: 400 * 86400 });
  return { ok: true, contactId, ref, origem: origem.nome, oportunidade: await abrirOportunidade(env, cfg, contactId, d.full_name || d.first_name || d.nome, origem) };
}

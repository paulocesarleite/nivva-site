// Squad rt-* (A3, A4, A5): clique/lead do site -> KV + Meta CAPI, e cookie first-party de visitante.
// Mesma origem que o site (nivva.com.br/api/clique): beacon first-party, sem proxy.
// Guardrails: CLIQUE_ENABLED desligado por padrão (só devolve o que faria, nada é gravado nem enviado);
// META_CAPI_ENABLED desligado por padrão (metaEvento); Meta/Google só de quem aceitou cookies (ADS_REQUIRE_CONSENT).
// A6: só o formulário (metodo=form) grava no GHL, por crmLead (campos de origem; sem oportunidade, sem tag, sem mensagem).
import { metaEvento } from './conversoes.js';

const VID = 'nv_vid';
const CONSENT = 'nv_cc'; // cookie sem identificador, escrito por assets/nivva-consent.js: granted | denied
const lerCookie = (req, nome) => (new RegExp('(?:^|;\\s*)' + nome + '=([\\w-]{1,64})').exec(req.headers.get('Cookie') || '') || [])[1] || '';

// A4: cookie de visitante criado pelo servidor, só para quem aceitou cookies. HttpOnly, 400 dias.
export function comCookieVisitante(request, resposta) {
  if (!(resposta.headers.get('content-type') || '').includes('text/html')) return resposta;
  if (lerCookie(request, CONSENT) !== 'granted') return resposta;
  const vid = lerCookie(request, VID);
  if (vid.length >= 8) return resposta; // já tem
  const r = new Response(resposta.body, resposta);
  r.headers.append('Set-Cookie', `${VID}=${crypto.randomUUID()}; Max-Age=34560000; Path=/; Secure; HttpOnly; SameSite=Lax`);
  return r;
}

const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });

// A3 + A5. Corpo (texto JSON): { metodo: 'whatsapp'|'form', event_id, ref, consent, nome?, telefone?, utm_*, gclid, fbclid, fbp, fbc, page }
export async function registrarClique(request, env, crmLead) {
  const origem = request.headers.get('Origin') || '';
  if (origem && origem !== 'https://' + env.DOMINIO) return json({ erro: 'origem' }, 403);
  const texto = await request.text();
  if (texto.length > 8000) return json({ erro: 'grande' }, 413);
  let corpo; try { corpo = JSON.parse(texto); } catch (e) { return json({ erro: 'json' }, 400); }

  const ua = request.headers.get('User-Agent') || '';
  const cf = request.cf || {};
  const { nome, telefone, email, ...clique } = corpo; // PII do formulário não fica guardada junto do clique
  const o = {
    ...clique, ip: request.headers.get('CF-Connecting-IP') || '', ua, vid: lerCookie(request, VID),
    // consentimento: vale o que o navegador declarou E o cookie do servidor concorda
    consent: corpo.consent === 'granted' && lerCookie(request, CONSENT) === 'granted' ? 'granted' : 'denied',
    geo: { country: cf.country, regionCode: cf.regionCode, city: cf.city },
    bot: /bot|crawl|spider|headless|lighthouse/i.test(ua) ? ['ua'] : [],
  };
  // Saúde: a página não vai para o Meta (metaEvento já manda só o domínio); no KV fica só para o código de origem.
  const pessoa = { nome, telefone, email };
  if (String(env.CLIQUE_ENABLED).toLowerCase() !== 'true') {
    return json({ dry_run: true, guardaria: !!o.ref, meta: corpo.event_id ? 'Lead ' + corpo.event_id : null, consent: o.consent });
  }
  if (!env.KV) return json({ erro: 'KV não configurado' }, 500);
  if (o.ref) await env.KV.put('clique:' + o.ref, JSON.stringify(o), { expirationTtl: 90 * 86400 });
  const res = { ok: true };
  if (corpo.event_id && !o.bot.length) {
    const marca = 'lead:' + corpo.event_id; // o mesmo event_id não sai duas vezes
    if (!(await env.KV.get(marca))) {
      const m = await metaEvento(env, 'Lead', { pessoa, origem: o, eventId: corpo.event_id });
      res.meta = m.ok ? 'enviado' : m.motivo || m.erro || 'falhou';
      if (m.ok) await env.KV.put(marca, '1', { expirationTtl: 7 * 86400 });
    }
  }
  if (corpo.metodo === 'form' && crmLead && env.GHL_PIT) {
    try { res.crm = await crmLead(env, pessoa, o); } catch (e) { res.crm = { ok: false, erro: String(e.message || e).slice(0, 160) }; }
  }
  return json(res);
}

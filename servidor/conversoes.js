// Squad rt-*: envio de conversões pelo servidor (Cloudflare Worker). Origem: atp-painel (out/2026).
// Meta CAPI (Lead, Purchase), Google Ads offline via Data Manager API (agendado, venda), GA4 Measurement Protocol.
// Segredos no Worker: META_CAPI_TOKEN, GA_CLIENT_ID, GA_CLIENT_SECRET, DM_REFRESH_TOKEN, ADS_LOGIN_CID, GA4_MP_SECRET.
// Vars: META_PIXEL_ID, META_CAPI_ENABLED, ADS_CUSTOMER_ID, ADS_REQUIRE_CONSENT, GA4_ID, DOMINIO.

export async function sha256(txt) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(txt));
  return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
}

// Celular BR: 55 + DDD + 9 dígitos. O WhatsApp às vezes entrega sem o 9º dígito.
export function foneBR(digitos) {
  let d = String(digitos).replace(/\D/g, '');
  // 10 ou 11 dígitos = número nacional digitado sem o 55 (formulário). Com o país teria 12 ou 13, mesmo com DDD 55.
  if (d.length === 10 || d.length === 11) d = '55' + d;
  if (d.length === 12 && d.startsWith('55') && /[6-9]/.test(d[4])) d = d.slice(0, 4) + '9' + d.slice(4);
  return d;
}

// Motivo definitivo = não adianta tentar de novo (marca como resolvido). Config ausente/desligada não é definitivo.
export const motivoDefinitivo = m => /consentimento|robô|sem Meta configurado/.test(m || '');

export const semAcento = t => String(t || '').normalize('NFD').replace(/[̀-ͯ]/g, '');

export function podeEnviarAds(env, origem) {
  if (String(env.ADS_REQUIRE_CONSENT).toLowerCase() !== 'true') return true;
  return (origem || {}).consent === 'granted';
}

export async function tokenGoogle(env, refresh = env.DM_REFRESH_TOKEN) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.GA_CLIENT_ID, client_secret: env.GA_CLIENT_SECRET, refresh_token: refresh, grant_type: 'refresh_token' }),
  });
  const d = await r.json();
  if (!d.access_token) throw new Error('OAuth Google falhou: ' + JSON.stringify(d).slice(0, 200));
  return d.access_token;
}

// user_data do Meta com hash. pessoa: { nome, telefone, email, contactId }, origem: { ip, ua, fbp, fbc, fbclid, fbclid_ts, geo }
async function metaUserData(pessoa, origem) {
  const o = origem || {};
  const ud = { country: [await sha256('br')] };
  if (pessoa.telefone) ud.ph = [await sha256(foneBR(pessoa.telefone))];
  if (pessoa.email) ud.em = [await sha256(String(pessoa.email).trim().toLowerCase())];
  const [primeiro, ...resto] = semAcento(pessoa.nome).toLowerCase().replace(/[^a-z\s]/g, '').trim().split(/\s+/);
  if (primeiro) ud.fn = [await sha256(primeiro)];
  if (resto.length) ud.ln = [await sha256(resto[resto.length - 1])];
  const geo = o.geo || {};
  if (geo.city) ud.ct = [await sha256(semAcento(geo.city).toLowerCase().replace(/[^a-z]/g, ''))];
  if (geo.regionCode) ud.st = [await sha256(String(geo.regionCode).toLowerCase())];
  // external_id: id do contato no CRM; sem ele (lead acabou de chegar), o cookie first-party do visitante
  if (pessoa.contactId) ud.external_id = [await sha256(pessoa.contactId)];
  else if (o.vid) ud.external_id = [await sha256(o.vid)];
  if (o.ip) ud.client_ip_address = o.ip;
  if (o.ua) ud.client_user_agent = o.ua;
  if (o.fbc) ud.fbc = o.fbc; else if (o.fbclid) ud.fbc = `fb.1.${o.fbclid_ts || Date.now()}.${o.fbclid}`;
  if (o.fbp) ud.fbp = o.fbp;
  return ud;
}

// Meta CAPI. evento: 'Lead' | 'Purchase' | 'Schedule'. eventId tem que ser o mesmo do Pixel no navegador (dedup).
// Saúde: event_source_url só com o domínio, sem página nem palavra-chave.
// Click-to-WhatsApp (A12): origem com ctwa_clid vira evento de mensagem (CAPI for Business Messaging), não de site.
// Não passou pelo site, então não há cookie a consentir: o lead clicou no anúncio e abriu a conversa no próprio Meta.
// Exige dataset ligado à conta do WhatsApp Business (WABA_ID) e o token com acesso a ele.
export async function metaEvento(env, evento, { pessoa, origem, eventId, valor, quando }) {
  // sem token = cliente não usa Meta (definitivo); token com a flag desligada = pendente, sai quando ligar
  if (!env.META_CAPI_TOKEN || !env.META_PIXEL_ID) return { ok: false, motivo: 'sem Meta configurado' };
  if (String(env.META_CAPI_ENABLED).toLowerCase() !== 'true') return { ok: false, motivo: 'CAPI desligada' };
  if ((origem?.bot || []).length) return { ok: false, motivo: 'suspeita de robô' };
  const ctwa = origem?.ctwa_clid;
  if (ctwa && !env.WABA_ID) return { ok: false, motivo: 'lead CTWA sem WABA_ID configurado' };
  if (!ctwa && !podeEnviarAds(env, origem)) return { ok: false, motivo: 'sem consentimento de cookies' };
  const ud = await metaUserData(pessoa, origem);
  const dado = {
    event_name: ctwa && evento === 'Lead' ? 'LeadSubmitted' : evento,
    event_time: Math.floor((quando ? new Date(quando).getTime() : Date.now()) / 1000),
    event_id: eventId,
    ...(ctwa
      ? { action_source: 'business_messaging', messaging_channel: 'whatsapp', user_data: { ...ud, ctwa_clid: ctwa, whatsapp_business_account_id: env.WABA_ID } }
      : { action_source: origem?.ip ? 'website' : 'system_generated', event_source_url: `https://${env.DOMINIO}/`, user_data: ud }),
    ...(valor ? { custom_data: { currency: 'BRL', value: Number(valor) } } : {}),
  };
  const dataset = (ctwa && env.META_DATASET_ID) || env.META_PIXEL_ID;
  const resp = await fetch(`https://graph.facebook.com/v25.0/${dataset}/events?access_token=${env.META_CAPI_TOKEN}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ data: [dado] }),
  });
  const j = await resp.json().catch(() => ({}));
  return { ok: resp.ok, recebidos: j.events_received, erro: j.error?.message };
}

// GA4 Measurement Protocol: etapas do funil (qualify_lead, close_convert_lead) ligadas ao client_id do site.
export async function ga4Evento(env, clientId, nome, params) {
  if (!env.GA4_MP_SECRET || !clientId) return false;
  const r = await fetch(`https://www.google-analytics.com/mp/collect?measurement_id=${env.GA4_ID}&api_secret=${env.GA4_MP_SECRET}`, {
    method: 'POST', body: JSON.stringify({ client_id: clientId, events: [{ name: nome, params: { ...params, engagement_time_msec: 1 } }] }),
  });
  return r.ok;
}

// Google Ads offline pela Data Manager API (obrigatória para integrações novas).
// itens: [{ id, clique ('gclid' | 'gbraid:xxx' | 'wbraid:xxx'), quando, telefone, valor }]. transactionId = prefixo + id (dedup no Google).
export async function googleOffline(env, conversaoId, prefixo, itens) {
  if (!itens.length) return { enviados: 0 };
  if (!env.DM_REFRESH_TOKEN) return { enviados: 0, pendentes: itens.length, motivo: 'Data Manager API sem autorização' };
  const token = await tokenGoogle(env);
  const eventos = [];
  for (const p of itens) {
    const tel = p.telefone ? foneBR(p.telefone) : '';
    eventos.push({
      adIdentifiers: p.clique.startsWith('gbraid:') ? { gbraid: p.clique.slice(7) } : p.clique.startsWith('wbraid:') ? { wbraid: p.clique.slice(7) } : { gclid: p.clique },
      ...(tel ? { userData: { userIdentifiers: [{ phoneNumber: await sha256('+' + tel) }] } } : {}),
      conversionValue: Number(p.valor || 1), currency: 'BRL', eventTimestamp: new Date(p.quando).toISOString(),
      transactionId: prefixo + p.id, eventSource: 'OTHER',
    });
  }
  const r = await fetch('https://datamanager.googleapis.com/v1/events:ingest', {
    method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({
      destinations: [{ operatingAccount: { accountType: 'GOOGLE_ADS', accountId: env.ADS_CUSTOMER_ID }, loginAccount: { accountType: 'GOOGLE_ADS', accountId: env.ADS_LOGIN_CID }, productDestinationId: String(conversaoId) }],
      encoding: 'HEX', events: eventos,
    }),
  });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, enviados: r.ok ? itens.length : 0, requestId: j.requestId, falhas: r.ok ? '' : JSON.stringify(j.error || j).slice(0, 200) };
}

// Reembolso/chargeback: retrai (ou reduz) a conversão já enviada, pelo orderId = transactionId do envio.
// Google Ads API (não a Data Manager). Exige ADS_DEV_TOKEN e refresh token com escopo adwords (ADS_REFRESH_TOKEN; cai no DM_REFRESH_TOKEN se tiver os dois escopos).
// valorRestante > 0 = reembolso parcial (RESTATEMENT); sem ele = RETRACTION.
export async function googleRetratar(env, conversaoId, orderId, valorRestante) {
  if (!env.ADS_DEV_TOKEN) return { ok: false, motivo: 'sem ADS_DEV_TOKEN' };
  const token = await tokenGoogle(env, env.ADS_REFRESH_TOKEN || env.DM_REFRESH_TOKEN);
  const agora = new Date().toISOString().replace('T', ' ').slice(0, 19) + '+00:00';
  const ajuste = {
    conversionAction: `customers/${env.ADS_CUSTOMER_ID}/conversionActions/${conversaoId}`, orderId, adjustmentDateTime: agora,
    ...(valorRestante > 0 ? { adjustmentType: 'RESTATEMENT', restatementValue: { adjustedValue: Number(valorRestante), currencyCode: 'BRL' } } : { adjustmentType: 'RETRACTION' }),
  };
  const r = await fetch(`https://googleads.googleapis.com/v23/customers/${env.ADS_CUSTOMER_ID}:uploadConversionAdjustments`, {
    method: 'POST',
    headers: { authorization: 'Bearer ' + token, 'developer-token': env.ADS_DEV_TOKEN, 'login-customer-id': String(env.ADS_LOGIN_CID || env.ADS_CUSTOMER_ID), 'content-type': 'application/json' },
    body: JSON.stringify({ conversionAdjustments: [ajuste], partialFailure: true }),
  });
  const j = await r.json().catch(() => ({}));
  const falha = j.partialFailureError?.message || (r.ok ? '' : JSON.stringify(j.error || j).slice(0, 200));
  return { ok: r.ok && !falha, falha };
}

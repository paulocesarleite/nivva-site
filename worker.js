// Entrega os vídeos com suporte a "Range" (pedaços do arquivo).
// O iPhone/Safari só toca vídeo se o servidor responder pedaços (status 206);
// sem isso o vídeo fica parado em 0:00. Os demais arquivos seguem direto para os ativos estáticos.

// Site de Dra. Milena (dramilenajacome.com.br): os arquivos ficam em /_dramilenajacome/
// neste mesmo projeto. Nesse domínio, "/" mostra essa pasta; em nivva.com.br a pasta
// não aparece (redireciona para o domínio dela, para não duplicar conteúdo no Google).
import { syncCrm } from './servidor/sync-crm.js';
import { leadFormulario, leadMensagem } from './servidor/crm-lead.js';
import { registrarClique, comCookieVisitante } from './servidor/clique.js';
import { gateway } from './servidor/gateway.js';

// Sincronia CRM -> Ads/Meta/GA4 (fase 2). Venda = oportunidade won em qualquer pipeline.
const CFG_SYNC = {
  modelo: 'local',
  pipelineId: '2DYOzVlngpFhHkhMImy3', // Captação & Agendamento
  // Só os funis da Dra. Milena: Captação & Agendamento e Recuperação / Follow-up (o da Dra. Ana fica de fora).
  pipelines: ['2DYOzVlngpFhHkhMImy3', 'moEdBoRMKA11VBv5rt7H'],
  etapasAgendou: ['9e9ae711-04ae-4729-bfeb-5ec68000adf0'],
  convAgendado: '6883246477', // AGENDAMENTO (conta 1996464795), reutilizada
  convVenda: '6883246483',    // VENDA GANHA (conta 1996464795), reutilizada
  valorConsulta: 700, valorPrograma: 6000, // usados quando a oportunidade não tem valor próprio
  campoValorTratamento: 'MXKuOq3BIMnVBEQDqWcC', campoProtocolo: 'HkTYUKCqqH26Y8lPJyCp',
  campoGclid: 'YuLLL4t86mFCeADhDyWw', campoGaClientId: 'IL3hsQGOcSFWMiHJDr34', // A6: campos criados no GHL (09/12/2026)
  campos: { ctwa_clid: 'jTyfrztt8WrM9jVvmFJf' },
  etapasValor: {},
};

// A6: lead do formulário/WhatsApp grava a origem nos campos do contato. Sem etapaNovo: não abre oportunidade (o HUB já abre).
// Sem tags: tag nova poderia disparar workflow existente do GHL que manda mensagem.
const CFG_CRM = {
  tags: false,
  pipelinesFora: ['eNWQxG2Q3CPFOxKZxZVD'], // Dra. Ana: contato desse funil não gera conversão
  campos: { gclid: 'YuLLL4t86mFCeADhDyWw', ga_client_id: 'IL3hsQGOcSFWMiHJDr34', origem: 'Ul1HkLllw4c9UbNQFOr9', campanha: 'U4607wyzNEEOKraFNCS8', codigo: 'KjL91Ora3fmqdtBKoiHA', pagina: 'kL0cCyFT2Fe3wFnZIRqF', ctwa_clid: 'jTyfrztt8WrM9jVvmFJf' },
};

const PASTA_MILENA = '/_dramilenajacome';
const DOMINIO_MILENA = 'dramilenajacome.com.br';
const ARQUIVOS_COMPARTILHADOS = ['/favicon-32.png', '/apple-touch-icon.png', '/favicon.ico'];
const PASTAS_COMPARTILHADAS = ['/assets/'];

async function siteMilena(request, env, url) {
  if (url.hostname !== DOMINIO_MILENA) {
    return Response.redirect(`https://${DOMINIO_MILENA}${url.pathname}${url.search}`, 301);
  }
  if (ARQUIVOS_COMPARTILHADOS.includes(url.pathname) || PASTAS_COMPARTILHADAS.some((p) => url.pathname.startsWith(p))) {
    return env.ASSETS.fetch(request);
  }
  const caminho = url.pathname === '/' ? PASTA_MILENA : PASTA_MILENA + url.pathname;
  const resposta = await env.ASSETS.fetch(new Request(new URL(caminho, url.origin), request));
  if (resposta.status === 404) return Response.redirect(`https://${DOMINIO_MILENA}/`, 302);
  return resposta;
}

// shortcut: nao mexe em nomes com ponto que nao sejam .html (mp4, png, js...). A prova de Search Console fica como esta.
const ARQUIVOS_HTML_FIXOS = ['/googlec30869c5fbe6d045.html'];
function caminhoLimpo(p) {
  if (p === '/' || ARQUIVOS_HTML_FIXOS.includes(p)) return p;
  if (p.endsWith('/index.html')) p = p.slice(0, -'index.html'.length);
  else if (p.endsWith('.html')) p = p.slice(0, -'.html'.length);
  return p.length > 1 ? p.replace(/\/+$/, '') || '/' : p;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    // Um endereço só para a Nivva: www e http vão para https://nivva.com.br (evita cópia no Google).
    if (url.hostname === 'www.nivva.com.br' || (url.hostname === 'nivva.com.br' && url.protocol === 'http:')) {
      return Response.redirect(`https://nivva.com.br${url.pathname}${url.search}`, 301);
    }
    // Barra no fim e .html: 301 direto para o endereço limpo (o Cloudflare usava 307, que o Google trata como temporário).
    const doGateway = env.GATEWAY_PATH && url.pathname.startsWith('/' + env.GATEWAY_PATH);
    const limpo = doGateway || url.pathname.startsWith('/api/') ? url.pathname : caminhoLimpo(url.pathname);
    if (limpo !== url.pathname) {
      return Response.redirect(`${url.origin}${limpo}${url.search}`, 301);
    }
    // Rota do sync: só POST, com chave; dry-run por padrão; SYNC_ENABLED desligado por padrão (ver servidor/sync-crm.js).
    if (url.pathname === '/api/sync' && url.hostname === 'nivva.com.br') {
      if (request.method !== 'POST') return new Response('método', { status: 405 });
      if (!env.SYNC_KEY || request.headers.get('x-sync-key') !== env.SYNC_KEY) return new Response('não autorizado', { status: 401 });
      const dryRun = url.searchParams.get('dry_run') !== '0';
      try { return Response.json(await syncCrm(env, CFG_SYNC, { dryRun })); } catch (e) { return Response.json({ erro: String(e.message || e) }, { status: 500 }); }
    }
    // A3/A5: clique e lead do site, mesma origem. Sem dados na resposta além do status.
    if (url.pathname === '/api/clique' && url.hostname === 'nivva.com.br') {
      if (request.method !== 'POST') return new Response('método', { status: 405 });
      return registrarClique(request, env, (env2, pessoa, o) => leadFormulario(env2, CFG_CRM, pessoa, o));
    }
    // A6: webhook do workflow do GHL ("Customer replied" > Webhook) liga a 1a mensagem ao clique guardado. Só grava no CRM.
    if (url.pathname === '/api/crm/mensagem' && url.hostname === 'nivva.com.br') {
      if (request.method !== 'POST') return new Response('método', { status: 405 });
      const chave = request.headers.get('x-crm-key') || '';
      if (!env.CRM_WEBHOOK_KEY || chave !== env.CRM_WEBHOOK_KEY) return new Response('não autorizado', { status: 401 });
      if (String(env.CLIQUE_ENABLED).toLowerCase() !== 'true') return Response.json({ dry_run: true });
      if (!env.KV) return Response.json({ erro: 'KV não configurado' }, { status: 500 });
      let d; try { d = JSON.parse(await request.text()); } catch (e) { return Response.json({ erro: 'json' }, { status: 400 }); }
      try { return Response.json(await leadMensagem(env, CFG_CRM, d)); } catch (e) { return Response.json({ erro: String(e.message || e).slice(0, 160) }, { status: 500 }); }
    }
    // X1: Google tag gateway (só com GATEWAY_PATH e GTM_ID nas vars).
    if (env.GATEWAY_PATH && env.GTM_ID && url.hostname === 'nivva.com.br' && (url.pathname === '/' + env.GATEWAY_PATH || url.pathname.startsWith('/' + env.GATEWAY_PATH + '/'))) {
      return gateway(request, env);
    }
    if (url.hostname.endsWith(DOMINIO_MILENA)) {
      return siteMilena(request, env, url);
    }
    if (url.pathname === PASTA_MILENA || url.pathname.startsWith(PASTA_MILENA + '/')) {
      const resto = url.pathname.slice(PASTA_MILENA.length) || '/';
      return Response.redirect(`https://${DOMINIO_MILENA}${resto}`, 301);
    }
    if (!url.pathname.endsWith('.mp4')) {
      const r = await env.ASSETS.fetch(request);
      return url.hostname === 'nivva.com.br' ? comCookieVisitante(request, r) : r; // A4
    }

    // Busca o arquivo inteiro nos ativos (sem o cabeçalho Range).
    const assetReq = new Request(url.toString(), { method: 'GET' });
    const asset = await env.ASSETS.fetch(assetReq);
    if (!asset.ok) return asset;

    const body = await asset.arrayBuffer();
    const size = body.byteLength;
    const headers = new Headers(asset.headers);
    headers.set('Accept-Ranges', 'bytes');
    headers.set('Content-Type', 'video/mp4');
    headers.set('Cache-Control', 'public, max-age=86400');
    headers.delete('Content-Encoding');

    const range = request.headers.get('Range');
    const match = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (!match) {
      headers.set('Content-Length', String(size));
      return new Response(request.method === 'HEAD' ? null : body, { status: 200, headers });
    }

    let start = match[1] === '' ? null : Number(match[1]);
    let end = match[2] === '' ? null : Number(match[2]);
    if (start === null) {
      // "bytes=-500": últimos 500 bytes
      start = Math.max(0, size - (end || 0));
      end = size - 1;
    } else if (end === null || end >= size) {
      end = size - 1;
    }
    if (start >= size || start > end) {
      headers.set('Content-Range', `bytes */${size}`);
      return new Response(null, { status: 416, headers });
    }

    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
    headers.set('Content-Length', String(end - start + 1));
    return new Response(request.method === 'HEAD' ? null : body.slice(start, end + 1), { status: 206, headers });
  },
};

/* Nivva — consentimento de cookies (Consent Mode v2) e limpeza da URL.

   Carrega ANTES do GTM, de forma síncrona, em todas as páginas. Faz três coisas:
   1. declara tudo como "negado" para o Google até a pessoa escolher (LGPD);
   2. tira da URL o que revela tema de saúde (utm_term, targetid) antes de qualquer tag ler;
   3. mostra o aviso com "Recusar" e "Aceitar" com o mesmo peso e guarda a escolha neste navegador.

   Quem aceitou: o GTM libera GA4, Meta Pixel e Google Ads. Quem recusou ou não escolheu:
   as tags do Google ficam em modo restrito (sem cookie de anúncio nem de análise).
   Para reabrir o aviso, qualquer elemento com o atributo data-cookie-prefs.
*/
(function () {
  'use strict';

  var CHAVE = 'nv_consent';
  var VALIDADE_MS = 365 * 24 * 60 * 60 * 1000;
  var TODOS = ['ad_storage', 'ad_user_data', 'ad_personalization', 'analytics_storage'];

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };

  function estado(valor) {
    var o = {};
    TODOS.forEach(function (k) { o[k] = valor; });
    return o;
  }

  function lerEscolha() {
    try {
      var s = JSON.parse(localStorage.getItem(CHAVE) || 'null');
      if (s && (s.v === 'granted' || s.v === 'denied') && Date.now() - s.t < VALIDADE_MS) return s.v;
    } catch (e) {}
    return 'unset';
  }

  // Padrão negado. Sem escolha registrada = sem consentimento.
  var padrao = estado('denied');
  padrao.wait_for_update = 500;
  window.gtag('consent', 'default', padrao);

  var salva = lerEscolha();
  if (salva !== 'unset') { try { document.cookie = 'nv_cc=' + salva + '; Max-Age=31536000; Path=/; Secure; SameSite=Lax'; } catch (e) {} }
  if (salva === 'granted') window.gtag('consent', 'update', estado('granted'));

  // Saúde: palavra-chave da busca e alvo do anúncio não podem seguir para Google/Meta.
  try {
    var u = new URL(window.location.href);
    var tirou = false;
    ['utm_term', 'targetid'].forEach(function (p) {
      if (u.searchParams.has(p)) { u.searchParams.delete(p); tirou = true; }
    });
    if (tirou && window.history && history.replaceState) {
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
  } catch (e) {}

  function gravar(valor) {
    try { localStorage.setItem(CHAVE, JSON.stringify({ v: valor, t: Date.now() })); } catch (e) {}
    // Cookie sem identificador: só avisa o servidor se pode criar o cookie de visitante (nv_vid).
    try { document.cookie = 'nv_cc=' + valor + '; Max-Age=31536000; Path=/; Secure; SameSite=Lax'; } catch (e) {}
    window.gtag('consent', 'update', estado(valor));
    window.dataLayer.push({ event: 'rt_consent', consentimento: valor });
  }

  var css = '' +
    '.nv-cookie{position:fixed;left:14px;right:14px;bottom:14px;z-index:2147482000;max-width:560px;margin:0 auto;' +
    'background:#fff;color:#1f1f22;border:1px solid rgba(31,31,34,.14);border-radius:14px;box-shadow:0 10px 30px rgba(0,0,0,.18);' +
    'padding:16px 18px;display:flex;flex-direction:column;gap:12px;font-family:"Outfit",-apple-system,BlinkMacSystemFont,"Helvetica Neue",Arial,sans-serif;font-weight:300}' +
    '.nv-cookie[hidden]{display:none}' +
    '.nv-cookie p{margin:0;font-size:15px;line-height:1.5}' +
    '.nv-cookie a{color:inherit;text-decoration:underline}' +
    '.nv-cookie-acoes{display:flex;gap:10px}' +
    '.nv-cookie button{flex:1 1 0;min-height:44px;border-radius:8px;cursor:pointer;font:inherit;font-size:15px;font-weight:400;' +
    'background:#fff;color:#1f1f22;border:1px solid #1f1f22}' +
    '.nv-cookie button:focus-visible{outline:2px solid #1f1f22;outline-offset:2px}';

  function montar() {
    if (document.getElementById('nv-cookie')) return document.getElementById('nv-cookie');
    var estilo = document.createElement('style');
    estilo.textContent = css;
    document.head.appendChild(estilo);

    var caixa = document.createElement('div');
    caixa.className = 'nv-cookie';
    caixa.id = 'nv-cookie';
    caixa.setAttribute('role', 'dialog');
    caixa.setAttribute('aria-label', 'Aviso de cookies');
    caixa.hidden = true;
    caixa.innerHTML = '' +
      '<p>Usamos cookies para medir as visitas e o resultado dos nossos anúncios. Só ativamos os do Google e da Meta se você aceitar. ' +
      '<a href="/privacidade#cookies">Saiba mais</a></p>' +
      '<div class="nv-cookie-acoes">' +
      '<button type="button" data-consent="denied">Recusar</button>' +
      '<button type="button" data-consent="granted">Aceitar</button>' +
      '</div>';
    caixa.addEventListener('click', function (e) {
      var v = e.target && e.target.getAttribute && e.target.getAttribute('data-consent');
      if (!v) return;
      gravar(v);
      caixa.hidden = true;
    });
    document.body.appendChild(caixa);
    return caixa;
  }

  function iniciar() {
    var caixa = montar();
    if (lerEscolha() === 'unset') caixa.hidden = false;
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('[data-cookie-prefs]') : null;
      if (!a) return;
      e.preventDefault();
      caixa.hidden = false;
    });
  }

  window.nvConsent = lerEscolha;

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', iniciar);
  else iniciar();
})();

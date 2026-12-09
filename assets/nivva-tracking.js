/* Nivva — camada de rastreamento
   Envia eventos para o dataLayer do GTM. Pixel, GA4 e demais tags
   sao configurados dentro do GTM, nao aqui.

   Eventos publicados:
   - nivva_page_context  (uma vez por pagina, com a origem da visita)
   - whatsapp_click      (todo clique em link wa.me)
*/
(function () {
  'use strict';

  window.dataLayer = window.dataLayer || [];

  var STORAGE_KEY = 'nivva_origem';
  var PARAMS = [
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_content',
    'fbclid', 'gclid', 'ttclid', 'msclkid'
  ];

  // Guarda a origem da PRIMEIRA pagina da sessao. Sem isso, quem chega
  // por anuncio e navega ate outro artigo antes de clicar no WhatsApp
  // perde a campanha pelo caminho.
  function capturarOrigem() {
    var query = new URLSearchParams(window.location.search);
    var atual = {};
    var temParametro = false;

    PARAMS.forEach(function (p) {
      var v = query.get(p);
      if (v) {
        atual[p] = v;
        temParametro = true;
      }
    });

    var salvo = null;
    try {
      salvo = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || 'null');
    } catch (e) {
      salvo = null;
    }

    if (temParametro) {
      atual.landing_page = window.location.pathname;
      atual.referrer = document.referrer || '';
      try {
        sessionStorage.setItem(STORAGE_KEY, JSON.stringify(atual));
      } catch (e) {}
      return atual;
    }

    if (salvo) return salvo;

    var organico = {
      landing_page: window.location.pathname,
      referrer: document.referrer || ''
    };
    try {
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify(organico));
    } catch (e) {}
    return organico;
  }

  var origem = capturarOrigem();
  // Saude: utm_term nunca entra aqui (o nivva-consent.js ja tira da URL).
  delete origem.utm_term;
  // Formato lido pelo qa.mjs do squad (source/campaign); o resto segue em nivva_origem.
  window.nvAttr = Object.assign({}, origem, {
    source: origem.gclid ? 'google-ads' : (origem.fbclid ? 'meta-ads' : (origem.utm_source || 'direto')),
    campaign: origem.utm_campaign || ''
  });

  // A3/A5: avisa o servidor do clique/lead (mesmo event_id do dataLayer, para o CAPI deduplicar com o Pixel).
  // Só vai se o visitante aceitou cookies; antes disso não sai nada. O servidor responde dry-run até a flag ligar.
  window.nvClique = function (dados) {
    try {
      if (window.nvConsent && window.nvConsent() !== 'granted') return;
      var ga = (document.cookie.match(/(?:^|;\s*)_ga=GA\d\.\d\.(\d+\.\d+)/) || [])[1];
      var corpo = Object.assign({}, window.nvAttr || {}, dados, { consent: 'granted', page: window.location.pathname, ga_client_id: ga });
      delete corpo.utm_term;
      navigator.sendBeacon('/api/clique', new Blob([JSON.stringify(corpo)], { type: 'text/plain' }));
    } catch (e) {}
  };

  function novoEventId() {
    return (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : 'ev-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  // Formulario antes do WhatsApp:
  // - artigos do blog: sempre;
  // - /dramilena, /resultados, /emagrecimento e dramilenajacome.com.br: so para quem chegou por ANUNCIO (gclid do
  //   Google ou utm_medium pago: cpc/paid/ads). Quem vem da bio do Instagram
  //   (sem UTM paga) segue direto ao WhatsApp. fbclid sozinho nao conta,
  //   porque o Instagram poe fbclid ate em link organico da bio.
  var path = window.location.pathname;
  var veioDeAnuncio = !!(origem.gclid || /google/i.test(origem.utm_source || '') ||
    /^(cpc|ppc|paid|paid_social|ads?)$/i.test(origem.utm_medium || ''));
  var siteMilena = /dramilenajacome\.com\.br$/.test(window.location.hostname) && path === '/';
  if (/^\/blog\/[^/]+/.test(path) || ((siteMilena || /^\/(dramilena|resultados|emagrecimento)\/?$/.test(path)) && veioDeAnuncio)) {
    var formScript = document.createElement('script');
    formScript.src = '/assets/nivva-lead-form.js?v=4';
    formScript.defer = true;
    document.head.appendChild(formScript);
  }

  // Tag do Google Ads (AW-11286644766): guarda o gclid em cookie proprio
  // (vinculador de conversoes) e permite registrar a conversao do formulario.
  // Fica direto no site porque o GTM do site (GTM-PWV952HD) nao esta acessivel.
  window.gtag = window.gtag || function () { window.dataLayer.push(arguments); };
  if (!document.querySelector('script[src*="gtag/js?id=AW-11286644766"]')) {
    var gtagScript = document.createElement('script');
    gtagScript.async = true;
    gtagScript.src = 'https://www.googletagmanager.com/gtag/js?id=AW-11286644766';
    document.head.appendChild(gtagScript);
    window.gtag('js', new Date());
    window.gtag('config', 'AW-11286644766');
  }

  window.dataLayer.push({
    event: 'nivva_page_context',
    pagina: window.location.pathname,
    origem: origem
  });

  // ---- Clique em WhatsApp ----------------------------------------------

  // Nomes de layout que nao dizem nada sobre onde a pessoa clicou.
  // Sem esse filtro, metade dos cliques vira "col" ou "wrap" no relatorio.
  var CLASSES_GENERICAS = /^(col|row|grid|flex|wrap|wrapper|container|content|inner|box|item|reveal|section|div)$/i;

  function primeiraClasseUtil(elemento) {
    if (!elemento || typeof elemento.className !== 'string') return null;
    var classes = elemento.className.trim().split(/\s+/);
    for (var i = 0; i < classes.length; i++) {
      if (classes[i] && !CLASSES_GENERICAS.test(classes[i])) return classes[i];
    }
    return null;
  }

  // Rotula o clique pra distinguir botao flutuante, CTA do topo e CTA do fim
  // do artigo sem ter que marcar os 322 links na mao. Ordem do mais
  // especifico (o proprio botao) pro mais generico (a secao da pagina).
  function rotuloDoLink(link) {
    if (link.dataset && link.dataset.trackLabel) return link.dataset.trackLabel;

    var doLink = primeiraClasseUtil(link);
    if (doLink) return doLink;

    var secao = link.closest('section, header, footer, nav, article');
    if (secao && secao.id) return secao.id;

    var doPai = primeiraClasseUtil(link.parentElement);
    if (doPai) return doPai;

    if (secao) return primeiraClasseUtil(secao) || secao.tagName.toLowerCase();
    return 'sem-secao';
  }

  // Botao flutuante e icone de rede social nao tem texto: sem isso o
  // relatorio mostra clique de botao vazio.
  function textoDoLink(link) {
    var texto = (link.innerText || '').trim();
    if (texto) return texto.slice(0, 80);
    var alternativo = link.getAttribute('aria-label') || link.getAttribute('title') || '';
    return alternativo.trim().slice(0, 80);
  }

  document.addEventListener('click', function (evento) {
    var link = evento.target.closest('a[href*="wa.me"], a[href*="api.whatsapp.com"]');
    if (!link) return;

    var eventId = novoEventId();
    window.dataLayer.push({
      event: 'whatsapp_click',
      event_id: eventId,
      pagina: window.location.pathname,
      titulo_pagina: document.title,
      secao: rotuloDoLink(link),
      texto_botao: textoDoLink(link),
      destino: link.getAttribute('href'),
      origem: origem
    });
    // Evento padrao de lead (FASES B8). Mesmo event_id do whatsapp_click, para o CAPI da fase 2 deduplicar.
    window.dataLayer.push({ event: 'generate_lead', event_id: eventId, lead_source: 'whatsapp', secao: rotuloDoLink(link) });
    window.nvClique({ metodo: 'whatsapp', event_id: eventId, fbp: (document.cookie.match(/(?:^|;\s*)_fbp=([^;]+)/) || [])[1], fbc: (document.cookie.match(/(?:^|;\s*)_fbc=([^;]+)/) || [])[1] });
  }, true); // captura: registra o clique mesmo se outro handler parar a propagacao
})();

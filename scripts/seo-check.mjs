#!/usr/bin/env node
// Squad rt-* (X8): checagem de SEO no build, sem servidor. Lê a pasta gerada (dist/, out/, .next/server/app) e falha se:
// noindex sem querer, canonical ausente/relativo/de outro domínio, title ou description faltando ou duplicados,
// JSON-LD inválido ou sem @id, link interno para página que não existe, robots ou sitemap ausentes.
// Uso: node seo-check.mjs <pasta-do-build> --dominio exemplo.com.br [--permitir-noindex /obrigado/,/privacidade/]
// No build: "build": "astro build && node ~/TriadeFlow/squad-rastreamento/scripts/seo-check.mjs dist --dominio x.com.br"
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const raiz = args[0];
const opt = (n, d) => { const i = args.indexOf('--' + n); return i > -1 ? args[i + 1] : d; };
const DOMINIO = opt('dominio', '');
const PERMITIR = (opt('permitir-noindex', '') || '').split(',').filter(Boolean);
if (!raiz || !fs.existsSync(raiz) || !DOMINIO) { console.error('uso: node seo-check.mjs <pasta-build> --dominio exemplo.com.br'); process.exit(1); }

function htmls(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(e => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? htmls(p) : e.name.endsWith('.html') ? [p] : [];
  });
}
// /blog/index.html -> /blog/ ; /sobre.html -> /sobre
const rota = f => '/' + path.relative(raiz, f).split(path.sep).join('/').replace(/index\.html$/, '').replace(/\.html$/, '');
const arquivos = htmls(raiz).filter(f => !/\/(404|500)(\.html|\/index\.html)$/.test(f));
const rotas = new Set(arquivos.map(rota));
const existe = r => { const x = r.split(/[?#]/)[0]; return rotas.has(x) || rotas.has(x.replace(/\/$/, '')) || rotas.has(x.endsWith('/') ? x : x + '/') || fs.existsSync(path.join(raiz, decodeURIComponent(x))); };

const erros = [], avisos = [], titulos = new Map(), descs = new Map();
for (const f of arquivos) {
  const r = rota(f), h = fs.readFileSync(f, 'utf8');
  const e = msg => erros.push(`${r}: ${msg}`);
  const title = (h.match(/<title>([^<]*)<\/title>/i) || [])[1]?.trim();
  const desc = (h.match(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i) || [])[1]?.trim();
  const canon = (h.match(/<link[^>]+rel="canonical"[^>]+href="([^"]+)"/i) || [])[1];
  const noindex = /<meta[^>]+name="robots"[^>]+content="[^"]*noindex/i.test(h);
  if (!title || title.length < 10) e('title ausente ou curto'); else (titulos.get(title) || titulos.set(title, []).get(title)).push(r);
  if (!desc || desc.length < 50) e('description ausente ou curta (<50)'); else (descs.get(desc) || descs.set(desc, []).get(desc)).push(r);
  if (desc && desc.length > 170) avisos.push(`${r}: description com ${desc.length} caracteres (Google corta perto de 160)`);
  else if (desc && desc.length >= 50 && desc.length < 120) avisos.push(`${r}: description com ${desc.length} caracteres (ideal 120 a 160)`);
  // imagem de compartilhamento e logo do schema precisam existir no build
  for (const u of [(h.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i) || [])[1], ...[...h.matchAll(/"logo":"([^"]+)"/g)].map(x => x[1])].filter(Boolean)) {
    try { const x = new URL(u, 'https://' + DOMINIO); if (x.host.replace(/^www\./, '') === DOMINIO.replace(/^www\./, '') && !existe(x.pathname)) e('imagem não existe no build: ' + x.pathname); } catch (y) {}
  }
  if (noindex && !PERMITIR.some(p => r.startsWith(p))) e('noindex (se for de propósito, use --permitir-noindex)');
  if (!canon) e('sem canonical');
  else if (!/^https:\/\//.test(canon)) e('canonical não absoluto/https: ' + canon);
  else if (new URL(canon).host.replace(/^www\./, '') !== DOMINIO.replace(/^www\./, '')) e('canonical em outro domínio: ' + canon);
  const blocos = [...h.matchAll(/<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]);
  if (!blocos.length) e('sem JSON-LD');
  for (const b of blocos) { try { if (!JSON.stringify(JSON.parse(b)).includes('"@id"')) e('JSON-LD sem @id'); } catch (x) { e('JSON-LD inválido'); } }
  const h1 = (h.match(/<h1[\s>]/gi) || []).length;
  if (h1 !== 1) avisos.push(`${r}: ${h1} h1 (o ideal é 1)`);
  for (const m of h.matchAll(/<a\s[^>]*href="([^"]+)"/gi)) {
    let href = m[1];
    if (/^(mailto:|tel:|#|javascript:)/.test(href)) continue;
    try { const u = new URL(href, 'https://' + DOMINIO + r); if (u.host.replace(/^www\./, '') !== DOMINIO.replace(/^www\./, '')) continue; href = u.pathname; } catch (x) { continue; }
    if (/\.(png|jpe?g|webp|avif|svg|pdf|xml|txt|ico|css|js)$/i.test(href)) { if (!existe(href)) e('arquivo linkado não existe: ' + href); continue; }
    if (!existe(href)) e('link interno quebrado: ' + href);
  }
}
for (const [t, rs] of titulos) if (rs.length > 1) erros.push(`title duplicado em ${rs.join(', ')}: "${t.slice(0, 60)}"`);
for (const [d, rs] of descs) if (rs.length > 1) avisos.push(`description repetida em ${rs.join(', ')}`);
const robots = path.join(raiz, 'robots.txt');
if (!fs.existsSync(robots) && !fs.existsSync(path.join(raiz, 'robots.txt.body'))) erros.push('robots.txt não está no build');
else if (fs.existsSync(robots) && /User-agent:\s*\*\s*\n\s*Disallow:\s*\/\s*$/im.test(fs.readFileSync(robots, 'utf8'))) erros.push('robots.txt bloqueia tudo');
if (!fs.readdirSync(raiz).some(f => /^sitemap.*\.xml$/.test(f))) erros.push('sitemap não está no build');

// placeholder do squad esquecido em qualquer arquivo de texto do build
for (const f of (function lista(d) { return fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? lista(path.join(d, e.name)) : /\.(html|txt|xml|json)$/.test(e.name) ? [path.join(d, e.name)] : []); })(raiz)) {
  const m = fs.readFileSync(f, 'utf8').match(/\{\{[A-Z0-9_]+\}\}/);
  if (m) erros.push(`${'/' + path.relative(raiz, f)}: placeholder ${m[0]} não preenchido`);
}
const erros_ = [...new Set(erros)];
console.log(JSON.stringify({ pasta: raiz, paginas: arquivos.length, aprovado: !erros_.length, erros: erros_, avisos }, null, 2));
process.exit(erros_.length ? 1 : 0);

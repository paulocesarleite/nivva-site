// Squad rt-* (X1): Google tag gateway first-party. nivva.com.br/<GATEWAY_PATH>/* -> <GTM>.fps.goog
// Só responde se GATEWAY_PATH estiver nas vars. Ativar também no GTM: Admin > Google tag gateway > caminho "/<GATEWAY_PATH>".
export function gateway(request, env) {
  const url = new URL(request.url);
  url.hostname = env.GTM_ID + '.fps.goog';
  url.protocol = 'https:';
  url.port = '';
  const headers = new Headers(request.headers);
  const ip = request.headers.get('CF-Connecting-IP');
  if (ip) headers.set('X-Forwarded-For', ip);
  for (const h of ['X-Forwarded-CountryRegion', 'X-Forwarded-Country', 'X-Forwarded-Region', 'X-Forwarded-Geolocation']) headers.delete(h);
  const cf = request.cf || {};
  if (cf.country) {
    headers.set('X-Forwarded-Country', cf.country);
    if (cf.regionCode) { headers.set('X-Forwarded-Region', cf.regionCode); headers.set('X-Forwarded-CountryRegion', cf.country + '-' + cf.regionCode); }
  }
  return fetch(new Request(url, { method: request.method, headers, body: request.body, redirect: 'manual' }));
}

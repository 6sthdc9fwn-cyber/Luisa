/* sw.js — service worker della versione web (PWA). In Electron (file://) non viene registrato.
   Tutti i file dell'app (pagine comprese) si servono subito dalla cache e si aggiornano in background:
   così il cambio pagina è istantaneo anche con rete lenta. Ogni rilascio cambia CACHE, quindi il
   nuovo service worker riscarica tutto all'installazione e le pagine restano allineate a js/css. */
const CACHE = 'finanze-v26';
const PAGINE = ['dashboard', 'transazioni', 'mensile', 'report', 'patrimonio', 'budget', 'debiti', 'abbonamenti', 'scadenze', 'categorie', 'programmate',
  'impostazioni', 'personalizzazioni', 'accesso'];
const SHELL = [
  'styles.css', 'mobile.css', 'report.css', 'tema-comune.css', 'tema-classico.css', 'tema-bento.css', 'tema-glass.css',
  'db.js', 'grafici.js', 'shell.js', 'tema.js', 'icone.js', 'report.js', 'debiti.js', 'patrimonio.js',
  'pwa.js', 'config.js', 'vault.js', 'sync.js', 'vendor/supabase.js',
  'manifest.webmanifest', 'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png'
];

// Cloudflare Pages reindirizza "x.html" a "/x": le pagine si scaricano e si salvano sempre senza
// estensione, così non c'è il giro di redirect e la cache ha una sola chiave per pagina.
function chiavePagina(url) {
  const u = new URL(url);
  let p = u.pathname.replace(/\.html$/, '');
  if (p.endsWith('/index') ) p = p.slice(0, -5);
  return u.origin + p;
}
// Una risposta "redirected" non può servire una navigazione: se ne fa una copia pulita.
async function pulita(res) {
  if (!res.redirected) return res;
  return new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: res.headers });
}
async function scaricaPagina(chiave) {
  const res = await pulita(await fetch(chiave, { cache: 'no-cache', credentials: 'same-origin' }));
  if (res.ok) { const c = await caches.open(CACHE); await c.put(chiave, res.clone()); }
  return res;
}

self.addEventListener('install', e => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    await c.addAll(SHELL);
    const base = self.registration.scope;
    await Promise.all(PAGINE.map(p => scaricaPagina(new URL(p, base).href).catch(() => {})));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const isFont = /fonts\.(googleapis|gstatic)\.com$/.test(url.hostname);
  if (!sameOrigin && !isFont) return; // le chiamate al backend non passano dalla cache

  if (req.mode === 'navigate') {
    const chiave = chiavePagina(req.url);
    e.respondWith((async () => {
      const cached = await caches.match(chiave);
      const rete = scaricaPagina(chiave);
      if (cached) { e.waitUntil(rete.catch(() => {})); return cached; }
      try { return await rete; } catch (err) {
        return (await caches.match(chiavePagina(new URL('dashboard', self.registration.scope).href))) ||
          new Response('Sei offline: apri prima l’app una volta con la connessione.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
      }
    })());
    return;
  }

  e.respondWith(caches.match(req).then(cached => {
    const net = fetch(req).then(res => {
      if (res.ok || res.type === 'opaque') { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => cached);
    if (cached) { e.waitUntil(net); return cached; }
    return net;
  }));
});

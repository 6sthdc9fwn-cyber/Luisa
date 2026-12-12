/* sync.js — sincronizzazione cifrata della versione web. In Electron (file://) non fa nulla.
   Va incluso nel <head>, dopo vendor/supabase.js, config.js e vault.js.

   Funzionamento:
   - L'app continua a lavorare su localStorage ('finanze_db'), come la versione desktop.
   - Ogni autoSave() segna i dati come "da sincronizzare"; dopo una breve pausa il documento
     viene cifrato e caricato sul server con versione +1.
   - All'apertura di una pagina e quando l'app torna in primo piano si controlla se un altro
     dispositivo ha salvato una versione più recente: in quel caso la si scarica e si ricarica.
   - Conflitto (due dispositivi modificano insieme): vince la versione sul server; la copia locale
     viene conservata in 'finanze_db_conflitto' per non perdere nulla. */
(function () {
  'use strict';
  if (!/^https?:$/.test(location.protocol)) return;

  const DB_KEY = 'finanze_db', META_KEY = 'finanze_sync', CONFLITTO_KEY = 'finanze_db_conflitto';
  const leggiMeta = () => { try { return JSON.parse(localStorage.getItem(META_KEY) || 'null'); } catch (e) { return null; } };
  const scriviMeta = m => { try { localStorage.setItem(META_KEY, JSON.stringify(m)); } catch (e) {} };

  let meta = leggiMeta();
  if (!meta || !meta.uid || !localStorage.getItem(DB_KEY)) {
    location.replace('accesso.html');
    return;
  }

  let timer = null, inCorso = false, ancora = false, statoEl = null;

  function stato(testo, tipo) {
    if (!statoEl) return;
    statoEl.querySelector('.sync-testo').textContent = testo;
    statoEl.dataset.tipo = tipo || 'ok';
  }

  function vaiAdAccesso() {
    location.replace('accesso.html');
  }

  function segnaModificato() {
    meta = leggiMeta() || meta;
    meta.dirty = true;
    scriviMeta(meta);
    stato('Salvataggio…', 'attesa');
    clearTimeout(timer);
    timer = setTimeout(invia, 1200);
  }

  async function invia() {
    clearTimeout(timer); timer = null;
    if (inCorso) { ancora = true; return; }
    meta = leggiMeta() || meta;
    if (!meta.dirty) { stato('Sincronizzato', 'ok'); return; }
    inCorso = true;
    const testo = localStorage.getItem(DB_KEY);
    try {
      const v = await window.FinanzeVault.salva(testo, meta.version);
      meta = leggiMeta() || meta;
      meta.version = v;
      if (localStorage.getItem(DB_KEY) === testo) meta.dirty = false;
      scriviMeta(meta);
      stato(meta.dirty ? 'Salvataggio…' : 'Sincronizzato', meta.dirty ? 'attesa' : 'ok');
    } catch (e) {
      if (e.conflitto) { await risolviConflitto(testo); return; }
      if (e.auth) { vaiAdAccesso(); return; }
      stato(navigator.onLine ? 'Errore di salvataggio, riprovo…' : 'Offline: salverò appena possibile', 'errore');
      console.warn('Sync non riuscita', e);
      timer = setTimeout(invia, 30000);
    } finally {
      inCorso = false;
      if (ancora) { ancora = false; invia(); }
    }
  }

  async function risolviConflitto(testoLocale) {
    try { localStorage.setItem(CONFLITTO_KEY, testoLocale); } catch (e) {}
    const r = await window.FinanzeVault.scarica();
    localStorage.setItem(DB_KEY, r.testo);
    scriviMeta({ uid: meta.uid, version: r.version, dirty: false });
    alert('I dati sono stati modificati da un altro dispositivo nello stesso momento.\n\n' +
      'Ho caricato la versione più recente. Le ultime modifiche fatte qui sono conservate come copia di sicurezza: ' +
      'se mancano, ripeti l’inserimento.');
    location.reload();
  }

  async function controllaAggiornamenti() {
    try {
      const u = await window.FinanzeVault.utente();
      if (!u || u.id !== meta.uid) { vaiAdAccesso(); return; }
      if (!(await window.FinanzeVault.leggiDekLocale(u.id))) { vaiAdAccesso(); return; }
      meta = leggiMeta() || meta;
      if (meta.dirty) { invia(); return; }
      const remoto = await window.FinanzeVault.leggiVault(true);
      if (remoto && remoto.version > meta.version) {
        stato('Aggiorno…', 'attesa');
        const r = await window.FinanzeVault.scarica();
        localStorage.setItem(DB_KEY, r.testo);
        scriviMeta({ uid: meta.uid, version: r.version, dirty: false });
        location.reload();
        return;
      }
      stato('Sincronizzato', 'ok');
    } catch (e) {
      if (e.auth) { vaiAdAccesso(); return; }
      stato(navigator.onLine ? 'Server non raggiungibile' : 'Offline', 'errore');
    }
  }

  async function esci() {
    meta = leggiMeta() || meta;
    if (meta.dirty && !confirm('Ci sono modifiche non ancora salvate sul server: uscendo andranno perse. Uscire comunque?')) return;
    await window.FinanzeVault.esci();
    [DB_KEY, META_KEY, CONFLITTO_KEY].forEach(k => { try { localStorage.removeItem(k); } catch (e) {} });
    location.replace('accesso.html');
  }

  function montaStato() {
    const nav = document.getElementById('nav');
    statoEl = document.createElement('div');
    statoEl.className = 'sync-box';
    statoEl.innerHTML = '<span class="sync-punto"></span><span class="sync-testo">Controllo…</span>' +
      '<button type="button" class="sync-esci" title="Esci da questo dispositivo">Esci</button>';
    statoEl.querySelector('.sync-esci').addEventListener('click', esci);
    (nav || document.body).appendChild(statoEl);
    const css = document.createElement('style');
    css.textContent =
      '.sync-box{display:flex;align-items:center;gap:8px;margin:8px 12px 12px;padding:8px 10px;border-radius:8px;font-size:12px;color:var(--text2,#666);background:color-mix(in srgb,currentColor 6%,transparent)}' +
      '.sync-punto{width:8px;height:8px;border-radius:50%;background:#2e9e5b;flex:none}' +
      '.sync-box[data-tipo=attesa] .sync-punto{background:#d39b1d}.sync-box[data-tipo=errore] .sync-punto{background:#c94a3d}' +
      '.sync-testo{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.sync-esci{border:0;background:none;color:inherit;text-decoration:underline;cursor:pointer;font:inherit;padding:0}' +
      '#nav:not(.open) .sync-box{}';
    document.head.appendChild(css);
  }

  window.FinanzeSync = { segnaModificato, invia, esci };

  document.addEventListener('DOMContentLoaded', () => { montaStato(); controllaAggiornamenti(); });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') controllaAggiornamenti(); });
  window.addEventListener('online', invia);
  window.addEventListener('pagehide', () => { if (timer) invia(); });
})();

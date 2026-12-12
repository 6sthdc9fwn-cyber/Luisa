/* vault.js — cifratura end-to-end e accesso al "vault" su Supabase (solo versione web).

   Schema delle chiavi:
   - DEK (data key): chiave AES-GCM 256 bit casuale che cifra l'intero documento dei dati.
   - La DEK viene salvata sul server solo cifrata ("wrapped") due volte:
       1. con una chiave ricavata dalla passphrase dell'utente (PBKDF2-SHA256, 600.000 iterazioni)
       2. con una chiave ricavata dalla chiave di recupero (160 bit casuali, mostrata una volta sola)
   - La passphrase non lascia mai il dispositivo: il login avviene con un codice via email,
     quindi il server non vede mai né la passphrase né la DEK.
   - Sul dispositivo la DEK è conservata in IndexedDB come CryptoKey non esportabile. */
(function () {
  'use strict';

  const PW_ITER = 600000;
  const REC_ITER = 100000;
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  // ── base64 ────────────────────────────────────────────────────────
  function b64(bytes) {
    bytes = new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  function unb64(str) {
    const s = atob(str);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }
  const rand = n => crypto.getRandomValues(new Uint8Array(n));

  // ── chiave di recupero: 20 byte in base32, gruppi da 4 ────────────
  const B32 = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // senza I, O, 0, 1 per evitare confusioni
  function nuovaChiaveRecupero() {
    const bytes = rand(20);
    let bits = 0, val = 0, out = '';
    for (const b of bytes) {
      val = (val << 8) | b; bits += 8;
      while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; }
    }
    return out.match(/.{4}/g).join('-');
  }
  const normalizzaRecupero = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

  // ── derivazione chiavi e wrap ─────────────────────────────────────
  async function kek(secret, salt, iter) {
    const base = await crypto.subtle.importKey('raw', enc.encode(secret), 'PBKDF2', false, ['deriveKey']);
    return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
      base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  }
  async function wrap(rawDek, secret, iter) {
    const salt = rand(16), iv = rand(12);
    const k = await kek(secret, salt, iter);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, rawDek);
    return { salt: b64(salt), iter, iv: b64(iv), ct: b64(ct) };
  }
  async function unwrap(w, secret) {
    const k = await kek(secret, unb64(w.salt), w.iter);
    try {
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(w.iv) }, k, unb64(w.ct)));
    } catch (e) {
      throw new Error('chiave errata');
    }
  }
  const importaDek = raw => crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);

  // ── cifratura del documento ───────────────────────────────────────
  const gzipOk = typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined';
  async function stream(bytes, ts) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(ts)).arrayBuffer());
  }
  async function cifra(dekKey, text) {
    let data = enc.encode(text), tag = 'v1';
    if (gzipOk) { data = await stream(data, new CompressionStream('gzip')); tag = 'v1g'; }
    const iv = rand(12);
    const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dekKey, data);
    return tag + '.' + b64(iv) + '.' + b64(ct);
  }
  async function decifra(dekKey, payload) {
    const [tag, iv, ct] = String(payload).split('.');
    if (tag !== 'v1' && tag !== 'v1g') throw new Error('formato dati sconosciuto');
    let data = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, dekKey, unb64(ct)));
    if (tag === 'v1g') data = await stream(data, new DecompressionStream('gzip'));
    return dec.decode(data);
  }

  // ── IndexedDB: DEK non esportabile sul dispositivo ────────────────
  function idb() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('finanze-chiavi', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('chiavi');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function idbOp(mode, fn) {
    const db = await idb();
    return new Promise((res, rej) => {
      const tx = db.transaction('chiavi', mode);
      const req = fn(tx.objectStore('chiavi'));
      tx.oncomplete = () => { db.close(); res(req && req.result); };
      tx.onerror = () => { db.close(); rej(tx.error); };
    });
  }
  const salvaDekLocale = (uid, key) => idbOp('readwrite', s => s.put({ uid, key }, 'dek'));
  async function leggiDekLocale(uid) {
    try {
      const v = await idbOp('readonly', s => s.get('dek'));
      return v && v.uid === uid ? v.key : null;
    } catch (e) { return null; }
  }
  const cancellaDekLocale = () => idbOp('readwrite', s => s.delete('dek')).catch(() => {});

  // ── Supabase ──────────────────────────────────────────────────────
  let client = null;
  function sb() {
    if (!client) {
      const c = window.FINANZE_CONFIG;
      client = window.supabase.createClient(c.supabaseUrl, c.supabaseKey, {
        auth: { persistSession: true, autoRefreshToken: true, flowType: 'implicit', detectSessionInUrl: !!window.FINANZE_LINK_EMAIL }
      });
    }
    return client;
  }
  async function utente() {
    const { data } = await sb().auth.getSession();
    return data.session ? data.session.user : null;
  }
  async function inviaCodice(email) {
    const { error } = await sb().auth.signInWithOtp({
      email, options: { shouldCreateUser: false, emailRedirectTo: location.origin + '/accesso.html' }
    });
    if (error) throw error;
  }
  async function verificaCodice(email, token) {
    const { data, error } = await sb().auth.verifyOtp({ email, token, type: 'email' });
    if (error) throw error;
    return data.user;
  }
  // Link "magic link" copiato dall'email: lo si verifica senza aprirlo, così funziona anche
  // nell'app installata su iPhone (che non condivide la sessione con Safari).
  async function verificaLink(link) {
    let token = null;
    try { token = new URL(link.trim()).searchParams.get('token'); } catch (e) {}
    if (!token) { const m = /[?&]token=([^&\s]+)/.exec(link); token = m && decodeURIComponent(m[1]); }
    if (!token) throw new Error('link non riconosciuto');
    let r = await sb().auth.verifyOtp({ token_hash: token, type: 'email' });
    if (r.error) r = await sb().auth.verifyOtp({ token_hash: token, type: 'magiclink' });
    if (r.error) throw r.error;
    return r.data.user;
  }

  async function leggiVault(soloVersione) {
    const u = await utente();
    if (!u) throw new Error('non autenticato');
    const { data, error } = await sb().from('vaults')
      .select(soloVersione ? 'version' : 'version, ciphertext, key_wrap')
      .eq('user_id', u.id).maybeSingle();
    if (error) throw error;
    return data; // null se l'utente non ha ancora un vault
  }

  // Crea il vault: genera DEK e chiave di recupero, cifra i dati iniziali.
  async function creaVault(passphrase, testoDati, recupero) {
    const u = await utente();
    const raw = rand(32);
    const key_wrap = { v: 1, kdf: 'PBKDF2-SHA256', pw: await wrap(raw, passphrase, PW_ITER), rec: await wrap(raw, normalizzaRecupero(recupero), REC_ITER) };
    const dek = await importaDek(raw);
    raw.fill(0);
    const ciphertext = await cifra(dek, testoDati);
    const { data, error } = await sb().from('vaults').insert({ user_id: u.id, ciphertext, key_wrap }).select('version').single();
    if (error) throw error;
    await salvaDekLocale(u.id, dek);
    return { version: data.version };
  }

  // Sblocca con passphrase; restituisce i dati in chiaro e la versione.
  async function sblocca(passphrase) {
    const u = await utente();
    const v = await leggiVault(false);
    if (!v) throw new Error('vault inesistente');
    const raw = await unwrap(v.key_wrap.pw, passphrase);
    const dek = await importaDek(raw);
    raw.fill(0);
    const testo = await decifra(dek, v.ciphertext);
    await salvaDekLocale(u.id, dek);
    return { testo, version: v.version };
  }

  // Passphrase dimenticata: sblocca con la chiave di recupero e imposta una nuova passphrase.
  async function recupera(chiaveRecupero, nuovaPassphrase) {
    const u = await utente();
    const v = await leggiVault(false);
    if (!v) throw new Error('vault inesistente');
    const raw = await unwrap(v.key_wrap.rec, normalizzaRecupero(chiaveRecupero));
    const key_wrap = Object.assign({}, v.key_wrap, { pw: await wrap(raw, nuovaPassphrase, PW_ITER) });
    const dek = await importaDek(raw);
    raw.fill(0);
    const testo = await decifra(dek, v.ciphertext);
    const { data, error } = await sb().from('vaults')
      .update({ key_wrap, ciphertext: v.ciphertext, version: v.version + 1 })
      .eq('user_id', u.id).select('version').single();
    if (error) throw error;
    await salvaDekLocale(u.id, dek);
    return { testo, version: data.version };
  }

  // Salva una nuova versione. Errore con .conflitto = true se un altro dispositivo ha salvato prima.
  async function salva(testo, versioneAttuale) {
    const u = await utente();
    if (!u) { const e = new Error('non autenticato'); e.auth = true; throw e; }
    const dek = await leggiDekLocale(u.id);
    if (!dek) { const e = new Error('vault bloccato'); e.auth = true; throw e; }
    const ciphertext = await cifra(dek, testo);
    const { data, error } = await sb().from('vaults')
      .update({ ciphertext, version: versioneAttuale + 1 })
      .eq('user_id', u.id).select('version').maybeSingle();
    if (error) {
      const e = new Error(error.message);
      if (error.code === '40001' || /conflitto di versione/.test(error.message)) e.conflitto = true;
      throw e;
    }
    if (!data) throw new Error('vault non trovato');
    return data.version;
  }

  // Scarica e decifra la versione sul server con la DEK già presente sul dispositivo.
  async function scarica() {
    const u = await utente();
    const dek = await leggiDekLocale(u.id);
    if (!dek) { const e = new Error('vault bloccato'); e.auth = true; throw e; }
    const v = await leggiVault(false);
    return { testo: await decifra(dek, v.ciphertext), version: v.version };
  }

  async function esci() {
    await cancellaDekLocale();
    try { await sb().auth.signOut(); } catch (e) {}
  }

  window.FinanzeVault = {
    sb, utente, inviaCodice, verificaCodice, verificaLink, leggiVault, creaVault, sblocca, recupera, salva, scarica,
    leggiDekLocale, esci, nuovaChiaveRecupero, normalizzaRecupero
  };
})();

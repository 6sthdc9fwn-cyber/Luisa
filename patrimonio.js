/* patrimonio.js — calcolo del patrimonio: conti (dai saldi), beni (immobili, veicoli, oro, beni di valore,
   altro) con lo storico delle valutazioni, debiti (dai piani della sezione Debiti). Usato dalla pagina
   Patrimonio e dalla dashboard. Richiede db.js.

   Dati (in DB.global, sincronizzati come il resto):
     beni: [{ id, nome, tipo, acquisto: {data, prezzo}, valutazioni: [{d, valore, fonte, prezzoMq?}],
              debitoId, note, venduto: {data, prezzo} | null,
              mq, rivalutazione (% annua)            — immobili
              immatricolazione, svalPrimo, svalAnnua — veicoli (% di svalutazione)
              metallo ('oro'|'argento'), grammi, purezza (millesimi) — oro e argento
              previdenza: valori della posizione (a mano o da file del fondo) + versamenti: [{d, importo}];
                          il valore è l'ultimo inserito più i versamenti successivi }]
     quotazioni: { oro: [{d, eurG, fonte}], argento: [...], ultimoAgg }  (€ al grammo di metallo puro)
     quotazioniAuto: true/false — scarica le quotazioni da internet (gold-api.com, cambio BCE di riserva) */
(function () {
  'use strict';
  const ONCIA = 31.1034768;
  const TIPI_BENE = {
    immobile: { nome: 'Immobili', uno: 'Immobile', ic: 'landmark', colore: 'var(--reddito)' },
    veicolo: { nome: 'Veicoli', uno: 'Veicolo', ic: 'card', colore: 'var(--spese)' },
    oro: { nome: 'Oro e argento', uno: 'Oro o argento', ic: 'trophy', colore: 'var(--oro, #d39b1d)' },
    previdenza: { nome: 'Previdenza', uno: 'Fondo pensione o TFR', ic: 'hourglass', colore: 'color-mix(in srgb,var(--investimenti) 45%,var(--debiti))' },
    valore: { nome: 'Beni di valore', uno: 'Bene di valore', ic: 'briefcase', colore: 'var(--debiti)' },
    altro: { nome: 'Altro', uno: 'Altro', ic: 'piggy', colore: 'var(--text2)' }
  };
  const r2 = v => Math.round(v * 100) / 100;
  const oggiIso = () => isoData(new Date());
  const anniTra = (a, b) => (dataLocale(b) - dataLocale(a)) / (365.25 * 86400000);

  const beni = () => (DB.global.beni = DB.global.beni || []);
  const quot = () => (DB.global.quotazioni = DB.global.quotazioni || { oro: [], argento: [] });

  // € al grammo di metallo puro alla data (l'ultima quotazione non successiva; se manca, la prima)
  function quotazione(metallo, iso) {
    const arr = (quot()[metallo] || []).slice().sort((a, b) => a.d.localeCompare(b.d));
    if (!arr.length) return null;
    let q = arr[0];
    arr.forEach(x => { if (x.d <= iso) q = x; });
    return q;
  }
  function valutazioneAl(b, iso) {
    let v = null;
    (b.valutazioni || []).forEach(x => { if (x.d <= iso && (!v || x.d >= v.d)) v = x; });
    return v;
  }
  function ultimaValutazione(b) { return valutazioneAl(b, '9999-12-31'); }
  function inizioBene(b) {
    const ds = [b.acquisto && b.acquisto.data].concat((b.valutazioni || []).map(v => v.d), (b.versamenti || []).map(v => v.d)).filter(Boolean).sort();
    return ds[0] || null;
  }
  // svalutazione di un veicolo in base all'età: −p1% il primo anno, poi −pa% all'anno (minimo 5% del valore)
  function fattoreEta(b, eta) {
    const p1 = (b.svalPrimo ?? 20) / 100, pa = (b.svalAnnua ?? 12) / 100;
    const f = eta <= 1 ? 1 - p1 * Math.max(0, eta) : (1 - p1) * Math.pow(1 - pa, eta - 1);
    return Math.max(0.05, f);
  }

  // Valore di un bene a una data
  function valoreBene(b, iso) {
    iso = iso || oggiIso();
    if (b.venduto && b.venduto.data && iso >= b.venduto.data) return 0;
    const ini = inizioBene(b);
    if (!ini || iso < ini) return 0;
    const base = valutazioneAl(b, iso) || (b.acquisto && b.acquisto.prezzo != null ? { d: b.acquisto.data, valore: +b.acquisto.prezzo } : null);
    if (b.tipo === 'oro' && b.grammi > 0) {
      const q = quotazione(b.metallo || 'oro', iso);
      // con i grammi il valore viene sempre dalla quotazione (automatica o inserita a mano)
      if (q) return r2(b.grammi * (b.purezza || 1000) / 1000 * q.eurG);
    }
    if (b.tipo === 'previdenza') {
      const v = valutazioneAl(b, iso);
      if (!v) return versatoAl(b, iso);
      return r2(v.valore + (b.versamenti || []).reduce((a, x) => a + (x.d > v.d && x.d <= iso ? x.importo : 0), 0));
    }
    if (!base) return 0;
    if (b.tipo === 'immobile' && b.rivalutazione) return r2(base.valore * Math.pow(1 + b.rivalutazione / 100, Math.max(0, anniTra(base.d, iso))));
    if (b.tipo === 'veicolo') {
      const nascita = b.immatricolazione || (b.acquisto && b.acquisto.data) || base.d;
      return r2(base.valore * fattoreEta(b, anniTra(nascita, iso)) / fattoreEta(b, anniTra(nascita, base.d)));
    }
    return r2(base.valore);
  }

  // Conti alla fine di un mese: liquidità e investimenti (i conti misti si dividono nelle due parti)
  function contiAlMese(y, m) {
    const salvato = annoAttivo;
    annoAttivo = y;
    try {
      let liq = 0, inv = 0;
      getConti().forEach(c => {
        const sb = calcSaldoConto(c.nome, m);
        if (sb.isMisto) { liq += sb.liquidita.inserito ?? sb.liquidita.calcolato ?? 0; inv += sb.investito.inserito ?? sb.investito.calcolato ?? 0; }
        else if (tipoConto(c.nome) === 'investimenti') inv += sb.inserito ?? sb.calcolato ?? 0;
        else liq += sb.inserito ?? sb.calcolato ?? 0;
      });
      return { liquidita: liq, investimenti: inv };
    } finally { annoAttivo = salvato; }
  }

  function puntoAl(y, m, iso) {
    const c = contiAlMese(y, m);
    const p = { y, m, iso, liquidita: c.liquidita, investimenti: c.investimenti, debiti: residuoDebitiAl(iso) };
    Object.keys(TIPI_BENE).forEach(t => { p[t] = 0; });
    beni().forEach(b => { p[b.tipo] = (p[b.tipo] || 0) + valoreBene(b, iso); });
    p.attivita = p.liquidita + p.investimenti + Object.keys(TIPI_BENE).reduce((a, t) => a + p[t], 0);
    p.netto = p.attivita - p.debiti;
    return p;
  }

  // Un punto per ogni mese degli anni presenti nei dati, fino a oggi
  function storico() {
    const oggi = new Date(), oi = oggiIso(), out = [];
    anniDisponibili().forEach(y => {
      if (y > oggi.getFullYear()) return;
      const fino = y === oggi.getFullYear() ? oggi.getMonth() + 1 : 12;
      for (let m = 1; m <= fino; m++) {
        const fine = isoData(new Date(y, m, 0));
        out.push(puntoAl(y, m, fine < oi ? fine : oi));
      }
    });
    return out;
  }
  function attuale() {
    const oggi = new Date(), y = oggi.getFullYear();
    const anni = anniDisponibili();
    if (anni.includes(y)) return puntoAl(y, oggi.getMonth() + 1, oggiIso());
    const ult = anni.filter(a => a < y).pop();
    return ult ? puntoAl(ult, 12, oggiIso()) : puntoAl(y, 1, oggiIso());
  }

  // Beni il cui valore non viene aggiornato da più di 12 mesi (i veicoli si svalutano da soli,
  // l'oro con quotazioni automatiche si aggiorna da solo)
  function daAggiornare() {
    const limite = isoData(new Date(Date.now() - 365 * 86400000));
    return beni().filter(b => !b.venduto && b.tipo !== 'veicolo' && !(b.tipo === 'oro' && b.grammi > 0 && DB.global.quotazioniAuto))
      .filter(b => { const v = ultimaValutazione(b); const d = v ? v.d : (b.acquisto && b.acquisto.data); return d && d < limite; });
  }

  // ── Quotazioni automatiche di oro e argento ──
  function salvaQuotazione(metallo, eurG, fonte, d) {
    d = d || oggiIso();
    const q = quot();
    q[metallo] = (q[metallo] || []).filter(x => x.d !== d);
    q[metallo].push({ d, eurG: Math.round(eurG * 1000) / 1000, fonte });
    q[metallo].sort((a, b) => a.d.localeCompare(b.d));
  }
  async function prezzoEuroOncia(simbolo) {
    const r = await fetch('https://api.gold-api.com/price/' + simbolo + '/EUR', { cache: 'no-store' });
    if (r.ok) { const j = await r.json(); if (j && j.currency === 'EUR' && j.price > 0) return j.price; }
    // riserva: prezzo in dollari convertito con il cambio BCE
    const [u, c] = await Promise.all([
      fetch('https://api.gold-api.com/price/' + simbolo, { cache: 'no-store' }).then(x => x.json()),
      fetch('https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR', { cache: 'no-store' }).then(x => x.json())
    ]);
    if (!(u.price > 0) || !(c.rates && c.rates.EUR > 0)) throw new Error('quotazione non disponibile');
    return u.price * c.rates.EUR;
  }
  // forza=true ignora l'intervallo minimo di 6 ore
  async function aggiornaQuotazioni(forza) {
    if (!DB.global.quotazioniAuto) return { saltato: true };
    const q = quot();
    if (!forza && q.ultimoAgg && Date.now() - q.ultimoAgg < 6 * 3600000) return { saltato: true };
    const [oro, argento] = await Promise.all([prezzoEuroOncia('XAU'), prezzoEuroOncia('XAG')]);
    salvaQuotazione('oro', oro / ONCIA, 'auto');
    salvaQuotazione('argento', argento / ONCIA, 'auto');
    q.ultimoAgg = Date.now();
    autoSave();
    return { oro: oro / ONCIA, argento: argento / ONCIA };
  }

  // ── Import da file del fondo (CSV o Excel) ──
  // Numeri all'italiana o all'inglese: "€ 1.234,56", "1,234.56", "1234.56", "-12,5"
  function numero(t) {
    let x = String(t == null ? '' : t).replace(/\s|€|EUR/gi, '');
    const neg = /^-|^\(.*\)$|-$/.test(x);
    x = x.replace(/[^0-9.,]/g, '');
    if (!/\d/.test(x)) return null;
    const c = x.lastIndexOf(','), p = x.lastIndexOf('.');
    if (c >= 0 && p >= 0) x = c > p ? x.replace(/\./g, '').replace(',', '.') : x.replace(/,/g, '');
    else if (c >= 0) x = (x.match(/,/g).length > 1 ? x.replace(/,/g, '') : x.replace(',', '.'));
    else if (p >= 0 && (x.match(/\./g).length > 1 || /^\d{1,3}\.\d{3}$/.test(x))) x = x.replace(/\./g, '');
    const v = parseFloat(x);
    return isNaN(v) ? null : (neg ? -v : v);
  }
  // Date: 31/12/2025, 31-12-25, 31.12.2025, 2025-12-31 (anche con l'ora)
  function data(t) {
    const x = String(t == null ? '' : t).trim();
    let m = x.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
    if (m) return valida(+m[1], +m[2], +m[3]);
    m = x.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})(?!\d)/);
    if (m) return valida(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
    return null;
  }
  function valida(y, mo, d) {
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
    const dt = new Date(y, mo - 1, d);
    return dt.getMonth() === mo - 1 ? isoData(dt) : null;
  }
  function righeCsv(testo) {
    testo = testo.replace(/^﻿/, '');
    const prime = testo.split(/\r?\n/).slice(0, 30);
    const sep = [';', '\t', ',', '|'].map(ch => ({ ch, n: prime.reduce((a, l) => a + l.replace(/"[^"]*"/g, '').split(ch).length - 1, 0) }))
      .sort((a, b) => b.n - a.n)[0].ch;
    const out = []; let riga = [], cella = '', q = false;
    for (let i = 0; i < testo.length; i++) {
      const ch = testo[i];
      if (q) { if (ch === '"') { if (testo[i + 1] === '"') { cella += '"'; i++; } else q = false; } else cella += ch; }
      else if (ch === '"') q = true;
      else if (ch === sep) { riga.push(cella.trim()); cella = ''; }
      else if (ch === '\n' || ch === '\r') { if (ch === '\r' && testo[i + 1] === '\n') i++; riga.push(cella.trim()); out.push(riga); riga = []; cella = ''; }
      else cella += ch;
    }
    if (cella || riga.length) { riga.push(cella.trim()); out.push(riga); }
    return out.filter(r => r.some(c => c !== ''));
  }

  // Excel (.xlsx) senza librerie: è uno zip di file XML. Ritorna le righe del primo foglio come testo
  // (numeri con la virgola decimale, date come gg/mm/aaaa).
  async function righeXlsx(buf) {
    const u8 = new Uint8Array(buf), dv = new DataView(buf);
    let eocd = -1;
    for (let i = u8.length - 22; i >= Math.max(0, u8.length - 66000); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new Error('Il file Excel non è leggibile.');
    const voci = {};
    let p = dv.getUint32(eocd + 16, true);
    for (let k = dv.getUint16(eocd + 10, true); k > 0; k--) {
      if (dv.getUint32(p, true) !== 0x02014b50) break;
      const metodo = dv.getUint16(p + 10, true), dim = dv.getUint32(p + 20, true);
      const ln = dv.getUint16(p + 28, true), le = dv.getUint16(p + 30, true), lc = dv.getUint16(p + 32, true), off = dv.getUint32(p + 42, true);
      voci[new TextDecoder().decode(u8.subarray(p + 46, p + 46 + ln))] = { metodo, dim, off };
      p += 46 + ln + le + lc;
    }
    async function leggi(nome) {
      const v = voci[nome]; if (!v) return null;
      const ini = v.off + 30 + dv.getUint16(v.off + 26, true) + dv.getUint16(v.off + 28, true);
      const dati = u8.subarray(ini, ini + v.dim);
      if (v.metodo === 0) return new TextDecoder().decode(dati);
      const s = new Blob([dati]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      return await new Response(s).text();
    }
    const xml = t => t ? new DOMParser().parseFromString(t, 'application/xml') : null;
    const tag = (n, t) => [...n.getElementsByTagNameNS('*', t)];
    // primo foglio del libro
    let foglio = 'xl/worksheets/sheet1.xml';
    const wb = xml(await leggi('xl/workbook.xml')), rel = xml(await leggi('xl/_rels/workbook.xml.rels'));
    if (wb && rel) {
      const s1 = tag(wb, 'sheet')[0], rid = s1 && (s1.getAttribute('r:id') || [...s1.attributes].find(a => /:id$/.test(a.name))?.value);
      const r = tag(rel, 'Relationship').find(x => x.getAttribute('Id') === rid);
      if (r) { const t = r.getAttribute('Target'); foglio = t.startsWith('/') ? t.slice(1) : 'xl/' + t.replace(/^\.\//, ''); }
    }
    const ss = xml(await leggi('xl/sharedStrings.xml'));
    const stringhe = ss ? tag(ss, 'si').map(si => tag(si, 't').map(t => t.textContent).join('')) : [];
    // stili con formato data
    const st = xml(await leggi('xl/styles.xml')), fmtData = new Set();
    if (st) {
      const custom = {}; tag(st, 'numFmt').forEach(f => { custom[f.getAttribute('numFmtId')] = f.getAttribute('formatCode') || ''; });
      const xfs = tag(st, 'cellXfs')[0];
      if (xfs) tag(xfs, 'xf').forEach((xf, i) => {
        const id = +xf.getAttribute('numFmtId');
        const cod = (custom[id] || '').replace(/"[^"]*"|\[[^\]]*\]/g, '');
        if ((id >= 14 && id <= 22) || (id >= 45 && id <= 47) || (custom[id] && /[dy]/i.test(cod))) fmtData.add(i);
      });
    }
    const sh = xml(await leggi(foglio));
    if (!sh) throw new Error('Nel file Excel non trovo il foglio.');
    const colIdx = r => { let n = 0; for (const ch of r.replace(/\d+/g, '')) n = n * 26 + ch.charCodeAt(0) - 64; return n - 1; };
    return tag(sh, 'row').map(row => {
      const out = [];
      tag(row, 'c').forEach((c, i) => {
        const t = c.getAttribute('t'), vEl = tag(c, 'v')[0], v = vEl ? vEl.textContent : '';
        let x;
        if (t === 's') x = stringhe[+v] || '';
        else if (t === 'inlineStr') x = tag(c, 't').map(e => e.textContent).join('');
        else if (t === 'str' || t === 'b' || t === 'e') x = v;
        else if (v === '') x = '';
        else if (fmtData.has(+c.getAttribute('s')) && +v > 1000 && +v < 80000) {
          const d = new Date(Math.round((+v - 25569) * 86400000)); x = d.getUTCDate() + '/' + (d.getUTCMonth() + 1) + '/' + d.getUTCFullYear();
        } else x = String(+v).replace('.', ',');
        out[c.getAttribute('r') ? colIdx(c.getAttribute('r')) : i] = String(x).trim();
      });
      return Array.from(out, x => x || '');
    }).filter(r => r.some(c => c !== ''));
  }

  // Periodo + anno → data di fine periodo (trimestre 1-4 o mese 1-12)
  function fineperiodo(per, anno, mesi) {
    const p = parseInt(per), y = parseInt(anno);
    if (!(p >= 1) || !(y > 1950)) return null;
    const m = mesi ? p : p * 3;
    if (m > 12) return null;
    return isoData(new Date(y, m, 0));
  }

  // righe (array di array di testo) → { colonne, righe, ipotesi } oppure { errore }
  function leggiTabella(tutte) {
    if (tutte.length < 2) return { errore: 'Il file è vuoto.' };
    const haData = r => r.some(c => data(c));
    // intestazione: la prima riga con "data/anno/periodo" seguita da righe di dati, altrimenti quella prima della prima data
    let h = tutte.findIndex((r, i) => i < tutte.length - 1 && r.filter(c => c && numero(c) == null).length >= 2 && r.some(c => /^(data|date|anno|year|periodo|trimestre|mese)/i.test(c)));
    if (h < 0) { const d = tutte.findIndex(haData); if (d < 0) return { errore: 'Nel file non trovo né date né anno/periodo.' }; h = d - 1; }
    const intest = h >= 0 ? tutte[h] : [];
    const righe = tutte.slice(h + 1).filter(r => r.some(c => numero(c) != null));
    if (!righe.length) return { errore: 'Nel file non trovo righe con dei valori.' };
    const larg = Math.max(intest.length, ...righe.slice(0, 20).map(r => r.length));
    const colonne = Array.from({ length: larg }, (_, i) => (intest[i] || '').trim() || 'Colonna ' + (i + 1));
    const trova = (re, escl) => colonne.findIndex((c, i) => re.test(c) && !(escl || []).includes(i));
    const conDate = colonne.map((_, i) => righe.filter(r => data(r[i])).length);
    const ip = { data: -1, anno: -1, periodo: -1 };
    if (Math.max(...conDate) >= righe.length / 2) {
      ip.data = trova(/data|date|valuta|giorno/i);
      if (ip.data < 0 || conDate[ip.data] < righe.length / 2) ip.data = conDate.indexOf(Math.max(...conDate));
    } else {
      ip.anno = trova(/^(anno|year)/i); ip.periodo = trova(/periodo|trimestre|mese|period|month/i, [ip.anno]);
      if (ip.anno < 0) return { errore: 'Nel file non trovo una colonna con le date o con l’anno.' };
    }
    const usate = [ip.data, ip.anno, ip.periodo];
    ip.mesi = ip.periodo >= 0 && righe.some(r => parseInt(r[ip.periodo]) > 4);
    ip.nav = trova(/valore\s*(della\s*)?quot|nav|prezzo|quotazione|unit/i, usate);
    ip.quote = trova(/(n(um(ero)?)?\.?\s*)?quote(?!.*valore)|units|numero/i, usate.concat(ip.nav));
    ip.valore = trova(/controvalore|valore\s*(della\s*)?posizione|posizione|saldo|patrimonio|montante|valore/i, usate.concat(ip.nav, ip.quote));
    ip.versato = trova(/versat|contribut|importo|totale/i, usate.concat(ip.nav, ip.quote, ip.valore));
    ip.modo = ip.valore >= 0 ? 'valore' : ip.quote >= 0 && ip.nav >= 0 ? 'quote' : ip.versato >= 0 ? 'versamenti' : 'valore';
    const piuNumeri = () => { const n = colonne.map((_, i) => usate.includes(i) ? -1 : righe.filter(r => numero(r[i]) != null).length); return n.indexOf(Math.max(...n)); };
    if (ip.valore < 0) ip.valore = piuNumeri();
    if (ip.versato < 0) ip.versato = piuNumeri();
    ip.movimenti = ip.quote >= 0 && righe.some(r => (numero(r[ip.quote]) || 0) < 0);
    return { colonne, righe, ipotesi: ip };
  }
  async function leggiFile(nome, buf) {
    const u8 = new Uint8Array(buf);
    if (/\.xlsx$/i.test(nome) || (u8[0] === 0x50 && u8[1] === 0x4b)) return leggiTabella(await righeXlsx(buf));
    if (/\.xls$/i.test(nome)) return { errore: 'I file .xls (Excel vecchio) non sono supportati: aprilo e salvalo come .xlsx o .csv.' };
    let testo = new TextDecoder('utf-8').decode(buf);
    if (testo.includes('�')) testo = new TextDecoder('windows-1252').decode(buf);
    return leggiTabella(righeCsv(testo));
  }
  function leggiCsv(testo) { return leggiTabella(righeCsv(testo)); }

  // map: {data | anno+periodo+mesi, modo:'valore'|'quote'|'versamenti', valore, quote, nav, movimenti, versato}
  // valore/quote: un punto per mese (l'ultimo del mese). versamenti: somma per data.
  function puntiDaCsv(righe, map) {
    const dataRiga = r => map.data >= 0 ? data(r[map.data]) : map.anno >= 0 ? (map.periodo >= 0 ? fineperiodo(r[map.periodo], r[map.anno], map.mesi) : fineperiodo(12, r[map.anno], true)) : null;
    const rr = righe.map((r, i) => ({ d: dataRiga(r), r, i })).filter(x => x.d).sort((a, b) => a.d.localeCompare(b.d) || a.i - b.i);
    const perData = {};
    if (map.modo === 'versamenti') {
      rr.forEach(({ d, r }) => { const v = numero(r[map.versato]); if (v != null && v !== 0) perData[d] = r2((perData[d] || 0) + v); });
      return Object.keys(perData).sort().map(d => ({ d, importo: perData[d] }));
    }
    if (map.modo === 'quote') {
      let cum = 0, nav = null;
      rr.forEach(({ d, r }) => {
        const q = numero(r[map.quote]), n = numero(r[map.nav]);
        if (q != null) cum = map.movimenti ? cum + q : q;
        if (n != null && n > 0) nav = n;
        if (nav != null) perData[d] = r2(cum * nav);
      });
    } else rr.forEach(({ d, r }) => { const v = numero(r[map.valore]); if (v != null) perData[d] = r2(v); });
    const perMese = {};
    Object.keys(perData).sort().forEach(d => { perMese[d.slice(0, 7)] = { d, valore: perData[d] }; });
    return Object.values(perMese);
  }
  // unisce i punti nel bene: valori nelle valutazioni (stesso mese da file = sostituito),
  // versamenti in b.versamenti (stessa data = sostituito)
  function importaPunti(b, punti) {
    if (punti.length && punti[0].importo != null) {
      const date = new Set(punti.map(p => p.d));
      const prima = (b.versamenti || []).length;
      b.versamenti = (b.versamenti || []).filter(v => !date.has(v.d)).concat(punti.map(p => ({ d: p.d, importo: p.importo })))
        .sort((x, y) => x.d.localeCompare(y.d));
      return { totale: punti.length, nuovi: b.versamenti.length - prima, versamenti: true };
    }
    const mesi = new Set(punti.map(p => p.d.slice(0, 7)));
    const prima = (b.valutazioni || []).length;
    b.valutazioni = (b.valutazioni || []).filter(v => !(v.fonte === 'csv' && mesi.has(v.d.slice(0, 7))) && !punti.some(p => p.d === v.d));
    punti.forEach(p => b.valutazioni.push({ d: p.d, valore: p.valore, fonte: 'csv' }));
    b.valutazioni.sort((x, y) => x.d.localeCompare(y.d));
    return { totale: punti.length, nuovi: b.valutazioni.length - prima };
  }
  // totale versato fino a una data (fondi pensione)
  function versatoAl(b, iso) {
    return r2((b.versamenti || []).reduce((a, v) => a + (v.d <= (iso || '9999-12-31') ? v.importo : 0), 0));
  }

  window.Patrimonio = { TIPI_BENE, beni, valoreBene, valutazioneAl, ultimaValutazione, inizioBene, leggiCsv, leggiFile, puntiDaCsv, importaPunti, versatoAl, numero, data, storico, attuale,
    daAggiornare, quotazione, salvaQuotazione, aggiornaQuotazioni, fattoreEta, oggiIso };
})();

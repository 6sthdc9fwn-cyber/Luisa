/* debiti.js — logica della sezione Debiti: lettura dei piani di ammortamento (PDF o testo),
   calcolo di un piano dai parametri, stato di avanzamento di ogni debito e archivio dei PDF.

   Dati (in DB.global.debiti, sincronizzati come il resto):
     { id, nome, tipo, importo, tasso, spesaRata (spesa di incasso per ogni rata, es. 1 €), categoria,
       regolaId (spesa programmata collegata), note, creato,
       piano: [{ n, d: 'AAAA-MM-GG', r: rata, c: quota capitale, i: quota interessi, s: debito residuo }],
       pdf: { nome, dim } | null }
   Il file PDF originale resta solo sul dispositivo in cui è stato caricato (IndexedDB): è grande
   e non serve agli altri dispositivi, che ricevono comunque il piano letto dal PDF. */
(function () {
  'use strict';

  const r2 = v => Math.round(v * 100) / 100;
  const oggiIso = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

  // ── Lettura del testo ──────────────────────────────────────────────
  // Date: 15/01/2026, 15-01-2026, 15.01.2026, 15/01/26, 2026-01-15, 01/2026
  const RE_DATA = /\b(\d{4})-(\d{1,2})-(\d{1,2})\b|\b(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})\b|\b(\d{1,2})[\/.\-](\d{4})\b/g;
  // Importi con due decimali, in formato italiano (1.234,56) o inglese (1,234.56); eventuale segno o €.
  const RE_IMP = /(?:^|[^\d.,])(-?)(\d{1,3}(?:[.,'’]\d{3})+|\d+)([.,])(\d{2})(?![\d%])(?!\s*%)/g;

  function dataIso(m) {
    let y, mo, d;
    if (m[1]) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else if (m[4]) { d = +m[4]; mo = +m[5]; y = +m[6]; if (y < 100) y += 2000; }
    else { d = 1; mo = +m[7]; y = +m[8]; }
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || y < 1950 || y > 2100) return null;
    return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }

  function importi(testo) {
    const out = [];
    RE_IMP.lastIndex = 0;
    let m;
    while ((m = RE_IMP.exec(testo))) {
      const intero = m[2].replace(/[.,'’]/g, '');
      const v = parseFloat(intero + '.' + m[4]);
      if (!isNaN(v)) out.push(m[1] ? -v : v);
    }
    return out;
  }

  // Una riga è una rata se contiene una data e almeno due importi.
  function rigaRata(testo) {
    RE_DATA.lastIndex = 0;
    let m, data = null, pulito = testo;
    while ((m = RE_DATA.exec(testo))) {
      const iso = dataIso(m);
      if (iso && !data) data = iso;
      pulito = pulito.replace(m[0], ' ');
    }
    if (!data) return null;
    const v = importi(pulito);
    if (v.length < 2) return null;
    return { d: data, v };
  }

  // Sceglie quali colonne sono rata, capitale, interessi e residuo provando tutte le combinazioni:
  // vince quella per cui rata = capitale + interessi e residuo(prima) − capitale = residuo.
  function scegliColonne(righe, L) {
    const idx = [...Array(L).keys()];
    const opz = [null, ...idx];
    let migliore = null;
    const ok = (a, b, tol) => Math.abs(a - b) <= tol;
    for (const r of opz) for (const c of idx) for (const i of opz) for (const s of opz) {
      const usati = [r, c, i, s].filter(x => x != null);
      if (new Set(usati).size !== usati.length) continue;
      if (i == null && r == null) continue;
      let punti = 0, prove = 0;
      if (r != null && i != null) {
        righe.forEach(x => { prove++; if (ok(x.v[r], x.v[c] + x.v[i], 0.03)) punti++; });
      }
      if (s != null) {
        for (let k = 1; k < righe.length; k++) {
          prove++;
          if (ok(righe[k - 1].v[s] - righe[k].v[c], righe[k].v[s], 0.06)) punti++;
        }
      }
      if (!prove) continue;
      // a parità: meglio se ci sono tutte le colonne e se la quota capitale cresce nel tempo
      // (nel piano alla francese il capitale sale e gli interessi scendono)
      const primo = righe[0].v, ultimo = righe[righe.length - 1].v;
      let cresce = ultimo[c] > primo[c] ? 0.01 : 0;
      // una colonna "interessi" sempre uguale è quasi sempre il tasso: meglio una che scende
      if (i != null) cresce += ultimo[i] < primo[i] ? 0.01 : (righe.every(x => x.v[i] === primo[i]) ? -0.05 : 0);
      const voto = punti / prove + (r != null && i != null && s != null ? 0.02 : 0) + cresce;
      if (!migliore || voto > migliore.voto + 1e-9) migliore = { voto, r, c, i, s };
    }
    return migliore;
  }

  // Da righe di testo a piano di ammortamento. Restituisce { piano, ignorate, avvisi } oppure { errore }.
  function leggiPiano(righeTesto) {
    const cand = righeTesto.map(rigaRata).filter(Boolean);
    if (cand.length < 2) return { errore: 'Non ho trovato righe con una data e degli importi. Se il PDF è una scansione (immagine), usa "Incolla testo" o "Calcola".' };
    // numero di importi più frequente
    const conteggi = {};
    cand.forEach(x => { conteggi[x.v.length] = (conteggi[x.v.length] || 0) + 1; });
    const ordinati = Object.entries(conteggi).sort((a, b) => b[1] - a[1] || b[0] - a[0]);
    let scelta = null, L = 0;
    for (const [lung] of ordinati.slice(0, 3)) {
      const l = +lung;
      const gruppo = cand.filter(x => x.v.length === l);
      if (gruppo.length < 2) continue;
      const col = scegliColonne(gruppo, l);
      if (col && (!scelta || col.voto * gruppo.length > scelta.voto * scelta.n)) { scelta = Object.assign(col, { n: gruppo.length }); L = l; }
    }
    if (!scelta || scelta.voto < 0.6) return { errore: 'Ho trovato delle righe con date e importi, ma non riesco a capire quali colonne sono rata, capitale e interessi. Prova con "Incolla testo" togliendo le colonne in più, oppure con "Calcola".' };

    const avvisi = [];
    let ignorate = 0;
    const piano = [];
    cand.forEach(x => {
      if (x.v.length !== L) { ignorate++; return; }
      const c = x.v[scelta.c];
      const i = scelta.i != null ? x.v[scelta.i] : r2(x.v[scelta.r] - c);
      const r = scelta.r != null ? x.v[scelta.r] : r2(c + i);
      const s = scelta.s != null ? x.v[scelta.s] : null;
      piano.push({ d: x.d, r, c, i, s });
    });
    // stessa data ripetuta (es. riepilogo in fondo alla pagina): si tiene la prima
    const viste = new Set();
    const unici = piano.filter(p => { const k = p.d + '|' + p.r; if (viste.has(k)) return false; viste.add(k); return true; });
    if (unici.length < piano.length) ignorate += piano.length - unici.length;
    unici.sort((a, b) => a.d.localeCompare(b.d));
    unici.forEach((p, k) => { p.n = k + 1; });
    if (scelta.s == null) avvisi.push('Il documento non riporta il debito residuo: lo calcolo dalla quota capitale.');
    if (scelta.voto < 0.92) avvisi.push('Alcune righe non tornano perfettamente (rata ≠ capitale + interessi): controlla l’anteprima.');
    if (ignorate) avvisi.push(ignorate + ' righe ignorate perché non sembravano rate.');
    return { piano: completa(unici), grezzo: unici, senzaResiduo: scelta.s == null, avvisi, ignorate };
  }

  // Calcola il residuo dove manca, arrotonda i valori.
  function completa(piano, importoIniziale) {
    const totCap = piano.reduce((a, p) => a + (p.c || 0), 0);
    let res = importoIniziale != null ? importoIniziale : (piano[0] && piano[0].s != null ? piano[0].s + piano[0].c : totCap);
    return piano.map((p, k) => {
      res = r2(res - (p.c || 0));
      return { n: k + 1, d: p.d, r: r2(p.r), c: r2(p.c), i: r2(p.i), s: p.s != null ? r2(p.s) : Math.max(0, res) };
    });
  }

  // Raggruppa gli elementi di testo di pdf.js in righe (stessa altezza), da sinistra a destra.
  function righeDaPdfItems(items) {
    const righe = [];
    items.filter(it => it.str && it.str.trim()).forEach(it => {
      const y = it.transform[5], x = it.transform[4];
      let riga = righe.find(r => Math.abs(r.y - y) <= Math.max(2, (it.height || 8) * 0.4));
      if (!riga) { riga = { y, parti: [] }; righe.push(riga); }
      riga.parti.push({ x, s: it.str });
    });
    righe.sort((a, b) => b.y - a.y);
    return righe.map(r => r.parti.sort((a, b) => a.x - b.x).map(p => p.s).join('  '));
  }

  let pdfjsPronto = null;
  function caricaPdfjs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    if (pdfjsPronto) return pdfjsPronto;
    pdfjsPronto = new Promise((ok, ko) => {
      const s = document.createElement('script');
      s.src = 'vendor/pdfjs/pdf.min.js';
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdfjs/pdf.worker.min.js'; ok(window.pdfjsLib); };
      s.onerror = () => { pdfjsPronto = null; ko(new Error('Lettore PDF non disponibile (sei offline?)')); };
      document.head.appendChild(s);
    });
    return pdfjsPronto;
  }

  async function testoPdf(buffer) {
    const lib = await caricaPdfjs();
    let doc;
    try {
      doc = await lib.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, disableFontFace: true, useSystemFonts: false }).promise;
    } catch (e) {
      if (e && e.name === 'PasswordException') throw new Error('Il PDF è protetto da password: aprilo, salvalo senza password e riprova.');
      throw new Error('Non riesco ad aprire il PDF (' + (e && e.message || e) + ').');
    }
    const righe = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const pag = await doc.getPage(p);
      const tc = await pag.getTextContent();
      righe.push(...righeDaPdfItems(tc.items));
    }
    doc.destroy();
    return righe;
  }

  // ── Piano calcolato (ammortamento alla francese, rata costante) ─────
  const PERIODI = { 12: 1, 6: 2, 4: 3, 2: 6, 1: 12 };
  function aggiungiMesi(iso, mesi) {
    const [y, m, d] = iso.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + mesi, 1));
    const ultimo = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    t.setUTCDate(Math.min(d, ultimo));
    return t.toISOString().slice(0, 10);
  }
  function calcolaPiano(importo, tassoAnnuo, numRate, primaData, ratePerAnno) {
    ratePerAnno = ratePerAnno || 12;
    const q = (tassoAnnuo || 0) / 100 / ratePerAnno;
    const rata = q ? importo * q / (1 - Math.pow(1 + q, -numRate)) : importo / numRate;
    const piano = [];
    let res = importo;
    for (let k = 0; k < numRate; k++) {
      const i = r2(res * q);
      let c = r2(rata - i);
      if (k === numRate - 1) c = r2(res);
      res = r2(res - c);
      piano.push({ n: k + 1, d: aggiungiMesi(primaData, k * PERIODI[ratePerAnno]), r: r2(c + i), c, i, s: Math.max(0, res) });
    }
    return piano;
  }

  // ── Stato di un debito ─────────────────────────────────────────────
  function importoDebito(d) {
    if (d.importo) return d.importo;
    const p = d.piano || [];
    if (!p.length) return 0;
    return r2(p[0].s + p[0].c);
  }
  function stato(d, oggi) {
    oggi = oggi || oggiIso();
    const piano = d.piano || [];
    const pagate = piano.filter(p => p.d <= oggi);
    const future = piano.filter(p => p.d > oggi);
    const somma = (arr, k) => r2(arr.reduce((a, p) => a + (p[k] || 0), 0));
    const importo = importoDebito(d);
    const capPagato = somma(pagate, 'c');
    const residuo = pagate.length ? pagate[pagate.length - 1].s : importo;
    // la spesa di incasso fa parte di ogni rata versata: si somma a rata, versato e costo del debito
    const sp = d.spesaRata || 0;
    const speseP = r2(sp * pagate.length), speseF = r2(sp * future.length);
    const prossima = future[0] ? Object.assign({}, future[0], { tot: r2(future[0].r + sp) }) : null;
    return {
      importo, residuo, capPagato, spesaRata: sp,
      intPagati: somma(pagate, 'i'), intFuturi: somma(future, 'i'),
      spesePagate: speseP, speseFuture: speseF, totSpese: r2(speseP + speseF),
      pagato: r2(somma(pagate, 'r') + speseP), daPagare: r2(somma(future, 'r') + speseF),
      totInteressi: somma(piano, 'i'), totRate: r2(somma(piano, 'r') + speseP + speseF),
      ratePagate: pagate.length, rateTotali: piano.length,
      perc: importo ? Math.min(1, Math.max(0, (importo - residuo) / importo)) : 0,
      prossima, ultima: piano[piano.length - 1] || null, prima: piano[0] || null,
      estinto: piano.length > 0 && !future.length
    };
  }

  // ── Estinzione anticipata e tasso variabile ──────────────────────
  function mesiTra(a, b) { const [y1, m1] = a.split('-').map(Number), [y2, m2] = b.split('-').map(Number); return (y2 - y1) * 12 + (m2 - m1); }
  // mesi tra una rata e l'altra (mediana delle prime): 1 = mensile, 3 = trimestrale…
  function passoMesi(piano) {
    const s = [];
    for (let k = 1; k < Math.min(piano.length, 13); k++) s.push(mesiTra(piano[k - 1].d, piano[k].d));
    s.sort((a, b) => a - b);
    return s.length ? Math.max(1, s[Math.floor(s.length / 2)]) : 1;
  }
  // tasso per periodo: dal TAN se c'è, altrimenti dagli interessi della prossima rata
  function tassoPeriodo(d, k) {
    const piano = d.piano, passo = passoMesi(piano);
    if (d.tasso) return d.tasso / 100 * passo / 12;
    const R = k > 0 ? piano[k - 1].s : importoDebito(d);
    return R > 0 && piano[k] ? piano[k].i / R : 0;
  }
  const rataCostante = (R, q, n) => q ? R * q / (1 - Math.pow(1 + q, -n)) : R / n;

  // Simula un versamento anticipato alla data indicata. modo: 'durata' (stessa rata, finisce prima)
  // oppure 'rata' (stessa scadenza, rata più bassa). penale: percentuale sull'importo versato.
  function simulaEstinzione(d, versamento, dataIso, modo, penalePerc) {
    const piano = d.piano || [];
    let k = piano.findIndex(x => x.d > dataIso);
    if (k < 0) return { errore: 'Alla data indicata il piano è già finito.' };
    const R = k > 0 ? piano[k - 1].s : importoDebito(d);
    const futuro = piano.slice(k);
    const n = futuro.length, sp = d.spesaRata || 0;
    const intAttuali = r2(futuro.reduce((a, x) => a + x.i, 0));
    const v = Math.min(versamento, R);
    const penale = r2(v * (penalePerc || 0) / 100);
    const base = { residuo: R, versato: v, penale, rataAttuale: futuro[0].r, rateRestanti: n, fineAttuale: futuro[n - 1].d, intAttuali };
    if (v >= R - 0.005) {
      return Object.assign(base, { totale: true, nuovoResiduo: 0, nuovaRata: 0, nuoveRate: 0, nuovaFine: dataIso, nuoviInteressi: 0,
        speseRisparmiate: r2(n * sp), risparmio: r2(intAttuali + n * sp - penale) });
    }
    const q = tassoPeriodo(d, k), nuovo = r2(R - v);
    let nuovaRata, nuoveRate, nuoviInteressi = 0;
    if (modo === 'rata') {
      nuovaRata = r2(rataCostante(nuovo, q, n)); nuoveRate = n;
      let res = nuovo;
      for (let j = 0; j < n; j++) { const i = res * q; nuoviInteressi += i; res -= (nuovaRata - i); }
    } else {
      nuovaRata = futuro[0].r; nuoveRate = 0;
      let res = nuovo;
      while (res > 0.005 && nuoveRate < n) {
        const i = res * q;
        if (nuovaRata <= i) { nuoveRate = n; break; }
        nuoviInteressi += i; res -= Math.min(nuovaRata - i, res); nuoveRate++;
      }
    }
    nuoviInteressi = r2(nuoviInteressi);
    const speseRisparmiate = r2((n - nuoveRate) * sp);
    return Object.assign(base, { totale: false, nuovoResiduo: nuovo, nuovaRata, nuoveRate, nuovaFine: futuro[Math.max(0, nuoveRate - 1)].d, nuoviInteressi,
      speseRisparmiate, risparmio: r2(intAttuali - nuoviInteressi + speseRisparmiate - penale), stimato: !d.tasso });
  }

  // Tasso variabile: dalla prima rata con data >= dalIso il piano si ricalcola con il nuovo TAN
  // (rata costante sul residuo, stesse date e stessa scadenza finale). Restituisce il nuovo piano.
  function ricalcolaConTasso(d, dalIso, tan) {
    const piano = d.piano || [];
    const k = piano.findIndex(x => x.d >= dalIso);
    if (k < 0) return null;
    const R = k > 0 ? piano[k - 1].s : importoDebito(d);
    const n = piano.length - k, q = tan / 100 * passoMesi(piano) / 12;
    const rata = rataCostante(R, q, n);
    let res = R;
    const nuovi = piano.slice(k).map((x, j) => {
      const i = r2(res * q);
      let c = r2(rata - i);
      if (j === n - 1) c = r2(res);
      res = r2(res - c);
      return { n: x.n, d: x.d, r: r2(c + i), c, i, s: Math.max(0, res) };
    });
    return piano.slice(0, k).concat(nuovi);
  }

  // Rate registrate in Transazioni con la categoria collegata (tutti gli anni)
  // Con una spesa programmata collegata contano le sue transazioni confermate, altrimenti la categoria.
  function registrate(d) {
    if ((!d.categoria && !d.regolaId) || typeof DB === 'undefined') return { n: 0, totale: 0 };
    let n = 0, totale = 0;
    Object.values(DB.anni || {}).forEach(a => (a.transazioni || []).forEach(t => {
      if (t.stato === 'Programmata') return;
      if (d.regolaId) { if (t._regolaId === d.regolaId) { n++; totale += t.importo; } return; }
      if (t.tipo !== 'DEBITI') return;
      const q = (t.splits && t.splits.length ? t.splits : [{ categoria: t.categoria, importo: t.importo }])
        .filter(x => x.categoria === d.categoria).reduce((s, x) => s + x.importo, 0);
      if (q) { n++; totale += q; }
    }));
    return { n, totale: r2(totale) };
  }

  // ── Archivio PDF sul dispositivo (IndexedDB) ───────────────────────
  const IDB_NOME = 'finanze-allegati', IDB_STORE = 'pdf';
  function apriIdb() {
    return new Promise((ok, ko) => {
      if (!('indexedDB' in window)) return ko(new Error('Archivio non disponibile'));
      const rq = indexedDB.open(IDB_NOME, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(IDB_STORE);
      rq.onsuccess = () => ok(rq.result);
      rq.onerror = () => ko(rq.error);
    });
  }
  async function idb(modo, fn) {
    const db = await apriIdb();
    return new Promise((ok, ko) => {
      const tx = db.transaction(IDB_STORE, modo);
      const rq = fn(tx.objectStore(IDB_STORE));
      tx.oncomplete = () => { db.close(); ok(rq && rq.result); };
      tx.onerror = tx.onabort = () => { db.close(); ko(tx.error); };
    });
  }
  const salvaPdf = (id, nome, buffer) => idb('readwrite', st => st.put({ nome, tipo: 'application/pdf', dati: buffer, salvato: Date.now() }, id));
  const leggiPdf = id => idb('readonly', st => st.get(id));
  const eliminaPdf = id => idb('readwrite', st => st.delete(id));

  window.Debiti = { leggiPiano, testoPdf, righeDaPdfItems, calcolaPiano, completa, stato, registrate, importoDebito,
    salvaPdf, leggiPdf, eliminaPdf, oggiIso, aggiungiMesi, simulaEstinzione, ricalcolaConTasso, passoMesi };
})();

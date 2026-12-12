// ── COSTANTI ──────────────────────────────────────────────────────
const MESI = ['Gennaio','Febbraio','Marzo','Aprile','Maggio','Giugno',
              'Luglio','Agosto','Settembre','Ottobre','Novembre','Dicembre'];
const MESI_SHORT = ['Gen','Feb','Mar','Apr','Mag','Giu','Lug','Ago','Set','Ott','Nov','Dic'];

// ── ESCAPE HTML ─────────────────────────────────────────────
// esc(): testo da inserire in HTML o in un attributo tra virgolette.
// escA(): valore da passare a una funzione dentro un onclick="…": produce un letterale JS tra virgolette, già escapato per l'attributo.
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
// colOk(): colore #rrggbb valido, altrimenti il valore di riserva (per <input type=color> e style="…")
const colOk = (c, def) => /^#[0-9a-f]{6}$/i.test(c) ? c : (def || '#004561');
const escA = s => esc(JSON.stringify(String(s ?? '')));

// ── DATABASE DEFAULT───────────────────────────────────────────────
const DEFAULT_DB = {
  global: {
    nome: 'Utente',
    valuta: '€',
    conti: [
      { nome: 'Banca', icona: '🏦', saldoIniziale: {} }
    ],
    categorie: {
      SPESE: {
        Casa: ['Affitto/Mutuo','Elettricità','Gas','Acqua','Telefono/Internet','Pay TV/Musica','Assicurazione casa','Manutenzione','Spese condominiali'],
        Vita: ['Spesa','Cibo','Abbigliamento','Medico','Farmacia','Parrucchiere','Svago','Sport','Regali','Trasporti','Altro'],
        Auto: ['Carburante','Assicurazione auto','Manutenzione auto','Bollo','Parcheggio'],
        Varie: ['Spese Bancarie','Prelievo','Altro']
      },
      REDDITO: { Reddito: ['Stipendio','Pensione','Reddito secondario','Rimborsi','Regali ricevuti','Altro'] },
      DEBITI: { Debiti: ['Rata mutuo','Rata auto','Carta di credito','Prestito','Altro'] },
      INVESTIMENTI: { Investimenti: ['Versamento','Prelievo','Altro investimento'] }
    },
    programmate: [],
    metodi: ['Addebito conto','Bancomat','Carta di Credito','Contanti','Bonifico','Altro'],
    commissioni: { 'Bonifico': 0.12 },
    personalizzazioni: {
      font: "'DM Sans', sans-serif",
      colori: { reddito: '', spese: '', debiti: '', investimenti: '', oro: '' },
      coloriGruppi: {},
      grafico: { tipo: 'barre', filtroTipo: 'totale', filtroValore: '', colore1: '', colore2: '' }
    }
  },
  anni: {}
};

// ── STATO GLOBALE ─────────────────────────────────────────────────
let DB = JSON.parse(JSON.stringify(DEFAULT_DB));
let annoAttivo = 2026;
let selectedMese = 1;
let editingId = null;
let editingProgId = null;
let confirmCb = null;

// ── ACCESSO DATI ───────────────────────────────────────────────────
function annoData() {
  if (!DB.anni[annoAttivo]) DB.anni[annoAttivo] = { transazioni: [], budget: {}, saldiMensili: {} };
  return DB.anni[annoAttivo];
}
function txAnno()          { return annoData().transazioni; }
function budgetAnno()      { return annoData().budget; }
function saldiAnno()       { return annoData().saldiMensili; }
function anniDisponibili() { return Object.keys(DB.anni).map(Number).sort((a,b)=>a-b); }

// ── HELPERS ───────────────────────────────────────────────────────
const fmt = (n, dec=2) => {
  if (n==null||isNaN(n)) return '—';
  return new Intl.NumberFormat('it-IT',{minimumFractionDigits:dec,maximumFractionDigits:dec}).format(n);
};
const fmtEur = n => DB.global.valuta + ' ' + fmt(Math.abs(n));
const uid  = () => 't' + Date.now() + Math.random().toString(36).slice(2,7);
const pidx = () => 'p' + Date.now() + Math.random().toString(36).slice(2,5);

function formatDateIt(iso) {
  if (!iso) return '—';
  const [y,m,d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function allCategorie(tipo) {
  const c = DB.global.categorie[tipo];
  if (!c) return [];
  return Object.values(c).flat();
}
function categorieFlat() {
  let arr = [];
  for (const tipo of ['SPESE','REDDITO','DEBITI','INVESTIMENTI'])
    arr = arr.concat(allCategorie(tipo).map(c=>({tipo,cat:c})));
  return arr;
}

// Restituisce gli split di una transazione (retrocompatibile: se non ci sono split usa categoria+importo)
function txSplits(t) {
  return (t.splits && t.splits.length > 0) ? t.splits : [{categoria: t.categoria, importo: t.importo}];
}
function getGruppoSpesa(cat) {
  for (const [g, arr] of Object.entries(DB.global.categorie.SPESE||{}))
    if (arr.includes(cat)) return g;
  return 'Varie';
}

// ── CONTI ─────────────────────────────────────────────────────────
function getConti() { return DB.global.conti || []; }

// ── METODI DI PAGAMENTO ───────────────────────────────────────────
function getMetodi() { return DB.global.metodi && DB.global.metodi.length ? DB.global.metodi : ['Bancomat','Carta di Credito','Contanti','Bonifico','Altro']; }
function getCommissioneMetodo(metodo) { return (DB.global.commissioni && DB.global.commissioni[metodo]) || 0; }
function populateMetodoSelect(selId, selectedVal) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  const prev = selectedVal !== undefined ? selectedVal : sel.value;
  sel.innerHTML = '<option value="">— Metodo —</option>';
  getMetodi().forEach(m => { const o = document.createElement('option'); o.value = m; o.textContent = m; sel.appendChild(o); });
  if (prev) sel.value = prev;
}
function getSaldoIniziale(nomeConto) {
  const c = getConti().find(c=>c.nome===nomeConto);
  if (!c) return 0;
  if (typeof c.saldoIniziale === 'object') return c.saldoIniziale[annoAttivo] ?? 0;
  return c.saldoIniziale ?? 0;
}
function setSaldoInizialeAnno(nomeConto, anno, val) {
  const c = getConti().find(c=>c.nome===nomeConto);
  if (!c) return;
  if (typeof c.saldoIniziale !== 'object') c.saldoIniziale = {};
  c.saldoIniziale[anno] = val;
}
function populateContoSelect(selId, selectedVal, withEmpty) {
  const sel = document.getElementById(selId);
  if (!sel) return;
  const prev = selectedVal !== undefined ? selectedVal : sel.value;
  sel.innerHTML = withEmpty ? '<option value="">Tutti i conti</option>' : '';
  getConti().forEach(c=>{
    const o = document.createElement('option');
    o.value = c.nome; o.textContent = c.icona + ' ' + c.nome;
    sel.appendChild(o);
  });
  if (prev) sel.value = prev;
}

// ── CAMBIO ANNO ───────────────────────────────────────────────────
const NAV_KEY = 'finanze_nav';
function saveNavState() {
  try { localStorage.setItem(NAV_KEY, JSON.stringify({annoAttivo, selectedMese})); } catch(e) {}
}

function switchAnno(anno) {
  annoAttivo = parseInt(anno);
  if (!DB.anni[annoAttivo]) DB.anni[annoAttivo] = { transazioni: [], budget: {}, saldiMensili: {} };
  const now = new Date();
  selectedMese = (now.getFullYear()===annoAttivo) ? Math.min(now.getMonth()+1,12) : 1;
  (DB.global.programmate||[]).forEach(p => generaTransazioniRegola(p, annoAttivo));
  saveNavState();
  updateAnnoUI();
  autoSave();
  if (typeof renderCurrentPage === 'function') renderCurrentPage();
}

function addNewAnno() {
  const nuovi = anniDisponibili();
  const input = document.getElementById('new-anno-input');
  const annoInput = input ? input.value.trim() : '';
  if (!annoInput) { toast('Inserisci un anno nel campo','error'); return; }
  const y = parseInt(annoInput);
  if (isNaN(y) || y < 2000 || y > 2100) { toast('Anno non valido (2000–2100)','error'); return; }
  if (DB.anni[y]) { toast(`L'anno ${y} esiste già`,'error'); return; }
  DB.anni[y] = { transazioni: [], budget: {}, saldiMensili: {} };

  const prevAnno = nuovi.length ? Math.max(...nuovi) : null;
  if (prevAnno && DB.anni[prevAnno]) {
    const savedAnno = annoAttivo;
    annoAttivo = prevAnno;
    const r2 = v => Math.round(v * 100) / 100;
    getConti().forEach(c => {
      const sb = calcSaldoConto(c.nome, 12);
      if (sb.isMisto) {
        setSaldoInizialeAnno(c.nome, y, r2(sb.liquidita.inserito ?? sb.liquidita.calcolato));
        setSaldoInizialeInvestAnno(c.nome, y, r2(sb.investito.inserito ?? sb.investito.calcolato));
      } else {
        setSaldoInizialeAnno(c.nome, y, r2(sb.inserito ?? sb.calcolato));
      }
    });
    annoAttivo = savedAnno;
  }

  if (input) input.value = '';
  autoSave();
  switchAnno(y);
  toast(`Anno ${y} creato — saldi iniziali copiati dal ${prevAnno||'anno precedente'}`, 'success');
}

function deleteAnno(anno) {
  anno = parseInt(anno);
  const txCount = (DB.anni[anno]?.transazioni||[]).length;
  const msg = txCount
    ? `Eliminare l'anno ${anno} con ${txCount} transazioni? L'operazione è irreversibile.`
    : `Eliminare l'anno ${anno}?`;
  showConfirm(`Elimina anno ${anno}`, msg, 'Elimina anno', ()=>{
    delete DB.anni[anno];
    autoSave();
    const anni = anniDisponibili();
    if (anni.length) switchAnno(anni[anni.length-1]);
    else { annoAttivo = new Date().getFullYear(); updateAnnoUI(); if (typeof renderCurrentPage === 'function') renderCurrentPage(); }
    toast(`Anno ${anno} eliminato`);
  });
}

function updateAnnoUI() {
  const el = document.getElementById('nav-year');
  if (el) el.textContent = annoAttivo;
  renderAnnoSwitcher();
}

function renderAnnoSwitcher() {
  const el = document.getElementById('anno-switcher');
  if (!el) return;
  const anni = anniDisponibili();
  const prossimo = (anni.length ? Math.max(...anni) : annoAttivo) + 1;
  let html = `<div class="anno-box">
    <div class="anno-title">Anno attivo</div>
    <div class="anno-chips">`;
  anni.forEach(a => {
    html += `<button class="anno-chip${a === annoAttivo ? ' active' : ''}" onclick="switchAnno(${a})">${a}</button>`;
  });
  html += `</div>
    <div class="anno-tools">
      <input type="number" id="new-anno-input" class="anno-input" placeholder="${prossimo}" min="2000" max="2100"
        onkeydown="if(event.key==='Enter')addNewAnno()">
      <button class="anno-add" onclick="addNewAnno()" title="Crea anno">${icona('plus',14)}</button>
      <button class="anno-del" onclick="deleteAnno(${annoAttivo})" title="Elimina anno attivo">${icona('trash',14)}</button>
    </div>
  </div>`;
  el.innerHTML = html;
}

// ── NAVIGATION ────────────────────────────────────────────────────
function toggleNav() {
  document.getElementById('nav').classList.toggle('open');
  document.getElementById('nav-overlay').classList.toggle('open');
}

// ── TOAST ─────────────────────────────────────────────────────────
function toast(msg, type='') {
  const c = document.getElementById('toast-container');
  if (!c) return;
  const t = document.createElement('div');
  t.className = 'toast ' + type;
  const ico = document.createElement('span');
  ico.className = 'toast-ic';
  ico.innerHTML = icona(type === 'success' ? 'check' : type === 'error' ? 'alert' : 'info', 16);
  const txt = document.createElement('span');
  txt.textContent = msg;
  t.appendChild(ico); t.appendChild(txt);
  c.appendChild(t); setTimeout(()=>t.remove(), 3200);
}

// ── CONFIRM DIALOG ────────────────────────────────────────────────
function showConfirm(title, msg, okLabel, cb) {
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-msg').textContent = msg;
  document.getElementById('confirm-ok-btn').textContent = okLabel || 'Elimina';
  document.getElementById('confirm-backdrop').classList.add('open');
  confirmCb = cb;
}
function confirmAccept() { document.getElementById('confirm-backdrop').classList.remove('open'); if(confirmCb) confirmCb(); confirmCb=null; }
function confirmReject() { document.getElementById('confirm-backdrop').classList.remove('open'); confirmCb=null; }

// ── BUSINESS LOGIC ────────────────────────────────────────────────
function txConfirmed(t) { return t.stato !== 'Programmata'; }

// Restituisce true se la transazione INVESTIMENTI porta soldi INDIETRO in banca
// (prelievo da investimento o vendita) — keyword-based, indipendente dai nomi esatti
function isInvestReturning(t) {
  if (t.tipo !== 'INVESTIMENTI') return false;
  const cat = (t.categoria || '').toLowerCase();
  return cat.includes('prelievo') || cat.includes('vendita');
}

function monthlyTotals(mese) {
  const tx = txAnno().filter(t=>t.mese===mese && txConfirmed(t));
  const reddito   = tx.filter(t=>t.tipo==='REDDITO').reduce((s,t)=>s+t.importo,0);
  const spese     = tx.filter(t=>t.tipo==='SPESE').reduce((s,t)=>s+t.importo,0);
  const debiti    = tx.filter(t=>t.tipo==='DEBITI').reduce((s,t)=>s+t.importo,0);
  const investOut = tx.filter(t=>t.tipo==='INVESTIMENTI'&&!isInvestReturning(t)).reduce((s,t)=>s+t.importo,0);
  const investIn  = tx.filter(t=>isInvestReturning(t)).reduce((s,t)=>s+t.importo,0);
  return { reddito, spese, debiti, investOut, investIn, investNet: investIn-investOut };
}

function annualTotals() {
  let reddito=0,spese=0,debiti=0,investOut=0;
  for(let m=1;m<=12;m++){const mt=monthlyTotals(m);reddito+=mt.reddito;spese+=mt.spese;debiti+=mt.debiti;investOut+=mt.investOut;}
  return {reddito,spese,debiti,investOut};
}

function ccPrevMese(mese, nomeConto) {
  let tx;
  if (mese < 2) {
    // Gennaio: cerca le CC di Dicembre dell'anno precedente
    const prevAnno = annoAttivo - 1;
    if (!DB.anni[prevAnno]) return {spese:0, debiti:0};
    tx = DB.anni[prevAnno].transazioni.filter(t => t.mese === 12 && t.metodo === 'Carta di Credito' && t.conto === nomeConto && txConfirmed(t));
  } else {
    tx = txAnno().filter(t => t.mese === mese-1 && t.metodo === 'Carta di Credito' && t.conto === nomeConto && txConfirmed(t));
  }
  return { spese: tx.filter(t=>t.tipo==='SPESE').reduce((s,t)=>s+t.importo,0), debiti: tx.filter(t=>t.tipo==='DEBITI').reduce((s,t)=>s+t.importo,0) };
}

// Tipo di conto: 'banca' (liquidità), 'investimenti' (valore investito), 'entrambi' (liquidità + investito)
function tipoConto(nomeConto) {
  const c = getConti().find(ct => ct.nome === nomeConto);
  if (c?.tipo) return c.tipo;
  return nomeConto === getConti()[0]?.nome ? 'banca' : 'investimenti';
}
function getSaldoInizialeInvest(nomeConto) {
  const c = getConti().find(c=>c.nome===nomeConto);
  return c?.saldoInizialeInvest?.[annoAttivo] ?? 0;
}
function setSaldoInizialeInvestAnno(nomeConto, anno, val) {
  const c = getConti().find(c=>c.nome===nomeConto);
  if (!c) return;
  if (!c.saldoInizialeInvest || typeof c.saldoInizialeInvest !== 'object') c.saldoInizialeInvest = {};
  c.saldoInizialeInvest[anno] = val;
}

// Parte "liquidità": entrate, spese e debiti (escluse carte di credito, addebitate il mese dopo),
// soldi spostati verso/da investimenti, giroconti.
function _saldoLiquidita(nomeConto, mese, saldoInizio, allTxMese) {
  const tx = allTxMese.filter(t => t.conto === nomeConto);
  const entrate   = tx.filter(t=>t.tipo==='REDDITO').reduce((s,t)=>s+t.importo,0);
  const spese     = tx.filter(t=>t.tipo==='SPESE'&&t.metodo!=='Carta di Credito').reduce((s,t)=>s+t.importo,0);
  const debiti    = tx.filter(t=>t.tipo==='DEBITI'&&t.metodo!=='Carta di Credito').reduce((s,t)=>s+t.importo,0);
  const investOut = tx.filter(t=>t.tipo==='INVESTIMENTI'&&!isInvestReturning(t)).reduce((s,t)=>s+t.importo,0);
  const investIn  = tx.filter(t=>isInvestReturning(t)).reduce((s,t)=>s+t.importo,0);
  const giroOut   = tx.filter(t=>t.tipo==='GIROCONTO').reduce((s,t)=>s+t.importo,0);
  const giroIn    = allTxMese.filter(t=>t.tipo==='GIROCONTO'&&t.contoDestinazione===nomeConto).reduce((s,t)=>s+t.importo,0);
  const cc = ccPrevMese(mese, nomeConto);
  const calcolato = saldoInizio + entrate - spese - debiti + (investIn-investOut) + (giroIn-giroOut) - cc.spese - cc.debiti;
  const inserito  = saldiAnno()[nomeConto]?.[mese]?.inserito ?? null;
  return { saldoInizio, entrate, spese, debiti, investOut, investIn, giroOut, giroIn, cc, calcolato, inserito };
}

// Parte "investito": versamenti e prelievi verso questo conto; il valore reale inserito dall'utente
// diventa la base del mese successivo (così il rendimento si accumula).
function _saldoInvestito(nomeConto, saldoInizio, allTxMese, conGiroconti, chiaveInserito, mese) {
  const matchConto = t => t.contoInvest === nomeConto ||
    (!t.contoInvest && (t.conto === nomeConto || (t.categoria||'').toLowerCase().includes(nomeConto.toLowerCase())));
  const flussiOut = allTxMese.filter(t => t.tipo==='INVESTIMENTI' && !isInvestReturning(t) && matchConto(t)).reduce((s,t)=>s+t.importo,0);
  const flussiIn  = allTxMese.filter(t => t.tipo==='INVESTIMENTI' && isInvestReturning(t) && matchConto(t)).reduce((s,t)=>s+t.importo,0);
  const giroOut   = conGiroconti ? allTxMese.filter(t=>t.tipo==='GIROCONTO'&&t.conto===nomeConto).reduce((s,t)=>s+t.importo,0) : 0;
  const giroIn    = conGiroconti ? allTxMese.filter(t=>t.tipo==='GIROCONTO'&&t.contoDestinazione===nomeConto).reduce((s,t)=>s+t.importo,0) : 0;
  const calcolato = saldoInizio + flussiOut - flussiIn + (giroIn-giroOut);
  const inserito  = saldiAnno()[nomeConto]?.[mese]?.[chiaveInserito] ?? null;
  return { saldoInizio, flussiIn, flussiOut, giroOut, giroIn, calcolato, inserito };
}

function calcSaldoConto(nomeConto, mese) {
  const tipo = tipoConto(nomeConto);
  const allTxMese = txAnno().filter(t=>t.mese===mese && txConfirmed(t));
  const prev = mese > 1 ? calcSaldoConto(nomeConto, mese - 1) : null;

  if (tipo === 'entrambi') {
    // Conto misto (es. broker con liquidità): due parti indipendenti, il valore del conto è la somma.
    // Un acquisto fatto con la liquidità dello stesso conto sposta soldi tra le parti senza cambiare il totale.
    const iniLiq = prev ? prev.liquidita.calcolato : getSaldoIniziale(nomeConto);
    const iniInv = prev ? (prev.investito.inserito ?? prev.investito.calcolato) : getSaldoInizialeInvest(nomeConto);
    const liquidita = _saldoLiquidita(nomeConto, mese, iniLiq, allTxMese);
    const investito = _saldoInvestito(nomeConto, iniInv, allTxMese, false, 'inseritoInvest', mese);
    const valore = (liquidita.inserito ?? liquidita.calcolato) + (investito.inserito ?? investito.calcolato);
    return { tipo, isMainBank: true, isMisto: true, liquidita, investito,
      saldoInizio: liquidita.saldoInizio + investito.saldoInizio, calcolato: valore, inserito: null };
  }
  if (tipo === 'investimenti') {
    const ini = prev ? (prev.inserito ?? prev.calcolato) : getSaldoIniziale(nomeConto);
    return Object.assign({ tipo, isMainBank: false }, _saldoInvestito(nomeConto, ini, allTxMese, true, 'inserito', mese));
  }
  const ini = prev ? prev.calcolato : getSaldoIniziale(nomeConto);
  return Object.assign({ tipo, isMainBank: true }, _saldoLiquidita(nomeConto, mese, ini, allTxMese));
}

// ── TRANSAZIONI (operazioni cross-page) ───────────────────────────
function deleteTransaction(id) {
  const t = txAnno().find(x=>x.id===id);
  if (!t) return;
  showConfirm('Elimina transazione', `Eliminare "${t.descrizione}" del ${formatDateIt(t.data)}?`, 'Elimina', ()=>{
    ricordaEsclusione(t);
    annoData().transazioni = annoData().transazioni.filter(x=>x.id!==id);
    autoSave();
    if (typeof renderCurrentPage === 'function') renderCurrentPage();
    toast('Transazione eliminata');
  });
}

function addCommissioneMetodo(tx) {
  const importo = getCommissioneMetodo(tx.metodo);
  if (!importo) return;
  annoData().transazioni.push({
    id: uid(), data: tx.data, mese: tx.mese,
    tipo: 'SPESE', categoria: 'Spese Bancarie',
    descrizione: tx.descrizione ? `Commissione: ${tx.descrizione}` : `Commissione ${tx.metodo}`,
    importo: importo, metodo: '', conto: tx.conto, note: '', stato: 'Confermata'
  });
}

function confermaTx(id) {
  const tx = txAnno().find(t=>t.id===id);
  if (!tx) return;
  tx.stato = 'Confermata';
  addCommissioneMetodo(tx);
  autoSave();
  if (typeof renderCurrentPage === 'function') renderCurrentPage();
  toast(`"${tx.descrizione}" confermata e conteggiata`, 'success');
}

// ── SPESE PROGRAMMATE (logica condivisa) ──────────────────────────
// Tutte le scadenze si calcolano dalla data di inizio (la prima scadenza): stesso giorno ogni mese,
// ogni 3/6 mesi o ogni anno. Se il mese è più corto (es. il 31 a settembre) si usa l'ultimo giorno del mese.
const PASSO_MESI = { Mensile: 1, Bimensile: 2, Trimestrale: 3, Semestrale: 6, Annuale: 12 };
const PASSO_GIORNI = { Settimanale: 7, 'Bi-mensile': 14 };
const isoData = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
const dataLocale = iso => { const [y, m, d] = String(iso).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };

function calcolaScadenzeAnno(p, anno) {
  const date = [];
  if (!p.dataInizio) return date;
  const inizio = dataLocale(p.dataInizio);
  // generaDal: le scadenze prima di questa data non si creano (es. rate di un debito già pagate)
  const da     = p.generaDal ? dataLocale(p.generaDal) : inizio;
  const fine   = p.dataFine ? dataLocale(p.dataFine) : new Date(anno, 11, 31);
  const inizioAnno = new Date(anno, 0, 1);
  const fineAnno   = new Date(anno, 11, 31);
  const aggiungi = d => {
    if (d >= inizioAnno && d <= fineAnno && d >= inizio && d >= da && d <= fine)
      date.push(new Date(d));
  };
  const periodicita = p.periodicita;
  if (periodicita === 'Una volta sola') { aggiungi(inizio); return date; }
  const stepMesi = PASSO_MESI[periodicita];
  const stepGiorni = PASSO_GIORNI[periodicita];
  if (stepGiorni) {
    let cur = new Date(inizio);
    while (cur <= fineAnno) { aggiungi(new Date(cur)); cur.setDate(cur.getDate()+stepGiorni); }
  } else if (stepMesi) {
    const giorno = inizio.getDate();
    for (let k = 0; ; k++) {
      const y = inizio.getFullYear(), m = inizio.getMonth() + k * stepMesi;
      const ultimo = new Date(y, m + 1, 0).getDate();
      const d = new Date(y, m, Math.min(giorno, ultimo));
      if (d > fineAnno) break;
      aggiungi(d);
    }
  }
  return date;
}

// Una scadenza è "già presente" se c'è una transazione della regola per quella scadenza: per le regole
// mensili/trimestrali/annuali basta lo stesso mese (così una data spostata a mano non crea un doppione).
function chiaveScadenza(p, iso) { return PASSO_MESI[p.periodicita] ? iso.slice(0, 7) : iso; }

function generaTransazioniRegola(p, anno) {
  const scadenze = calcolaScadenzeAnno(p, anno);
  if (!DB.anni[anno]) DB.anni[anno] = { transazioni: [], budget: {}, saldiMensili: {} };
  const txEsistenti = DB.anni[anno].transazioni;
  const presenti = new Set(txEsistenti.filter(t => t._regolaId === p.id).map(t => chiaveScadenza(p, t._regolaData || t.data)));
  (p.esclusi || []).forEach(iso => presenti.add(chiaveScadenza(p, iso)));
  let aggiunte = 0;
  scadenze.forEach(d => {
    const dataStr = isoData(d);
    if (presenti.has(chiaveScadenza(p, dataStr))) return;
    txEsistenti.push({ id:uid(), _regolaId:p.id, _regolaData:dataStr, data:dataStr, mese:d.getMonth()+1, tipo:p.tipo, categoria:p.categoria, descrizione:p.descrizione, importo:p.importo, metodo:p.metodo||'', conto:p.conto, note:'Generata automaticamente', stato:'Programmata' });
    presenti.add(chiaveScadenza(p, dataStr));
    aggiunte++;
  });
  return aggiunte;
}

// Regole con "conferma automatica": le rate arrivate alla scadenza diventano Confermate da sole.
function confermaAutomatiche() {
  const auto = new Set((DB.global.programmate || []).filter(p => p.autoConferma).map(p => p.id));
  if (!auto.size) return 0;
  const oggi = isoData(new Date());
  let n = 0;
  Object.values(DB.anni).forEach(b => (b.transazioni || []).forEach(t => {
    if (t.stato === 'Programmata' && auto.has(t._regolaId) && t.data <= oggi) { t.stato = 'Confermata'; n++; }
  }));
  return n;
}
// Transazioni programmate già scadute (da confermare): solo quelle dell'anno in corso, fino a oggi.
// Quelle rimaste negli anni passati sono vecchie (spesso mai avvenute) e non vanno né segnalate né confermate.
function rateScadute() {
  const oggi = isoData(new Date()), inizioAnno = oggi.slice(0, 4) + '-01-01';
  const out = [];
  ((DB.anni[+oggi.slice(0, 4)] || {}).transazioni || []).forEach(t => { if (t.stato === 'Programmata' && t.data >= inizioAnno && t.data <= oggi) out.push(t); });
  return out.sort((a, b) => a.data.localeCompare(b.data));
}

// Debito residuo complessivo a una data (dai piani della sezione Debiti)
function residuoDebitiAl(iso) {
  return (DB.global.debiti || []).reduce((tot, d) => {
    const piano = d.piano || [];
    if (!piano.length) return tot;
    const pagate = piano.filter(x => x.d <= iso);
    if (pagate.length) return tot + (pagate[pagate.length - 1].s || 0);
    // prima della prima rata: il debito esiste dal mese precedente (erogazione)
    const ini = dataLocale(piano[0].d); ini.setMonth(ini.getMonth() - 1);
    return iso >= isoData(ini) ? tot + (d.importo || (piano[0].s + piano[0].c) || 0) : tot;
  }, 0);
}

// Una transazione generata da una regola ed eliminata a mano non deve ricomparire.
function ricordaEsclusione(t) {
  if (!t || !t._regolaId) return;
  const p = (DB.global.programmate || []).find(x => x.id === t._regolaId);
  if (!p) return;
  p.esclusi = p.esclusi || [];
  const iso = t._regolaData || t.data;
  if (!p.esclusi.includes(iso)) p.esclusi.push(iso);
}

// Dopo aver modificato una regola: le transazioni ancora "Programmate" e mai toccate a mano si rifanno
// con i nuovi dati (importo, date, conto…); quelle confermate o modificate restano come sono.
function rigeneraRegola(p) {
  Object.keys(DB.anni).forEach(a => {
    const b = DB.anni[a];
    b.transazioni = b.transazioni.filter(t => !(t._regolaId === p.id && t.stato === 'Programmata' && !t._modificata));
  });
  return generaTransazioniRegola(p, annoAttivo);
}

// Ripara i doppioni lasciati dalla vecchia versione: modificando una transazione generata si perdeva il
// collegamento alla regola e alla riapertura la regola la ricreava. Se per la stessa scadenza c'è una
// transazione con la stessa descrizione, tipo e categoria ma senza collegamento, si tiene quella e si
// toglie la copia "Programmata" generata dopo.
function riparaDoppioniRegole() {
  const regole = DB.global.programmate || [];
  if (!regole.length) return 0;
  let tolte = 0;
  Object.values(DB.anni).forEach(b => {
    const txs = b.transazioni || [];
    const via = new Set();
    regole.forEach(p => {
      txs.filter(t => t._regolaId === p.id && t.stato === 'Programmata' && !t._modificata).forEach(g => {
        const k = chiaveScadenza(p, g._regolaData || g.data);
        const orig = txs.find(t => !t._regolaId && !via.has(t.id) && t.tipo === g.tipo && t.categoria === g.categoria &&
          t.descrizione === g.descrizione && chiaveScadenza(p, t.data) === k);
        if (!orig) return;
        orig._regolaId = p.id; orig._regolaData = g._regolaData || g.data; orig._modificata = true;
        via.add(g.id); tolte++;
      });
    });
    if (via.size) b.transazioni = txs.filter(t => !via.has(t.id));
  });
  return tolte;
}

// ── STORAGE (localStorage) ────────────────────────────────────────
const STORAGE_KEY = 'finanze_db';

function autoSave() {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(DB)); } catch(e) {}
  // Versione web: segnala la modifica alla sincronizzazione cifrata (sync.js). In Electron non esiste.
  if (window.FinanzeSync) window.FinanzeSync.segnaModificato();
}

function loadFromStorage() {
  try {
    const s = localStorage.getItem(STORAGE_KEY);
    if (s) DB = JSON.parse(s);
  } catch(e) {}
  migrateDB();
}

// Le regole non hanno più il "giorno del mese": la data di inizio diventa la prima scadenza vera
// (stesse date di prima), così le transazioni già generate restano allineate.
function migraGiornoMese() {
  (DB.global && DB.global.programmate || []).forEach(p => {
    if (!p.giornoMese) { delete p.giornoMese; return; }
    if (PASSO_MESI[p.periodicita] && p.dataInizio) {
      const ini = dataLocale(p.dataInizio);
      let y = ini.getFullYear(), m = ini.getMonth();
      let d = new Date(y, m, p.giornoMese);
      if (d.getMonth() !== m) d = new Date(y, m + 1, 0);
      if (d < ini) { m += PASSO_MESI[p.periodicita]; d = new Date(y, m, Math.min(p.giornoMese, new Date(y, m + 1, 0).getDate())); }
      p.dataInizio = isoData(d);
    }
    delete p.giornoMese;
  });
}

function migrateDB() {
  if (DB.settings && !DB.global) {
    const old = DB;
    DB = {
      global: {
        nome: old.settings.nome||'Andrea',
        valuta: old.settings.valuta||'€',
        categorie: old.categorie||DEFAULT_DB.global.categorie,
        conti: (old.settings.conti||[]).map(c=>({
          nome:c.nome, icona:c.icona,
          saldoIniziale:{[old.settings.anno||2026]: typeof c.saldoIniziale==='number'?c.saldoIniziale:0}
        })),
        programmate: old.programmate||[]
      },
      anni: {
        [old.settings.anno||2026]: {
          transazioni: old.transazioni||[],
          budget: old.budget||{},
          saldiMensili: old.saldiMensili||{}
        }
      }
    };
    if (old.settings.saldiIniziali && DB.global.conti.length===0) {
      const si=old.settings.saldiIniziali, y=old.settings.anno||2026;
      DB.global.conti=[
        {nome:'Banca',icona:'🏦',saldoIniziale:{[y]:si.Banca||0}},
        {nome:'Crypto',icona:'₿',saldoIniziale:{[y]:si.Crypto||0}},
        {nome:'PAC',icona:'📈',saldoIniziale:{[y]:si.PAC||0}},
        {nome:'Trade Republic',icona:'🟢',saldoIniziale:{[y]:si['Trade Republic']||0}}
      ];
    }
  }
  if (!DB.global) DB = JSON.parse(JSON.stringify(DEFAULT_DB));
  if (!DB.anni) DB.anni = {};
  if (!DB.global.personalizzazioni) DB.global.personalizzazioni = JSON.parse(JSON.stringify(DEFAULT_DB.global.personalizzazioni));
  if (!(window.TEMI_DISPONIBILI || []).includes(DB.global.personalizzazioni.tema))
    DB.global.personalizzazioni.tema = window.TEMA_DEFAULT;
  if (!DB.global.personalizzazioni.grafico) DB.global.personalizzazioni.grafico = { tipo:'barre', filtroTipo:'totale', filtroValore:'', colore1:'', colore2:'' };
  if (!DB.global.metodi || !DB.global.metodi.length) DB.global.metodi = [...DEFAULT_DB.global.metodi];
  const usi = {};
  const contaUso = o => { if (o && o.metodo) usi[o.metodo] = (usi[o.metodo] || 0) + 1; };
  Object.values(DB.anni).forEach(a => (a.transazioni || []).forEach(contaUso));
  (DB.global.programmate || []).forEach(contaUso);
  const metodiNoti = new Set(DB.global.metodi.map(m => m.toLowerCase()));
  const metodoCanonico = new Map();
  [...DB.global.metodi, ...Object.keys(usi)].forEach(m => {
    const k = m.toLowerCase();
    if (!metodiNoti.has(k)) return;
    const cur = metodoCanonico.get(k);
    if (cur === undefined || (usi[m] || 0) > (usi[cur] || 0)) metodoCanonico.set(k, m);
  });
  const metodiGiaVisti = new Set();
  DB.global.metodi = DB.global.metodi
    .filter(m => { const k = m.toLowerCase(); if (metodiGiaVisti.has(k)) return false; metodiGiaVisti.add(k); return true; })
    .map(m => metodoCanonico.get(m.toLowerCase()));
  const unisciMetodo = o => { const c = o && o.metodo && metodoCanonico.get(o.metodo.toLowerCase()); if (c) o.metodo = c; };
  Object.values(DB.anni).forEach(a => (a.transazioni || []).forEach(unisciMetodo));
  (DB.global.programmate || []).forEach(unisciMetodo);
  if (!metodoCanonico.has('addebito conto')) DB.global.metodi.unshift('Addebito conto');
  if (!DB.global.commissioni) DB.global.commissioni = DB.global.metodi.includes('Bonifico') ? { 'Bonifico': 0.12 } : {};
  Object.keys(DB.global.commissioni).forEach(k => {
    const c = metodoCanonico.get(k.toLowerCase());
    if (c && c !== k) {
      if (DB.global.commissioni[c] === undefined) DB.global.commissioni[c] = DB.global.commissioni[k];
      delete DB.global.commissioni[k];
    }
  });
}

// ── PERSONALIZZAZIONI ─────────────────────────────────────────────
const PALETTE_TEMI = {
  classico: ['#004561','#C0392B','#7358C3','#16A34A','#D97706','#0891B2','#DB2777'],
  glass:    ['#38bdf8','#a78bfa','#34d399','#fbbf24','#fb7185','#f472b6','#22d3ee'],
  bento:    ['#d4ff3a','#7dd3fc','#ff7a6b','#c4b5fd','#ffc94d','#f9a8d4','#5eead4']
};
const paletteTema = () => PALETTE_TEMI[document.documentElement.dataset.theme] || PALETTE_TEMI.glass;

// Tema scelto dall'utente (salvato in DB.global.personalizzazioni.tema); se manca vale il default di tema.js.
function temaCorrente() {
  const t = DB.global.personalizzazioni?.tema;
  return (window.TEMI_DISPONIBILI || []).includes(t) ? t : (window.TEMA_DEFAULT || 'glass');
}

// Nei temi scuri schiarisce (solo in visualizzazione) i colori scelti in epoca "tema chiaro" che risulterebbero illeggibili.
function coloreLeggibile(hex) {
  // Solo colori esadecimali o variabili CSS: qualunque altro valore (finisce in style="…") viene scartato
  if (typeof hex !== 'string' || !/^(#[0-9a-f]{3,8}|var\(--[\w-]+\))$/i.test(hex)) return '';
  if (!/^#[0-9a-f]{6}$/i.test(hex) || document.documentElement.dataset.theme === 'classico') return hex;
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
  const lum = a => { const l = a.map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * l[0] + 0.7152 * l[1] + 0.0722 * l[2]; };
  if (lum(c) >= 0.25) return hex;
  for (let t = 0.1; t <= 1; t += 0.1) {
    const m = c.map(v => Math.round(v + (255 - v) * t));
    if (lum(m) >= 0.3 || t >= 0.99) return '#' + m.map(v => v.toString(16).padStart(2, '0')).join('');
  }
  return hex;
}

function getGruppoColore(gruppo) {
  const custom = DB.global.personalizzazioni?.coloriGruppi?.[gruppo];
  if (custom) return coloreLeggibile(custom);
  const gruppi = Object.keys(DB.global.categorie?.SPESE || {});
  const idx = gruppi.indexOf(gruppo), pal = paletteTema();
  return pal[(idx >= 0 ? idx : 0) % pal.length];
}

// Font e colori base sono la personalizzazione del tema Classico: con Glass e Bento decide il tema.
// I valori salvati non vengono toccati, quindi tornando al Classico ricompaiono.
function applyPersonalizzazioni() {
  const root = document.documentElement;
  const map = {reddito:'--reddito', spese:'--spese', debiti:'--debiti', investimenti:'--investimenti', oro:'--oro'};
  if (root.dataset.theme !== 'classico') {
    Object.values(map).forEach(v => root.style.removeProperty(v));
    document.body.style.fontFamily = '';
    root.style.removeProperty('--font');
    return;
  }
  const p = DB.global.personalizzazioni;
  if (!p) return;
  if (p.colori) Object.entries(map).forEach(([k,v]) => { if (p.colori[k]) root.style.setProperty(v, p.colori[k]); });
  if (p.font) { document.body.style.fontFamily = p.font; root.style.setProperty('--font', p.font); }
}

// ── SCADENZE (promemoria) e prossime date delle regole ───────────
// Prossima scadenza di una regola programmata a partire da una data (cerca quest'anno e i 2 successivi)
function prossimaScadenzaRegola(p, daIso) {
  const y = +daIso.slice(0, 4);
  for (let a = y; a <= y + 2; a++) {
    const d = calcolaScadenzeAnno(p, a).map(isoData).find(x => x >= daIso);
    if (d) return d;
  }
  return null;
}
function giorniTra(daIso, aIso) { return Math.round((dataLocale(aIso) - dataLocale(daIso)) / 86400000); }
// Scadenze da ricordare: già scadute o entro i giorni di preavviso di ognuna
function scadenzeInArrivo() {
  const oggi = isoData(new Date());
  return (DB.global.scadenze || []).filter(x => !x.fatto && x.data)
    .map(x => Object.assign({}, x, { giorni: giorniTra(oggi, x.data) }))
    .filter(x => x.giorni <= (x.preavviso ?? 15))
    .sort((a, b) => a.data.localeCompare(b.data));
}

// ── SEZIONI FACOLTATIVE (Budget, Debiti) ─────────────────────────
// Compaiono nel menu solo se l'utente le attiva in Personalizzazioni. Finché non ha scelto,
// sono attive solo se le sta già usando (budget compilato, debiti inseriti).
const SEZIONI_FACOLTATIVE = {
  budget: { nome: 'Budget', desc: 'Quanto vuoi spendere ogni mese per categoria' },
  patrimonio: { nome: 'Patrimonio', desc: 'Tutto quello che possiedi (case, veicoli, oro…) meno i debiti, con il valore nel tempo' },
  debiti: { nome: 'Debiti', desc: 'Mutui e prestiti con il piano di ammortamento e a che punto sei' },
  abbonamenti: { nome: 'Abbonamenti', desc: 'Le spese ricorrenti: quanto costano all’anno, i prossimi rinnovi e gli aumenti' },
  scadenze: { nome: 'Scadenze', desc: 'Bollo, assicurazioni, revisione, tasse, documenti: promemoria in dashboard' }
};
function sezioneAttiva(id) {
  const scelte = DB.global.personalizzazioni && DB.global.personalizzazioni.sezioni;
  if (scelte && typeof scelte[id] === 'boolean') return scelte[id];
  if (id === 'budget') return Object.values(DB.anni || {}).some(a => Object.values(a.budget || {}).some(m => Object.values(m || {}).some(v => parseFloat(v) > 0)));
  if (id === 'debiti') return (DB.global.debiti || []).length > 0;
  if (id === 'scadenze') return (DB.global.scadenze || []).length > 0;
  if (id === 'patrimonio') return (DB.global.beni || []).length > 0;
  return false;
}
function impostaSezione(id, attiva) {
  const p = DB.global.personalizzazioni = DB.global.personalizzazioni || {};
  p.sezioni = Object.assign({}, p.sezioni, { [id]: !!attiva });
  autoSave();
  applicaSezioni();
}
function applicaSezioni() {
  Object.keys(SEZIONI_FACOLTATIVE).forEach(id => {
    const a = document.querySelector(`#nav [data-page="${id}"]`);
    if (a) a.style.display = sezioneAttiva(id) ? '' : 'none';
  });
  // pagina di una sezione nascosta (aperta da un link o dalla cronologia): avviso con il pulsante per attivarla
  const pid = typeof PAGE_ID !== 'undefined' ? PAGE_ID : null;
  const avviso = document.getElementById('avviso-sezione');
  if (pid && SEZIONI_FACOLTATIVE[pid] && !sezioneAttiva(pid)) {
    if (avviso) return;
    const main = document.getElementById('main');
    if (!main) return;
    const div = document.createElement('div');
    div.id = 'avviso-sezione'; div.className = 'card card-pad';
    div.style.cssText = 'margin-bottom:20px;display:flex;align-items:center;gap:12px;flex-wrap:wrap';
    div.innerHTML = `<span style="flex:1;min-width:220px;color:var(--text2)">La sezione ${esc(SEZIONI_FACOLTATIVE[pid].nome)} è nascosta dal menu. Puoi attivarla qui o in Personalizzazioni.</span>` +
      `<button class="btn btn-primary btn-small" type="button">Mostra nel menu</button>`;
    div.querySelector('button').addEventListener('click', () => { impostaSezione(pid, true); toast(SEZIONI_FACOLTATIVE[pid].nome + ' aggiunta al menu', 'success'); });
    main.insertBefore(div, main.firstChild);
  } else if (avviso) avviso.remove();
}

// ── INIT ──────────────────────────────────────────────────────────
function initDB() {
  loadFromStorage();
  migraGiornoMese();
  if (riparaDoppioniRegole()) autoSave();
  const anni = anniDisponibili();
  // Ripristina l'anno e il mese selezionati dall'ultima navigazione
  try {
    const nav = JSON.parse(localStorage.getItem(NAV_KEY) || 'null');
    if (nav && anni.includes(parseInt(nav.annoAttivo))) {
      annoAttivo = parseInt(nav.annoAttivo);
      selectedMese = parseInt(nav.selectedMese) || 1;
    } else {
      throw new Error('nav non valido');
    }
  } catch(_) {
    annoAttivo = anni.length ? anni[anni.length-1] : new Date().getFullYear();
    const now = new Date();
    selectedMese = (now.getFullYear()===annoAttivo) ? Math.min(now.getMonth()+1,12) : 1;
  }
  (DB.global.programmate||[]).forEach(p => generaTransazioniRegola(p, annoAttivo));
  if (confermaAutomatiche()) autoSave();
  applyPersonalizzazioni();
  applicaSezioni();
}

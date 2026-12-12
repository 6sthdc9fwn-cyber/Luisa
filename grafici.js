/* grafici.js — grafici SVG responsivi con cursore e riquadro dei valori.

   Grafici.serie(el, opzioni) disegna un grafico a linee o a barre raggruppate:
     etichette:  ['Gen', 'Feb', …]             etichette brevi sull'asse X
     titoli:     ['Gennaio 2026', …]           (facoltativo) intestazione del riquadro
     serie:      [{ nome, valori: [n|null…], colore, tipo: 'linea'|'barra', tratteggio, area }]
     formato:    v => '€ 1.234,00'             valore nel riquadro
     formatoAsse:v => '1,2k'                   valori sull'asse Y
     altezza:    220
   Su linee: una linea verticale segue il puntatore e si aggancia al punto più vicino; il riquadro
   elenca tutte le serie. Su barre: stesso comportamento per colonna. Tastiera: frecce sinistra/destra. */
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';

  function stile() {
    if (document.getElementById('grafici-css')) return;
    const s = document.createElement('style');
    s.id = 'grafici-css';
    s.textContent = `
.gx{position:relative;width:100%;user-select:none;-webkit-user-select:none;touch-action:pan-y}
.gx svg{display:block;width:100%;overflow:visible}
.gx svg:focus{outline:none}.gx svg:focus-visible{outline:2px solid var(--accent,#6c8cff);outline-offset:4px;border-radius:6px}
.gx-leg{display:flex;flex-wrap:wrap;gap:6px 14px;margin:0 0 10px;font-size:12px;color:var(--text2)}
.gx-leg span{display:inline-flex;align-items:center;gap:6px}
.gx-key{display:inline-block;width:14px;height:0;border-top:2px solid}
.gx-key.dash{border-top-style:dashed}
.gx-key.gx-sq{width:10px;height:10px;border:0;border-radius:3px}
.gx-tip{position:absolute;top:0;pointer-events:none;z-index:5;min-width:150px;padding:10px 12px;border-radius:10px;
  background:linear-gradient(var(--card,#1d2128),var(--card,#1d2128)),var(--bg,#14171c);border:1px solid var(--border,#333);box-shadow:0 8px 24px rgba(0,0,0,.3);
  font-size:12px;color:var(--text2,#999);opacity:0;transform:translateY(4px);transition:opacity .12s,transform .12s}
.gx-tip.on{opacity:1;transform:none}
.gx-tip h5{margin:0 0 6px;font-size:12px;font-weight:600;color:var(--text,#eee)}
.gx-tip .gx-r{display:flex;align-items:center;gap:8px;line-height:1.7}
.gx-tip .gx-r b{color:var(--text,#eee);font-weight:600;font-variant-numeric:tabular-nums;margin-left:auto;padding-left:12px}
.gx-tip .gx-r .gx-k{flex:none;width:12px;border-top:2px solid}
.gx-tip .gx-r .gx-k.dash{border-top-style:dashed}
.gx-tip .gx-r .gx-k.gx-sq{width:9px;height:9px;border:0;border-radius:2px}
.gx-tip .gx-r.gx-tot{margin-top:4px;padding-top:4px;border-top:1px solid var(--border,#333)}`;
    document.head.appendChild(s);
  }

  const el = (tag, attrs, parent) => {
    const n = document.createElementNS(NS, tag);
    for (const k in attrs) if (attrs[k] !== undefined && attrs[k] !== null) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  const div = (cls, parent, text) => {
    const n = document.createElement('div');
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    if (parent) parent.appendChild(n);
    return n;
  };

  // tick "tondi" che coprono [min, max] e includono sempre lo zero
  function tickBelli(min, max, quanti) {
    const range = max - min;
    if (!(range > 0)) return [0, 1];
    const grezzo = range / quanti, mag = Math.pow(10, Math.floor(Math.log10(grezzo)));
    const passo = [1, 2, 2.5, 5, 10].map(m => m * mag).find(p => p >= grezzo);
    const da = Math.floor(min / passo + 1e-9) * passo, a = Math.ceil(max / passo - 1e-9) * passo;
    const out = [];
    for (let v = da; v <= a + passo * 0.001; v += passo) out.push(Math.abs(v) < passo * 1e-6 ? 0 : v);
    return out;
  }

  function legenda(contenitore, serie) {
    if (serie.length < 2) return;
    const l = div('gx-leg', contenitore);
    serie.forEach(s => {
      const sp = document.createElement('span');
      const k = document.createElement('i');
      k.className = 'gx-key' + (s.tipo === 'barra' ? ' gx-sq' : '') + (s.tratteggio ? ' dash' : '');
      if (s.tipo === 'barra') k.style.background = s.colore; else k.style.borderTopColor = s.colore;
      if (s.opacita) k.style.opacity = s.opacita;
      sp.appendChild(k); sp.appendChild(document.createTextNode(s.nome));
      l.appendChild(sp);
    });
  }

  function disegna(box) {
    const o = box._gx;
    const W = Math.max(260, Math.round(box.clientWidth || 600));
    const H = o.altezza || 220;
    const n = o.etichette.length;
    const fmt = o.formato || (v => String(v));
    const fmtAsse = o.formatoAsse || fmt;
    const serie = o.serie;
    const barre = serie.filter(s => s.tipo === 'barra');
    const tuttiValori = serie.flatMap(s => s.valori.filter(v => v != null));
    const max = Math.max(1, ...tuttiValori), min = Math.min(0, ...tuttiValori);
    const ticks = tickBelli(min, max, H < 200 ? 3 : 4);
    const top = ticks[ticks.length - 1], bottom = ticks[0];

    box.textContent = '';
    if (o.legenda !== false) legenda(box, serie);
    const area = div('gx-plot', box);
    area.style.position = 'relative';

    const etichAsse = ticks.map(fmtAsse);
    const sx = Math.max(28, Math.max(...etichAsse.map(t => t.length)) * 6.6 + 10);
    const P = { l: sx, r: 12, t: 8, b: 26 };
    const pw = W - P.l - P.r, ph = H - P.t - P.b;
    const band = pw / n;
    const conBarre = barre.length > 0;
    const X = i => P.l + (conBarre ? band * (i + 0.5) : (n > 1 ? (i / (n - 1)) * pw : pw / 2));
    const Y = v => P.t + ph - ((v - bottom) / (top - bottom)) * ph;

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', tabindex: 0,
      'aria-label': o.descrizione || 'Grafico. Usa le frecce per scorrere i valori.' }, area);
    svg.style.height = H + 'px';

    // griglia e asse Y
    const g = el('g', {}, svg);
    ticks.forEach((t, i) => {
      el('line', { x1: P.l, x2: W - P.r, y1: Y(t), y2: Y(t), stroke: t === 0 ? 'var(--text2,#999)' : 'var(--border,#333)', 'stroke-width': 1, 'shape-rendering': 'crispEdges', opacity: t === 0 ? 0.5 : 0.6 }, g);
      const tx = el('text', { x: P.l - 8, y: Y(t) + 4, 'text-anchor': 'end', 'font-size': 11, fill: 'var(--text2,#999)' }, g);
      tx.textContent = etichAsse[i];
    });
    // asse X: salta etichette se lo spazio è poco
    const ogni = Math.ceil(n / Math.max(1, Math.floor(pw / 38)));
    o.etichette.forEach((lab, i) => {
      if (i % ogni && i !== n - 1) return;
      const tx = el('text', { x: X(i), y: H - 6, 'text-anchor': 'middle', 'font-size': 11, fill: 'var(--text2,#999)' }, g);
      tx.textContent = lab;
    });

    // barre raggruppate
    if (conBarre) {
      const gap = 2, bw = Math.min(24, (band * 0.7 - gap * (barre.length - 1)) / barre.length);
      const gruppo = bw * barre.length + gap * (barre.length - 1);
      barre.forEach((s, j) => {
        s.valori.forEach((v, i) => {
          if (v == null || v === 0) return;
          const x = X(i) - gruppo / 2 + j * (bw + gap), y0 = Y(0), y1 = Y(v);
          const h = Math.max(1.5, Math.abs(y1 - y0)), r = Math.min(4, bw / 2, h), su = v > 0;
          // estremo arrotondato dal lato del valore, squadrato sulla linea dello zero
          const d = su
            ? `M${x},${y0}V${y0 - h + r}Q${x},${y0 - h} ${x + r},${y0 - h}H${x + bw - r}Q${x + bw},${y0 - h} ${x + bw},${y0 - h + r}V${y0}Z`
            : `M${x},${y0}V${y0 + h - r}Q${x},${y0 + h} ${x + r},${y0 + h}H${x + bw - r}Q${x + bw},${y0 + h} ${x + bw},${y0 + h - r}V${y0}Z`;
          el('path', { d, fill: s.colore, 'fill-opacity': s.opacita || 1, 'data-i': i, class: 'gx-bar' }, svg);
        });
      });
    }

    // linee (con area facoltativa); i null interrompono la linea
    serie.filter(s => s.tipo !== 'barra').forEach(s => {
      let d = '', dArea = '', primo = null, ultimo = null;
      s.valori.forEach((v, i) => {
        if (v == null) { if (primo != null && s.area) dArea += `L${X(ultimo)},${Y(0)}Z`; primo = null; return; }
        const c = `${X(i).toFixed(1)},${Y(v).toFixed(1)}`;
        if (primo == null) { d += `M${c}`; if (s.area) dArea += `M${X(i)},${Y(0)}L${c}`; primo = i; }
        else { d += `L${c}`; if (s.area) dArea += `L${c}`; }
        ultimo = i;
      });
      if (s.area && primo != null) dArea += `L${X(ultimo)},${Y(0)}Z`;
      if (s.area && dArea) el('path', { d: dArea, fill: s.colore, opacity: 0.08 }, svg);
      el('path', { d, fill: 'none', stroke: s.colore, 'stroke-width': s.tratteggio ? 1.5 : 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round',
        'stroke-dasharray': s.tratteggio ? '5 4' : null, opacity: s.tratteggio ? 0.8 : 1 }, svg);
    });

    // livello interattivo
    const cursore = el('line', { y1: P.t, y2: P.t + ph, stroke: 'var(--text2,#999)', 'stroke-width': 1, opacity: 0, 'shape-rendering': 'crispEdges' }, svg);
    const fascia = el('rect', { y: P.t, height: ph, width: band, fill: 'var(--text2,#999)', opacity: 0, rx: 6 }, svg);
    const punti = serie.filter(s => s.tipo !== 'barra').map(s =>
      el('circle', { r: 4.5, fill: s.colore, stroke: 'var(--bg,#14171c)', 'stroke-width': 2, opacity: 0 }, svg));
    const tip = div('gx-tip', area);
    let attivo = -1;

    function mostra(i) {
      if (i < 0 || i >= n) return nascondi();
      attivo = i;
      const x = X(i);
      if (conBarre) { fascia.setAttribute('x', x - band / 2); fascia.setAttribute('opacity', 0.08); }
      else { cursore.setAttribute('x1', x); cursore.setAttribute('x2', x); cursore.setAttribute('opacity', 0.6); }
      serie.filter(s => s.tipo !== 'barra').forEach((s, k) => {
        const v = s.valori[i];
        if (v == null) { punti[k].setAttribute('opacity', 0); return; }
        punti[k].setAttribute('cx', x); punti[k].setAttribute('cy', Y(v)); punti[k].setAttribute('opacity', 1);
      });
      tip.textContent = '';
      const h = document.createElement('h5'); h.textContent = (o.titoli && o.titoli[i]) || o.etichette[i]; tip.appendChild(h);
      serie.forEach(s => {
        const v = s.valori[i];
        const r = div('gx-r', tip);
        const k = document.createElement('i');
        k.className = 'gx-k' + (s.tipo === 'barra' ? ' gx-sq' : '') + (s.tratteggio ? ' dash' : '');
        if (s.tipo === 'barra') k.style.background = s.colore; else k.style.borderTopColor = s.colore;
        if (s.opacita) k.style.opacity = s.opacita;
        r.appendChild(k);
        r.appendChild(document.createTextNode(s.nome));
        const b = document.createElement('b'); b.textContent = v == null ? '—' : fmt(v); r.appendChild(b);
      });
      if (o.extraTooltip) { const ex = o.extraTooltip(i); if (ex) { const r = div('gx-r gx-tot', tip); r.appendChild(document.createTextNode(ex[0])); const b = document.createElement('b'); b.textContent = ex[1]; r.appendChild(b); } }
      tip.classList.add('on');
      const tw = tip.offsetWidth, scala = svg.getBoundingClientRect().width / W || 1;
      const px = x * scala;
      let left = px + 14;
      if (left + tw > area.clientWidth) left = px - 14 - tw;
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = (P.t * scala) + 'px';
    }
    function nascondi() {
      attivo = -1;
      cursore.setAttribute('opacity', 0); fascia.setAttribute('opacity', 0);
      punti.forEach(p => p.setAttribute('opacity', 0));
      tip.classList.remove('on');
    }
    function indiceDa(ev) {
      const r = svg.getBoundingClientRect();
      const x = (ev.clientX - r.left) * (W / r.width);
      if (x < P.l - 10 || x > W - P.r + 10) return -1;
      if (conBarre) return Math.min(n - 1, Math.max(0, Math.floor((x - P.l) / band)));
      return Math.min(n - 1, Math.max(0, Math.round(((x - P.l) / pw) * (n - 1))));
    }
    svg.addEventListener('pointermove', ev => { const i = indiceDa(ev); if (i !== attivo) mostra(i); });
    svg.addEventListener('pointerdown', ev => mostra(indiceDa(ev)));
    svg.addEventListener('pointerleave', ev => { if (ev.pointerType === 'mouse') nascondi(); });
    svg.addEventListener('blur', nascondi);
    svg.addEventListener('keydown', ev => {
      if (ev.key === 'ArrowRight' || ev.key === 'ArrowLeft') {
        ev.preventDefault();
        const ultimoValido = Math.max(0, ...serie.map(s => s.valori.reduce((u, v, i) => v != null ? i : u, 0)));
        const base = attivo < 0 ? ultimoValido : attivo + (ev.key === 'ArrowRight' ? 1 : -1);
        mostra(Math.min(n - 1, Math.max(0, base)));
      } else if (ev.key === 'Escape') nascondi();
    });
    if (!box._gxTouch) {
      box._gxTouch = true;
      document.addEventListener('pointerdown', ev => { if (!box.contains(ev.target) && box._gxNascondi) box._gxNascondi(); });
    }
    box._gxNascondi = nascondi;
  }

  function serie(box, opzioni) {
    if (!box) return;
    stile();
    box.classList.add('gx');
    box._gx = opzioni;
    disegna(box);
    if (!box._gxRo && 'ResizeObserver' in window) {
      let w = box.clientWidth;
      box._gxRo = new ResizeObserver(() => {
        if (Math.abs(box.clientWidth - w) < 4) return;
        w = box.clientWidth;
        disegna(box);
      });
      box._gxRo.observe(box);
    }
  }

  // 1234 → "1,2k"; 6000 → "6k"; 950 → "950"
  function asseK(v) {
    const a = Math.abs(v);
    const segno = v < 0 ? '−' : '';
    if (a >= 1000) return segno + (a / 1000).toLocaleString('it-IT', { maximumFractionDigits: a >= 10000 ? 0 : 1 }) + 'k';
    return segno + a.toLocaleString('it-IT', { maximumFractionDigits: 0 });
  }

  window.Grafici = { serie, asseK };
})();

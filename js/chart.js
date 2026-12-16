'use strict';
/* ===== Svíčkový graf na canvasu: posun, zoom, crosshair, kreslení, čáry příkazů ===== */

const COL = {
  bg: '#0b0e14', grid: '#151a23', text: '#7d8799', axisLine: '#212835',
  up: '#26a69a', down: '#ef5350', cross: '#6b7280', tag: '#2a3140',
};
// uživatelské barvy grafu (Vzhled ⚙) – ukládají se v tomto prohlížeči
const COL_DEF = { ...COL, wickUp: '', wickDown: '' };
try { Object.assign(COL, JSON.parse(localStorage.getItem('fxr.colors') || '{}')); } catch { }
const FIB = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
const FIB_COL = ['#9e9e9e', '#ef5350', '#ff9800', '#4caf50', '#26a69a', '#2196f3', '#9e9e9e'];
const DRAW_COL = { hline: '#f0b90b', hray: '#ff9800', trend: '#2962ff', ray: '#2962ff', rect: '#7e57c2', fib: '#9e9e9e' };
const DASH = { solid: [], dashed: [8, 5], dotted: [2, 4] };
/** Barva s průhledností (#rrggbb → rgba). */
function hexA(hex, a) { const n = parseInt(String(hex).slice(1, 7), 16); return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`; }
/** Čitelná barva textu na daném pozadí. */
function inkOn(hex) { const n = parseInt(String(hex).slice(1, 7), 16), r = n >> 16 & 255, g = n >> 8 & 255, b = n & 255; return (r * 299 + g * 587 + b * 114) / 1000 > 150 ? '#000' : '#fff'; }
/** Čistě vodorovná kresba (horizontála, nebo trend/paprsek se stejnou cenou obou bodů). */
function isHoriz(d) { return d.type === 'hline' || d.type === 'hray' || ((d.type === 'trend' || d.type === 'ray') && d.p[1] && d.p[0].price === d.p[1].price); }

function niceStep(raw) {
  const e = Math.pow(10, Math.floor(Math.log10(raw)));
  const f = raw / e;
  return (f < 1.5 ? 1 : f < 3 ? 2 : f < 7 ? 5 : 10) * e;
}
function niceBars(n) {
  const arr = [1, 2, 3, 4, 5, 6, 8, 10, 12, 16, 20, 24, 30, 40, 48, 60, 80, 96, 120, 160, 200, 240, 300, 400, 500];
  for (const a of arr) if (a >= n) return a;
  return Math.ceil(n / 100) * 100;
}
function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  let t = l2 ? ((px - ax) * dx + (py - ay) * dy) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

class Chart {
  constructor(wrap, app) {
    this.app = app; this.wrap = wrap;
    this.cv = document.createElement('canvas');
    wrap.appendChild(this.cv);
    this.ctx = this.cv.getContext('2d');
    this.bw = 8; this.off = 10; this.auto = true; this.pMin = 0; this.pMax = 1;
    this.axisW = 76; this.axisH = 26;
    this.mouse = null; this.drag = null; this.tool = 'cursor'; this.magnet = false;
    this.selected = null; this.creating = null; this.shift = false; this.ctrl = false;
    this.tf = null; this.k = -1; this.partial = null; this.digits = 5;
    this.W = 0; this.H = 0; this.dpr = 1;
    this.peer = null; this.linkT = null; this.emptyMsg = null; // druhý graf (split): sdílený zoom/posun a svislá čára času

    new ResizeObserver(() => this.resize()).observe(wrap);
    this.cv.addEventListener('mousedown', e => this.onDown(e));
    window.addEventListener('mousemove', e => this.onMove(e));
    window.addEventListener('mouseup', e => this.onUp(e));
    this.cv.addEventListener('wheel', e => this.onWheel(e), { passive: false });
    this.cv.addEventListener('dblclick', e => this.onDbl(e));
    this.cv.addEventListener('contextmenu', e => {
      e.preventDefault();
      if (!this.tf || this.k < 0) return;
      const { x, y } = this.pos(e);
      if (this.creating) { this.creating = null; this.setTool('cursor'); return; }
      const hd = x < this.plotW && y < this.plotH ? this.hitDrawing(x, y) : null;
      if (hd) { this.selected = hd.d; this.app.onSelectDrawing(hd.d); this.requestRender(); }
      const price = this.priceAt(Math.max(0, Math.min(this.plotH, y)));
      this.app.showChartMenu(e.clientX, e.clientY, price, hd ? hd.d : null);
    });
    const mods = e => {
      const ch = this.shift !== e.shiftKey || this.ctrl !== e.ctrlKey;
      this.shift = e.shiftKey; this.ctrl = e.ctrlKey;
      if (ch && this.mouse) this.onMove({ clientX: this.mouse.cx, clientY: this.mouse.cy, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey });
    };
    window.addEventListener('keydown', mods); window.addEventListener('keyup', mods);
    window.addEventListener('blur', () => { this.shift = this.ctrl = false; });
  }

  resize() {
    const r = this.wrap.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.W = Math.floor(r.width); this.H = Math.floor(r.height);
    this.cv.width = this.W * this.dpr; this.cv.height = this.H * this.dpr;
    this.cv.style.width = this.W + 'px'; this.cv.style.height = this.H + 'px';
    this.render();
  }
  get plotW() { return this.W - this.axisW; }
  get plotH() { return this.H - this.axisH; }

  setSource(tf, k, partial, digits) {
    this.tf = tf; this.k = k; this.partial = partial; this.digits = digits;
    this.requestRender();
  }
  requestRender() {
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => { this._raf = 0; this.render(); });
  }

  /* --- souřadnice --- */
  xOf(i) { return this.plotW - (this.k - i + this.off) * this.bw - this.bw / 2; }
  idxAt(x) { return this.k + this.off - (this.plotW - x) / this.bw + 0.5; }
  yOf(p) { return this.plotH * (this.pMax - p) / (this.pMax - this.pMin); }
  priceAt(y) { return this.pMax - y / this.plotH * (this.pMax - this.pMin); }
  bar(i) {
    if (i === this.k) return this.partial;
    const t = this.tf; return { o: t.o[i], h: t.h[i], l: t.l[i], c: t.c[i] };
  }
  timeToIdx(t) {
    const T = this.tf.t, k = this.k, sec = this.tf.sec;
    if (t >= T[k]) return k + (t - T[k]) / sec;
    if (t <= T[0]) return (t - T[0]) / sec;
    let lo = 0, hi = k;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (T[m] <= t) lo = m; else hi = m; }
    return lo + (t - T[lo]) / (T[lo + 1] - T[lo]);
  }
  idxToTime(f) {
    const T = this.tf.t, k = this.k, sec = this.tf.sec;
    if (f >= k) return T[k] + (f - k) * sec;
    if (f <= 0) return T[0] + f * sec;
    const i = Math.floor(f);
    return T[i] + (f - i) * (T[i + 1] - T[i]);
  }
  clampView() {
    const maxOff = this.plotW / this.bw - 3, minOff = 3 - this.k;
    this.off = Math.max(minOff, Math.min(maxOff, this.off));
  }
  fp(v) { return v.toFixed(this.digits); }

  /* --- vykreslení --- */
  render() {
    const c = this.ctx, W = this.W, H = this.H;
    if (!W || !H) return;
    const pw = this.plotW, ph = this.plotH;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.fillStyle = COL.bg; c.fillRect(0, 0, W, H);
    c.font = '11px Inter, "Segoe UI", sans-serif'; c.textBaseline = 'middle';
    if (!this.tf || this.k < 0) {
      c.fillStyle = COL.text; c.textAlign = 'center';
      c.fillText(this.emptyMsg || 'Otevři nebo vytvoř session (tlačítko ⌂ Přehled vlevo nahoře)', W / 2, H / 2);
      return;
    }
    this.clampView();
    const k = this.k, tf = this.tf;
    const i0 = Math.max(0, Math.floor(this.idxAt(0))), i1 = Math.min(k, Math.ceil(this.idxAt(pw)));

    if (this.auto) {
      let lo = Infinity, hi = -Infinity;
      for (let i = i0; i <= i1; i++) {
        const l = i === k ? this.partial.l : tf.l[i], h = i === k ? this.partial.h : tf.h[i];
        if (l < lo) lo = l; if (h > hi) hi = h;
      }
      if (!isFinite(lo)) { lo = this.partial.l; hi = this.partial.h; }
      let pad = (hi - lo) * 0.08; if (pad <= 0) pad = Math.abs(hi) * 0.001 || 1;
      this.pMin = lo - pad; this.pMax = hi + pad;
    }

    // mřížka
    const pstep = niceStep((this.pMax - this.pMin) / Math.max(1, ph / 50));
    const priceTicks = [], timeTicks = [];
    c.strokeStyle = COL.grid; c.lineWidth = 1; c.beginPath();
    for (let v = Math.ceil(this.pMin / pstep) * pstep, n = 0; v <= this.pMax && n < 200; v += pstep, n++) {
      const y = Math.round(this.yOf(v)) + 0.5; c.moveTo(0, y); c.lineTo(pw, y); priceTicks.push([v, y]);
    }
    const stepBars = niceBars(Math.ceil(90 / this.bw));
    for (let i = Math.ceil(i0 / stepBars) * stepBars; i <= i1; i += stepBars) {
      const x = Math.round(this.xOf(i)) + 0.5; c.moveTo(x, 0); c.lineTo(x, ph); timeTicks.push([i, x]);
    }
    c.stroke();

    c.save();
    c.beginPath(); c.rect(0, 0, pw, ph); c.clip();

    // svíčky
    let body = Math.max(1, Math.floor(this.bw * 0.75)); if (body % 2 === 0) body--;
    for (let pass = 0; pass < 2; pass++) {
      const bodyCol = pass === 0 ? COL.up : COL.down, wickCol = (pass === 0 ? COL.wickUp : COL.wickDown) || bodyCol;
      for (let i = i0; i <= i1; i++) {
        const b = this.bar(i);
        if ((b.c >= b.o) !== (pass === 0)) continue;
        const x = Math.round(this.xOf(i));
        const yh = Math.round(this.yOf(b.h)), yl = Math.round(this.yOf(b.l));
        c.fillStyle = wickCol; c.fillRect(x, yh, 1, Math.max(1, yl - yh));
        c.fillStyle = bodyCol;
        if (body > 1) {
          const yo = this.yOf(b.o), yc = this.yOf(b.c);
          const top = Math.round(Math.min(yo, yc)), bot = Math.round(Math.max(yo, yc));
          c.fillRect(x - (body - 1) / 2, top, body, Math.max(1, bot - top));
        }
      }
    }

    // poslední cena
    const last = this.partial, lastCol = last.c >= last.o ? COL.up : COL.down;
    const ly = Math.round(this.yOf(last.c)) + 0.5;
    c.strokeStyle = lastCol; c.setLineDash([2, 3]); c.beginPath(); c.moveTo(0, ly); c.lineTo(pw, ly); c.stroke(); c.setLineDash([]);

    // zóna "budoucnosti" (vpravo od aktuální svíčky)
    const xNow = this.xOf(k) + this.bw / 2;
    if (xNow < pw) { c.fillStyle = 'rgba(255,255,255,0.015)'; c.fillRect(xNow, 0, pw - xNow, ph); }

    this.drawDrawings(c);
    const lines = this.app.getLines();
    this.drawLines(c, lines);

    // crosshair
    const m = this.mouse;
    let crossIdx = null, crossY = m ? m.y : 0;
    const snapping = (this.magnet || this.ctrl) && !(this.drag && (this.drag.type === 'pan' || this.drag.type === 'line'));
    if (m && m.x < pw && m.y < ph && !(this.drag && this.drag.type === 'pan')) {
      crossIdx = Math.round(this.idxAt(m.x));
      if (snapping) crossY = this.yOf(this.pointAt(m.x, m.y).price);
      const cx = Math.round(this.xOf(crossIdx)) + 0.5, cy = Math.round(crossY) + 0.5;
      c.strokeStyle = COL.cross; c.setLineDash([4, 4]); c.beginPath();
      c.moveTo(cx, 0); c.lineTo(cx, ph); c.moveTo(0, cy); c.lineTo(pw, cy); c.stroke(); c.setLineDash([]);
      if (snapping && Math.abs(crossY - m.y) > 0.5) {
        // ukazatel přichycení magnetu (kam se položí bod)
        c.strokeStyle = '#f0b90b'; c.lineWidth = 1.5; c.beginPath(); c.arc(cx, cy, 5, 0, Math.PI * 2); c.stroke(); c.lineWidth = 1;
      }
    }
    // čas z druhého grafu (split) – svislá čára na stejném čase
    let linkX = null;
    if (crossIdx === null && this.linkT != null) {
      linkX = Math.round(this.xOf(this.timeToIdx(this.linkT))) + 0.5;
      if (linkX >= 0 && linkX <= pw) { c.strokeStyle = '#8b93a7'; c.setLineDash([4, 4]); c.beginPath(); c.moveTo(linkX, 0); c.lineTo(linkX, ph); c.stroke(); c.setLineDash([]); }
      else linkX = null;
    }
    if (this.peer) {
      const ct = crossIdx !== null && crossIdx <= k ? this.idxToTime(crossIdx) : null;
      if (this.peer.linkT !== ct) { this.peer.linkT = ct; this.peer.requestRender(); }
    }
    c.restore();

    // osy
    c.fillStyle = COL.bg; c.fillRect(pw, 0, this.axisW, H); c.fillRect(0, ph, W, this.axisH);
    c.strokeStyle = COL.axisLine; c.beginPath();
    c.moveTo(pw + 0.5, 0); c.lineTo(pw + 0.5, ph); c.moveTo(0, ph + 0.5); c.lineTo(pw, ph + 0.5); c.stroke();
    c.fillStyle = COL.text; c.textAlign = 'left';
    for (const [v, y] of priceTicks) if (y > 8 && y < ph - 8) c.fillText(this.fp(v), pw + 7, y);
    c.textAlign = 'center';
    for (const [i, x] of timeTicks) if (x > 20 && x < pw - 20) c.fillText(this.fmtTick(i, stepBars), x, ph + 13);

    for (const d of (this.app.s ? this.app.s.drawings : [])) if (isHoriz(d)) { const col = d.color || DRAW_COL[d.type]; this.axisTag(this.yOf(d.p[0].price), this.fp(d.p[0].price), col, inkOn(col)); }
    for (const L of lines) this.axisTag(this.yOf(L.price), this.fp(L.price), L.color, '#fff', L.faint);
    this.axisTag(ly, this.fp(last.c), lastCol, '#fff');
    if (m && m.y < ph && m.x < W) this.axisTag(crossY, this.fp(this.priceAt(crossY)), snapping && crossIdx !== null ? '#7a5c00' : COL.tag, '#fff');
    if (crossIdx !== null) {
      const t = this.idxToTime(crossIdx), x = this.xOf(crossIdx);
      let txt = Util.fmtDateDay(t);
      if (this.tf.sec >= 86400) { const td = Data.tradingDate(t); txt = (this.tf.id === 'W1' ? 'Týden od ' : Util.DAYS[td.getUTCDay()] + ' ') + `${Util.pad2(td.getUTCDate())}.${Util.pad2(td.getUTCMonth() + 1)}.${td.getUTCFullYear()}`; }
      const tw = c.measureText(txt).width + 14;
      c.fillStyle = COL.tag; c.fillRect(x - tw / 2, ph + 1, tw, this.axisH - 2);
      c.fillStyle = '#fff'; c.textAlign = 'center'; c.fillText(txt, x, ph + 13);
    }

    if (linkX !== null) {
      const t = this.linkT, txt = Util.fmtDateDay(t), tw = c.measureText(txt).width + 14;
      c.fillStyle = COL.tag; c.fillRect(linkX - tw / 2, ph + 1, tw, this.axisH - 2);
      c.fillStyle = '#fff'; c.textAlign = 'center'; c.fillText(txt, linkX, ph + 13);
    }
    this.drawLegend(c, crossIdx);
    if (this.app.syncDrawBar) this.app.syncDrawBar(this.selected);
  }
  /** Split: druhý graf má stejnou šířku svíček a posun. */
  syncPeer() {
    const p = this.peer;
    if (!p || !p.tf) return;
    p.bw = this.bw; p.off = this.off; p.requestRender();
  }

  axisTag(y, text, bg, fg, faint) {
    const c = this.ctx, ph = this.plotH;
    if (y < -10 || y > ph + 10) return;
    y = Math.max(9, Math.min(ph - 9, y));
    c.globalAlpha = faint ? 0.75 : 1;
    c.fillStyle = bg; c.fillRect(this.plotW + 1, y - 9, this.axisW - 1, 18);
    c.fillStyle = fg; c.textAlign = 'left'; c.fillText(text, this.plotW + 7, y);
    c.globalAlpha = 1;
  }

  fmtTick(i, step) {
    const t = this.tf.t[i], sec = this.tf.sec, d = sec >= 86400 ? Data.tradingDate(t) : Util.D(t), p = Util.pad2;
    const prev = i - step >= 0 ? (sec >= 86400 ? Data.tradingDate(this.tf.t[i - step]) : Util.D(this.tf.t[i - step])) : null;
    if (sec >= 86400) {
      if (!prev || prev.getUTCMonth() !== d.getUTCMonth()) return `${p(d.getUTCMonth() + 1)}/${String(d.getUTCFullYear()).slice(2)}`;
      return `${d.getUTCDate()}.`;
    }
    if (!prev || prev.getUTCDate() !== d.getUTCDate()) return `${d.getUTCDate()}.${d.getUTCMonth() + 1}.`;
    return `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  }

  drawLegend(c, crossIdx) {
    let i = crossIdx === null ? this.k : Math.max(0, Math.min(this.k, crossIdx));
    const b = this.bar(i);
    const col = b.c >= b.o ? COL.up : COL.down;
    const chg = (b.c - b.o) / b.o * 100;
    const parts = [
      [(this.app.s ? this.app.s.symbol : '') + ' · ' + this.tf.id + '   ', '#d1d4dc'],
      ['O ', COL.text], [this.fp(b.o) + '  ', col], ['H ', COL.text], [this.fp(b.h) + '  ', col],
      ['L ', COL.text], [this.fp(b.l) + '  ', col], ['C ', COL.text], [this.fp(b.c) + '  ', col],
      [(chg >= 0 ? '+' : '') + chg.toFixed(2) + '%', col],
    ];
    c.font = '12px Inter, "Segoe UI", sans-serif'; c.textAlign = 'left';
    let x = 10;
    for (const [t, cl] of parts) { c.fillStyle = cl; c.fillText(t, x, 14); x += c.measureText(t).width; }
    if (i === this.k && this.tf.start) {
      c.fillStyle = COL.text; c.fillText('  (tvoří se)', x, 14);
    }
    c.font = '11px Inter, "Segoe UI", sans-serif';
  }

  drawLines(c, lines) {
    const pw = this.plotW, ph = this.plotH;
    for (const L of lines) {
      const yr = this.yOf(L.price), y = Math.round(yr) + 0.5;
      c.globalAlpha = L.faint ? 0.75 : 1;
      if (y >= 0 && y <= ph) {
        c.strokeStyle = L.color; c.lineWidth = 1; c.setLineDash(L.dashed ? [6, 4] : []);
        c.beginPath(); c.moveTo(0, y); c.lineTo(pw, y); c.stroke(); c.setLineDash([]);
      }
      const ly = Math.max(10, Math.min(ph - 10, y));
      const text = (y < 0 ? '▲ ' : y > ph ? '▼ ' : '') + L.label;
      const tw = c.measureText(text).width + 14;
      const lx = Math.max(4, pw - tw - 90);
      c.fillStyle = L.color; c.fillRect(lx, ly - 9, tw, 18);
      c.fillStyle = '#fff'; c.textAlign = 'left'; c.fillText(text, lx + 7, ly);
      if (L.drag) { c.fillStyle = 'rgba(255,255,255,0.6)'; c.fillRect(lx + tw + 3, ly - 1, 8, 1); c.fillRect(lx + tw + 3, ly - 4, 8, 1); c.fillRect(lx + tw + 3, ly + 2, 8, 1); }
      c.globalAlpha = 1;
    }
  }

  drawDrawings(c) {
    if (!this.app.s) return;
    const list = this.creating ? [...this.app.s.drawings, this.creating.d] : this.app.s.drawings;
    const pw = this.plotW, ph = this.plotH;
    for (const d of list) {
      const pts = d.p.map(q => ({ x: this.xOf(this.timeToIdx(q.t)), y: this.yOf(q.price) }));
      const col = d.color || DRAW_COL[d.type];
      const sel = d === this.selected;
      const lw = d.width || 1.5;
      c.strokeStyle = col; c.lineWidth = sel ? lw + 0.5 : lw;
      c.setLineDash(DASH[d.style] || []);
      c.beginPath();
      switch (d.type) {
        case 'hline': c.moveTo(0, pts[0].y); c.lineTo(pw, pts[0].y); c.stroke(); break;
        case 'hray': c.moveTo(pts[0].x, pts[0].y); c.lineTo(Math.max(pw, pts[0].x), pts[0].y); c.stroke(); break;
        case 'trend': c.moveTo(pts[0].x, pts[0].y); c.lineTo(pts[1].x, pts[1].y); c.stroke(); break;
        case 'ray': {
          const e = this.rayEnd(pts); c.moveTo(pts[0].x, pts[0].y); c.lineTo(e.x, e.y); c.stroke(); break;
        }
        case 'rect': {
          const x = Math.min(pts[0].x, pts[1].x), y = Math.min(pts[0].y, pts[1].y);
          const w = Math.abs(pts[1].x - pts[0].x), h = Math.abs(pts[1].y - pts[0].y);
          c.fillStyle = hexA(col, 0.18); c.fillRect(x, y, w, h); c.strokeRect(x, y, w, h); break;
        }
        case 'fib': {
          const x0 = Math.min(pts[0].x, pts[1].x), x1 = Math.max(pts[0].x, pts[1].x);
          c.lineWidth = d.width || 1;
          FIB.forEach((lv, j) => {
            const pr = d.p[1].price + (d.p[0].price - d.p[1].price) * lv, y = Math.round(this.yOf(pr)) + 0.5;
            c.strokeStyle = FIB_COL[j]; c.beginPath(); c.moveTo(x0, y); c.lineTo(x1, y); c.stroke();
            c.fillStyle = FIB_COL[j]; c.textAlign = 'right'; c.fillText(`${lv} (${this.fp(pr)})`, x0 - 4, y);
          });
          c.strokeStyle = 'rgba(158,158,158,0.5)'; c.setLineDash([3, 3]); c.beginPath();
          c.moveTo(pts[0].x, pts[0].y); c.lineTo(pts[1].x, pts[1].y); c.stroke(); c.setLineDash([]);
          break;
        }
      }
      c.setLineDash([]);
      if (this.isPos(d)) {
        const g = this.posGeom(d), w = Math.max(1, g.R - g.L);
        c.fillStyle = 'rgba(38,166,154,0.22)'; c.fillRect(g.L, Math.min(g.yE, g.yT), w, Math.abs(g.yT - g.yE));
        c.fillStyle = 'rgba(239,83,80,0.22)'; c.fillRect(g.L, Math.min(g.yE, g.yS), w, Math.abs(g.yS - g.yE));
        c.strokeStyle = '#9598a1'; c.lineWidth = 1; c.beginPath(); c.moveTo(g.L, g.yE); c.lineTo(g.R, g.yE); c.stroke();
        if (sel) { c.strokeStyle = 'rgba(255,255,255,0.5)'; c.strokeRect(g.L, Math.min(g.yS, g.yT), w, Math.abs(g.yS - g.yT)); }
        const info = this.app.posToolInfo(d), cx = (g.L + g.R) / 2;
        const tOut = g.yT < g.yE ? -12 : 12, sOut = g.yS < g.yE ? -12 : 12;
        this.drawLabel(c, info.tp, cx, g.yT + tOut, '#1b7a70');
        this.drawLabel(c, info.sl, cx, g.yS + sOut, '#b23b38');
        if (sel || this.mouse) this.drawLabel(c, info.mid, cx, g.yE, '#3a3f4d');
        if (sel) for (const hd of this.posHandles(d)) {
          c.fillStyle = COL.bg; c.strokeStyle = '#fff'; c.lineWidth = 1.5;
          c.beginPath(); c.rect(hd.x - 4, hd.y - 4, 8, 8); c.fill(); c.stroke();
        }
        if (sel && this.app.placeFromPosTool) {
          // tlačítko „Zadat příkaz +“ vpravo u vstupu – převezme vstup, SL a TP do panelu příkazu
          const bb = this.orderBtnRect(d, c);
          c.fillStyle = this.hoverOrderBtn ? '#3d86ff' : '#1a6dff';
          c.beginPath(); c.roundRect ? c.roundRect(bb.x, bb.y, bb.w, bb.h, 5) : c.rect(bb.x, bb.y, bb.w, bb.h); c.fill();
          c.fillStyle = '#fff'; c.font = '600 12px Inter, system-ui, sans-serif'; c.textBaseline = 'middle'; c.textAlign = 'left';
          c.fillText(bb.txt, bb.x + 9, bb.y + bb.h / 2 + 0.5);
        }
        continue;
      }
      if (sel) {
        c.fillStyle = COL.bg; c.strokeStyle = '#fff'; c.lineWidth = 1.5;
        if (d.type === 'rect') {
          // rohy = kolečka, středy hran = čtverečky; každý jde táhnout zvlášť
          for (const hd of this.rectHandles(d)) {
            c.beginPath();
            if (hd.k[0] === 'c') c.arc(hd.x, hd.y, 5, 0, Math.PI * 2); else c.rect(hd.x - 4, hd.y - 4, 8, 8);
            c.fill(); c.stroke();
          }
        } else for (const p of (d.type === 'hline' ? [] : pts)) {
          c.beginPath(); c.arc(p.x, p.y, 5, 0, Math.PI * 2); c.fill(); c.stroke();
        }
      }
    }
    c.lineWidth = 1;
  }
  rayEnd(pts) {
    const dx = pts[1].x - pts[0].x, dy = pts[1].y - pts[0].y;
    if (Math.abs(dx) < 1e-6) return { x: pts[0].x, y: dy > 0 ? this.plotH * 3 : -this.plotH * 2 };
    const xe = dx > 0 ? this.plotW : 0;
    return { x: xe, y: pts[0].y + (xe - pts[0].x) * dy / dx };
  }

  /* --- hit testy --- */
  hitLine(x, y) {
    if (x > this.plotW) return null;
    let best = null, bd = 6;
    for (const L of this.app.getLines()) {
      if (!L.drag) continue;
      const d = Math.abs(this.yOf(L.price) - y);
      if (d < bd) { bd = d; best = L; }
    }
    return best;
  }
  hitDrawing(x, y) {
    if (!this.app.s) return null;
    const list = this.app.s.drawings;
    for (let n = list.length - 1; n >= 0; n--) {
      const d = list[n];
      if (this.isPos(d)) {
        for (const hd of this.posHandles(d)) if (Math.hypot(hd.x - x, hd.y - y) < 7) return { d, h: hd.k };
        const g = this.posGeom(d);
        if (x >= g.L - 3 && x <= g.R + 3 && y >= Math.min(g.yS, g.yT) - 3 && y <= Math.max(g.yS, g.yT) + 3) return { d, h: -1 };
        continue;
      }
      const pts = d.p.map(q => ({ x: this.xOf(this.timeToIdx(q.t)), y: this.yOf(q.price) }));
      if (d.type === 'rect') for (const hd of this.rectHandles(d)) if (Math.hypot(hd.x - x, hd.y - y) < 7) return { d, h: hd.k };
      if (d.type !== 'hline' && d.type !== 'rect') for (let h = 0; h < pts.length; h++) if (Math.hypot(pts[h].x - x, pts[h].y - y) < 7) return { d, h };
      let hit = false;
      switch (d.type) {
        case 'hline': hit = Math.abs(pts[0].y - y) < 5; break;
        case 'hray': hit = Math.abs(pts[0].y - y) < 5 && x >= pts[0].x - 5; break;
        case 'trend': hit = distSeg(x, y, pts[0].x, pts[0].y, pts[1].x, pts[1].y) < 5; break;
        case 'ray': { const e = this.rayEnd(pts); hit = distSeg(x, y, pts[0].x, pts[0].y, e.x, e.y) < 5; break; }
        case 'rect': hit = x >= Math.min(pts[0].x, pts[1].x) - 4 && x <= Math.max(pts[0].x, pts[1].x) + 4 && y >= Math.min(pts[0].y, pts[1].y) - 4 && y <= Math.max(pts[0].y, pts[1].y) + 4; break;
        case 'fib': {
          if (x < Math.min(pts[0].x, pts[1].x) - 5 || x > Math.max(pts[0].x, pts[1].x) + 5) break;
          hit = FIB.some(lv => Math.abs(this.yOf(d.p[1].price + (d.p[0].price - d.p[1].price) * lv) - y) < 5);
          break;
        }
      }
      if (hit) return { d, h: -1 };
    }
    return null;
  }

  pointAt(x, y) {
    let idx = this.idxAt(x), price = this.priceAt(y);
    if (this.magnet || this.ctrl) {
      const i = Math.round(idx);
      if (i >= 0 && i <= this.k) {
        idx = i;
        // slabý magnet jen v blízkosti (14 px), silný vždy na nejbližší OHLC
        const strong = this.ctrl || this.magnet === 'strong';
        const b = this.bar(i); let best = price, bd = strong ? Infinity : 14;
        for (const v of [b.o, b.h, b.l, b.c]) { const dd = Math.abs(this.yOf(v) - y); if (dd < bd) { bd = dd; best = v; } }
        price = best;
      }
    }
    return { t: this.idxToTime(idx), price };
  }

  /** Shift = vodorovně podle prvního bodu (trend, paprsek). */
  constrain(d, h, pt) {
    if (this.shift && (d.type === 'trend' || d.type === 'ray')) pt.price = d.p[1 - h].price;
    return pt;
  }
  isPos(d) { return d.type === 'long' || d.type === 'short'; }
  /** Úchyty obdélníku: c<i><j> = roh (čas bodu i, cena bodu j), t<i> = svislá hrana, p<j> = vodorovná hrana. */
  rectHandles(d) {
    const x = [0, 1].map(i => this.xOf(this.timeToIdx(d.p[i].t))), y = [0, 1].map(j => this.yOf(d.p[j].price));
    const xm = (x[0] + x[1]) / 2, ym = (y[0] + y[1]) / 2;
    return [
      { k: 'c00', x: x[0], y: y[0] }, { k: 'c10', x: x[1], y: y[0] }, { k: 'c01', x: x[0], y: y[1] }, { k: 'c11', x: x[1], y: y[1] },
      { k: 't0', x: x[0], y: ym }, { k: 't1', x: x[1], y: ym }, { k: 'p0', x: xm, y: y[0] }, { k: 'p1', x: xm, y: y[1] },
    ];
  }
  dragRectHandle(d, k, x, y) {
    const pt = this.pointAt(x, y);
    if (k[0] === 'c') { d.p[+k[1]].t = pt.t; d.p[+k[2]].price = pt.price; }
    else if (k[0] === 't') d.p[+k[1]].t = pt.t;
    else if (k[0] === 'p') d.p[+k[1]].price = pt.price;
  }
  rectCursor(d, k) {
    if (k[0] === 't') return 'ew-resize';
    if (k[0] === 'p') return 'ns-resize';
    const h = this.rectHandles(d).find(q => q.k === k), o = this.rectHandles(d).find(q => q.k === 'c' + (1 - k[1]) + (1 - k[2]));
    return (h.x - o.x) * (h.y - o.y) > 0 ? 'nwse-resize' : 'nesw-resize';
  }
  /** Obdélník tlačítka „Zadat příkaz +“ u vybraného Long/Short nákresu. */
  orderBtnRect(d, c) {
    const g = this.posGeom(d), txt = 'Zadat příkaz  +';
    c = c || this.ctx; c.save(); c.font = '600 12px Inter, system-ui, sans-serif';
    const w = Math.ceil(c.measureText(txt).width) + 18; c.restore();
    const h = 22; let x = g.R + 8;
    if (x + w > this.plotW - 4) x = Math.max(4, g.L - w - 8);
    return { x, y: g.yE - h / 2, w, h, txt };
  }
  hitOrderBtn(x, y) {
    const d = this.selected;
    if (!d || !this.isPos(d) || !this.app.placeFromPosTool || !this.app.s.drawings.includes(d)) return null;
    const r = this.orderBtnRect(d);
    return x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h ? d : null;
  }
  posGeom(d) {
    const x0 = this.xOf(this.timeToIdx(d.p[0].t)), x1 = this.xOf(this.timeToIdx(d.p[1].t));
    return { x0, x1, L: Math.min(x0, x1), R: Math.max(x0, x1), yE: this.yOf(d.p[0].price), yS: this.yOf(d.sl), yT: this.yOf(d.tp) };
  }
  posHandles(d) {
    const g = this.posGeom(d);
    return [{ k: 'entry', x: g.x0, y: g.yE }, { k: 'right', x: g.x1, y: g.yE }, { k: 'sl', x: g.x0, y: g.yS }, { k: 'tp', x: g.x0, y: g.yT }];
  }
  dragPosHandle(d, k, x, y) {
    const pt = this.pointAt(x, y);
    if (k === 'entry') { d.p[0] = { t: pt.t, price: pt.price }; d.p[1].price = pt.price; }
    else if (k === 'right') d.p[1].t = pt.t;
    else if (k === 'sl') d.sl = pt.price;
    else if (k === 'tp') d.tp = pt.price;
  }
  drawLabel(c, text, x, y, bg) {
    const tw = c.measureText(text).width + 12;
    c.fillStyle = bg; c.fillRect(x - tw / 2, y - 9, tw, 18);
    c.fillStyle = '#fff'; c.textAlign = 'center'; c.fillText(text, x, y);
  }

  /* --- myš --- */
  pos(e) { const r = this.cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

  onDown(e) {
    if (e.button !== 0 || !this.tf || this.k < 0) return;
    const { x, y } = this.pos(e), pw = this.plotW, ph = this.plotH;
    this.shift = e.shiftKey; this.ctrl = e.ctrlKey;
    if (this.creating && !this.drag) { this.creating.d.p[1] = this.constrain(this.creating.d, 1, this.pointAt(x, y)); this.finishCreate(); return; }
    if (x > pw) { this.drag = { type: 'pscale', y0: y, min0: this.pMin, max0: this.pMax }; this.auto = false; this.app.onAutoChanged(); return; }
    if (y > ph) { this.drag = { type: 'tscale', x0: x, bw0: this.bw }; return; }
    if (this.tool !== 'cursor') {
      const pt = this.pointAt(x, y);
      if (this.tool === 'hline' || this.tool === 'hray') { this.addDrawing({ type: this.tool, p: [pt] }); this.setTool('cursor'); return; }
      if (this.tool === 'long' || this.tool === 'short') {
        const dir = this.tool === 'long' ? 1 : -1, r = (this.pMax - this.pMin) * 0.06;
        const t1 = this.idxToTime(this.timeToIdx(pt.t) + Math.max(10, Math.round(140 / this.bw)));
        this.addDrawing({ type: this.tool, p: [pt, { t: t1, price: pt.price }], sl: pt.price - dir * r, tp: pt.price + dir * r * 2 });
        this.setTool('cursor'); return;
      }
      this.creating = { d: { type: this.tool, p: [pt, { ...pt }], ...(this.app.drawDefaults ? this.app.drawDefaults(this.tool) : {}) }, x0: x, y0: y };
      this.drag = { type: 'create' };
      return;
    }
    const ob = this.hitOrderBtn(x, y);
    if (ob) { this.app.placeFromPosTool(ob); this.requestRender(); return; }
    const L = this.hitLine(x, y);
    if (L) { this.drag = { type: 'line', key: L.key }; return; }
    const hd = this.hitDrawing(x, y);
    if (hd) {
      this.selected = hd.d;
      if (hd.h !== -1) this.drag = { type: 'handle', d: hd.d, h: hd.h };
      else this.drag = { type: 'move', d: hd.d, orig: hd.d.p.map(q => ({ ...q })), osl: hd.d.sl, otp: hd.d.tp, idx0: this.idxAt(x), pr0: this.priceAt(y) };
      this.app.onSelectDrawing(hd.d);
      this.requestRender(); return;
    }
    if (this.selected) { this.selected = null; this.app.onSelectDrawing(null); }
    this.drag = { type: 'pan', x0: x, y0: y, off0: this.off, min0: this.pMin, max0: this.pMax };
    this.cv.style.cursor = 'grabbing';
  }

  onMove(e) {
    if (!this.tf) return;
    const { x, y } = this.pos(e);
    this.shift = !!e.shiftKey; this.ctrl = !!e.ctrlKey;
    const inside = x >= 0 && y >= 0 && x <= this.W && y <= this.H;
    if (!this.drag && !inside) { if (this.mouse) { this.mouse = null; this.requestRender(); } return; }
    this.mouse = { x, y, cx: e.clientX, cy: e.clientY };
    const d = this.drag;
    if (d) {
      switch (d.type) {
        case 'pan':
          this.off = d.off0 - (x - d.x0) / this.bw;
          if (!this.auto) { const dp = (y - d.y0) / this.plotH * (d.max0 - d.min0); this.pMin = d.min0 + dp; this.pMax = d.max0 + dp; }
          this.syncPeer();
          break;
        case 'pscale': {
          const f = Math.exp((y - d.y0) * 0.006), mid = (d.min0 + d.max0) / 2, half = (d.max0 - d.min0) / 2 * f;
          this.pMin = mid - half; this.pMax = mid + half; break;
        }
        case 'tscale': this.bw = Math.max(1.5, Math.min(60, d.bw0 * Math.exp((x - d.x0) * 0.006))); this.syncPeer(); break;
        case 'create': this.creating.d.p[1] = this.constrain(this.creating.d, 1, this.pointAt(x, y)); break;
        case 'line': this.app.onLineDrag(d.key, this.priceAt(Math.max(0, Math.min(this.plotH, y)))); break;
        case 'handle':
          if (this.isPos(d.d)) { this.dragPosHandle(d.d, d.h, x, y); this.app.onDrawingsChanged(); }
          else if (d.d.type === 'rect') this.dragRectHandle(d.d, d.h, x, y);
          else d.d.p[d.h] = this.constrain(d.d, d.h, this.pointAt(x, y));
          break;
        case 'move': {
          const di = this.idxAt(x) - d.idx0, dp = this.priceAt(y) - d.pr0;
          d.d.p = d.orig.map(q => ({ t: this.idxToTime(this.timeToIdx(q.t) + di), price: q.price + dp }));
          if (d.osl != null) { d.d.sl = d.osl + dp; d.d.tp = d.otp + dp; this.app.onDrawingsChanged(); }
          break;
        }
      }
    } else if (this.creating) {
      this.creating.d.p[1] = this.constrain(this.creating.d, 1, this.pointAt(x, y));
    } else {
      this.updateCursor(x, y);
    }
    this.requestRender();
  }

  onUp(e) {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    if (d.type === 'create') {
      const { x, y } = this.pos(e);
      if (Math.hypot(x - this.creating.x0, y - this.creating.y0) > 5) this.finishCreate();
      // jinak čekáme na druhé kliknutí
    } else if (d.type === 'line') this.app.onLineDragEnd(d.key);
    else if (d.type === 'handle' || d.type === 'move') this.app.onDrawingsChanged();
    this.cv.style.cursor = this.tool === 'cursor' ? 'crosshair' : 'crosshair';
    this.requestRender();
  }

  updateCursor(x, y) {
    let cur = 'crosshair';
    if (x > this.plotW) cur = 'ns-resize';
    else if (y > this.plotH) cur = 'ew-resize';
    else if (this.tool === 'cursor') {
      const ob = !!this.hitOrderBtn(x, y);
      if (ob !== !!this.hoverOrderBtn) { this.hoverOrderBtn = ob; this.requestRender(); }
      if (ob) cur = 'pointer';
      else if (this.hitLine(x, y)) cur = 'ns-resize';
      else {
        const hd = this.hitDrawing(x, y);
        if (hd && hd.d.type === 'rect' && typeof hd.h === 'string') cur = this.rectCursor(hd.d, hd.h);
        else if (hd) cur = 'pointer';
      }
    }
    this.cv.style.cursor = cur;
  }

  onWheel(e) {
    e.preventDefault();
    if (!this.tf || this.k < 0) return;
    const { x } = this.pos(e);
    if (x > this.plotW) {
      this.auto = false; this.app.onAutoChanged();
      const f = Math.exp(e.deltaY * 0.001), mid = (this.pMin + this.pMax) / 2, half = (this.pMax - this.pMin) / 2 * f;
      this.pMin = mid - half; this.pMax = mid + half;
    } else {
      const ix = this.idxAt(x);
      this.bw = Math.max(1.5, Math.min(60, this.bw * Math.exp(-e.deltaY * 0.0015)));
      this.off = ix - this.k + (this.plotW - x) / this.bw - 0.5;
      this.syncPeer();
    }
    this.requestRender();
  }
  onDbl(e) {
    const { x, y } = this.pos(e);
    if (x > this.plotW) { this.auto = true; this.app.onAutoChanged(); this.requestRender(); return; }
    // dvojklik na čáru (např. SL pozice → breakeven)
    const L = this.tool === 'cursor' && y < this.plotH ? this.hitLine(x, y) : null;
    if (L && this.app.onLineDbl) this.app.onLineDbl(L.key);
  }

  /* --- kreslení --- */
  finishCreate() {
    const d = this.creating.d; this.creating = null;
    this.addDrawing(d); this.setTool('cursor');
  }
  addDrawing(d) {
    if (this.app.drawDefaults) Object.assign(d, this.app.drawDefaults(d.type));
    d.id = 'g' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    this.app.s.drawings.push(d); this.selected = d; this.app.onDrawingsChanged();
  }
  deleteSelected() {
    if (!this.selected || !this.app.s) return;
    this.app.s.drawings = this.app.s.drawings.filter(d => d !== this.selected);
    this.selected = null; this.app.onSelectDrawing(null); this.app.onDrawingsChanged();
  }
  setTool(t) {
    this.tool = t; this.creating = null;
    this.app.onToolChanged(t); this.requestRender();
  }
  /** Výchozí pohled: běžná šířka svíček, poslední svíčka u pravého okraje, automatické měřítko ceny. */
  resetView() { this.bw = 8; this.off = 10; this.auto = true; this.app.onAutoChanged(); this.requestRender(); this.syncPeer(); if (this.peer) this.peer.auto = true; }
}

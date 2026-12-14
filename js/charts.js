'use strict';
/* ===== Malé SVG grafy pro přehled a analytiku (vrací HTML/SVG řetězce) ===== */

const Charts = {
  C: { blue: '#338ced', orange: '#e76624', aqua: '#00a888', up: '#26a69a', down: '#ef5350', grid: '#262a36', axis: '#8a8f9c', surface: '#131722', track: '#262a36' },

  attr(s) { return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); },
  tip(t) { return t ? ` data-tip="${Charts.attr(t)}"` : ''; },

  niceTicks(lo, hi, n = 4) {
    if (!(hi > lo)) { hi = lo + 1; lo -= 1; }
    const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / mag;
    const step = (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * mag;
    const a = Math.floor(lo / step) * step, b = Math.ceil(hi / step) * step, out = [];
    for (let v = a; v <= b + step * 1e-6; v += step) out.push(+v.toFixed(10));
    return out;
  },
  /** Krátký formát čísla pro osy (12,5K / 1,2M). */
  short(v) {
    const a = Math.abs(v);
    if (a >= 1e6) return +(v / 1e6).toFixed(2) + 'M';
    if (a >= 1e4) return +(v / 1e3).toFixed(1) + 'K';
    if (a >= 100) return String(Math.round(v));
    return String(+v.toFixed(2));
  },

  /** Svislý sloupec se zaobleným datovým koncem, ukotvený k základně. */
  barPath(x, w, y0, y1) {
    const up = y1 < y0, h = Math.abs(y0 - y1), r = Math.min(4, w / 2, h);
    if (h < 0.5) return '';
    if (up) return `M${x},${y0}V${y1 + r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 + r}V${y0}Z`;
    return `M${x},${y0}V${y1 - r}Q${x},${y1} ${x + r},${y1}H${x + w - r}Q${x + w},${y1} ${x + w},${y1 - r}V${y0}Z`;
  },

  empty(w, h, msg = 'Zatím žádná data') {
    return `<div class="chempty" style="height:${h}px">${msg}</div>`;
  },

  /**
   * Sloupcový graf. o = { w, h, data:[{label, v, tip, color}], fmt, color, polar (zelená/červená podle znaménka) }
   */
  bars(o) {
    const { w, h, data } = o, fmt = o.fmt || Charts.short;
    if (!data.length || data.every(d => !d.v)) return Charts.empty(w, h, o.emptyMsg);
    const L = 46, R = 6, T = 8, B = 20, pw = w - L - R, ph = h - T - B;
    let lo = Math.min(0, ...data.map(d => d.v)), hi = Math.max(0, ...data.map(d => d.v));
    const ticks = Charts.niceTicks(lo, hi, 4); lo = ticks[0]; hi = ticks[ticks.length - 1];
    const y = v => T + (hi - v) / (hi - lo) * ph, slot = pw / data.length;
    const bw = Math.max(1, Math.min(slot - 2, 42)), every = Math.max(1, Math.ceil(data.length / Math.max(1, Math.floor(pw / 34))));
    let s = `<svg class="ch" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
    for (const t of ticks) s += `<line class="gl" x1="${L}" x2="${w - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${Charts.attr(fmt(t))}</text>`;
    data.forEach((d, i) => {
      const x = L + i * slot + (slot - bw) / 2, col = d.color || (o.polar ? (d.v >= 0 ? Charts.C.up : Charts.C.down) : (o.color || Charts.C.blue));
      s += `<g class="hz"${Charts.tip(d.tip || `<b>${d.label}</b><br>${fmt(d.v)}`)}><rect class="hit" x="${L + i * slot}" y="${T}" width="${slot}" height="${ph}"/>`;
      s += `<path class="bar" d="${Charts.barPath(x, bw, y(0), y(d.v))}" fill="${col}"/></g>`;
      if (i % every === 0) s += `<text class="ax" x="${L + i * slot + slot / 2}" y="${h - 5}" text-anchor="middle">${Charts.attr(d.label)}</text>`;
    });
    s += `<line class="base" x1="${L}" x2="${w - R}" y1="${y(0)}" y2="${y(0)}"/></svg>`;
    return s;
  },

  /** Vodorovné pruhy (HTML). data:[{label, v, color, tip, text}] */
  hbars(data, fmt = v => v) {
    if (!data.length) return Charts.empty(0, 80);
    const mx = Math.max(...data.map(d => Math.abs(d.v)), 1e-9);
    return `<div class="hbars">${data.map(d => `<div class="hrow"${Charts.tip(d.tip)}><span class="hl">${Util.esc(d.label)}</span><span class="htrack"><i style="width:${Math.max(1, Math.abs(d.v) / mx * 100)}%;background:${d.color || Charts.C.blue}"></i></span><b>${d.text != null ? d.text : fmt(d.v)}</b></div>`).join('')}</div>`;
  },

  /**
   * Čárový / plošný graf. o = { w, h, series:[{v:[], color, width, fill, dash, opacity}], band:{lo:[], hi:[], color},
   *   tips:[], xLabel:i=>'', fmt, base (vodorovná přerušovaná čára) }
   */
  lines(o) {
    const { w, h } = o, fmt = o.fmt || Charts.short, S = o.series.filter(x => x.v.length);
    const n = Math.max(0, ...S.map(x => x.v.length));
    if (n < 2) return Charts.empty(w, h, o.emptyMsg);
    const L = 52, R = 8, T = 10, B = 20, pw = w - L - R, ph = h - T - B;
    const vals = S.flatMap(x => x.v); if (o.band) vals.push(...o.band.lo, ...o.band.hi); if (o.base != null) vals.push(o.base);
    if (o.zero) vals.push(0);
    const ticks = Charts.niceTicks(Math.min(...vals), Math.max(...vals), 4), lo = ticks[0], hi = ticks[ticks.length - 1];
    const x = i => L + i / (n - 1) * pw, y = v => T + (hi - v) / (hi - lo) * ph;
    let s = `<svg class="ch" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`;
    for (const t of ticks) s += `<line class="gl" x1="${L}" x2="${w - R}" y1="${y(t)}" y2="${y(t)}"/><text class="ax" x="${L - 6}" y="${y(t) + 4}" text-anchor="end">${Charts.attr(fmt(t))}</text>`;
    if (o.band) {
      const b = o.band;
      s += `<path d="M${b.hi.map((v, i) => `${x(i)},${y(v)}`).join('L')}L${b.lo.map((v, i) => `${x(i)},${y(v)}`).reverse().join('L')}Z" fill="${b.color}" opacity="${b.opacity || 0.16}"/>`;
    }
    if (o.base != null) s += `<line class="basedash" x1="${L}" x2="${w - R}" y1="${y(o.base)}" y2="${y(o.base)}"/>`;
    for (const sr of S) {
      const pts = sr.v.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('L');
      if (sr.fill) {
        const by = y(sr.fillTo != null ? sr.fillTo : Math.max(lo, Math.min(hi, 0)));
        s += `<path d="M${x(0)},${by}L${pts}L${x(sr.v.length - 1)},${by}Z" fill="${sr.color}" opacity="0.14"/>`;
      }
      s += `<path d="M${pts}" fill="none" stroke="${sr.color}" stroke-width="${sr.width || 2}" stroke-linejoin="round" stroke-linecap="round"${sr.dash ? ` stroke-dasharray="${sr.dash}"` : ''}${sr.opacity ? ` opacity="${sr.opacity}"` : ''}/>`;
    }
    // popisky osy x
    if (o.xLabel) {
      const every = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(pw / 80))));
      for (let i = 0; i < n; i += every) s += `<text class="ax" x="${x(i)}" y="${h - 5}" text-anchor="${i === 0 ? 'start' : 'middle'}">${Charts.attr(o.xLabel(i))}</text>`;
    }
    // hover vrstva: svislý kříž + body + tooltip pro každý bod
    if (o.tips) {
      const slot = pw / (n - 1), main = S[0];
      for (let i = 0; i < n; i++) {
        const cx = x(i);
        s += `<g class="hz"${Charts.tip(o.tips[i])}><rect class="hit" x="${cx - slot / 2}" y="${T}" width="${slot}" height="${ph}"/>`;
        s += `<line class="hx" x1="${cx}" x2="${cx}" y1="${T}" y2="${T + ph}"/>`;
        for (const sr of (o.hoverAll ? S : [main])) if (sr.v[i] != null) s += `<circle class="hx" cx="${cx}" cy="${y(sr.v[i])}" r="4" fill="${sr.color}" stroke="${Charts.C.surface}" stroke-width="2"/>`;
        s += '</g>';
      }
    }
    return s + '</svg>';
  },

  /** Prstenec (donut). parts:[{label, v, color, tip}] */
  donut(o) {
    const size = o.size || 140, th = o.thick || 14, r = (size - th) / 2 - 2, c = size / 2, C = 2 * Math.PI * r;
    const tot = o.parts.reduce((a, p) => a + p.v, 0);
    let s = `<svg class="ch donut" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${Charts.C.track}" stroke-width="${th}"/>`;
    if (tot > 0) {
      let off = 0;
      const nz = o.parts.filter(p => p.v > 0).length;
      for (const p of o.parts) {
        if (!(p.v > 0)) continue;
        const len = p.v / tot * C, gap = nz > 1 ? 2 : 0;
        s += `<circle class="arc" cx="${c}" cy="${c}" r="${r}" fill="none" stroke="${p.color}" stroke-width="${th}" stroke-dasharray="${Math.max(0.1, len - gap)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 ${c} ${c})"${Charts.tip(p.tip || `<b>${p.label}</b><br>${p.v} (${(p.v / tot * 100).toFixed(1)} %)`)}/>`;
        off += len;
      }
    }
    s += `<text class="dc" x="${c}" y="${c + (o.sub ? 2 : 6)}" text-anchor="middle">${Charts.attr(o.center ?? '')}</text>`;
    if (o.sub) s += `<text class="ds" x="${c}" y="${c + 18}" text-anchor="middle">${Charts.attr(o.sub)}</text>`;
    return s + '</svg>';
  },

  /** Jednoduchý kruhový ukazatel 0–100 %. */
  ring(o) {
    const pct = o.pct == null ? 0 : Math.max(0, Math.min(100, o.pct));
    return Charts.donut({ size: o.size || 110, thick: o.thick || 10, center: o.center ?? (o.pct == null ? '—' : pct.toFixed(1) + ' %'), sub: o.sub,
      parts: [{ label: o.label || '', v: pct, color: o.color || Charts.C.blue, tip: o.tip }, { label: 'zbytek', v: 100 - pct, color: 'transparent', tip: ' ' }] });
  },

  /** Globální tooltip pro všechny prvky s data-tip. */
  bindTips() {
    const tip = document.createElement('div'); tip.id = 'chtip'; tip.className = 'hidden'; document.body.appendChild(tip);
    document.addEventListener('mousemove', e => {
      const el = e.target.closest && e.target.closest('[data-tip]');
      const t = el && el.getAttribute('data-tip');
      if (!t || !t.trim()) { tip.classList.add('hidden'); return; }
      if (tip._t !== t) { tip.innerHTML = t; tip._t = t; }
      tip.classList.remove('hidden');
      const r = tip.getBoundingClientRect();
      let x = e.clientX + 14, y = e.clientY + 14;
      if (x + r.width > window.innerWidth - 6) x = e.clientX - r.width - 14;
      if (y + r.height > window.innerHeight - 6) y = e.clientY - r.height - 14;
      tip.style.left = x + 'px'; tip.style.top = y + 'px';
    });
    document.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  },
};

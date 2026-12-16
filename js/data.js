'use strict';
/* ===== Timeframy, pomocné funkce, načítání CSV, IndexedDB ===== */

const TFS = [
  { id: 'M1', sec: 60, label: '1m' }, { id: 'M2', sec: 120, label: '2m' }, { id: 'M3', sec: 180, label: '3m' }, { id: 'M4', sec: 240, label: '4m' },
  { id: 'M5', sec: 300, label: '5m' }, { id: 'M15', sec: 900, label: '15m' }, { id: 'M30', sec: 1800, label: '30m' },
  { id: 'H1', sec: 3600, label: '1h' }, { id: 'H2', sec: 7200, label: '2h' }, { id: 'H4', sec: 14400, label: '4h' },
  { id: 'D1', sec: 86400, label: 'D' }, { id: 'W1', sec: 604800, label: 'W' },
];
const tfLabel = id => { const t = TFS.find(x => x.id === id); return t ? t.label : id; };
/**
 * Předvolby instrumentů – vše se nastaví automaticky podle zvoleného trhu.
 * pip = jednotka pro SL/TP (u futures 1 bod), pipValue = $ za 1 pip na 1 lot/kontrakt,
 * spread v pipech, commission $ za lot/kontrakt round-turn, step = krok velikosti pozice.
 */
const INSTRUMENTS = [
  { id: 'NQ', name: 'NQ – E-mini Nasdaq 100', kind: 'fut', pip: 1, digits: 2, tick: 0.25, pipValue: 20, spread: 0.25, commission: 4.5, step: 1, price: 18000, vol: 1.2 },
  { id: 'ES', name: 'ES – E-mini S&P 500', kind: 'fut', pip: 1, digits: 2, tick: 0.25, pipValue: 50, spread: 0.25, commission: 4.5, step: 1, price: 5200, vol: 0.35 },
  { id: 'MNQ', name: 'MNQ – Micro Nasdaq 100', kind: 'fut', pip: 1, digits: 2, tick: 0.25, pipValue: 2, spread: 0.25, commission: 1.2, step: 1, price: 18000, vol: 1.2 },
  { id: 'MES', name: 'MES – Micro S&P 500', kind: 'fut', pip: 1, digits: 2, tick: 0.25, pipValue: 5, spread: 0.25, commission: 1.2, step: 1, price: 5200, vol: 0.35 },
  { id: 'YM', name: 'YM – E-mini Dow', kind: 'fut', pip: 1, digits: 0, tick: 1, pipValue: 5, spread: 1, commission: 4.5, step: 1, price: 39000, vol: 2.5 },
  { id: 'GC', name: 'GC – Zlato futures', kind: 'fut', pip: 1, digits: 1, tick: 0.1, pipValue: 100, spread: 0.1, commission: 4.5, step: 1, price: 2300, vol: 0.4 },
  { id: 'EURUSD', name: 'EURUSD', kind: 'fx', pip: 0.0001, digits: 5, tick: 0.00001, pipValue: 10, spread: 0.5, commission: 0, step: 0.01, price: 1.09, vol: 0.000075 },
  { id: 'GBPUSD', name: 'GBPUSD', kind: 'fx', pip: 0.0001, digits: 5, tick: 0.00001, pipValue: 10, spread: 0.8, commission: 0, step: 0.01, price: 1.27, vol: 0.0001 },
  { id: 'AUDUSD', name: 'AUDUSD', kind: 'fx', pip: 0.0001, digits: 5, tick: 0.00001, pipValue: 10, spread: 0.6, commission: 0, step: 0.01, price: 0.66, vol: 0.00006 },
  { id: 'USDJPY', name: 'USDJPY', kind: 'fx', pip: 0.01, digits: 3, tick: 0.001, pipValue: 6.5, spread: 0.6, commission: 0, step: 0.01, price: 150, vol: 0.012 },
  { id: 'USDCAD', name: 'USDCAD', kind: 'fx', pip: 0.0001, digits: 5, tick: 0.00001, pipValue: 7.3, spread: 0.8, commission: 0, step: 0.01, price: 1.36, vol: 0.00007 },
  { id: 'XAUUSD', name: 'XAUUSD – Zlato spot', kind: 'fx', pip: 0.1, digits: 2, tick: 0.01, pipValue: 10, spread: 2, commission: 0, step: 0.01, price: 2300, vol: 0.35 },
];
function getInstrument(sym) {
  const s = String(sym || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return INSTRUMENTS.find(i => i.id === s)
    || INSTRUMENTS.find(i => s.startsWith(i.id))
    || (/(NAS|NDX|USTEC|US100|USATECH)/.test(s) && INSTRUMENTS[0])
    || (/(SPX|SP500|US500|USA500)/.test(s) && INSTRUMENTS[1])
    || INSTRUMENTS.find(i => s.includes(i.id))
    || null;
}

const WEEK_ANCHOR = 259200; // neděle 4.1.1970 00:00 UTC – týden začíná v neděli (forex otevírá v neděli večer)

const Util = {
  pad2: n => String(n).padStart(2, '0'),
  DAYS: ['Ne', 'Po', 'Út', 'St', 'Čt', 'Pá', 'So'],
  /* --- časová pásma (data jsou v UTC, zobrazení ve zvoleném pásmu) --- */
  TZS: [
    { id: 'America/New_York', name: 'New York', short: 'NY' },
    { id: 'America/Chicago', name: 'Chicago (CME)', short: 'CHI' },
    { id: 'Europe/London', name: 'Londýn', short: 'LON' },
    { id: 'Europe/Prague', name: 'Praha', short: 'CZ' },
    { id: 'Asia/Tokyo', name: 'Tokio', short: 'TOK' },
    { id: 'UTC', name: 'UTC', short: 'UTC' },
  ],
  TZ: localStorage.getItem('fxr.tz') || 'America/New_York',
  _fmt: {}, _off: new Map(),
  /** Posun pásma v sekundách v čase t (správně i se zimním/letním časem). */
  /**
   * Rychlý posun New Yorku v sekundách (bez Intl): US letní čas od 2007 – 2. neděle v březnu 2:00
   * až 1. neděle v listopadu 2:00 místního času. Dřívější data přes tzOffset.
   */
  _ny: [0, 0, 0],
  nyOff(t) {
    const c = Util._ny;
    if (t >= c[0] && t < c[1]) return c[2]; // stejný úsek (mezi přechody letního času) jako minule
    if (t < 1167609600) return Util.tzOffset(t, 'America/New_York');
    const y = new Date(t * 1000).getUTCFullYear();
    const sun = (yy, m, k) => { const d = new Date(Date.UTC(yy, m, 1)).getUTCDay(); return Date.UTC(yy, m, 1 + (7 - d) % 7 + 7 * (k - 1)) / 1000; };
    const a = sun(y, 2, 2) + 7 * 3600, b = sun(y, 10, 1) + 6 * 3600;
    if (t < a) { c[0] = Date.UTC(y, 0, 1) / 1000; c[1] = a; c[2] = -18000; }
    else if (t < b) { c[0] = a; c[1] = b; c[2] = -14400; }
    else { c[0] = b; c[1] = sun(y + 1, 2, 2) + 7 * 3600; c[2] = -18000; }
    return c[2];
  },
  tzOffset(t, tz = Util.TZ) {
    if (tz === 'UTC') return 0;
    const key = tz + '|' + Math.floor(t / 900);
    let v = Util._off.get(key);
    if (v !== undefined) return v;
    const f = Util._fmt[tz] || (Util._fmt[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }));
    const p = {};
    for (const x of f.formatToParts(new Date(Math.floor(t / 900) * 900 * 1000))) p[x.type] = x.value;
    v = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) / 1000 - Math.floor(t / 900) * 900;
    if (Util._off.size > 100000) Util._off.clear();
    Util._off.set(key, v);
    return v;
  },
  /** Date objekt, jehož UTC gettery vrací místní čas zvoleného pásma. */
  D(t, tz = Util.TZ) { return new Date((t + Util.tzOffset(t, tz)) * 1000); },
  /** Místní čas v pásmu tz → unix sekundy UTC. */
  fromLocal(y, mo, d, h, mi, tz = Util.TZ) {
    const g = Date.UTC(y, mo, d, h, mi) / 1000;
    let t = g - Util.tzOffset(g, tz);
    t = g - Util.tzOffset(t, tz);
    return t;
  },
  tzShort(tz = Util.TZ) { const z = Util.TZS.find(x => x.id === tz); return z ? z.short : tz; },
  fmtTime(t, tz) { const d = Util.D(t, tz); return Util.pad2(d.getUTCHours()) + ':' + Util.pad2(d.getUTCMinutes()); },
  fromInput(s) {
    const m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/);
    return m ? Util.fromLocal(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : NaN;
  },

  fmtDate(t, time = true) {
    const d = Util.D(t), p = Util.pad2;
    const s = `${p(d.getUTCDate())}.${p(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
    return time ? `${s} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}` : s;
  },
  fmtDateDay(t) { return Util.DAYS[Util.D(t).getUTCDay()] + ' ' + Util.fmtDate(t); },
  toInput(t) { return Util.D(t).toISOString().slice(0, 16); },
  money(v) {
    return (v < 0 ? '−' : '') + Math.abs(v).toLocaleString('cs-CZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' $';
  },
  smoney(v) { return (v > 0 ? '+' : '') + Util.money(v); },
  digits(pip) { return Math.max(0, Math.round(-Math.log10(pip)) + 1); },
  esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
  tfName(sec) {
    const t = TFS.find(x => x.sec === sec);
    return t ? t.id : (sec >= 3600 ? sec / 3600 + 'h' : sec >= 60 ? sec / 60 + 'm' : sec + 's');
  },
  guessPip(price) { return price < 20 ? 0.0001 : price < 500 ? 0.01 : price < 5000 ? 0.1 : 1; },
  guessSymbol(name) {
    const u = name.toUpperCase();
    const m = u.match(/(XAU|XAG|[A-Z]{3})[_\-\/ ]?(USD|EUR|GBP|JPY|CHF|CAD|AUD|NZD)/);
    if (m) return m[1] + m[2];
    return name.replace(/\.[^.]+$/, '').slice(0, 20);
  },
  durFmt(sec) {
    if (sec < 3600) return Math.round(sec / 60) + ' min';
    if (sec < 86400) return (sec / 3600).toFixed(1) + ' h';
    return (sec / 86400).toFixed(1) + ' d';
  },

  /** Převede textový čas na unix sekundy (čas bereme "tak jak je" jako UTC). */
  parseDateTime(s) {
    s = String(s).trim().replace(/^"|"$/g, '');
    if (/^\d{9,13}(\.\d+)?$/.test(s)) { let v = parseFloat(s); if (v > 1e11) v /= 1000; return Math.floor(v); }
    let m = s.match(/^(\d{4})[.\-\/]?(\d{1,2})[.\-\/]?(\d{1,2})(?:[ T]+(\d{1,2}):?(\d{2}):?(\d{2})?)?/);
    if (m) return Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000;
    m = s.match(/^(\d{1,2})[.\-\/](\d{1,2})[.\-\/](\d{4})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) return Date.UTC(+m[3], +m[2] - 1, +m[1], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)) / 1000;
    return NaN;
  },
};

const Data = {
  /**
   * Flexibilní parser CSV: MT4/MT5 export, HistData, Dukascopy, TradingView, obecné OHLC.
   * Vrací {t,o,h,l,c} jako běžná pole (neseřazená).
   */
  parseCSV(text, shiftHours = 0) {
    const lines = text.split(/\r?\n/);
    let li = 0;
    while (li < lines.length && !lines[li].trim()) li++;
    if (li >= lines.length) throw new Error('Soubor je prázdný');

    const sample = lines.slice(li, li + 5).join('\n');
    let delim = ',', best = sample.split(',').length;
    for (const d of [';', '\t']) { const c = sample.split(d).length; if (c > best) { best = c; delim = d; } }
    let splitter = s => s.split(delim);
    if (splitter(lines[li]).length < 4) splitter = s => s.trim().split(/\s+/);
    const num = delim === ',' ? (x => parseFloat(x)) : (x => parseFloat(String(x).replace(',', '.')));
    const clean = x => String(x).trim().replace(/^"|"$/g, '');

    const first = splitter(lines[li]).map(clean);
    const hasHeader = isNaN(Util.parseDateTime(first[0])) || isNaN(num(first[first.length - 1]));

    let iDate = 0, iTime = -1, iO = -1, iH = -1, iL = -1, iC = -1;
    if (hasHeader) {
      const h = first.map(x => x.toLowerCase().replace(/[<>"\s_]/g, ''));
      const f = (...names) => h.findIndex(x => names.includes(x));
      iO = f('open', 'o', 'bidopen'); iH = f('high', 'h', 'bidhigh'); iL = f('low', 'l', 'bidlow'); iC = f('close', 'c', 'last', 'bidclose');
      const iD = h.findIndex(x => x.includes('date') || x.includes('timestamp'));
      const iT = h.findIndex(x => x === 'time' || x.endsWith('time'));
      if (iD >= 0) { iDate = iD; iTime = (iT >= 0 && iT !== iD) ? iT : -1; }
      else if (iT >= 0) { iDate = iT; iTime = -1; }
      li++;
    }
    if (iO < 0 || iH < 0 || iL < 0 || iC < 0) {
      // poziční rozložení podle prvního datového řádku
      while (li < lines.length && !lines[li].trim()) li++;
      const r = splitter(lines[li] || '').map(clean);
      if (r.length > 1 && /^\d{1,2}:\d{2}/.test(r[1])) { iDate = 0; iTime = 1; iO = 2; iH = 3; iL = 4; iC = 5; }
      else { iDate = 0; iTime = -1; iO = 1; iH = 2; iL = 3; iC = 4; }
    }

    const shift = shiftHours * 3600;
    const T = [], O = [], H = [], L = [], C = [];
    let bad = 0;
    for (let i = li; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.length < 8) continue;
      const r = splitter(line);
      const ds = iTime >= 0 ? clean(r[iDate]) + ' ' + clean(r[iTime]) : clean(r[iDate]);
      const t = Util.parseDateTime(ds);
      const o = num(r[iO]), h = num(r[iH]), l = num(r[iL]), c = num(r[iC]);
      if (isNaN(t) || isNaN(o) || isNaN(h) || isNaN(l) || isNaN(c)) { bad++; continue; }
      T.push(t + shift); O.push(o); H.push(Math.max(h, o, c)); L.push(Math.min(l, o, c)); C.push(c);
    }
    if (T.length < 10) throw new Error('Nepodařilo se rozpoznat data (načteno ' + T.length + ' řádků). Zkontroluj formát CSV.');
    return { t: T, o: O, h: H, l: L, c: C, bad };
  },

  /** Spojí více načtených souborů, seřadí podle času a odstraní duplicity. */
  merge(parts) {
    let n = 0; for (const p of parts) n += p.t.length;
    const T = new Float64Array(n), O = new Float64Array(n), H = new Float64Array(n), L = new Float64Array(n), C = new Float64Array(n);
    let k = 0;
    for (const p of parts) for (let i = 0; i < p.t.length; i++, k++) { T[k] = p.t[i]; O[k] = p.o[i]; H[k] = p.h[i]; L[k] = p.l[i]; C[k] = p.c[i]; }
    let sorted = true;
    for (let i = 1; i < n; i++) if (T[i] <= T[i - 1]) { sorted = false; break; }
    if (sorted) return { t: T, o: O, h: H, l: L, c: C };
    const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => T[a] - T[b] || a - b);
    const out = { t: [], o: [], h: [], l: [], c: [] };
    for (const i of idx) {
      const last = out.t.length - 1;
      if (last >= 0 && out.t[last] === T[i]) { out.o[last] = O[i]; out.h[last] = H[i]; out.l[last] = L[i]; out.c[last] = C[i]; continue; }
      out.t.push(T[i]); out.o.push(O[i]); out.h.push(H[i]); out.l.push(L[i]); out.c.push(C[i]);
    }
    return { t: Float64Array.from(out.t), o: Float64Array.from(out.o), h: Float64Array.from(out.h), l: Float64Array.from(out.l), c: Float64Array.from(out.c) };
  },

  detectBaseSec(t) {
    const cnt = new Map();
    const m = Math.min(t.length - 1, 5000);
    for (let i = 1; i <= m; i++) { const d = t[i] - t[i - 1]; cnt.set(d, (cnt.get(d) || 0) + 1); }
    let best = 60, bc = 0;
    for (const [d, c] of cnt) if (c > bc && d > 0) { bc = c; best = d; }
    return best;
  },

  makeMeta(name, symbol, bars) {
    const n = bars.t.length;
    return {
      id: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      name, symbol: symbol || 'SYMBOL', n, baseSec: this.detectBaseSec(bars.t),
      from: bars.t[0], to: bars.t[n - 1], price: bars.c[n - 1], created: Date.now(),
    };
  },

  build(meta, bars) {
    const inst = getInstrument(meta.instrument || meta.symbol);
    // začátek obchodního dne v NY: futures CME 18:00, forex 17:00
    const dayStart = inst && inst.kind === 'fx' ? 17 : 18;
    bars = this.fillGaps(bars, meta.baseSec, dayStart);
    return { meta, n: bars.t.length, baseSec: meta.baseSec, dayStart, filled: bars.filled || 0, t: bars.t, o: bars.o, h: bars.h, l: bars.l, c: bars.c, cache: {} };
  },

  /**
   * Načte a připraví data z IndexedDB s mezipamětí (max. 2 trhy – hlavní graf a split).
   * Klíč obsahuje počet barů a konec dat, takže po aktualizaci dat se vždy načtou znovu.
   */
  _dsCache: new Map(),
  async load(meta) {
    const key = meta.id + '|' + meta.n + '|' + meta.to, C = this._dsCache;
    if (C.has(key)) { const ds = C.get(key); C.delete(key); C.set(key, ds); return ds; }
    const ds = this.build(meta, await DB.getBars(meta.id));
    for (const k of [...C.keys()]) if (k.startsWith(meta.id + '|')) C.delete(k);
    C.set(key, ds);
    while (C.size > 2) C.delete(C.keys().next().value);
    return ds;
  },
  /** Na pozadí (když prohlížeč nic nedělá) předpočítá zadané timeframy, aby přepnutí bylo okamžité. */
  prewarm(ds, ids) {
    const q = ids.filter(id => !ds.cache[id] && this.availableTFs(ds).some(t => t.id === id));
    const idle = window.requestIdleCallback || (f => setTimeout(f, 50));
    const next = () => { const id = q.shift(); if (!id) return; idle(() => { this.getTF(ds, id); next(); }, { timeout: 2000 }); };
    next();
  },

  /**
   * Doplní krátké díry v datech (chybějící minuty, kdy zdroj neměl žádný tick) plochou svíčkou
   * na ceně posledního close – jinak na M1/M5 „mizí“ svíčky a čas skáče.
   * Neplní denní pauzu (17–18 NY), víkend ani delší výpadky (> 30 barů).
   */
  fillGaps(bars, base, dayStart) {
    const T = bars.t, n = T.length, MAX = 30;
    if (!base || n < 2) return bars;
    const nyOff = t => Util.nyOff(t);
    const closed = t => {
      const loc = t + nyOff(t), wd = (Math.floor(loc / 86400) + 4) % 7, m = Math.floor((loc % 86400) / 60);
      const open = dayStart * 60, brk = open - 60;
      if (wd === 6) return true;
      if (wd === 5 && m >= brk) return true;
      if (wd === 0 && m < open) return true;
      return m >= brk && m < open;
    };
    let add = 0;
    for (let i = 1; i < n; i++) {
      const k = Math.round((T[i] - T[i - 1]) / base) - 1;
      if (k >= 1 && k <= MAX && !closed(T[i - 1] + base) && !closed(T[i] - base)) add += k;
    }
    if (!add) return bars;
    const mk = a => new a.constructor(n + add);
    const t2 = mk(T), o2 = mk(bars.o), h2 = mk(bars.h), l2 = mk(bars.l), c2 = mk(bars.c);
    let j = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) {
        const k = Math.round((T[i] - T[i - 1]) / base) - 1;
        if (k >= 1 && k <= MAX && !closed(T[i - 1] + base) && !closed(T[i] - base)) {
          const pc = bars.c[i - 1];
          for (let q = 1; q <= k; q++) { t2[j] = T[i - 1] + q * base; o2[j] = h2[j] = l2[j] = c2[j] = pc; j++; }
        }
      }
      t2[j] = T[i]; o2[j] = bars.o[i]; h2[j] = bars.h[i]; l2[j] = bars.l[i]; c2[j] = bars.c[i]; j++;
    }
    return { t: t2, o: o2, h: h2, l: l2, c: c2, filled: add };
  },

  availableTFs(ds) { return TFS.filter(tf => tf.sec >= ds.baseSec && tf.sec % ds.baseSec === 0); },

  /** Agregace základních barů do vyššího timeframu (cache). */
  getTF(ds, id) {
    if (ds.cache[id]) return ds.cache[id];
    const tf = TFS.find(x => x.id === id);
    let res;
    if (tf.sec === ds.baseSec) {
      res = { id, sec: tf.sec, n: ds.n, t: ds.t, o: ds.o, h: ds.h, l: ds.l, c: ds.c, start: null };
    } else {
      // H4, D1, W1 se řídí obchodním dnem (NY čas, start 18:00 / 17:00, správně i se změnou času)
      const session = tf.sec >= 14400, W = id === 'W1', sec = tf.sec;
      const shift = (24 - (ds.dayStart || 18)) * 3600;
      // zdroj: největší menší TF, ze kterého jde svíčka složit beze zbytku (4h z 1h, 15m z 5m…) – mnohem méně barů než M1
      let src = null;
      for (const x of TFS) {
        if (x.sec >= sec || x.sec <= ds.baseSec || x.sec % ds.baseSec || sec % x.sec) continue;
        if (session ? 3600 % x.sec : x.sec >= 14400) continue; // obchodní den se posouvá po celých hodinách
        if (!src || x.sec > src.sec) src = x;
      }
      const S = src ? this.getTF(ds, src.id) : null, SS = S ? S.start : null;
      const n = S ? S.n : ds.n, Ts = S ? S.t : ds.t;
      // číslo svíčky pro bar i (rychle: NY posun z pravidla letního času, žádné Intl volání na bar)
      const key = session
        ? (t => { const loc = t + Util.nyOff(t) + shift; return W ? Math.floor((Math.floor(loc / 86400) - 4) / 7) : Math.floor(loc / sec); })
        : (t => Math.floor(t / sec));
      // 1. průchod: počet svíček → přesně velká typovaná pole (bez push do obřích JS polí)
      let cnt = 0, cb = NaN;
      for (let i = 0; i < n; i++) { const b = key(Ts[i]); if (b !== cb) { cb = b; cnt++; } }
      const st = new Int32Array(cnt), T = new Float64Array(cnt), O = new Float64Array(cnt), H = new Float64Array(cnt), L = new Float64Array(cnt), C = new Float64Array(cnt);
      const Os = S ? S.o : ds.o, Hs = S ? S.h : ds.h, Ls = S ? S.l : ds.l, Cs = S ? S.c : ds.c;
      let j = -1; cb = NaN;
      for (let i = 0; i < n; i++) {
        const t = Ts[i], b = key(t);
        if (b !== cb) {
          cb = b; j++; st[j] = SS ? SS[i] : i;
          if (session) { const off = Util.nyOff(t); T[j] = (W ? (b * 7 + 4) * 86400 : b * sec) - shift - off; }
          else T[j] = b * sec;
          O[j] = Os[i]; H[j] = Hs[i]; L[j] = Ls[i]; C[j] = Cs[i];
        } else {
          const h = Hs[i], l = Ls[i];
          if (h > H[j]) H[j] = h;
          if (l < L[j]) L[j] = l;
          C[j] = Cs[i];
        }
      }
      res = { id, sec, n: cnt, start: st, t: T, o: O, h: H, l: L, c: C };
    }
    ds.cache[id] = res;
    return res;
  },

  /** Obchodní datum (NY) pro čas t – svíčka D1 z 18:00 pondělí patří úterku. */
  tradingDate(t) { return Util.D(t + 43200, 'America/New_York'); },

  bucketIndex(tf, cur) {
    if (!tf.start) return cur;
    const S = tf.start; let lo = 0, hi = tf.n - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (S[m] <= cur) lo = m; else hi = m - 1; }
    return lo;
  },
  bucketStart(tf, k) { return tf.start ? tf.start[k] : k; },
  bucketEnd(ds, tf, k) {
    if (!tf.start) return Math.min(k, ds.n - 1);
    return k + 1 < tf.n ? tf.start[k + 1] - 1 : ds.n - 1;
  },
  lowerBound(T, t) { let lo = 0, hi = T.length; while (lo < hi) { const m = (lo + hi) >> 1; if (T[m] < t) lo = m + 1; else hi = m; } return lo; },

  /** Demo data: syntetický EURUSD M1 (náhodná procházka se sezónní volatilitou). */
  makeDemo(inst = INSTRUMENTS[0]) {
    const start = Date.UTC(2024, 0, 1) / 1000, end = Date.UTC(2024, 6, 1) / 1000;
    const T = [], O = [], H = [], L = [], C = [];
    let price = inst.price, drift = 0, seed = 12345;
    const V = inst.vol, tick = inst.tick;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rnd(); return (u - 3) / 0.7071; };
    for (let t = start; t < end; t += 60) {
      const d = new Date(t * 1000), wd = d.getUTCDay(), hr = d.getUTCHours();
      if (wd === 6 || (wd === 0 && hr < 22) || (wd === 5 && hr >= 22)) continue;
      if (rnd() < 0.002) drift = (rnd() - 0.5) * V * 0.16;
      const sess = inst.kind === 'fut'
        ? ((hr >= 13 && hr < 15) ? 2.4 : (hr >= 15 && hr < 20) ? 1.5 : (hr >= 7 && hr < 13) ? 0.8 : 0.45)
        : ((hr >= 7 && hr < 11) ? 1.6 : (hr >= 12 && hr < 17) ? 1.9 : (hr >= 22 || hr < 6) ? 0.6 : 1.0);
      const vol = V * sess;
      const o = price;
      const c = o + drift + gauss() * vol;
      const h = Math.max(o, c) + Math.abs(gauss()) * vol * 0.6;
      const l = Math.min(o, c) - Math.abs(gauss()) * vol * 0.6;
      const r5 = x => +(Math.round(x / tick) * tick).toFixed(inst.digits);
      T.push(t); O.push(r5(o)); H.push(r5(h)); L.push(r5(l)); C.push(r5(c));
      price = c;
    }
    return { t: Float64Array.from(T), o: Float64Array.from(O), h: Float64Array.from(H), l: Float64Array.from(L), c: Float64Array.from(C) };
  },
};

/* ===== IndexedDB úložiště pro data ===== */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('fxbacktester', 1);
      r.onupgradeneeded = () => {
        const d = r.result;
        d.createObjectStore('meta', { keyPath: 'id' });
        d.createObjectStore('bars', { keyPath: 'id' });
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  },
  listMeta() { return this.tx('meta', 'readonly', s => s.getAll()); },
  /** Bary se ukládají po kusech (Chrome povolí max. ~133 MB na jeden záznam). Klíče "id#000", "id#001"… */
  CHUNK: 1000000,
  chunkRange(id) { return IDBKeyRange.bound(id + '#', id + '#￿'); },
  async getBars(id) {
    const parts = await this.tx('bars', 'readonly', s => s.getAll(this.chunkRange(id)));
    if (!parts || !parts.length) return this.tx('bars', 'readonly', s => s.get(id)); // starý formát (jeden záznam)
    parts.sort((a, b) => a.id < b.id ? -1 : 1);
    let n = 0; for (const p of parts) n += p.t.length;
    const out = { id };
    for (const k of ['t', 'o', 'h', 'l', 'c']) {
      const a = new Float64Array(n); let off = 0;
      for (const p of parts) { a.set(p[k], off); off += p[k].length; }
      out[k] = a;
    }
    return out;
  },
  async save(meta, bars) {
    const n = bars.t.length, C = this.CHUNK, sl = (a, i) => (a instanceof Float64Array ? a.slice(i, i + C) : Float64Array.from(a.slice(i, i + C))); // slice = kopie (subarray by uložil celý buffer)
    await this.tx('bars', 'readwrite', s => { s.delete(meta.id); s.delete(this.chunkRange(meta.id)); });
    for (let i = 0, k = 0; i < n; i += C, k++) {
      const rec = { id: meta.id + '#' + String(k).padStart(3, '0'), t: sl(bars.t, i), o: sl(bars.o, i), h: sl(bars.h, i), l: sl(bars.l, i), c: sl(bars.c, i) };
      await this.tx('bars', 'readwrite', s => s.put(rec));
    }
    await this.tx('meta', 'readwrite', s => s.put(meta));
  },
  async remove(id) {
    await this.tx('meta', 'readwrite', s => s.delete(id));
    await this.tx('bars', 'readwrite', s => { s.delete(id); s.delete(this.chunkRange(id)); });
  },
};

'use strict';
/* ===== Výpočty statistik a analytiky (bez UI) ===== */

const Stats = {
  SESSIONS: [
    { id: 'asia', name: 'Asie' },
    { id: 'london', name: 'Londýn' },
    { id: 'ny', name: 'New York' },
  ],
  DAYS: ['Po', 'Út', 'St', 'Čt', 'Pá', 'So', 'Ne'],
  MONTHS: ['Led', 'Úno', 'Bře', 'Dub', 'Kvě', 'Čvn', 'Čvc', 'Srp', 'Zář', 'Říj', 'Lis', 'Pro'],

  /** Seance podle času vstupu: New York 8–17 NY > Londýn 8–16:30 Londýn > jinak Asie. */
  sessionOf(t) {
    const inR = (tz, a, b) => { const d = Util.D(t, tz), m = d.getUTCHours() * 60 + d.getUTCMinutes(); return m >= a && m < b; };
    if (inR('America/New_York', 480, 1020)) return 'ny';
    if (inR('Europe/London', 480, 990)) return 'london';
    return 'asia';
  },

  /** Obchody session obohacené o % výsledek, výsledek W/L/BE, dobu a seanci. */
  trades(s, beThr) {
    return [...(s.history || [])].sort((a, b) => a.closeTime - b.closeTime).map(x => {
      const before = x.balance - x.pnl, pct = before ? x.pnl / before * 100 : 0;
      return {
        ...x, before, pct, dur: Math.max(0, x.closeTime - x.openTime),
        res: Math.abs(pct) <= beThr ? 'be' : x.pnl > 0 ? 'win' : 'loss',
        sess: Stats.sessionOf(x.openTime), session: s,
      };
    });
  },

  /** Souhrn skupiny obchodů. */
  summ(arr) {
    let w = 0, l = 0, be = 0, pnl = 0, rS = 0, rN = 0, pct = 0;
    for (const x of arr) {
      if (x.res === 'win') w++; else if (x.res === 'loss') l++; else be++;
      pnl += x.pnl; pct += x.pct;
      if (x.r != null) { rS += x.r; rN++; }
    }
    return { n: arr.length, w, l, be, wr: w + l ? w / (w + l) * 100 : null, pnl, pct, avgR: rN ? rS / rN : null };
  },

  streaks(tr, res) {
    const out = []; let c = 0;
    for (const x of tr) { if (x.res === res) c++; else { if (c) out.push(c); c = 0; } }
    if (c) out.push(c);
    return { max: out.length ? Math.max(...out) : 0, avg: out.length ? out.reduce((a, b) => a + b, 0) / out.length : 0 };
  },

  avg(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; },

  analyze(s, beThr = 0.1) {
    const tr = Stats.trades(s, beThr), start = s.startBalance;
    const W = tr.filter(x => x.res === 'win'), L = tr.filter(x => x.res === 'loss'), B = tr.filter(x => x.res === 'be');
    const all = Stats.summ(tr), avg = Stats.avg;
    const balance = tr.length ? tr[tr.length - 1].balance : start;
    const gp = W.reduce((a, x) => a + x.pnl, 0) + B.filter(x => x.pnl > 0).reduce((a, x) => a + x.pnl, 0);
    const gl = -(L.reduce((a, x) => a + x.pnl, 0) + B.filter(x => x.pnl < 0).reduce((a, x) => a + x.pnl, 0));

    // RR
    const wR = W.map(x => x.r).filter(v => v != null);
    const mfeAll = tr.map(x => x.mfeR).filter(v => v != null);
    const couldL = L.filter(x => x.mfeR != null && x.mfeR >= 1);

    // equity a drawdown
    const t0 = s.startTime || (tr[0] ? tr[0].openTime : 0);
    const eq = [{ t: t0, v: start, x: null }, ...tr.map(x => ({ t: x.closeTime, v: x.balance, x }))];
    let peak = start, peakT = t0, ep = null;
    const eps = [];
    for (const p of eq) {
      if (p.v >= peak) {
        if (ep) { ep.rec = p.t; eps.push(ep); ep = null; }
        peak = p.v; peakT = p.t; p.dd = 0; p.ddPct = 0;
      } else {
        p.dd = p.v - peak; p.ddPct = (p.v - peak) / peak * 100;
        if (!ep) ep = { start: peakT, depth: 0, depthPct: 0, rec: null };
        if (p.dd < ep.depth) { ep.depth = p.dd; ep.depthPct = p.ddPct; }
      }
    }
    if (ep) eps.push(ep);
    const rec = eps.filter(e => e.rec != null).map(e => (e.rec - e.start) / 86400);

    // MAE histogram v R (0.0 … 1.0, ≥ 1.1)
    const maeHist = new Array(12).fill(0);
    for (const x of tr) if (x.maeR != null) maeHist[x.maeR > 1.05 ? 11 : Math.round(x.maeR * 10)]++;
    const wMae = W.map(x => x.maeR).filter(v => v != null);

    // podle času (ve zvoleném časovém pásmu)
    const by = (keyFn, n) => { const g = Array.from({ length: n }, () => []); for (const x of tr) g[keyFn(x)].push(x); return g.map(Stats.summ); };
    const D = t => Util.D(t);
    const byHour = by(x => D(x.openTime).getUTCHours(), 24);
    const byDay = by(x => (D(x.openTime).getUTCDay() + 6) % 7, 7);
    const byMonth = by(x => D(x.openTime).getUTCMonth(), 12);
    const daily = {};
    for (const x of tr) {
      const d = D(x.closeTime), k = `${d.getUTCFullYear()}-${Util.pad2(d.getUTCMonth() + 1)}-${Util.pad2(d.getUTCDate())}`;
      (daily[k] = daily[k] || []).push(x);
    }
    for (const k in daily) daily[k] = Stats.summ(daily[k]);

    return {
      tr, start, balance, n: tr.length, w: W.length, l: L.length, be: B.length,
      wr: all.wr, pnl: balance - start, pnlPct: (balance - start) / start * 100,
      avgRR: avg(wR), maxRR: wR.length ? Math.max(...wR) : null,
      idealAvg: avg(mfeAll), idealMax: mfeAll.length ? Math.max(...mfeAll) : null,
      could: couldL.length, couldMax: couldL.length ? Math.max(...couldL.map(x => x.mfeR)) : null,
      exp: tr.length ? (balance - start) / tr.length : 0,
      avgWin: W.length ? W.reduce((a, x) => a + x.pnl, 0) / W.length : 0,
      avgLoss: L.length ? L.reduce((a, x) => a + x.pnl, 0) / L.length : 0,
      gp, gl, pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : null),
      winners: {
        n: W.length, best: W.length ? Math.max(...W.map(x => x.pct)) : null, avg: avg(W.map(x => x.pct)),
        dur: avg(W.map(x => x.dur)), maxStreak: Stats.streaks(tr, 'win').max, avgStreak: Stats.streaks(tr, 'win').avg,
      },
      losers: {
        n: L.length, best: L.length ? Math.min(...L.map(x => x.pct)) : null, avg: avg(L.map(x => x.pct)),
        dur: avg(L.map(x => x.dur)), maxStreak: Stats.streaks(tr, 'loss').max, avgStreak: Stats.streaks(tr, 'loss').avg,
      },
      side: { buy: Stats.summ(tr.filter(x => x.side === 'buy')), sell: Stats.summ(tr.filter(x => x.side === 'sell')) },
      sess: Object.fromEntries(Stats.SESSIONS.map(m => [m.id, Stats.summ(tr.filter(x => x.sess === m.id))])),
      byHour, byDay, byMonth, daily,
      eq, eps,
      maxDD: eps.length ? Math.min(...eps.map(e => e.depth)) : 0,
      maxDDPct: eps.length ? Math.min(...eps.map(e => e.depthPct)) : 0,
      avgDD: eps.length ? avg(eps.map(e => e.depth)) : 0,
      avgDDPct: eps.length ? avg(eps.map(e => e.depthPct)) : 0,
      recDays: avg(rec), recMax: rec.length ? Math.max(...rec) : null, ddFreq: eps.length,
      maeHist, wMaeAvg: avg(wMae), wMaeMin: wMae.length ? Math.min(...wMae) : null, wMaeMax: wMae.length ? Math.max(...wMae) : null,
    };
  },

  /** Deterministický generátor náhodných čísel (stejný výsledek při překreslení). */
  rng(seed) {
    return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
  },

  /**
   * Monte Carlo: náhodné pořadí (s opakováním) procentních výsledků obchodů, složené úročení.
   * Vrací percentily equity (start = 100) pro každý obchod, rozdělení výsledků a drawdownů.
   */
  monteCarlo(pcts, nTrades, sims, ruinPct, seed = 7) {
    if (!pcts.length || nTrades < 1) return null;
    const rnd = Stats.rng(seed), cols = Array.from({ length: nTrades + 1 }, () => new Float64Array(sims));
    const finals = new Float64Array(sims), dds = new Float64Array(sims), samples = [];
    let ruined = 0;
    for (let k = 0; k < sims; k++) {
      let v = 100, peak = 100, mdd = 0, ruin = false;
      cols[0][k] = v;
      const path = k < 25 ? [v] : null;
      for (let i = 1; i <= nTrades; i++) {
        v *= 1 + pcts[Math.floor(rnd() * pcts.length)] / 100;
        if (v < 0) v = 0;
        if (v > peak) peak = v;
        const dd = (peak - v) / peak * 100; if (dd > mdd) mdd = dd;
        if (dd >= ruinPct) ruin = true;
        cols[i][k] = v; if (path) path.push(v);
      }
      finals[k] = v; dds[k] = mdd; if (ruin) ruined++;
      if (path) samples.push(path);
    }
    const q = (arr, p) => arr[Math.min(arr.length - 1, Math.max(0, Math.round(p * (arr.length - 1))))];
    const bands = cols.map(c => { c.sort(); return { p5: q(c, 0.05), p25: q(c, 0.25), p50: q(c, 0.5), p75: q(c, 0.75), p95: q(c, 0.95) }; });
    finals.sort(); dds.sort();
    let prof = 0; for (const f of finals) if (f > 100) prof++;
    return {
      bands, samples, finals, dds,
      probProfit: prof / sims * 100, ruinProb: ruined / sims * 100,
      ret: { p5: q(finals, 0.05) - 100, p50: q(finals, 0.5) - 100, p95: q(finals, 0.95) - 100, avg: finals.reduce((a, b) => a + b, 0) / sims - 100 },
      dd: { p50: q(dds, 0.5), p95: q(dds, 0.95), max: dds[dds.length - 1] },
    };
  },
};

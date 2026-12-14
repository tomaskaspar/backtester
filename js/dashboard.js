'use strict';
/* ===== Přehled (dashboard): statistiky, session, obchody, analytika ===== */

Object.assign(App, {
  dash: { tab: 'overview', sid: null, sub: 'perf', filter: '', m: { hour: 'pnl', day: 'pnl', month: 'pnl' }, ddUnit: '$', cal: null, mc: { n: 0, sims: 1000, ruin: 20 } },
  beThr: parseFloat(localStorage.getItem('fxr.beThr') ?? '0.1'),
  _mounts: [],

  dashHidden() { return $('dash').classList.contains('hidden'); },
  async showDash(tab, sid) {
    this.stop();
    if (this.s) this.saveNow();
    this.hideChartMenu(); this.toggleSkipMenu(false);
    if (tab) this.dash.tab = tab;
    if (sid) { if (this.dash.sid !== sid) { this.dash.cal = null; this.dash.mc.n = 0; } this.dash.sid = sid; }
    this._metas = await DB.listMeta().catch(() => this._metas || []);
    $('dash').classList.remove('hidden');
    this.renderDash();
  },
  hideDash() { const d = $('dash'); if (d) d.classList.add('hidden'); this._mounts = []; },

  /* ---------- pomocné ---------- */
  hm(sec) {
    sec = Math.round(sec || 0);
    const d = Math.floor(sec / 86400), h = Math.floor(sec % 86400 / 3600), m = Math.floor(sec % 3600 / 60);
    if (d) return `${d} d ${h} h`;
    if (h) return `${h} h ${m} min`;
    return `${m} min`;
  },
  pctS(v, d = 2) { return v == null || isNaN(v) ? '—' : (v > 0 ? '+' : '') + v.toFixed(d) + ' %'; },
  rS(v) { return v == null || isNaN(v) ? '—' : v.toFixed(2) + ' R'; },
  cls(v) { return v > 0 ? 'pos' : v < 0 ? 'neg' : ''; },
  /** Místo pro graf – vykreslí se až podle skutečné šířky (a znovu při změně velikosti okna). */
  mount(fn, h) { const i = this._mounts.push(fn) - 1; return `<div class="chbox" data-m="${i}" style="min-height:${h}px"></div>`; },
  runMounts() {
    for (const el of document.querySelectorAll('#dash [data-m]')) {
      const fn = this._mounts[+el.dataset.m]; if (fn) el.innerHTML = fn(Math.max(160, el.clientWidth));
    }
  },
  sessEnd(s) {
    if (s.endTime) return s.endTime;
    const m = this.metaFor(s);
    return m ? Math.max(m.to, s.dataTo || 0) : (s.dataTo || 0);
  },
  sessProgress(s) {
    const a = s.startTime || s.curTime || 0, b = this.sessEnd(s), c = s.curTime || a;
    if (s.finished) return 100;
    return b > a ? Math.max(0, Math.min(100, (c - a) / (b - a) * 100)) : 0;
  },
  allSessions() { return this.loadSessions().sort((a, b) => (b.updated || 0) - (a.updated || 0)); },

  /* ---------- hlavní vykreslení ---------- */
  renderDash() {
    const D = this.dash, tabs = [['overview', 'Přehled'], ['sessions', 'Session'], ['trades', 'Obchody'], ['analytics', 'Analytika']];
    if (this.s && this.dashHidden() === false) this.saveNow();
    this._mounts = [];
    let body = '';
    if (D.tab === 'overview') body = this.dashOverview();
    else if (D.tab === 'sessions') body = this.dashSessions();
    else if (D.tab === 'trades') body = this.dashTrades();
    else body = this.dashAnalytics();
    $('dash').innerHTML = `
      <header class="dhead">
        <div class="dbrand">◆ Backtester</div>
        <nav class="dtabs">${tabs.map(([id, n]) => `<button data-d="tab" data-v="${id}" class="${D.tab === id ? 'active' : ''}">${n}</button>`).join('')}</nav>
        <div class="spacer"></div>
        ${typeof Cloud !== 'undefined' && Cloud.available() ? `<button class="btn${Cloud.code ? ' cloudon' : ''}" data-d="cloud" title="${Cloud.code ? 'Přihlášeno – session se synchronizují mezi počítači' : 'Přihlásit kódem a synchronizovat session mezi počítači'}">☁ ${Cloud.code ? Cloud.pretty(Cloud.code) : 'Přihlásit'}</button>` : ''}
        <button class="btn" data-d="data" title="Import / aktualizace dat">🗂 Data</button>
        <button class="btn primary" data-d="new">＋ Nová session</button>
        ${this.s ? `<button class="btn" data-d="back" title="${esc(this.s.name)} (Esc)">Zpět do grafu ›</button>` : ''}
      </header>
      <div class="dbody">${body}</div>`;
    this.runMounts();
  },

  /* ---------- Přehled ---------- */
  dashOverview() {
    const S = this.allSessions(), thr = this.beThr;
    if (!S.length) return `<div class="dempty"><h2>Vítej 👋</h2><p>Zatím nemáš žádnou backtesting session.</p><button class="btn primary big" data-d="new">＋ Vytvořit první session</button></div>`;
    let time = 0, replayed = 0;
    const log = {}, trades = [];
    for (const s of S) {
      time += s.timeSpent || 0;
      if (s.startTime && s.curTime) replayed += Math.max(0, s.curTime - s.startTime);
      for (const k in (s.timeLog || {})) log[k] = (log[k] || 0) + s.timeLog[k];
      trades.push(...Stats.trades(s, thr));
    }
    const all = Stats.summ(trades);
    const net = S.reduce((a, s) => a + (s.balance - s.startBalance), 0);
    // čas po dnech – posledních 30 dní
    const days = [];
    for (let i = 29; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i);
      const k = `${d.getFullYear()}-${Util.pad2(d.getMonth() + 1)}-${Util.pad2(d.getDate())}`;
      days.push({ label: `${d.getDate()}.${d.getMonth() + 1}.`, v: (log[k] || 0) / 60, tip: `<b>${d.getDate()}. ${d.getMonth() + 1}. ${d.getFullYear()}</b><br>${this.hm(log[k] || 0)}` });
    }
    // win rate po měsících (podle zavření obchodu)
    const byM = {};
    for (const x of trades) { const d = Util.D(x.closeTime), k = `${d.getUTCFullYear()}-${Util.pad2(d.getUTCMonth() + 1)}`; (byM[k] = byM[k] || []).push(x); }
    const months = Object.keys(byM).sort().slice(-12).map(k => {
      const sm = Stats.summ(byM[k]), [y, m] = k.split('-');
      return { label: `${Stats.MONTHS[+m - 1]} ${y.slice(2)}`, v: sm.wr || 0, tip: `<b>${Stats.MONTHS[+m - 1]} ${y}</b><br>Win rate ${sm.wr == null ? '—' : sm.wr.toFixed(1) + ' %'}<br>${sm.w} W / ${sm.l} L / ${sm.be} BE` };
    });
    // obchody podle trhu
    const bySym = {};
    for (const x of trades) bySym[x.symbol || x.session.symbol] = (bySym[x.symbol || x.session.symbol] || 0) + 1;
    const cols = [Charts.C.blue, Charts.C.orange, Charts.C.aqua];
    let syms = Object.entries(bySym).sort((a, b) => b[1] - a[1]);
    if (syms.length > 3) syms = [...syms.slice(0, 2), ['Ostatní', syms.slice(2).reduce((a, x) => a + x[1], 0)]];
    const parts = syms.map(([k, v], i) => ({ label: k, v, color: cols[i] }));

    const tile = (k, v, sub = '', c = '') => `<div class="tile"><span>${k}</span><b class="${c}">${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
    return `
      <div class="tiles">
        ${tile('Čas strávený backtestingem', this.hm(time), 'aktivní čas v aplikaci')}
        ${tile('Přehraný historický čas', this.hm(replayed), 'čas trhu, který jsi prošel')}
        ${tile('Obchodů celkem', trades.length, `${all.w} W · ${all.l} L · ${all.be} BE`)}
        ${tile('Celková win rate', all.wr == null ? '—' : all.wr.toFixed(1) + ' %', `BE práh ${thr} %`)}
        ${tile('Čistý výsledek', Util.smoney(net), `${S.length} session`, this.cls(net))}
      </div>
      <div class="dgrid g2">
        <div class="card"><h4>Čas strávený backtestingem po dnech <small>minuty · posledních 30 dní</small></h4>
          ${this.mount(w => Charts.bars({ w, h: 190, data: days, color: Charts.C.blue, fmt: v => Math.round(v) + '', emptyMsg: 'Čas se začne počítat, jakmile budeš v grafu' }), 190)}</div>
        <div class="card"><h4>Win rate po měsících</h4>
          ${this.mount(w => Charts.bars({ w, h: 190, data: months, color: Charts.C.blue, fmt: v => Math.round(v) + ' %' }), 190)}</div>
      </div>
      <div class="dgrid g2">
        <div class="card"><h4>Obchody podle trhu</h4>
          ${parts.length ? `<div class="donutrow">${Charts.donut({ size: 150, parts, center: trades.length, sub: 'obchodů' })}
            <div class="legend">${parts.map(p => `<div><i style="background:${p.color}"></i>${esc(p.label)} <b>${p.v}</b> <small>${(p.v / trades.length * 100).toFixed(1)} %</small></div>`).join('')}</div></div>` : Charts.empty(0, 150)}</div>
        <div class="card"><h4>Poslední session <button class="lnk" data-d="tab" data-v="sessions">Všechny ›</button></h4>
          ${this.sessRows(S.slice(0, 4), true)}</div>
      </div>`;
  },

  /* ---------- Session ---------- */
  sessRows(S, compact) {
    const thr = this.beThr;
    if (!S.length) return '<p class="muted">Žádné session.</p>';
    return `<div class="slist${compact ? ' compact' : ''}">${S.map(s => {
      const sm = Stats.summ(Stats.trades(s, thr)), ret = (s.balance - s.startBalance) / s.startBalance * 100, pr = this.sessProgress(s);
      const meta = this.metaFor(s), cur = this.s && this.s.id === s.id;
      const status = s.finished ? '<span class="st done">✓ Dokončeno</span>' : '<span class="st run">● Probíhá</span>';
      return `<div class="srow${cur ? ' current' : ''}">
        <div class="sname"><b>${esc(s.name)}</b>${s.strategy ? `<span class="badge">${esc(s.strategy)}</span>` : ''}<small>${esc(s.symbol)} · účet ${Util.money(s.startBalance)}${meta ? '' : ' · <span class="neg">data chybí</span>'}</small></div>
        ${compact ? '' : `<div class="speriod"><small>Období</small>${s.startTime ? Util.fmtDate(s.startTime, false) : '—'} → ${s.endTime ? Util.fmtDate(s.endTime, false) : 'Automaticky'}<small>teď ${s.curTime ? Util.fmtDate(s.curTime) : '—'}</small></div>`}
        <div class="sprog"><div class="pbar"><i style="width:${pr.toFixed(1)}%"></i></div><small>${pr.toFixed(0)} % · ${status}</small></div>
        <div class="snum"><small>Výsledek</small><b class="${this.cls(ret)}">${this.pctS(ret)}</b></div>
        <div class="snum"><small>Obchody</small><b>${sm.n}</b></div>
        <div class="snum"><small>Win rate</small><b>${sm.wr == null ? '—' : sm.wr.toFixed(1) + ' %'}</b></div>
        <div class="sacts">
          <button class="btn primary" data-d="open" data-v="${s.id}"${meta ? '' : ' disabled'}>${s.finished ? 'Otevřít graf' : '▶ Pokračovat'}</button>
          <button class="btn" data-d="an" data-v="${s.id}">📊 Analytika</button>
          ${compact ? '' : `<button class="btn" data-d="dup" data-v="${s.id}" title="Duplikovat">⧉</button><button class="btn danger" data-d="del" data-v="${s.id}" title="Smazat">✕</button>`}
        </div></div>`;
    }).join('')}</div>`;
  },
  dashSessions() {
    const S = this.allSessions();
    return `<div class="card"><h4>Všechny session <small>${S.length}</small></h4>${this.sessRows(S, false)}</div>`;
  },

  /* ---------- Obchody ---------- */
  dashTrades() {
    const S = this.allSessions(), D = this.dash;
    let T = [];
    for (const s of S) if (!D.filter || D.filter === s.id) T.push(...Stats.trades(s, this.beThr));
    T.sort((a, b) => b.closeTime - a.closeTime);
    const shown = T.slice(0, 1000);
    const f = (x, v) => v == null ? '—' : v.toFixed(x.session.settings.digits != null ? x.session.settings.digits : 2);
    const resB = r => r === 'win' ? '<span class="rb w">W</span>' : r === 'loss' ? '<span class="rb l">L</span>' : '<span class="rb b">BE</span>';
    return `<div class="card">
      <h4>Obchody <small>${T.length}${T.length > shown.length ? ' (zobrazeno 1000 nejnovějších)' : ''}</small>
        <select id="dFilter"><option value="">Všechny session</option>${S.map(s => `<option value="${s.id}"${D.filter === s.id ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select></h4>
      ${shown.length ? `<div class="tscroll"><table class="dtable"><tr><th></th><th>Session</th><th>Trh</th><th>Směr</th><th>Otevřeno</th><th>Zavřeno</th><th>Doba</th><th>Vstup</th><th>Výstup</th><th>Důvod</th><th>R</th><th>MAE</th><th>MFE</th><th>P/L</th><th>%</th><th>Poznámka</th></tr>
        ${shown.map(x => `<tr><td>${resB(x.res)}</td><td>${esc(x.session.name)}</td><td>${esc(x.symbol || x.session.symbol)}</td><td class="${x.side}">${x.side === 'buy' ? 'LONG' : 'SHORT'}</td>
          <td>${Util.fmtDate(x.openTime)}</td><td>${Util.fmtDate(x.closeTime)}</td><td>${Util.durFmt(x.dur)}</td><td>${f(x, x.entry)}</td><td>${f(x, x.exit)}</td><td>${esc(x.reason)}</td>
          <td class="${this.cls(x.r)}">${x.r == null ? '—' : x.r.toFixed(2)}</td><td>${x.maeR == null ? '—' : x.maeR.toFixed(2)}</td><td>${x.mfeR == null ? '—' : x.mfeR.toFixed(2)}</td>
          <td class="${this.cls(x.pnl)}"><b>${Util.smoney(x.pnl)}</b></td><td class="${this.cls(x.pct)}">${this.pctS(x.pct)}</td><td class="note">${esc(x.note || '')}</td></tr>`).join('')}
      </table></div>` : '<p class="muted">Zatím žádné uzavřené obchody.</p>'}</div>`;
  },

  /* ---------- Analytika ---------- */
  dashAnalytics() {
    const S = this.allSessions(), D = this.dash;
    if (!S.length) return this.dashOverview();
    let s = S.find(x => x.id === D.sid) || (this.s && S.find(x => x.id === this.s.id)) || S[0];
    D.sid = s.id;
    const a = Stats.analyze(s, this.beThr);
    const subs = [['perf', 'Výkonnost'], ['dd', 'Drawdown'], ['sim', 'Simulace']];
    let body = D.sub === 'dd' ? this.anDrawdown(s, a) : D.sub === 'sim' ? this.anSim(s, a) : this.anPerf(s, a);
    return `
      <div class="anbar">
        <select id="dSess">${S.map(x => `<option value="${x.id}"${x.id === s.id ? ' selected' : ''}>${esc(x.name)} · ${esc(x.symbol)}${x.finished ? ' ✓' : ''}</option>`).join('')}</select>
        <div class="seg">${subs.map(([id, n]) => `<button data-d="sub" data-v="${id}" class="${D.sub === id ? 'active' : ''}">${n}</button>`).join('')}</div>
        <div class="period"><span><small>Začátek</small>${s.startTime ? Util.fmtDate(s.startTime) : '—'}</span><span><small>Konec</small>${s.endTime ? Util.fmtDate(s.endTime) : 'Automaticky'}</span>
          <span><small>Stav</small>${s.finished ? '✓ Dokončeno' : `● Probíhá (${this.sessProgress(s).toFixed(0)} %)`}</span></div>
        <div class="spacer"></div>
        <button class="btn primary" data-d="open" data-v="${s.id}">${s.finished ? 'Otevřít graf' : '▶ Pokračovat'}</button>
      </div>
      ${!s.finished ? '<div class="note-run">Session ještě běží – statistiky jsou z uzavřených obchodů, otevřené pozice se nepočítají.</div>' : ''}
      ${body}`;
  },

  metricOf(sm, m) { return m === 'wr' ? (sm.wr || 0) : m === 'n' ? sm.n : m === 'avgR' ? (sm.avgR || 0) : sm.pnl; },
  metricFmt(m) { return m === 'wr' ? v => Math.round(v) + ' %' : m === 'n' ? v => String(Math.round(v)) : m === 'avgR' ? v => (+v).toFixed(2) + ' R' : v => Charts.short(v); },
  metricSel(key) {
    const opts = [['pnl', 'Celkový zisk / ztráta'], ['wr', 'Win rate'], ['n', 'Počet obchodů'], ['avgR', 'Průměrné R']];
    return `<select class="msel" data-metric="${key}">${opts.map(([v, n]) => `<option value="${v}"${this.dash.m[key] === v ? ' selected' : ''}>${n}</option>`).join('')}</select>`;
  },
  timeBars(groups, labels, key, h = 200) {
    const m = this.dash.m[key], fmt = this.metricFmt(m);
    const data = groups.map((sm, i) => ({
      label: labels[i], v: this.metricOf(sm, m),
      tip: `<b>${labels[i]}</b><br>P/L ${Util.smoney(sm.pnl)}<br>Win rate ${sm.wr == null ? '—' : sm.wr.toFixed(1) + ' %'}<br>Obchodů ${sm.n} (${sm.w} W / ${sm.l} L / ${sm.be} BE)<br>Prům. R ${this.rS(sm.avgR)}`,
    }));
    return this.mount(w => Charts.bars({ w, h, data, fmt, polar: m === 'pnl' || m === 'avgR', color: Charts.C.blue }), h);
  },

  anPerf(s, a) {
    const pnlPts = a.eq.map(p => p.v - a.start);
    const tips = a.eq.map((p, i) => i === 0 ? `<b>Start</b><br>${Util.money(a.start)}` :
      `<b>Obchod #${p.x.id}</b> ${p.x.side === 'buy' ? 'LONG' : 'SHORT'}<br>${Util.fmtDate(p.t)}<br>Výsledek ${Util.smoney(p.x.pnl)} (${this.pctS(p.x.pct)})<br>Kumulativně <b>${Util.smoney(p.v - a.start)}</b><br>Zůstatek ${Util.money(p.v)}`);
    const pcol = a.pnl >= 0 ? Charts.C.up : Charts.C.down;
    const kv = (k, v, c = '') => `<div class="kv"><span>${k}</span><b class="${c}">${v}</b></div>`;
    const box = (title, v1, k1, v2, k2, hint) => `<div class="card mini"><h4>${title}${hint ? ` <i class="hint" data-tip="${Charts.attr(hint)}">?</i>` : ''}</h4><div class="two"><div><b>${v1}</b><small>${k1}</small></div><div><b>${v2}</b><small>${k2}</small></div></div></div>`;
    const wl = (t, o, win) => `<div class="card"><h4><span class="sw" style="background:${win ? Charts.C.up : Charts.C.down}"></span>${t}</h4>
      ${kv(win ? 'Ziskových obchodů' : 'Ztrátových obchodů', o.n)}
      ${kv(win ? 'Nejlepší obchod' : 'Nejhorší obchod', this.pctS(o.best), this.cls(o.best))}
      ${kv('Průměr', this.pctS(o.avg), this.cls(o.avg))}
      ${kv('Průměrná doba', o.dur == null ? '—' : Util.durFmt(o.dur))}
      ${kv('Max. v řadě', o.maxStreak)}
      ${kv('Průměrně v řadě', o.n ? o.avgStreak.toFixed(1) : '—')}
    </div>`;
    const sideCol = { buy: Charts.C.blue, sell: Charts.C.orange };
    const sessCard = m => {
      const x = a.sess[m.id];
      return `<div class="card sess"><h4>${m.name}</h4>
        ${kv('Win rate', x.wr == null ? '—' : x.wr.toFixed(1) + ' %')}${kv('Obchodů', x.n)}${kv('Prům. RR', this.rS(x.avgR), this.cls(x.avgR))}${kv('Zisk', Util.smoney(x.pnl), this.cls(x.pnl))}</div>`;
    };
    const hours = Array.from({ length: 24 }, (_, i) => String(i));
    const pfPct = a.gp + a.gl > 0 ? a.gp / (a.gp + a.gl) * 100 : null;
    return `
      <div class="dgrid pnlrow">
        <div class="card"><h4>Zisk a ztráta v čase <small>kumulativně po uzavřených obchodech</small></h4>
          ${this.mount(w => Charts.lines({ w, h: 260, series: [{ v: pnlPts, color: pcol, fill: true }], base: 0, tips, fmt: Charts.short,
            xLabel: i => i === 0 ? 'start' : '#' + i, emptyMsg: 'Zatím žádné uzavřené obchody' }), 260)}</div>
        <div class="card kpis">
          <div class="big"><small>Celkový P/L</small><b class="${this.cls(a.pnlPct)}">${this.pctS(a.pnlPct)}</b><span class="${this.cls(a.pnl)}">${Util.smoney(a.pnl)}</span></div>
          ${kv('Zůstatek účtu', Util.money(a.balance))}
          ${kv('Win rate', a.wr == null ? '—' : a.wr.toFixed(1) + ' %')}
          ${kv('Obchodů (W / L)', `${a.n} <small>(${a.w} / ${a.l})</small>`)}
          ${kv('Breakeven obchodů', a.be)}
          <div class="kv"><span>Breakeven práh <i class="hint" data-tip="Obchod s výsledkem do ± tohoto % účtu se počítá jako breakeven (nezapočítává se do win rate).">?</i></span>
            <span class="inp"><input id="dBe" type="number" step="0.01" min="0" value="${this.beThr}"> %</span></div>
        </div>
      </div>
      <div class="dgrid g3">
        ${box('Průměrné RR', this.rS(a.avgRR), 'průměr ziskových', this.rS(a.maxRR), 'max RR', 'Skutečně dosažené R (zisk / počáteční riziko) u ziskových obchodů.')}
        ${box('Ideální RR', this.rS(a.idealAvg), 'průměrné ideální RR', this.rS(a.idealMax), 'max ideální RR', 'Kolik R šla cena maximálně ve tvůj prospěch během obchodu (MFE), bez ohledu na to, kde jsi vystoupil.')}
        ${box('Mohl být zisk / BE', a.could, 'ztrátových, které byly ≥ 1R v zisku', this.rS(a.couldMax), 'max ideální RR', 'Ztrátové obchody, u kterých cena předtím došla aspoň 1R v tvůj prospěch – šlo je zavřít v zisku nebo posunout SL na BE.')}
      </div>
      <div class="dgrid g2">
        <div class="card"><h4>Expectancy <small>${Util.smoney(a.exp)} na obchod</small></h4>
          ${this.mount(w => Charts.bars({ w, h: 170, polar: true, fmt: Charts.short, data: [
            { label: 'Prům. zisk', v: a.avgWin, tip: `<b>Průměrný zisk</b><br>${Util.money(a.avgWin)}` },
            { label: 'Prům. ztráta', v: a.avgLoss, tip: `<b>Průměrná ztráta</b><br>${Util.money(a.avgLoss)}` }] }), 170)}</div>
        <div class="card"><h4>Profit factor</h4>
          <div class="donutrow">${Charts.ring({ size: 150, thick: 12, pct: pfPct, color: Charts.C.up, center: a.pf == null ? '—' : a.pf === Infinity ? '∞' : a.pf.toFixed(2), sub: 'profit factor', tip: `Hrubý zisk ${Util.money(a.gp)}<br>Hrubá ztráta ${Util.money(a.gl)}` })}
            <div class="legend">${kv('Hrubý zisk', Util.money(a.gp), 'pos')}${kv('Hrubá ztráta', Util.money(a.gl), 'neg')}${kv('Čistý výsledek', Util.smoney(a.gp - a.gl), this.cls(a.gp - a.gl))}</div></div></div>
      </div>
      <div class="dgrid g2">${wl('Ziskové obchody', a.winners, true)}${wl('Ztrátové obchody', a.losers, false)}</div>
      <h3 class="sect">Výkonnost podle směru</h3>
      <div class="dgrid g3">
        <div class="card"><h4>Obchodů celkem</h4><div class="donutrow">${Charts.donut({ size: 140, center: a.n, sub: 'obchodů', parts: [
          { label: 'Long (buy)', v: a.side.buy.n, color: sideCol.buy }, { label: 'Short (sell)', v: a.side.sell.n, color: sideCol.sell }] })}
          <div class="legend"><div><i style="background:${sideCol.buy}"></i>Long <b>${a.side.buy.n}</b></div><div><i style="background:${sideCol.sell}"></i>Short <b>${a.side.sell.n}</b></div></div></div></div>
        <div class="card"><h4>Win rate · Long</h4><div class="donutrow">${Charts.ring({ pct: a.side.buy.wr, color: sideCol.buy, sub: `${a.side.buy.w} W / ${a.side.buy.l} L` })}
          <div class="legend">${kv('P/L', Util.smoney(a.side.buy.pnl), this.cls(a.side.buy.pnl))}${kv('Prům. R', this.rS(a.side.buy.avgR))}</div></div></div>
        <div class="card"><h4>Win rate · Short</h4><div class="donutrow">${Charts.ring({ pct: a.side.sell.wr, color: sideCol.sell, sub: `${a.side.sell.w} W / ${a.side.sell.l} L` })}
          <div class="legend">${kv('P/L', Util.smoney(a.side.sell.pnl), this.cls(a.side.sell.pnl))}${kv('Prům. R', this.rS(a.side.sell.avgR))}</div></div></div>
      </div>
      <h3 class="sect">Výkonnost podle seance <small>podle času vstupu: NY 8–17 NY, Londýn 8–16:30 Londýn, jinak Asie</small></h3>
      <div class="dgrid g3">${Stats.SESSIONS.map(sessCard).join('')}</div>
      <h3 class="sect">Výkonnost podle času <small>čas vstupu, pásmo ${Util.tzShort()}</small></h3>
      <div class="card"><h4>Podle hodiny ${this.metricSel('hour')}</h4>${this.timeBars(a.byHour, hours, 'hour')}</div>
      <div class="dgrid g2">
        <div class="card"><h4>Podle dne v týdnu ${this.metricSel('day')}</h4>${this.timeBars(a.byDay, Stats.DAYS, 'day', 180)}</div>
        <div class="card"><h4>Podle měsíce ${this.metricSel('month')}</h4>${this.timeBars(a.byMonth, Stats.MONTHS, 'month', 180)}</div>
      </div>
      <h3 class="sect">Kalendář výkonnosti</h3>
      ${this.calendar(a)}`;
  },

  calendar(a) {
    const keys = Object.keys(a.daily).sort();
    let ym = this.dash.cal;
    if (!ym) { const k = keys[keys.length - 1]; ym = k ? k.slice(0, 7) : (() => { const d = Util.D(Date.now() / 1000); return `${d.getUTCFullYear()}-${Util.pad2(d.getUTCMonth() + 1)}`; })(); this.dash.cal = ym; }
    const [y, m] = ym.split('-').map(Number);
    const first = new Date(Date.UTC(y, m - 1, 1)), nd = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const lead = (first.getUTCDay() + 6) % 7;
    let h = `<div class="card cal"><h4><button class="btn" data-d="cal" data-v="-1">‹</button> ${Stats.MONTHS[m - 1]} ${y} <button class="btn" data-d="cal" data-v="1">›</button>`;
    let mp = 0, mn = 0; for (const k of keys) if (k.startsWith(ym)) { mp += a.daily[k].pnl; mn += a.daily[k].n; }
    h += ` <small>měsíc: <b class="${this.cls(mp)}">${Util.smoney(mp)}</b> · ${mn} obchodů</small></h4><div class="calgrid">`;
    h += [...Stats.DAYS, 'Týden'].map(d => `<div class="chd">${d}</div>`).join('');
    let day = 1 - lead, wk = 0, wkn = 0;
    while (day <= nd) {
      for (let c = 0; c < 7; c++, day++) {
        if (day < 1 || day > nd) { h += '<div class="cd out"></div>'; continue; }
        const k = `${ym}-${Util.pad2(day)}`, x = a.daily[k];
        if (x) { wk += x.pnl; wkn += x.n; }
        h += `<div class="cd${x ? (x.pnl > 0 ? ' up' : x.pnl < 0 ? ' dn' : ' flat') : ''}"${x ? Charts.tip(`<b>${day}. ${m}. ${y}</b><br>${Util.smoney(x.pnl)}<br>${x.n} obchodů · ${x.w} W / ${x.l} L / ${x.be} BE`) : ''}><span class="dn0">${day}</span>${x ? `<b>${Charts.short(x.pnl)}</b><small>${x.n} obch.</small>` : ''}</div>`;
      }
      h += `<div class="cd wk"><b class="${this.cls(wk)}">${wkn ? Charts.short(wk) : '—'}</b><small>${wkn ? wkn + ' obch.' : ''}</small></div>`;
      wk = 0; wkn = 0;
    }
    return h + '</div></div>';
  },

  anDrawdown(s, a) {
    const pct = this.dash.ddUnit === '%';
    const v = a.eq.map(p => pct ? p.ddPct : p.dd);
    const tips = a.eq.map((p, i) => `<b>${i === 0 ? 'Start' : 'Po obchodu #' + p.x.id}</b><br>${Util.fmtDate(p.t)}<br>Drawdown ${Util.money(p.dd)} (${p.ddPct.toFixed(2)} %)<br>Equity ${Util.money(p.v)}`);
    const tile = (k, v, sub, hint) => `<div class="tile"><span>${k}${hint ? ` <i class="hint" data-tip="${Charts.attr(hint)}">?</i>` : ''}</span><b>${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
    const labels = ['0.0', '0.1', '0.2', '0.3', '0.4', '0.5', '0.6', '0.7', '0.8', '0.9', '1.0', '≥1.1'];
    const hist = a.maeHist.map((n, i) => ({ label: labels[i], v: n, tip: `<b>MAE ${labels[i]} R</b><br>${n} obchodů` }));
    return `
      <div class="card"><h4>Drawdown na equity
        <span class="seg small"><button data-d="ddu" data-v="$" class="${pct ? '' : 'active'}">$</button><button data-d="ddu" data-v="%" class="${pct ? 'active' : ''}">%</button></span></h4>
        ${this.mount(w => Charts.lines({ w, h: 240, series: [{ v, color: Charts.C.down, fill: true, fillTo: 0 }], zero: true, tips,
          fmt: pct ? (x => (+x).toFixed(1) + ' %') : Charts.short, xLabel: i => i === 0 ? 'start' : '#' + i, emptyMsg: 'Zatím žádné uzavřené obchody' }), 240)}</div>
      <div class="tiles">
        ${tile('Max. drawdown', pct ? a.maxDDPct.toFixed(2) + ' %' : Util.money(a.maxDD), pct ? Util.money(a.maxDD) : a.maxDDPct.toFixed(2) + ' %', 'Největší pokles equity od předchozího maxima (po uzavřených obchodech).')}
        ${tile('Prům. drawdown na equity', pct ? a.avgDDPct.toFixed(2) + ' %' : Util.money(a.avgDD), `z ${a.ddFreq} poklesů`, 'Průměrná hloubka jednotlivých poklesů equity.')}
        ${tile('Doba zotavení', a.recDays == null ? '—' : a.recDays.toFixed(1) + ' dní', a.recMax == null ? 'zatím žádné zotavení' : `nejdéle ${a.recMax.toFixed(1)} dní`, 'Průměrný čas trhu (replaye) od vrcholu equity do nového vrcholu.')}
        ${tile('Četnost drawdownů', a.ddFreq, a.n ? `${(a.ddFreq / a.n * 100).toFixed(0)} poklesů na 100 obchodů` : '', 'Kolikrát equity spadla pod předchozí maximum.')}
      </div>
      <div class="dgrid g2">
        <div class="card"><h4>Maximum Adverse Excursion (MAE) <small>jak daleko proti tobě šla cena, v R</small></h4>
          ${this.mount(w => Charts.bars({ w, h: 210, data: hist, color: Charts.C.blue, fmt: x => String(Math.round(x)), emptyMsg: 'Žádné obchody se stop lossem' }), 210)}</div>
        <div class="card"><h4>Drawdown ziskových obchodů <small>MAE v R u obchodů, které skončily v zisku</small></h4>
          <div class="three">
            <div><small>Prům. drawdown</small><b>${this.rS(a.wMaeAvg)}</b></div>
            <div><small>Min. drawdown</small><b>${this.rS(a.wMaeMin)}</b></div>
            <div><small>Max. drawdown</small><b>${this.rS(a.wMaeMax)}</b></div>
          </div>
          <p class="muted small">Pomáhá nastavit stop loss: pokud ziskové obchody téměř nikdy nejdou proti tobě víc než např. 0,5 R, můžeš zkusit těsnější SL.</p></div>
      </div>`;
  },

  anSim(s, a) {
    const mc = this.dash.mc, pcts = a.tr.map(x => x.pct);
    if (pcts.length < 5) return `<div class="card"><h4>Monte Carlo simulace</h4><p class="muted">Simulace potřebuje aspoň 5 uzavřených obchodů (teď ${pcts.length}).</p></div>`;
    if (!mc.n) mc.n = Math.max(pcts.length, 50);
    const key = `${s.id}|${s.history.length}|${mc.n}|${mc.sims}|${mc.ruin}|${this.beThr}`;
    if (this._mcKey !== key) { this._mc = Stats.monteCarlo(pcts, mc.n, mc.sims, mc.ruin); this._mcKey = key; }
    const r = this._mc, b = r.bands;
    const toRet = v => v - 100, fmtP = x => (x > 0 ? '+' : '') + (+x).toFixed(1) + ' %';
    const tips = b.map((q, i) => `<b>Po ${i} obchodech</b><br>95 %: ${fmtP(toRet(q.p95))}<br>75 %: ${fmtP(toRet(q.p75))}<br>Medián: <b>${fmtP(toRet(q.p50))}</b><br>25 %: ${fmtP(toRet(q.p25))}<br>5 %: ${fmtP(toRet(q.p5))}`);
    // histogram konečných výsledků
    const fin = Array.from(r.finals, toRet), lo = fin[0], hi = fin[fin.length - 1], nb = 20, step = (hi - lo) / nb || 1;
    const hist = Array.from({ length: nb }, (_, i) => ({ a: lo + i * step, n: 0 }));
    for (const f of fin) hist[Math.min(nb - 1, Math.floor((f - lo) / step))].n++;
    const tile = (k, v, sub, c = '') => `<div class="tile"><span>${k}</span><b class="${c}">${v}</b>${sub ? `<small>${sub}</small>` : ''}</div>`;
    const bal = v => Util.money(a.start * (1 + v / 100));
    return `
      <div class="card"><h4>Monte Carlo simulace <small>${mc.sims}× náhodně zamíchané (s opakováním) výsledky tvých ${pcts.length} obchodů v % účtu</small></h4>
        <div class="mcform">
          <label>Počet obchodů<input id="mcN" type="number" min="5" max="2000" step="1" value="${mc.n}"></label>
          <label>Počet simulací<select id="mcS">${[500, 1000, 2000, 5000].map(n => `<option${n === mc.sims ? ' selected' : ''}>${n}</option>`).join('')}</select></label>
          <label>Hranice „ruin“ (drawdown %)<input id="mcR" type="number" min="1" max="100" step="1" value="${mc.ruin}"></label>
        </div>
        ${this.mount(w => Charts.lines({ w, h: 280, base: 0, tips, fmt: fmtP, xLabel: i => String(i),
          band: { lo: b.map(q => toRet(q.p5)), hi: b.map(q => toRet(q.p95)), color: Charts.C.blue, opacity: 0.12 },
          series: [
            ...r.samples.slice(0, 20).map(p => ({ v: p.map(toRet), color: Charts.C.axis, width: 1, opacity: 0.25 })),
            { v: b.map(q => toRet(q.p25)), color: Charts.C.blue, width: 1, dash: '4 3' },
            { v: b.map(q => toRet(q.p75)), color: Charts.C.blue, width: 1, dash: '4 3' },
            { v: b.map(q => toRet(q.p50)), color: Charts.C.blue, width: 2.5 },
          ].reverse() }), 280)}
        <div class="legend row"><div><i style="background:${Charts.C.blue}"></i>Medián</div><div><i class="dash" style="border-color:${Charts.C.blue}"></i>25.–75. percentil</div><div><i style="background:${Charts.C.blue};opacity:.3"></i>5.–95. percentil</div><div><i style="background:${Charts.C.axis};opacity:.5"></i>ukázkové průběhy</div></div>
      </div>
      <div class="tiles">
        ${tile('Medián výsledku', fmtP(r.ret.p50), bal(r.ret.p50), this.cls(r.ret.p50))}
        ${tile('Horší případ (5 %)', fmtP(r.ret.p5), bal(r.ret.p5), this.cls(r.ret.p5))}
        ${tile('Lepší případ (95 %)', fmtP(r.ret.p95), bal(r.ret.p95), this.cls(r.ret.p95))}
        ${tile('Pravděpodobnost zisku', r.probProfit.toFixed(1) + ' %', `po ${mc.n} obchodech`)}
        ${tile('Max. drawdown (medián)', r.dd.p50.toFixed(1) + ' %', `95 % simulací pod ${r.dd.p95.toFixed(1)} %`)}
        ${tile('Riziko ruinu', r.ruinProb.toFixed(1) + ' %', `drawdown ≥ ${mc.ruin} %`, r.ruinProb > 5 ? 'neg' : '')}
      </div>
      <div class="card"><h4>Rozdělení konečných výsledků</h4>
        ${this.mount(w => Charts.bars({ w, h: 190, polar: false, fmt: x => String(Math.round(x)),
          data: hist.map(x => ({ label: fmtP(x.a + step / 2), v: x.n, color: x.a + step / 2 >= 0 ? Charts.C.up : Charts.C.down, tip: `<b>${fmtP(x.a)} až ${fmtP(x.a + step)}</b><br>${x.n} simulací (${(x.n / mc.sims * 100).toFixed(1)} %)` })) }), 190)}</div>`;
  },

  /* ---------- události ---------- */
  async dashAction(d, v) {
    const D = this.dash;
    switch (d) {
      case 'tab': D.tab = v; break;
      case 'sub': D.sub = v; break;
      case 'back': this.hideDash(); if (this.s) { this.refresh(); this.chart.requestRender(); } return;
      case 'new': this.showSessions(); return;
      case 'cloud': Cloud.showLogin(); return;
      case 'data': await this.showSessions(); const det = document.querySelector('#modal .datasec'); if (det) { det.open = true; det.scrollIntoView(); } return;
      case 'an': D.tab = 'analytics'; if (D.sid !== v) { D.cal = null; D.mc.n = 0; } D.sid = v; break;
      case 'open': {
        const s = this.loadSessions().find(x => x.id === v);
        try { if (this.s) this.saveNow(); await this.openSession(s); } catch (e) { this.toast(e.message, 'bad'); }
        return;
      }
      case 'dup': {
        const list = this.loadSessions(), s = list.find(x => x.id === v); if (!s) break;
        const c = JSON.parse(JSON.stringify(s)); c.id = 's' + Date.now().toString(36); c.name += ' (kopie)'; c.updated = Date.now(); c.timeSpent = 0; c.timeLog = {};
        list.push(c); this.saveSessions(list); break;
      }
      case 'del': {
        const list = this.loadSessions(), s = list.find(x => x.id === v); if (!s) break;
        if (!confirm(`Smazat session „${s.name}“ včetně historie obchodů?`)) return;
        this.saveSessions(list.filter(x => x.id !== v));
        if (this.s && this.s.id === v) { this.s = null; this.chart.setSource(null, -1, null, 5); localStorage.removeItem('fxr.last'); }
        break;
      }
      case 'ddu': D.ddUnit = v; break;
      case 'cal': { const [y, m] = D.cal.split('-').map(Number), dt = new Date(Date.UTC(y, m - 1 + +v, 1)); D.cal = `${dt.getUTCFullYear()}-${Util.pad2(dt.getUTCMonth() + 1)}`; break; }
      default: return;
    }
    this.renderDash();
  },
  bindDash() {
    Charts.bindTips();
    const el = $('dash');
    el.onclick = e => { const b = e.target.closest('[data-d]'); if (b && !b.disabled) this.dashAction(b.dataset.d, b.dataset.v); };
    el.addEventListener('change', e => {
      const t = e.target, D = this.dash;
      if (t.id === 'dFilter') D.filter = t.value;
      else if (t.id === 'dSess') { D.sid = t.value; D.cal = null; D.mc.n = 0; }
      else if (t.id === 'dBe') { const v = parseFloat(t.value); if (!(v >= 0)) return; this.beThr = v; localStorage.setItem('fxr.beThr', v); }
      else if (t.dataset.metric) D.m[t.dataset.metric] = t.value;
      else if (t.id === 'mcN') D.mc.n = Math.max(5, Math.min(2000, parseInt(t.value) || 50));
      else if (t.id === 'mcS') D.mc.sims = +t.value;
      else if (t.id === 'mcR') D.mc.ruin = Math.max(1, Math.min(100, parseFloat(t.value) || 20));
      else return;
      this.renderDash();
    });
    el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') e.target.blur(); });
    let rt = null;
    window.addEventListener('resize', () => { if (this.dashHidden()) return; clearTimeout(rt); rt = setTimeout(() => this.runMounts(), 120); });
  },
});

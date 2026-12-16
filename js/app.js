'use strict';
/* ===== Aplikace: session, replay, obchodní engine, UI ===== */

const $ = id => document.getElementById(id);
const esc = Util.esc;

const App = {
  ds: null, s: null, tfd: null, k: -1, partial: null,
  playing: false, timer: null, saveTimer: null, tab: 'positions',
  tk: { side: 'buy', type: 'market', entry: null, slOn: true, sl: 20, tpOn: true, tp: 40, sizeMode: 'risk', size: 1, preview: true },

  async init() {
    try { await DB.open(); } catch (e) { alert('IndexedDB není dostupná: ' + e); }
    // cloud: přihlášení kódem (na pozadí), nebo nabídka přihlášení
    if (typeof Cloud !== 'undefined' && Cloud.init()) {
      const code = localStorage.getItem(Cloud.KEY);
      if (code) Cloud.connect(code, false).catch(e => { console.error(e); this.toast('Cloud: ' + e.message, 'bad'); });
      else if (!localStorage.getItem(Cloud.OFF)) setTimeout(() => Cloud.showLogin(), 50);
    }
    this.chart = new Chart($('chartWrap'), this);
    this.initSplit();
    this.initFavs();
    this.initSplitDiv();
    this.setMagnet(localStorage.getItem('fxr.magnet') || '');
    this.bindUI();
    this.bindDash();
    this.startTimeTracking();
    const last = localStorage.getItem('fxr.last');
    const sess = this.loadSessions().find(x => x.id === last);
    // poslední session se načte na pozadí, jako první se ukáže přehled
    if (sess) { try { await this.openSession(sess); } catch (e) { console.error(e); } }
    this.showDash('overview');
    // svíčky z webu: na novém PC se stáhnou samy, jinak se jen doplní nové
    setTimeout(() => this.syncServerData(false), 1500);
  },

  /* ---------- session úložiště ---------- */
  loadSessions() { try { return JSON.parse(localStorage.getItem('fxr.sessions') || '[]'); } catch { return []; } },
  sessSig(s) { const { updated, datasetId, ...rest } = s; return s.id + JSON.stringify(rest); },
  saveSessions(list) {
    localStorage.setItem('fxr.sessions', JSON.stringify(list));
    if (typeof Cloud !== 'undefined' && Cloud.code) Cloud.queue(list);
  },
  /**
   * Data k session. Na jiném PC mají data jiné id (importují se zvlášť) – pak se vezme sada stejného trhu,
   * která pokrývá čas session (přednost mají dlouhá data z HistData).
   */
  metaFor(s, metas = this._metas || []) {
    const exact = metas.find(m => m.id === s.datasetId);
    if (exact) return exact;
    const t = s.curTime || s.startTime || 0;
    const same = metas.filter(m => (this.metaInst(m) || {}).id === s.symbol);
    const score = m => (m.from <= t && m.to >= t ? 2 : 0) + (m.src === 'histdata' ? 1 : 0);
    return same.sort((a, b) => score(b) - score(a) || b.n - a.n)[0] || null;
  },
  /** Cloud přinesl změněné session z jiného zařízení. */
  async onCloudChange(ids) {
    if (this.s && ids.includes(this.s.id)) {
      const r = this.loadSessions().find(x => x.id === this.s.id);
      if (!r) { this.s = null; this.chart.setSource(null, -1, null, 5); localStorage.removeItem('fxr.last'); }
      else if ((r.updated || 0) > (this.s.updated || 0)) {
        const wasDash = !this.dashHidden();
        try { await this.openSession(r); this.toast('Session byla změněna na jiném zařízení – načtena nejnovější verze'); } catch (e) { console.error(e); }
        if (wasDash) await this.showDash();
        return;
      }
    }
    if (!this.dashHidden()) this.renderDash();
  },
  saveNow() {
    if (!this.s || !this.ds) return;
    clearTimeout(this.saveTimer);
    this.s.curTime = this.ds.t[this.s.cur];
    // ukládá (a posílá do cloudu) jen skutečnou změnu – jinak by si dvě zařízení session přehazovala dokola
    const sig = this.sessSig(this.s);
    if (sig === this._savedSig) return;
    this._savedSig = sig;
    this.s.updated = Date.now();
    const list = this.loadSessions();
    const i = list.findIndex(x => x.id === this.s.id);
    if (i >= 0) list[i] = this.s; else list.push(this.s);
    try { this.saveSessions(list); } catch (e) { this.toast('Uložení selhalo: ' + e.message, 'bad'); }
  },
  /** Počítá čas strávený backtestingem (jen když je okno vidět a uživatel je aktivní). */
  startTimeTracking() {
    this.lastAct = Date.now();
    const mark = () => { this.lastAct = Date.now(); };
    for (const ev of ['mousedown', 'keydown', 'wheel']) document.addEventListener(ev, mark, { passive: true });
    setInterval(() => {
      const s = this.s;
      if (!s || document.hidden || !this.dashHidden() || (!this.playing && Date.now() - this.lastAct > 120000)) return;
      const day = new Date(); const key = `${day.getFullYear()}-${Util.pad2(day.getMonth() + 1)}-${Util.pad2(day.getDate())}`;
      s.timeSpent = (s.timeSpent || 0) + 10;
      s.timeLog = s.timeLog || {}; s.timeLog[key] = (s.timeLog[key] || 0) + 10;
      this.scheduleSave();
    }, 10000);
  },
  scheduleSave() { clearTimeout(this.saveTimer); this.saveTimer = setTimeout(() => this.saveNow(), 500); },

  async openSession(s) {
    this.stop();
    const metas = await DB.listMeta();
    const meta = this.metaFor(s, metas);
    if (!meta) throw new Error(this.isWeb()
      ? (this._srvBusy ? `Data ${s.symbol} se právě stahují z webu – počkej chvilku a zkus to znovu.` : `Na tomto počítači chybí data ${s.symbol}. Klikni na 🗂 Data → ☁ Zkontrolovat nová data z webu.`)
      : `Na tomto počítači chybí data ${s.symbol}. Načti je přes 🗂 Data → 📁 Načíst celou složku data.`);
    s.datasetId = meta.id;
    const newTo = !(s.dataTo >= meta.to);
    if (newTo) s.dataTo = meta.to; // konec dat – pro průběh session i na PC bez dat
    if (!this.ds || this.ds.meta.id !== meta.id || this.ds.meta.n !== meta.n || this.ds.meta.to !== meta.to) this.ds = await Data.load(meta);
    this.s = s;
    if (s.curTime) { const i = Data.lowerBound(this.ds.t, s.curTime); if (i < this.ds.n) s.cur = i; }
    s.cur = Math.max(0, Math.min(s.cur, this.ds.n - 1));
    for (const p of s.positions) { const i = Data.lowerBound(this.ds.t, p.openTime); if (i < this.ds.n) p.openBar = i; }
    if (!s.startTime) s.startTime = s.history.length ? Math.min(this.ds.t[s.cur], s.history[0].openTime) : this.ds.t[s.cur];
    if (s.finished && s.cur < this.endIdx()) s.finished = false; // automatický konec + nová data → jde pokračovat
    localStorage.setItem('fxr.last', s.id);
    const tfs = Data.availableTFs(this.ds);
    if (!tfs.find(t => t.id === s.tf)) s.tf = tfs[Math.min(2, tfs.length - 1)].id;
    this.buildTfButtons();
    this.chart.selected = null; this.chart.creating = null; this.chart.off = 10; this.chart.auto = true;
    $('symLabel').textContent = s.symbol;
    $('tkSym').textContent = s.symbol;
    $('sessName').textContent = s.name + (s.strategy ? ' · ' + s.strategy : '');
    this.applyUnits();
    this.tk.entry = null; this.tk.type = 'market';
    this.syncTicketInputs();
    this.setTF(s.tf);
    this.hideModal();
    this.hideDash();
    this._savedSig = this.sessSig(s);
    if (newTo) { this._savedSig = null; this.scheduleSave(); }
    Data.prewarm(this.ds, ['M5', 'M15', 'M30', 'H1', 'H4', 'D1', 'W1', ...this.tfFavs()]);
  },

  tfFavs() {
    try { const v = JSON.parse(localStorage.getItem('fxr.tfFavs')); if (Array.isArray(v)) return v; } catch { }
    return ['M1', 'M5', 'M15', 'H1', 'H4', 'D1'];
  },
  buildTfButtons() {
    const tfs = this.ds ? Data.availableTFs(this.ds) : TFS, favs = this.tfFavs(), cur = this.s && this.s.tf;
    const shown = tfs.filter(t => favs.includes(t.id) || t.id === cur);
    $('tfFav').innerHTML = shown.map(t => `<button data-tf="${t.id}" class="${t.id === cur ? 'active' : ''}${favs.includes(t.id) ? '' : ' tmp'}">${t.label}</button>`).join('');
    $('tfButtons').innerHTML = tfs.map(t => `<button data-tf="${t.id}" class="${t.id === cur ? 'active' : ''}"><span>${t.label}</span><i data-fav="${t.id}" class="${favs.includes(t.id) ? 'on' : ''}" title="Oblíbený – zobrazit v liště">${favs.includes(t.id) ? '★' : '☆'}</i></button>`).join('');
  },
  toggleTfFav(id) {
    let f = this.tfFavs();
    f = f.includes(id) ? f.filter(x => x !== id) : [...f, id];
    f.sort((a, b) => TFS.findIndex(t => t.id === a) - TFS.findIndex(t => t.id === b));
    localStorage.setItem('fxr.tfFavs', JSON.stringify(f));
    this.buildTfButtons();
  },

  setTF(id) {
    this.tfd = Data.getTF(this.ds, id);
    this.s.tf = id;
    this.stepTf = id; this.updateStepLbl();
    this.buildTfButtons();
    this.refresh();
    this.scheduleSave();
  },

  digits() { const st = this.s.settings; return st.digits != null ? st.digits : Util.digits(st.pipSize); },
  isFut() { return this.s && this.s.settings.kind === 'fut'; },
  /** Mikro kontrakt k e-mini (1 mikro = 1/10 velkého: MNQ 2 $/bod, MES 5 $/bod). */
  microSym() { return this.s && ({ NQ: 'MNQ', ES: 'MES' })[this.s.symbol] || null; },
  isMicro() { return !!(this.s && this.s.settings.micro && this.microSym()); },
  // NQ/ES: velikost jde po 1/10 kontraktu = 1 mikro (MNQ/MES), pozice se skládá z velkých + mikro kontraktů
  lotStep() { return this.microSym() ? 0.1 : (this.s && this.s.settings.step) || 0.01; },
  fmtLots(v) { return this.microSym() ? this.lotsTxt(v) : this.lotStep() >= 1 ? String(Math.round(v)) : v.toFixed(2); },
  sizeWord() { return this.microSym() ? '' : this.isFut() ? 'kontr.' : 'lotu'; },
  /** Rozklad velikosti na velké a mikro kontrakty: 2.3 → 2 velké + 3 mikro. */
  splitLots(v) { const tenth = Math.round(v * 10); return { big: Math.floor(tenth / 10), micro: tenth % 10 }; },
  /** Velikost pozice s jednotkou, např. „2 NQ + 3 MNQ“, „7 MNQ“, „1 NQ“. */
  lotsTxt(v, micro) {
    const ms = this.microSym();
    if (!ms) return String(+(+v).toFixed(2));
    if (micro) return `${Math.round(v * 10)} ${ms}`;
    const { big, micro: mi } = this.splitLots(v), parts = [];
    if (big) parts.push(`${big} ${this.s.symbol}`);
    if (mi) parts.push(`${mi} ${ms}`);
    return parts.join(' + ') || `0 ${this.s.symbol}`;
  },
  /** Komise pozice: velké kontrakty svůj poplatek, mikro kontrakty vlastní poplatek za kus. */
  comm(p) {
    const ms = this.microSym();
    if (!ms) return this.s.settings.commission * p.lots;
    const mi = INSTRUMENTS.find(i => i.id === ms), mc = mi ? mi.commission : 1.2;
    if (p.micro) return mc * Math.round(p.lots * 10);
    const sp = this.splitLots(p.lots);
    return this.s.settings.commission * sp.big + mc * sp.micro;
  },
  setMicro(on) {
    if (!this.s || !this.microSym()) return;
    const tk = this.tk, wasLots = tk.sizeMode === 'lots' ? this.ticketLots() : null;
    this.s.settings.micro = !!on;
    if (wasLots) tk.size = on ? Math.round(wasLots * 10) : Math.max(1, Math.round(wasLots));
    this.applyUnits(); $('tkSize').value = tk.size;
    this.updateTicket(); this.chart.requestRender(); this.scheduleSave();
  },
  applyUnits() {
    const fut = this.isFut();
    for (const el of document.querySelectorAll('.unit')) el.textContent = fut ? 'body' : 'pips';
    $('tkLotsBtn').textContent = fut ? 'Kontrakty' : 'Loty';
    for (const id of ['tkSl', 'tkTp']) $(id).step = fut ? '0.25' : '0.1';
    $('tkSize').step = this.tk.sizeMode === 'lots' ? (this.isMicro() ? '1' : String(this.lotStep())) : '0.1';
    const ms = this.microSym();
    $('tkMicroRow').classList.toggle('hidden', !ms || this.tk.sizeMode !== 'lots');
    if (ms) { $('tkMicro').checked = this.isMicro(); $('tkMicroLbl').textContent = `Zadávat ručně v ${ms} (1/10 ${this.s.symbol})`; }
    if (fut) $('tkLotsBtn').textContent = this.isMicro() ? ms : 'Kontrakty';
  },
  rp(p) { return +p.toFixed(this.digits()); },
  pip() { return this.s.settings.pipSize; },
  spread() { return this.s.settings.spreadPips * this.s.settings.pipSize; },
  bid() { return this.ds.c[this.s.cur]; },
  ask() { return this.rp(this.ds.c[this.s.cur] + this.spread()); },
  now() { return this.ds.t[this.s.cur]; },

  refresh(full = true) {
    const ds = this.ds, s = this.s, tf = this.tfd;
    const k = Data.bucketIndex(tf, s.cur);
    const st = Data.bucketStart(tf, k);
    let h = -Infinity, l = Infinity;
    for (let j = st; j <= s.cur; j++) { if (ds.h[j] > h) h = ds.h[j]; if (ds.l[j] < l) l = ds.l[j]; }
    this.k = k;
    this.partial = { o: ds.o[st], h, l, c: ds.c[s.cur] };
    this.chart.setSource(tf, k, this.partial, this.digits());
    if (this.split) this.refreshPeer();
    this.updateTop();
    this.updateTicket();
    this.updateAccount();
    if (full) this.renderTab();
  },

  /* ---------- replay ---------- */
  updateStepLbl() { const l = $('stepTfLbl'); if (l) l.textContent = tfLabel(this.stepTf || (this.s && this.s.tf) || 'M1'); },
  step(mode) {
    const ds = this.ds, s = this.s;
    if (!s) return;
    if (s.cur >= this.endIdx()) { this.finishSession(); return; }
    if (s.finished) s.finished = false; // byla přidána nová data → pokračuje se
    let target;
    if (mode === 'base') target = s.cur + 1;
    else {
      const sid = this.stepTf && Data.availableTFs(ds).some(t => t.id === this.stepTf) ? this.stepTf : s.tf;
      const tf = sid === s.tf ? this.tfd : Data.getTF(ds, sid), k = Data.bucketIndex(tf, s.cur), end = Data.bucketEnd(ds, tf, k);
      target = s.cur < end ? end : Data.bucketEnd(ds, tf, k + 1);
    }
    this.advanceTo(target);
  },
  advanceTo(target) {
    const s = this.s;
    const end = this.endIdx();
    target = Math.min(target, end);
    for (let j = s.cur + 1; j <= target; j++) {
      s.cur = j;
      if (s.orders.length || s.positions.length) this.processBar(j);
    }
    this.lastAct = Date.now();
    this.refresh();
    this.scheduleSave();
    if (s.cur >= end) this.finishSession();
  },
  /** Index posledního baru session: vlastní konec, jinak poslední dostupná data. */
  endIdx() {
    const ds = this.ds, s = this.s;
    if (!s.endTime) return ds.n - 1;
    return Math.max(0, Math.min(ds.n - 1, Data.lowerBound(ds.t, s.endTime) - 1));
  },
  /** Konec session: otevřené pozice se zavřou za trh, čekající příkazy zruší a ukáže se analytika. */
  finishSession(manual) {
    const s = this.s; if (!s) return;
    this.stop();
    const wasDone = s.finished;
    if (s.positions.length) for (const p of [...s.positions]) this.closePosition(p, p.side === 'buy' ? this.bid() : this.ask(), s.cur, 'Konec session');
    s.orders = [];
    s.finished = true;
    if (manual) s.endTime = this.clock();
    if (!wasDone) s.finishedAt = Date.now();
    this.saveNow(); this.refresh();
    this.toast(wasDone ? 'Session je dokončená – konec období' : '🏁 Session dokončena', 'info');
    this.showDash('analytics', s.id);
  },
  /* ---------- čas a skoky na seance ---------- */
  MARKET_SESSIONS: [
    { id: 'asia', short: 'Asie', name: 'Asijská seance (Tokio)', tz: 'Asia/Tokyo', from: [9, 0], to: [15, 0], color: '#ab47bc' },
    { id: 'london', short: 'Londýn', name: 'Londýnská seance', tz: 'Europe/London', from: [8, 0], to: [16, 30], color: '#29b6f6' },
    { id: 'ny', short: 'New York', name: 'Newyorská seance', tz: 'America/New_York', from: [8, 0], to: [17, 0], color: '#ffa726' },
    { id: 'rth', short: 'RTH', name: 'NY otevření akcií (cash open)', tz: 'America/New_York', from: [9, 30], to: [16, 0], color: '#ef5350' },
  ],
  SKIPS: [
    { label: 'Asijská seance', sess: 'asia', tz: 'Asia/Tokyo', h: 9, m: 0 },
    { label: 'Londýnská seance', sess: 'london', tz: 'Europe/London', h: 8, m: 0 },
    { label: 'Newyorská seance', sess: 'ny', tz: 'America/New_York', h: 8, m: 0 },
    { label: 'NY open 9:30 (RTH)', sess: 'rth', tz: 'America/New_York', h: 9, m: 30 },
    { label: 'NY close 16:00', sess: 'rth', tz: 'America/New_York', h: 16, m: 0 },
    { label: 'Nový obchodní den (CME 18:00 NY)', tz: 'America/New_York', h: 18, m: 0 },
  ],
  /** "Aktuální čas" replaye = konec posledního odehraného baru. */
  clock() { return this.ds.t[this.s.cur] + this.ds.baseSec; },
  openSessions(t) {
    return this.MARKET_SESSIONS.filter(ms => {
      const d = Util.D(t, ms.tz), wd = d.getUTCDay();
      if (wd === 0 || wd === 6) return false;
      const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
      return mins >= ms.from[0] * 60 + ms.from[1] && mins < ms.to[0] * 60 + ms.to[1];
    });
  },
  /** Nejbližší čas (UTC) po "teď", kdy je v pásmu tz hodina h:m a v datech pro ten den existují bary. */
  nextOcc(tz, h, m, minAhead = 0) {
    const ds = this.ds, now = this.clock(), d0 = Util.D(now, tz);
    for (let k = 0; k < 20; k++) {
      const cand = Util.fromLocal(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate() + k, h, m, tz);
      if (cand <= now + minAhead) continue;
      const i = Data.lowerBound(ds.t, cand);
      if (i >= ds.n) return null;
      if (ds.t[i] - cand > 2 * 3600) continue; // ten den nejsou data (víkend / svátek)
      return cand;
    }
    return null;
  },
  /** Přehraje vše až do času cand (poslední bar uzavřený nejpozději v cand). */
  skipToTime(cand, label) {
    if (!this.s) return;
    if (cand == null || isNaN(cand)) { this.toast('Tento čas už v datech není', 'bad'); return; }
    const target = Data.lowerBound(this.ds.t, cand - this.ds.baseSec + 1) - 1;
    if (target <= this.s.cur) { this.toast('Skákat lze jen dopředu (zpět by to bylo podvádění 🙂)'); return; }
    this.stop();
    this.advanceTo(target);
    this.toast(`⏩ ${label}: ${Util.fmtDateDay(this.clock())} ${Util.tzShort()}`, 'info');
  },
  whenLabel(cand) {
    if (cand == null) return 'v datech už není';
    const now = this.clock(), a = Util.D(now), b = Util.D(cand);
    const days = Math.round((Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) - Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())) / 86400000);
    const day = days === 0 ? 'dnes' : days === 1 ? 'zítra' : Util.DAYS[b.getUTCDay()] + ' ' + b.getUTCDate() + '.' + (b.getUTCMonth() + 1) + '.';
    return `${day} ${Util.fmtTime(cand)} ${Util.tzShort()}`;
  },
  renderSkipMenu() {
    const menu = $('skipMenu');
    this._skipC = [];
    let h = '<div class="mlabel">Začátek seance</div>';
    this.SKIPS.forEach((sk, i) => {
      const c = this.nextOcc(sk.tz, sk.h, sk.m); this._skipC[i] = c;
      const ms = this.MARKET_SESSIONS.find(x => x.id === sk.sess);
      h += `<button class="mi" data-skip="${i}"${c == null ? ' disabled' : ''}><span><i class="dot" style="background:${ms ? ms.color : '#777'}"></i>${sk.label}</span><small>${this.whenLabel(c)}</small></button>`;
    });
    const d = Util.D(this.clock());
    const nextDay = this.nextOcc(Util.TZ, d.getUTCHours(), d.getUTCMinutes(), 12 * 3600);
    this._skipRel = [this.clock() + 3600, this.clock() + 4 * 3600, nextDay];
    h += `<div class="msep"></div><div class="mlabel">Posun</div>
      <button class="mi" data-rel="0"><span>+1 hodina</span><small>${this.whenLabel(this._skipRel[0])}</small></button>
      <button class="mi" data-rel="1"><span>+4 hodiny</span><small>${this.whenLabel(this._skipRel[1])}</small></button>
      <button class="mi" data-rel="2"${nextDay == null ? ' disabled' : ''}><span>Další obchodní den (stejný čas)</span><small>${this.whenLabel(nextDay)}</small></button>
      <div class="msep"></div><div class="mlabel">Na datum a čas (${Util.tzShort()})</div>
      <div class="mrow"><input type="datetime-local" id="jumpDate" value="${Util.toInput(this.clock())}"><button class="btn primary" id="btnJump">Jít</button></div>
      <div class="msep"></div><div class="mlabel">Session · konec ${this.s.endTime ? Util.fmtDate(this.s.endTime) : 'automaticky (konec dat)'}</div>
      <button class="mi" data-end="1"><span>🏁 Ukončit session teď a ukázat statistiky</span><small></small></button>`;
    menu.innerHTML = h;
  },
  toggleSkipMenu(force, anchor) {
    const menu = $('skipMenu');
    const show = force !== undefined ? force : menu.classList.contains('hidden');
    if (show && !this.s) return;
    if (show) {
      this.renderSkipMenu();
      const r = (anchor || $('btnSkip')).getBoundingClientRect();
      menu.classList.remove('hidden');
      menu.style.top = (r.bottom + menu.offsetHeight + 8 > window.innerHeight ? Math.max(4, r.top - menu.offsetHeight - 6) : r.bottom + 4) + 'px';
      menu.style.left = Math.max(4, Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)) + 'px';
    } else menu.classList.add('hidden');
  },
  jump() {
    if (!this.s) return;
    const t = Util.fromInput($('jumpDate').value);
    if (isNaN(t)) { this.toast('Zadej datum'); return; }
    this.toggleSkipMenu(false);
    this.skipToTime(t, 'Datum');
  },
  /* ---------- kontextové menu grafu (pravé tlačítko) ---------- */
  showChartMenu(cx, cy, price, drawing) {
    if (!this.s) return;
    this.toggleSkipMenu(false);
    const d = this.digits(), inst = getInstrument(this.s.symbol), tick = this.s.settings.tick || (inst && inst.tick) || 0;
    const p = tick ? this.rp(Math.round(price / tick) * tick) : this.rp(price);
    const ps = p.toFixed(d), lots = this.ticketLots() || this.lotStep(), ls = this.fmtLots(lots);
    const buyType = p < this.ask() ? 'limit' : 'stop', sellType = p > this.bid() ? 'limit' : 'stop';
    const nDraw = this.s.drawings.length;
    const items = [
      ['⟲', 'Reset zobrazení grafu', 'Alt + R', () => this.chart.resetView()],
      ['A', 'Automatické měřítko ceny', 'A', () => { this.chart.auto = true; this.onAutoChanged(); this.chart.requestRender(); }, this.chart.auto],
      '-',
      ['⧉', `Kopírovat cenu ${ps}`, '', () => { navigator.clipboard && navigator.clipboard.writeText(ps); this.toast('Zkopírováno: ' + ps, 'info'); }],
      ['—', `Horizontální čára na ${ps}`, '', () => this.chart.addDrawing({ type: 'hline', p: [{ t: this.clock(), price: p }] })],
      ['↦', `Horizontální paprsek od teď na ${ps}`, 'J', () => this.chart.addDrawing({ type: 'hray', p: [{ t: this.clock(), price: p }] })],
      '-',
      ['▲', `Koupit ${ls} ${this.s.symbol} @ ${ps} ${buyType}`, 'Alt + Shift + B', () => this.quickOrder('buy', buyType, p, lots)],
      ['▼', `Prodat ${ls} ${this.s.symbol} @ ${ps} ${sellType}`, 'Alt + Shift + S', () => this.quickOrder('sell', sellType, p, lots)],
      ['✎', `Připravit příkaz na ${ps}…`, '', () => { const tk = this.tk; tk.src = null; tk.preview = true; tk.entry = p; tk.type = (tk.side === 'buy') === (p < this.ask()) ? 'limit' : 'stop'; this.updateTicket(); this.chart.requestRender(); $('tkSubmit').focus(); }],
      '-',
    ];
    if (drawing) items.push(['✕', 'Smazat vybranou kresbu', 'Del', () => this.chart.deleteSelected()]);
    items.push(['🗑', nDraw ? `Smazat všechny kresby (${nDraw})` : 'Žádné kresby', '', () => { this.s.drawings = []; this.chart.selected = null; this.onSelectDrawing(null); this.onDrawingsChanged(); }, false, !nDraw]);
    items.push('-', ...this.splitItems());
    items.push('-', ['📊', 'Statistiky této session', '', () => this.showDash('analytics', this.s.id)], ['⌂', 'Přehled a session…', '', () => this.showDash('overview')]);
    this.showMenu(items, cx, cy);
    this._menuPrice = p;
  },
  splitItems() {
    const o = this.peerSymbol() || 'ES';
    return [
      ['▣', 'Jeden graf', '', () => this.setSplit(''), !this.split],
      ['◫', `Vedle sebe (+ ${o})`, '', () => this.setSplit('h'), this.split === 'h'],
      ['⊟', `Pod sebou (+ ${o})`, '', () => this.setSplit('v'), this.split === 'v'],
    ];
  },
  showMenu(items, cx, cy) {
    this._menuActs = [];
    $('chartMenu').innerHTML = items.map(it => {
      if (it === '-') return '<div class="msep"></div>';
      const i = this._menuActs.push(it[3]) - 1;
      return `<button class="mi${it[4] ? ' checked' : ''}" data-i="${i}"${it[5] ? ' disabled' : ''}><span><b class="ic">${it[0]}</b>${esc(it[1])}</span><small>${it[2]}</small></button>`;
    }).join('');
    const m = $('chartMenu');
    m.classList.remove('hidden');
    m.style.left = Math.max(4, Math.min(cx, window.innerWidth - m.offsetWidth - 6)) + 'px';
    m.style.top = Math.max(4, Math.min(cy, window.innerHeight - m.offsetHeight - 6)) + 'px';
  },
  hideChartMenu() { const m = $('chartMenu'); if (m) m.classList.add('hidden'); },
  quickOrder(side, type, price, lots) {
    const s = this.s, pip = this.pip(), tk = this.tk, dir = side === 'buy' ? 1 : -1;
    s.orders.push({
      id: s.nextId++, side, type, price, lots, time: this.now(), micro: this.isMicro() || undefined,
      sl: tk.slOn && tk.sl > 0 ? this.rp(price - dir * tk.sl * pip) : null,
      tp: tk.tpOn && tk.tp > 0 ? this.rp(price + dir * tk.tp * pip) : null,
    });
    this.toast(`Příkaz ${side.toUpperCase()} ${type.toUpperCase()} ${this.fmtLots(lots)} @ ${price.toFixed(this.digits())} zadán (SL/TP podle tiketu)`, 'info');
    this.refresh(); this.scheduleSave();
  },

  setTZ(tz) {
    Util.TZ = tz; localStorage.setItem('fxr.tz', tz);
    if (this.s) { this.refresh(); this.chart.requestRender(); }
  },
  togglePlay() { this.playing ? this.stop() : this.play(); },
  play() {
    if (!this.s) return;
    this.stop();
    this.playing = true; $('btnPlay').textContent = '⏸'; $('btnPlay').classList.add('on');
    this.timer = setInterval(() => this.step('tf'), 1000 / +$('speed').value);
  },
  stop() {
    this.playing = false; clearInterval(this.timer);
    const b = $('btnPlay'); if (b) { b.textContent = '▶'; b.classList.remove('on'); }
  },

  /* ---------- obchodní engine ---------- */
  money(side, entry, exit, lots) {
    const st = this.s.settings;
    return (side === 'buy' ? exit - entry : entry - exit) / st.pipSize * st.pipValue * lots;
  },
  floating(p) {
    const exit = p.side === 'buy' ? this.bid() : this.ask();
    return this.money(p.side, p.entry, exit, p.lots) - this.comm(p);
  },

  processBar(j) {
    const ds = this.ds, s = this.s, sp = this.spread();
    const o = ds.o[j], h = ds.h[j], l = ds.l[j];
    // čekající příkazy
    if (s.orders.length) {
      const keep = [];
      for (const ord of s.orders) {
        let fill = null;
        if (ord.side === 'buy') {
          if (ord.type === 'limit' && l + sp <= ord.price) fill = Math.min(ord.price, o + sp);
          if (ord.type === 'stop' && h + sp >= ord.price) fill = Math.max(ord.price, o + sp);
        } else {
          if (ord.type === 'limit' && h >= ord.price) fill = Math.max(ord.price, o);
          if (ord.type === 'stop' && l <= ord.price) fill = Math.min(ord.price, o);
        }
        if (fill === null) { keep.push(ord); continue; }
        this.openPosition({ side: ord.side, lots: ord.lots, entry: this.rp(fill), sl: ord.sl, tp: ord.tp }, j, `${ord.type.toUpperCase()} vyplněn`);
      }
      s.orders = keep;
    }
    // otevřené pozice – SL / TP
    for (const p of [...s.positions]) {
      const fresh = p.openBar === j;
      let exit = null, reason = null;
      // nejlepší / nejhorší cena během obchodu (MFE / MAE)
      const fav = p.side === 'buy' ? h - p.entry : p.entry - (l + sp);
      const adv = p.side === 'buy' ? p.entry - l : (h + sp) - p.entry;
      if (p.side === 'buy') {
        if (!fresh && p.sl != null && o <= p.sl) { exit = o; reason = 'SL'; }
        else if (!fresh && p.tp != null && o >= p.tp) { exit = o; reason = 'TP'; }
        else if (p.sl != null && l <= p.sl) { exit = p.sl; reason = 'SL'; }
        else if (p.tp != null && h >= p.tp) { exit = p.tp; reason = 'TP'; }
      } else {
        const ao = o + sp, ah = h + sp, al = l + sp;
        if (!fresh && p.sl != null && ao >= p.sl) { exit = ao; reason = 'SL'; }
        else if (!fresh && p.tp != null && ao <= p.tp) { exit = ao; reason = 'TP'; }
        else if (p.sl != null && ah >= p.sl) { exit = p.sl; reason = 'SL'; }
        else if (p.tp != null && al <= p.tp) { exit = p.tp; reason = 'TP'; }
      }
      if (exit === null) { if (!fresh) { p.mfe = Math.max(p.mfe || 0, fav); p.mae = Math.max(p.mae || 0, adv); } }
      else {
        const dist = p.side === 'buy' ? exit - p.entry : p.entry - exit;
        if (dist >= 0) { p.mfe = Math.max(p.mfe || 0, Math.min(fav, dist)); if (!fresh) p.mae = Math.max(p.mae || 0, adv); }
        else { p.mae = Math.max(p.mae || 0, Math.min(adv, -dist)); if (!fresh) p.mfe = Math.max(p.mfe || 0, fav); }
        // SL posunutý na/za vstup = BE / trailing
        if (reason === 'SL' && this.money(p.side, p.entry, p.sl, 1) >= 0) reason = 'SL (BE/trail)';
        this.closePosition(p, this.rp(exit), j, reason);
      }
    }
  },

  openPosition(o, bar, why) {
    const s = this.s;
    const p = {
      id: s.nextId++, side: o.side, lots: o.lots, entry: o.entry, sl: o.sl, tp: o.tp, initSl: o.sl,
      openTime: this.ds.t[bar], openBar: bar,
      risk: o.sl != null ? Math.abs(this.money(o.side, o.entry, o.sl, o.lots)) : null,
    };
    if (o.micro != null ? o.micro : this.isMicro()) p.micro = true;
    s.positions.push(p);
    this.toast(`${why || 'Otevřeno'}: ${p.side === 'buy' ? 'BUY' : 'SELL'} ${this.lotsTxt(p.lots, p.micro)} @ ${p.entry.toFixed(this.digits())}`, 'info');
    return p;
  },

  closePosition(p, price, bar, reason) {
    const s = this.s;
    const pnl = this.money(p.side, p.entry, price, p.lots) - this.comm(p);
    s.balance += pnl;
    const move = p.side === 'buy' ? price - p.entry : p.entry - price;
    const mfe = Math.max(p.mfe || 0, move, 0), mae = Math.max(p.mae || 0, -move, 0);
    const rd = p.initSl != null ? Math.abs(p.entry - p.initSl) : 0;
    s.history.push({
      id: p.id, side: p.side, lots: p.lots, micro: p.micro || undefined, entry: p.entry, exit: price, sl: p.initSl, tp: p.tp,
      openTime: p.openTime, closeTime: this.ds.t[bar] + this.ds.baseSec,
      pips: move / this.pip(),
      pnl, r: p.risk ? pnl / p.risk : null, reason, balance: s.balance, note: '',
      mfe, mae, mfeR: rd ? mfe / rd : null, maeR: rd ? mae / rd : null, symbol: s.symbol,
    });
    s.positions = s.positions.filter(x => x !== p);
    this.toast(`${reason}: #${p.id} ${Util.smoney(pnl)}`, pnl >= 0 ? 'good' : 'bad');
  },

  closeManual(id) {
    const p = this.s.positions.find(x => x.id === id); if (!p) return;
    this.closePosition(p, p.side === 'buy' ? this.bid() : this.ask(), this.s.cur, 'Ručně');
    this.refresh(); this.scheduleSave();
  },
  closeAll() {
    for (const p of [...this.s.positions]) this.closePosition(p, p.side === 'buy' ? this.bid() : this.ask(), this.s.cur, 'Ručně');
    this.refresh(); this.scheduleSave();
  },
  breakEven(id) {
    const p = this.s.positions.find(x => x.id === id); if (!p) return;
    p.sl = p.entry; this.refresh(); this.scheduleSave();
  },
  cancelOrder(id) {
    this.s.orders = this.s.orders.filter(o => o.id !== id); this.refresh(); this.scheduleSave();
  },

  /* ---------- tiket ---------- */
  ticketEntry() {
    const tk = this.tk;
    if (tk.type === 'market') return tk.side === 'buy' ? this.ask() : this.bid();
    if (tk.entry == null) this.defaultEntry();
    return tk.entry;
  },
  defaultEntry() {
    const tk = this.tk, pip = this.pip();
    const ref = tk.side === 'buy' ? this.ask() : this.bid();
    const dir = (tk.side === 'buy') === (tk.type === 'limit') ? -1 : 1;
    tk.entry = this.rp(ref + dir * 10 * pip);
  },
  /** Zaokrouhlení ceny na tick instrumentu. */
  rt(p) {
    const inst = getInstrument(this.s.symbol), tick = this.s.settings.tick || (inst && inst.tick) || 0;
    return tick ? this.rp(Math.round(p / tick) * tick) : this.rp(p);
  },
  ticketLevels() {
    const tk = this.tk, e = this.ticketEntry(), dir = tk.side === 'buy' ? 1 : -1, pip = this.pip();
    if (tk.lock) {
      // SL/TP drží pevné cenové úrovně (z nákresu), vzdálenost v bodech se dopočítá od aktuálního vstupu
      if (tk.lock.sl != null) tk.sl = this.roundPips(Math.abs(e - tk.lock.sl) / pip);
      if (tk.lock.tp != null) tk.tp = this.roundPips(Math.abs(tk.lock.tp - e) / pip);
      return { entry: e, sl: tk.slOn ? tk.lock.sl : null, tp: tk.tpOn ? tk.lock.tp : null };
    }
    return {
      entry: e,
      sl: tk.slOn && tk.sl > 0 ? this.rp(e - dir * tk.sl * pip) : null,
      tp: tk.tpOn && tk.tp > 0 ? this.rp(e + dir * tk.tp * pip) : null,
    };
  },
  ticketLots() {
    const tk = this.tk;
    if (tk.lock) this.ticketLevels();
    const step = this.lotStep();
    if (tk.sizeMode === 'lots') return this.lotsFromSize();
    if (!tk.slOn) return null;
    return this.lotsForSl(tk.sl);
  },
  /** Ruční velikost: v mikro režimu se zadává počet MNQ/MES (interně 1/10 velkého kontraktu). */
  lotsFromSize() {
    const tk = this.tk, step = this.lotStep();
    if (!(tk.size > 0)) return null;
    if (this.isMicro()) return Math.max(1, Math.round(tk.size)) / 10;
    if (this.microSym()) return Math.max(1, Math.round(tk.size));
    return Math.max(step, Math.round(tk.size / step) * step);
  },
  lotsForSl(slPips) {
    const tk = this.tk, step = this.lotStep();
    if (tk.sizeMode === 'lots') return this.lotsFromSize();
    if (!(slPips > 0) || !(tk.size > 0)) return null;
    const risk = this.s.balance * tk.size / 100;
    if (this.microSym()) {
      // nejbližší možná velikost po mikro kontraktech (min. 1 mikro), např. 2.34 NQ → 2 NQ + 3 MNQ
      const tenth = Math.max(1, Math.round(risk / (slPips * this.s.settings.pipValue) * 10));
      return tenth / 10;
    }
    const lots = Math.floor(risk / (slPips * this.s.settings.pipValue) / step + 1e-9) * step;
    // ani 1 kontrakt/minimální lot se do zadaného rizika nevejde → nic (nesmí se tiše zvednout riziko)
    if (lots < step - 1e-9) return null;
    return +lots.toFixed(2);
  },
  roundPips(v) { const q = this.isFut() ? 4 : 10; return Math.round(v * q) / q; },

  /* ---------- nákres Long/Short pozice ---------- */
  isPosTool(d) { return d && (d.type === 'long' || d.type === 'short'); },
  posToolInfo(d) {
    const e = d.p[0].price, side = d.type === 'long' ? 'buy' : 'sell', pip = this.pip(), u = this.isFut() ? 'b' : 'p';
    const slP = this.roundPips(Math.abs(e - d.sl) / pip), tpP = this.roundPips(Math.abs(d.tp - e) / pip);
    const lots = this.lotsForSl(slP);
    const lossM = lots ? Math.abs(this.money(side, e, d.sl, lots)) : null, winM = lots ? Math.abs(this.money(side, e, d.tp, lots)) : null;
    return {
      tp: `Cíl: ${tpP} ${u}${winM != null ? ' · +' + Util.money(winM) : ''}`,
      sl: `Stop: ${slP} ${u}${lossM != null ? ' · −' + Util.money(lossM) : ''}`,
      mid: `${d.type.toUpperCase()}${lots ? ' · ' + this.fmtLots(lots) + ' ' + this.sizeWord() : (this.tk.sizeMode === 'risk' ? ' · riziko nestačí na 1 ' + this.sizeWord() : '')} · R:R ${slP ? (tpP / slP).toFixed(2) : '—'}`,
    };
  },
  /** Převezme hodnoty z nakresleného Long/Short do tiketu. */
  loadFromPosTool(d) {
    if (!this.s || !this.isPosTool(d)) return;
    const tk = this.tk, pip = this.pip();
    const inst = getInstrument(this.s.symbol), tick = this.s.settings.tick || (inst && inst.tick) || 0;
    const entry = tick ? this.rp(Math.round(d.p[0].price / tick) * tick) : this.rp(d.p[0].price);
    tk.side = d.type === 'long' ? 'buy' : 'sell';
    const ref = tk.side === 'buy' ? this.ask() : this.bid();
    const near = Math.abs(entry - ref) <= Math.max(this.spread(), 2 * pip * (this.isFut() ? 0.25 : 0.1));
    if (near) { tk.type = 'market'; tk.entry = null; }
    else { tk.type = (tk.side === 'buy') === (entry < ref) ? 'limit' : 'stop'; tk.entry = entry; }
    tk.slOn = true; tk.tpOn = true;
    tk.sl = this.roundPips(Math.abs(entry - d.sl) / pip);
    tk.tp = this.roundPips(Math.abs(d.tp - entry) / pip);
    tk.src = d.id;
    this.updateTicket();
  },
  /** Zruší držení pevných úrovní SL/TP – zůstanou aktuální vzdálenosti v bodech. */
  unlockLevels() { if (this.tk.lock) { this.ticketLevels(); this.tk.lock = null; } },
  /** Tlačítko „Zadat příkaz +“ na Long/Short nákresu: otevře panel příkazu s vstupem, SL a TP z nákresu. */
  placeFromPosTool(d, quiet) {
    if (!this.s || !this.isPosTool(d)) return;
    const tk = this.tk; tk.placed = d.id;
    tk.lock = null; this.loadFromPosTool(d);
    tk.src = null; tk.preview = true;
    // SL/TP drží přesně nakreslené úrovně (i když se vstup za trh posune)
    tk.lock = { sl: this.rt(d.sl), tp: this.rt(d.tp) };
    if (quiet) { this.updateTicket(); return; }
    this.showOrderPanel(true);
    this.updateTicket(); this.chart.requestRender();
    const lv = this.ticketLevels(), dg = this.digits();
    this.toast(`Převzato z nákresu: ${tk.type === 'market' ? 'za trh' : tk.type.toUpperCase() + ' @ ' + lv.entry.toFixed(dg)} · SL ${lv.sl.toFixed(dg)} · TP ${lv.tp.toFixed(dg)} – potvrď „${$('tkSubmit').textContent}“`, 'info');
    $('tkSubmit').focus();
  },
  /* ---------- vzhled grafu: barvy svíček a pozadí ---------- */
  COLOR_KEYS: [['bg', 'Pozadí'], ['grid', 'Mřížka'], ['up', 'Rostoucí svíčka'], ['down', 'Klesající svíčka'], ['wickUp', 'Knot rostoucí'], ['wickDown', 'Knot klesající'], ['text', 'Text os']],
  COLOR_PRESETS: {
    'Výchozí': {},
    'Černé (FX Replay)': { bg: '#000000', grid: '#111317', up: '#26a69a', down: '#ef5350' },
    'TradingView světlé': { bg: '#ffffff', grid: '#f0f3fa', text: '#131722', up: '#089981', down: '#f23645' },
    'Modro-bílé': { bg: '#0b0e14', grid: '#151a23', up: '#e8eaed', down: '#2962ff', wickUp: '#e8eaed', wickDown: '#2962ff' },
    'Monochrom': { bg: '#000000', grid: '#121212', up: '#ffffff', down: '#5c5c5c', wickUp: '#bdbdbd', wickDown: '#5c5c5c' },
  },
  saveColors() {
    const diff = {};
    for (const [k] of this.COLOR_KEYS) if (COL[k] !== COL_DEF[k]) diff[k] = COL[k];
    localStorage.setItem('fxr.colors', JSON.stringify(diff));
    this.chart.requestRender(); if (this.chart2) this.chart2.requestRender();
  },
  setColor(k, v) { COL[k] = v || COL_DEF[k]; this.saveColors(); this.renderColors(); },
  applyColorPreset(name) {
    for (const [k] of this.COLOR_KEYS) COL[k] = COL_DEF[k];
    Object.assign(COL, this.COLOR_PRESETS[name] || {});
    this.saveColors(); this.renderColors();
  },
  renderColors() {
    const hex = v => /^#[0-9a-f]{6}$/i.test(v || '') ? v : '#000000';
    $('colorPanel').innerHTML = `<div class="cphead">Vzhled grafu</div>` +
      this.COLOR_KEYS.map(([k, n]) => {
        const v = COL[k], wick = k.startsWith('wick');
        return `<label class="cprow"><span>${n}</span>${wick && !v ? '<small>= tělo</small>' : ''}<input type="color" data-col="${k}" value="${hex(v || (k === 'wickUp' ? COL.up : COL.down))}">${wick && v ? `<button data-clear="${k}" title="Stejná barva jako tělo svíčky">✕</button>` : ''}</label>`;
      }).join('') +
      `<div class="cphead">Předvolby</div><div class="cppre">${Object.keys(this.COLOR_PRESETS).map(p => `<button data-preset="${p}">${p}</button>`).join('')}</div>`;
  },
  toggleColors() {
    const p = $('colorPanel');
    if (!p.classList.contains('hidden')) { p.classList.add('hidden'); return; }
    this.renderColors(); p.classList.remove('hidden');
    const r = $('railSettings').getBoundingClientRect();
    p.style.left = (r.left - p.offsetWidth - 8) + 'px';
    p.style.top = Math.max(8, r.bottom - p.offsetHeight) + 'px';
  },
  showOrderPanel(show) {
    if (!this.layout) return;
    this.layout.sideHidden = show === undefined ? !this.layout.sideHidden : !show;
    this.applyLayout();
    requestAnimationFrame(() => { this.chart.resize && this.chart.resize(); this.chart.requestRender(); });
  },
  showBottom(tab) {
    const lay = this.layout;
    if (tab && (lay.bottomCollapsed || this.tab !== tab)) { lay.bottomCollapsed = false; this.tab = tab; }
    else lay.bottomCollapsed = !lay.bottomCollapsed;
    this.applyLayout(); this.renderTab();
    requestAnimationFrame(() => { this.chart.resize && this.chart.resize(); this.chart.requestRender(); if (this.tab === 'stats') this.drawEquity && this.drawEquity(); });
  },
  /** Rozsah zobrazení jako 1D / 5D / 1M … – nastaví šířku svíček, aby se období vešlo do grafu. */
  setRange(r) {
    if (!this.s || !this.tfd) return;
    const ch = this.chart, tfSec = (this.tfd.sec || Data.tfSeconds && Data.tfSeconds(this.s.tf) || 60);
    const days = { '1D': 1, '5D': 5, '1M': 30, '3M': 91, '6M': 182, '1Y': 365 }[r];
    const bars = r === 'ALL' ? ch.k + 1 : Math.max(10, Math.round(days * 86400 / tfSec * (this.isFut() ? 23 / 24 : 1) * 5 / 7));
    ch.bw = Math.max(1.5, Math.min(60, (ch.plotW - 40) / Math.max(10, bars)));
    ch.off = 3; ch.auto = true; this.onAutoChanged(); ch.syncPeer && ch.syncPeer(); ch.requestRender();
  },
  quickTrade(side) {
    if (!this.s) return;
    const q = parseFloat($('qQty').value);
    if (!(q > 0)) { this.toast('Zadej počet kontraktů / lotů', 'bad'); return; }
    const tk = this.tk, keep = { side: tk.side, type: tk.type, sizeMode: tk.sizeMode, size: tk.size, lock: tk.lock, entry: tk.entry };
    tk.side = side; tk.type = 'market'; tk.sizeMode = 'lots'; tk.size = q; tk.lock = null; tk.entry = null;
    this.submitTicket();
    Object.assign(tk, { sizeMode: keep.sizeMode, size: keep.size });
    this.applyUnits && this.applyUnits(); this.updateTicket();
  },
  onSelectDrawing(d) {
    const tk = this.tk;
    if (this.isPosTool(d)) return; // hodnoty se převezmou až tlačítkem „Zadat příkaz +“
    tk.placed = null;
    if (!tk.src) return;
    // kliknutí mimo nákres: vstup za aktuální cenu, SL a TP zůstanou na nakreslených úrovních
    const old = this.s.drawings.find(x => x.id === tk.src);
    tk.src = null;
    if (old && this.isPosTool(old)) {
      tk.side = old.type === 'long' ? 'buy' : 'sell';
      tk.type = 'market'; tk.entry = null; tk.slOn = true; tk.tpOn = true;
      tk.lock = { sl: this.rt(old.sl), tp: this.rt(old.tp) }; tk.preview = true;
    }
    this.updateTicket(); this.chart.requestRender();
  },

  submitTicket() {
    if (!this.s) return;
    const s = this.s, tk = this.tk;
    const lv = this.ticketLevels(), lots = this.ticketLots();
    if (!lots) { this.toast(tk.sizeMode === 'risk' ? (tk.slOn && tk.sl > 0 ? `Při riziku ${tk.size} % se nevejde ani 1 ${this.isFut() ? 'kontrakt' : 'lot'} – zmenši SL nebo zvyš riziko` : 'Pro velikost podle rizika nastav stop loss') : 'Zadej velikost v lotech', 'bad'); return; }
    const up = tk.side === 'buy';
    if (lv.sl != null && (up ? lv.sl >= lv.entry : lv.sl <= lv.entry)) { this.toast(`Stop loss musí být ${up ? 'pod' : 'nad'} vstupem – cena už je za ním`, 'bad'); return; }
    if (lv.tp != null && (up ? lv.tp <= lv.entry : lv.tp >= lv.entry)) { this.toast(`Take profit musí být ${up ? 'nad' : 'pod'} vstupem – cena už je za ním`, 'bad'); return; }
    tk.lock = null;
    if (tk.type === 'market') {
      this.openPosition({ side: tk.side, lots, entry: lv.entry, sl: lv.sl, tp: lv.tp }, s.cur, 'Market');
    } else {
      const ref = tk.side === 'buy' ? this.ask() : this.bid(), buy = tk.side === 'buy';
      if (tk.type === 'limit' && (buy ? lv.entry >= ref : lv.entry <= ref)) { this.toast(`Limit musí být ${buy ? 'pod' : 'nad'} aktuální cenou (jinak použij Stop)`, 'bad'); return; }
      if (tk.type === 'stop' && (buy ? lv.entry <= ref : lv.entry >= ref)) { this.toast(`Stop musí být ${buy ? 'nad' : 'pod'} aktuální cenou (jinak použij Limit)`, 'bad'); return; }
      s.orders.push({ id: s.nextId++, side: tk.side, type: tk.type, price: lv.entry, sl: lv.sl, tp: lv.tp, lots, time: this.now(), micro: this.isMicro() || undefined });
      this.toast(`Příkaz ${tk.side.toUpperCase()} ${tk.type.toUpperCase()} ${lots} @ ${lv.entry.toFixed(this.digits())} zadán`, 'info');
      tk.entry = null; tk.type = 'market';
    }
    tk.preview = false; // po zadání obchodu náhled zmizí (znovu ho ukáže klik na Market/Limit/Stop)
    this.syncTicketInputs();
    this.refresh(); this.scheduleSave();
  },

  syncTicketInputs() {
    const tk = this.tk;
    $('tkBuy').classList.toggle('active', tk.side === 'buy');
    $('tkSell').classList.toggle('active', tk.side === 'sell');
    for (const b of $('tkType').children) b.classList.toggle('active', b.dataset.v === tk.type);
    for (const b of $('tkSizeMode').children) b.classList.toggle('active', b.dataset.v === tk.sizeMode);
    $('tkSizeLbl').textContent = tk.sizeMode === 'risk' ? 'Riziko (% účtu)' : (this.isMicro() ? 'Počet ' + this.microSym() : this.isFut() ? 'Kontrakty' : 'Loty');
    $('tkSlOn').checked = tk.slOn; $('tkTpOn').checked = tk.tpOn; $('tkPreview').checked = tk.preview;
    const setv = (id, v) => { const el = $(id); if (document.activeElement !== el) el.value = v; };
    setv('tkSl', tk.sl); setv('tkTp', tk.tp); setv('tkSize', tk.size);
    if (this.s && tk.type !== 'market') setv('tkEntry', this.ticketEntry().toFixed(this.digits()));
  },

  updateTicket() {
    if (!this.s) return;
    const tk = this.tk, d = this.digits();
    $('tkBid').textContent = this.bid().toFixed(d);
    $('tkAsk').textContent = this.ask().toFixed(d);
    $('rowEntry').style.display = tk.type === 'market' ? 'none' : '';
    const srcD = tk.src && this.chart.selected && this.chart.selected.id === tk.src ? this.chart.selected : null;
    if (!srcD) tk.src = null;
    $('tkSrc').classList.toggle('hidden', !srcD && !tk.lock);
    if (!srcD && tk.lock) $('tkSrc').innerHTML = `📌 SL a TP drží úrovně z nákresu: SL <b>${tk.lock.sl.toFixed(this.digits())}</b> · TP <b>${tk.lock.tp.toFixed(this.digits())}</b> <button class="unlock" title="Uvolnit – SL/TP zase v bodech od vstupu (Esc)">✕</button>`;
    if (srcD) $('tkSrc').innerHTML = `📐 Hodnoty převzaty z nákresu <b>${srcD.type.toUpperCase()}</b>${tk.type === 'market' ? ' (za trh)' : ` (${tk.type.toUpperCase()})`}`;
    this.syncTicketInputs();
    const lv = this.ticketLevels(), lots = this.ticketLots();
    $('tkSlPrice').textContent = lv.sl != null ? '→ ' + lv.sl.toFixed(d) : '';
    $('tkTpPrice').textContent = lv.tp != null ? '→ ' + lv.tp.toFixed(d) : '';
    let html = '';
    if (lots) {
      const risk = lv.sl != null ? Math.abs(this.money(tk.side, lv.entry, lv.sl, lots)) : null;
      const rew = lv.tp != null ? Math.abs(this.money(tk.side, lv.entry, lv.tp, lots)) : null;
      html += `<div><span>Velikost</span><b>${this.fmtLots(lots)} ${this.sizeWord()}</b></div>`;
      if (risk != null) html += `<div><span>Riziko</span><b class="neg">${Util.money(risk)} (${(risk / this.s.balance * 100).toFixed(2)} %)</b></div>`;
      if (rew != null) html += `<div><span>Zisk při TP</span><b class="pos">${Util.money(rew)}</b></div>`;
      if (risk && rew) html += `<div><span>R:R</span><b>1 : ${(rew / risk).toFixed(2)}</b></div>`;
    } else if (tk.sizeMode === 'risk' && lv.sl != null && tk.size > 0) {
      const one = Math.abs(this.money(tk.side, lv.entry, lv.sl, this.lotStep()));
      html = `<div class="muted">Riziko ${tk.size} % (${Util.money(this.s.balance * tk.size / 100)}) nestačí ani na 1 ${this.isFut() ? 'kontrakt' : 'min. lot'} – ten by riskoval <b class="neg">${Util.money(one)}</b> (${(one / this.s.balance * 100).toFixed(2)} %). Zmenši SL, zvyš riziko, nebo zvol kontrakty ručně.${this.microSym() && !this.isMicro() ? ` <button class="btn primary microgo" data-micro="1">Přepnout na ${this.microSym()}</button>` : ''}</div>`;
    } else html = `<div class="muted">${tk.sizeMode === 'risk' ? 'Nastav SL pro výpočet velikosti' : 'Zadej loty'}</div>`;
    $('tkSummary').innerHTML = html;
    for (const b of $('tkRiskChips').children) b.classList.toggle('active', tk.sizeMode === 'risk' && +b.dataset.v === +tk.size);
    const sub = $('tkSubmit');
    const verb = tk.side === 'buy' ? 'Koupit' : 'Prodat';
    sub.textContent = tk.type === 'market' ? `${verb} ${lots ? this.fmtLots(lots) + ' ' + this.sizeWord() : ''} za trh` : `${verb} ${tk.type.toUpperCase()} @ ${lv.entry.toFixed(d)}`;
    sub.className = 'submit ' + tk.side;
  },

  /* ---------- čáry na grafu ---------- */
  getLines() {
    if (!this.s || !this.ds) return [];
    const L = [], s = this.s, d = this.digits(), pip = this.pip();
    const pips = (a, b) => (Math.abs(a - b) / pip).toFixed(1);
    for (const p of s.positions) {
      L.push({ key: `pos:${p.id}:entry`, price: p.entry, color: p.side === 'buy' ? '#2962ff' : '#e65100', label: `#${p.id} ${p.side === 'buy' ? 'BUY' : 'SELL'} ${this.lotsTxt(p.lots, p.micro)}   ${Util.smoney(this.floating(p))}` });
      if (p.sl != null) L.push({ key: `pos:${p.id}:sl`, price: p.sl, color: '#c62828', drag: true, label: `SL  ${Util.smoney(this.money(p.side, p.entry, p.sl, p.lots))}  (${pips(p.sl, p.entry)} ${this.isFut() ? 'b' : 'p'})` });
      if (p.tp != null) L.push({ key: `pos:${p.id}:tp`, price: p.tp, color: '#2e7d32', drag: true, label: `TP  ${Util.smoney(this.money(p.side, p.entry, p.tp, p.lots))}  (${pips(p.tp, p.entry)} ${this.isFut() ? 'b' : 'p'})` });
    }
    for (const o of s.orders) {
      L.push({ key: `ord:${o.id}:price`, price: o.price, color: o.side === 'buy' ? '#2962ff' : '#e65100', dashed: true, drag: true, label: `#${o.id} ${o.side.toUpperCase()} ${o.type.toUpperCase()} ${this.lotsTxt(o.lots, o.micro)}` });
      if (o.sl != null) L.push({ key: `ord:${o.id}:sl`, price: o.sl, color: '#c62828', dashed: true, drag: true, label: `SL #${o.id}  ${Util.smoney(this.money(o.side, o.price, o.sl, o.lots))}` });
      if (o.tp != null) L.push({ key: `ord:${o.id}:tp`, price: o.tp, color: '#2e7d32', dashed: true, drag: true, label: `TP #${o.id}  ${Util.smoney(this.money(o.side, o.price, o.tp, o.lots))}` });
    }
    if (this.tk.preview && !this.tk.src && this.chart.tool === 'cursor' && !this.chart.creating) {
      const tk = this.tk, lv = this.ticketLevels(), lots = this.ticketLots();
      L.push({ key: 'pv:entry', price: lv.entry, color: '#5d6170', dashed: true, drag: true, faint: true, label: `Náhled ${tk.side.toUpperCase()} ${tk.type === 'market' ? 'MARKET' : tk.type.toUpperCase()}${lots ? ' ' + this.fmtLots(lots) : ''}` });
      if (lv.sl != null) L.push({ key: 'pv:sl', price: lv.sl, color: '#8e2a2a', dashed: true, drag: true, faint: true, label: `SL ${tk.sl} ${this.isFut() ? 'b' : 'p'}${lots ? '  ' + Util.smoney(this.money(tk.side, lv.entry, lv.sl, lots)) : ''}` });
      if (lv.tp != null) L.push({ key: 'pv:tp', price: lv.tp, color: '#2a6b2e', dashed: true, drag: true, faint: true, label: `TP ${tk.tp} ${this.isFut() ? 'b' : 'p'}${lots ? '  ' + Util.smoney(this.money(tk.side, lv.entry, lv.tp, lots)) : ''}` });
    }
    return L;
  },

  onLineDrag(key, price) {
    price = this.rp(price);
    const [a, b, c] = key.split(':');
    if (a === 'pv') {
      const tk = this.tk;
      if (b === 'entry') {
        const ref = tk.side === 'buy' ? this.ask() : this.bid();
        tk.type = (tk.side === 'buy') === (price < ref) ? 'limit' : 'stop';
        tk.entry = price;
      } else {
        const e = this.ticketEntry();
        const q = this.isFut() ? 4 : 10;
        const v = Math.round(Math.abs(price - e) / this.pip() * q) / q;
        if (tk.lock) tk.lock[b] = price;
        else if (b === 'sl') tk.sl = v; else tk.tp = v;
      }
      this.updateTicket();
    } else {
      const id = +b, s = this.s;
      const obj = a === 'pos' ? s.positions.find(x => x.id === id) : s.orders.find(x => x.id === id);
      if (!obj) return;
      obj[c] = price;
    }
    this.chart.requestRender();
  },
  onLineDragEnd() { this.refresh(); this.scheduleSave(); },
  /** Dvojklik na SL otevřené pozice = stop loss na breakeven (vstupní cenu). */
  onLineDbl(key) {
    const [a, b, c] = key.split(':');
    if (a !== 'pos' || c !== 'sl') return;
    const p = this.s.positions.find(x => x.id === +b); if (!p) return;
    this.breakEven(p.id);
    this.toast(`#${p.id}: SL přesunut na breakeven (${this.chart.fp(p.entry)})`);
  },

  /* ---------- split: druhý trh pro SMT ---------- */
  initSplit() {
    const peerApp = {
      s: { symbol: '', drawings: [] },
      getLines: () => [], showChartMenu() {}, onAutoChanged() {}, onSelectDrawing() {},
      onDrawingsChanged() {}, onToolChanged() {}, onLineDrag() {}, onLineDragEnd() {},
    };
    this.peerApp = peerApp;
    this.chart2 = new Chart($('chartWrap2'), peerApp);
    this.chart2.emptyMsg = 'Otevři session – druhý trh se načte automaticky';
    this.split = localStorage.getItem('fxr.split') || '';
    this.applySplitLayout();
  },
  peerSymbol() {
    if (!this.s) return null;
    const pairs = { NQ: 'ES', ES: 'NQ', MNQ: 'MES', MES: 'MNQ', YM: 'ES', RTY: 'ES' };
    return pairs[this.s.symbol] || (this.s.symbol === 'ES' ? 'NQ' : 'ES');
  },
  /* ---------- magnet ---------- */
  setMagnet(m) {
    this.chart.magnet = m || false; localStorage.setItem('fxr.magnet', m || '');
    const b = $('btnMagnet'); b.classList.toggle('active', !!m); b.classList.toggle('strong', m === 'strong');
    b.textContent = m === 'strong' ? '🧲' : '🧲'; b.dataset.m = m || '';
    this.chart.requestRender();
  },
  magnetItems() {
    const m = this.chart.magnet || '';
    return [
      [m === '' ? '●' : '', 'Magnet vypnutý', '', () => this.setMagnet('')],
      [m === 'weak' ? '●' : '', 'Slabý magnet – přichytí k OHLC jen v blízkosti', '', () => this.setMagnet('weak')],
      [m === 'strong' ? '●' : '', 'Silný magnet – vždy k nejbližší OHLC úrovni', '', () => this.setMagnet('strong')],
    ];
  },
  /* ---------- styl kreseb: poslední nastavený styl se použije u dalšího nákresu stejného typu ---------- */
  drawDefaults(type) {
    if (!this._dstyle) { try { this._dstyle = JSON.parse(localStorage.getItem('fxr.drawStyle') || '{}'); } catch { this._dstyle = {}; } }
    return { ...(this._dstyle[type] || {}) };
  },
  rememberStyle(d) {
    this.drawDefaults(d.type);
    const st = {}; if (d.color) st.color = d.color; if (d.width) st.width = d.width; if (d.style) st.style = d.style;
    this._dstyle[d.type] = st;
    localStorage.setItem('fxr.drawStyle', JSON.stringify(this._dstyle));
  },
  /* ---------- poměr velikosti grafů ve splitu ---------- */
  applySplitRatio() {
    if (!this.split) { $('chartWrap').style.flex = '1 1 0'; $('chartWrap2').style.flex = ''; return; } // jeden graf = celá plocha
    const r = Math.max(0.15, Math.min(0.85, +localStorage.getItem('fxr.splitRatio') || 0.5));
    $('chartWrap').style.flex = `${r} 1 0`; $('chartWrap2').style.flex = `${1 - r} 1 0`;
  },
  initSplitDiv() {
    const div = $('splitDiv');
    div.addEventListener('mousedown', e => {
      e.preventDefault(); div.classList.add('drag'); document.body.classList.add('resizing');
      const mv = ev => {
        const a = $('chartArea').getBoundingClientRect(), v = this.split === 'v';
        const r = v ? (ev.clientY - a.top) / a.height : (ev.clientX - a.left) / a.width;
        localStorage.setItem('fxr.splitRatio', Math.max(0.15, Math.min(0.85, r)).toFixed(3)); this.applySplitRatio();
      };
      const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); div.classList.remove('drag'); document.body.classList.remove('resizing'); };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
    div.addEventListener('dblclick', () => { localStorage.setItem('fxr.splitRatio', '0.5'); this.applySplitRatio(); });
    this.applySplitRatio();
  },
  applySplitLayout() {
    const on = !!this.split;
    $('chartWrap2').classList.toggle('hidden', !on);
    $('splitDiv').classList.toggle('hidden', !on);
    this.applySplitRatio();
    $('chartArea').classList.toggle('v', this.split === 'v');
    $('btnSplit').classList.toggle('active', on);
    this.chart.peer = on ? this.chart2 : null;
    this.chart2.peer = on ? this.chart : null;
    if (!on) { this.chart.linkT = null; this.chart.requestRender(); }
  },
  setSplit(mode) {
    this.split = mode; localStorage.setItem('fxr.split', mode);
    this.applySplitLayout();
    if (mode) this.refreshPeer();
    else { this.ds2 = null; this.chart2.setSource(null, -1, null, 5); }
  },
  async loadPeer(sym) {
    if (this._peerLoading === sym) return;
    this._peerLoading = sym;
    try {
      const metas = this._metas || await DB.listMeta();
      const meta = this.metaFor({ symbol: sym, startTime: this.now() }, metas);
      if (!meta) { this.ds2 = { missing: sym }; this.chart2.emptyMsg = `Pro ${sym} nejsou data – nahraj je v 🗂 Data`; this.chart2.setSource(null, -1, null, 5); return; }
      this.chart2.emptyMsg = `Načítám ${sym}…`; this.chart2.setSource(null, -1, null, 5);
      const ds = await Data.load(meta);
      ds.sym = sym; ds.inst = getInstrument(sym);
      if (this.peerSymbol() === sym) { this.ds2 = ds; this.refreshPeer(); }
    } catch (e) { console.error(e); this.toast('Split: ' + e.message, 'bad'); }
    finally { this._peerLoading = null; }
  },
  refreshPeer() {
    const sym = this.peerSymbol(), ch = this.chart2;
    if (!this.split || !sym || !this.ds) return;
    const ds = this.ds2;
    if (!ds || (ds.sym || ds.missing) !== sym) { this.loadPeer(sym); return; }
    if (ds.missing) return;
    const now = this.now();
    const cur = Data.lowerBound(ds.t, now + 1) - 1;
    if (cur < 0) { ch.emptyMsg = `${sym}: pro tento čas nejsou data`; ch.setSource(null, -1, null, 5); return; }
    const tf = Data.getTF(ds, this.s.tf);
    const k = Data.bucketIndex(tf, cur), st = Data.bucketStart(tf, k);
    let h = -Infinity, l = Infinity;
    for (let j = st; j <= cur; j++) { if (ds.h[j] > h) h = ds.h[j]; if (ds.l[j] < l) l = ds.l[j]; }
    this.peerApp.s.symbol = sym;
    const dig = ds.inst ? ds.inst.digits : 2;
    ch.bw = this.chart.bw; ch.off = this.chart.off;
    ch.setSource(tf, k, { o: ds.o[st], h, l, c: ds.c[cur] }, dig != null ? dig : 2);
  },
  onDrawingsChanged() {
    const d = this.chart.selected;
    // nákres, ze kterého byl zadán příkaz: posunutí/úprava průběžně přepíše hodnoty v panelu
    if (this.isPosTool(d) && this.tk.placed === d.id) this.placeFromPosTool(d, true);
    this.chart.requestRender(); this.scheduleSave();
  },
  onToolChanged(t) { for (const b of document.querySelectorAll('#tools [data-tool], #favBtns [data-tool]')) b.classList.toggle('active', b.dataset.tool === t); if (this.chart) this.chart.requestRender(); },

  /* ---------- lišta vlastností vybrané kresby (barva, šířka, styl, cena) ---------- */
  DRAW_PAL: ['#f0b90b', '#ff9800', '#ef5350', '#e91e63', '#ab47bc', '#7e57c2', '#2962ff', '#2196f3',
    '#00bcd4', '#26a69a', '#4caf50', '#8bc34a', '#ffffff', '#b2b5be', '#787b86', '#000000'],
  syncDrawBar(d) {
    const bar = $('drawBar');
    if (d && this.chart.isPos(d)) d = null;
    if (d && this.s && !this.s.drawings.includes(d)) d = null;
    if (d !== this._dbD) { this._dbD = d; this.renderDrawBar(); return; }
    // živá aktualizace ceny při tažení
    const inp = $('dbPrice');
    if (d && inp && document.activeElement !== inp) {
      const v = d.p[0].price.toFixed(this.digits());
      if (inp.value !== v) inp.value = v;
    }
    if (d && !!inp !== isHoriz(d)) this.renderDrawBar();
  },
  renderDrawBar() {
    const d = this._dbD, bar = $('drawBar');
    if (!d) { bar.classList.add('hidden'); bar.innerHTML = ''; return; }
    const col = d.color || DRAW_COL[d.type], w = d.width || (d.type === 'fib' ? 1 : 1.5), st = d.style || 'solid';
    const names = { hline: 'Horizontála', hray: 'Horizontální paprsek', trend: 'Trendová čára', ray: 'Paprsek', rect: 'Obdélník', fib: 'Fibonacci' };
    let h = `<span class="fgrip dgrip" title="Táhni pro přesun lišty · dvojklik = zpět nahoru doprostřed">⋮⋮</span><span class="lbl">${names[d.type] || ''}</span>`;
    if (d.type !== 'fib') h += `<button data-db="pal" title="Barva"><span class="sw" style="background:${col}"></span></button>`;
    h += '<div class="dsep"></div>' + [1, 2, 3, 4].map(n => `<button data-db="w" data-v="${n}" class="${Math.round(w) === n ? 'on' : ''}" title="Tloušťka ${n} px"><span class="wl" style="height:${n}px"></span></button>`).join('');
    h += '<div class="dsep"></div>' + [['solid', 'Plná'], ['dashed', 'Čárkovaná'], ['dotted', 'Tečkovaná']].map(([k, t]) => `<button data-db="st" data-v="${k}" class="${st === k ? 'on' : ''}" title="${t}"><span class="sl" style="border-top-style:${k}"></span></button>`).join('');
    if (isHoriz(d)) {
      const tick = (this.s && this.s.settings.tick) || Math.pow(10, -this.digits());
      h += `<div class="dsep"></div><span class="lbl">Cena</span><input type="number" id="dbPrice" step="${tick}" value="${d.p[0].price.toFixed(this.digits())}" title="Cenová hladina – napiš a potvrď Enterem">`;
      h += `<button data-db="now" title="Přesunout na aktuální cenu">⌖</button>`;
    }
    h += `<div class="dsep"></div><button data-db="del" class="del" title="Smazat kresbu (Del)">🗑</button>`;
    h += `<div id="drawPal" class="hidden">${this.DRAW_PAL.map(c => `<button class="pc${c === col ? ' on' : ''}" data-db="col" data-v="${c}" style="background:${c}" title="${c}"></button>`).join('')}
      <label class="pcustom">Vlastní <input type="color" id="dbColor" value="${col}"></label></div>`;
    bar.innerHTML = h;
    bar.classList.remove('hidden');
    this.placeDrawBar();
    if (!bar._bound) {
      bar._bound = true;
      if (this.drawPos === undefined) { try { this.drawPos = JSON.parse(localStorage.getItem('fxr.drawPos')); } catch { this.drawPos = null; } this.placeDrawBar(); }
      bar.addEventListener('mousedown', e => {
        e.stopPropagation();
        if (e.button !== 0 || !e.target.closest('.dgrip')) return;
        e.preventDefault();
        const r = bar.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
        bar.classList.add('drag');
        const mv = ev => this.placeDrawBar(ev.clientX - dx, ev.clientY - dy);
        const up = () => {
          bar.classList.remove('drag');
          window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
          localStorage.setItem('fxr.drawPos', JSON.stringify(this.drawPos));
        };
        window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
      });
      bar.addEventListener('dblclick', e => { if (e.target.closest('.dgrip')) { this.drawPos = null; localStorage.removeItem('fxr.drawPos'); this.placeDrawBar(); } });
      new ResizeObserver(() => this.placeDrawBar()).observe($('chartArea'));
      bar.onclick = e => {
        const b = e.target.closest('[data-db]'), d = this._dbD; if (!b || !d) return;
        const v = b.dataset.v;
        switch (b.dataset.db) {
          case 'pal': $('drawPal').classList.toggle('hidden'); return;
          case 'col': d.color = v; this.rememberStyle(d); break;
          case 'w': d.width = +v; this.rememberStyle(d); break;
          case 'st': d.style = v; this.rememberStyle(d); break;
          case 'now': this.setDrawPrice(d, this.bid()); break;
          case 'del': this.chart.deleteSelected(); return;
        }
        this.renderDrawBar(); this.onDrawingsChanged();
      };
      bar.addEventListener('input', e => { if (e.target.id === 'dbColor' && this._dbD) { this._dbD.color = e.target.value; const sw = bar.querySelector('.sw'); if (sw) sw.style.background = e.target.value; this.onDrawingsChanged(); } });
      bar.addEventListener('change', e => { if (e.target.id === 'dbPrice' && this._dbD) { const v = parseFloat(e.target.value); if (isFinite(v)) this.setDrawPrice(this._dbD, v); } });
      bar.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter' && e.target.id === 'dbPrice') e.target.blur(); });
    }
  },
  setDrawPrice(d, v) {
    v = this.rp(v);
    d.p[0].price = v; if (d.p[1]) d.p[1].price = v;
    const inp = $('dbPrice'); if (inp) inp.value = v.toFixed(this.digits());
    this.onDrawingsChanged();
  },

  /* ---------- oblíbené nástroje (plovoucí lišta na grafu) ---------- */
  initFavs() {
    try { this.favs = JSON.parse(localStorage.getItem('fxr.favs')) || []; } catch (e) { this.favs = []; }
    this.favHidden = localStorage.getItem('fxr.favHidden') === '1';
    $('tools').addEventListener('contextmenu', e => {
      const b = e.target.closest('[data-tool]'); if (!b) return;
      e.preventDefault(); this.toggleFav(b.dataset.tool);
    });
    $('favBtns').onclick = e => { const b = e.target.closest('[data-tool]'); if (b) this.chart.setTool(this.chart.tool === b.dataset.tool && b.dataset.tool !== 'cursor' ? 'cursor' : b.dataset.tool); };
    $('favBtns').addEventListener('contextmenu', e => { e.preventDefault(); const b = e.target.closest('[data-tool]'); if (b) this.toggleFav(b.dataset.tool); });
    const bar = $('favBar');
    bar.querySelector('.fgrip').addEventListener('mousedown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      const r = bar.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      bar.classList.add('drag');
      const mv = ev => this.placeFavBar(ev.clientX - dx, ev.clientY - dy);
      const up = () => {
        bar.classList.remove('drag');
        window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
        localStorage.setItem('fxr.favPos', JSON.stringify(this.favPos));
      };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
    });
    new ResizeObserver(() => { if (this.favPos) this.placeFavBar(); }).observe($('chartArea'));
    try { this.favPos = JSON.parse(localStorage.getItem('fxr.favPos')); } catch (e) { this.favPos = null; }
    this.renderFavs();
  },
  toolButtons() { return [...document.querySelectorAll('#tools [data-tool]')]; },
  favItems() {
    const items = this.toolButtons().map(b => {
      const t = b.dataset.tool, on = this.favs.includes(t);
      return [on ? '★' : '☆', (b.dataset.t0 || b.title).replace(/\s*\(.*\)\s*$/, ''), '', () => { this.toggleFav(t); const r = $('btnFavs').getBoundingClientRect(); setTimeout(() => this.showMenu(this.favItems(), r.right + 6, r.top), 0); }, on];
    });
    items.push('-', ['👁', this.favHidden ? 'Zobrazit lištu na grafu' : 'Skrýt lištu na grafu', '', () => { this.favHidden = !this.favHidden; localStorage.setItem('fxr.favHidden', this.favHidden ? '1' : ''); this.renderFavs(); }, false, !this.favs.length]);
    items.push(['⟲', 'Vrátit lištu do rohu', '', () => { this.favPos = null; localStorage.removeItem('fxr.favPos'); this.renderFavs(); }, false, !this.favs.length]);
    return items;
  },
  toggleFav(t) {
    const i = this.favs.indexOf(t);
    if (i >= 0) this.favs.splice(i, 1);
    else { const order = this.toolButtons().map(b => b.dataset.tool); this.favs.push(t); this.favs.sort((a, b) => order.indexOf(a) - order.indexOf(b)); }
    localStorage.setItem('fxr.favs', JSON.stringify(this.favs));
    if (i < 0) this.favHidden = false, localStorage.removeItem('fxr.favHidden');
    this.renderFavs();
  },
  renderFavs() {
    const btns = this.toolButtons();
    for (const b of btns) {
      b.classList.toggle('fav', this.favs.includes(b.dataset.tool));
      if (!b.dataset.t0) b.dataset.t0 = b.title;
      b.title = b.dataset.t0 + (this.favs.includes(b.dataset.tool) ? ' · ★ v oblíbených (klik na hvězdičku = odebrat)' : ' · ☆ klik na hvězdičku v rohu = přidat do oblíbených');
    }
    $('btnFavs').classList.toggle('active', this.favs.length > 0);
    $('btnFavs').textContent = this.favs.length ? '★' : '☆';
    $('favBtns').innerHTML = this.favs.map(t => {
      const b = btns.find(x => x.dataset.tool === t); if (!b) return '';
      return `<button data-tool="${t}" class="${b.className.replace(/\b(active|fav)\b/g, '')}${this.chart && this.chart.tool === t ? ' active' : ''}" title="${esc(b.dataset.t0 || b.title)} · pravý klik = odebrat z oblíbených">${b.innerHTML}</button>`;
    }).join('');
    $('favBar').classList.toggle('hidden', !this.favs.length || this.favHidden);
    this.placeFavBar();
  },
  /** Umístění lišty v grafu (x, y v px okna); bez argumentů jen udrží uloženou pozici v mezích. */
  /** Poloha lišty nastavení kresby: vlastní (přetažená) nebo výchozí nahoře uprostřed. */
  placeDrawBar(cx, cy) {
    const bar = $('drawBar'), area = $('chartArea').getBoundingClientRect();
    if (bar.classList.contains('hidden')) return;
    if (cx == null && !this.drawPos) { bar.style.left = ''; bar.style.top = ''; bar.style.transform = ''; return; }
    let x, y;
    if (cx != null) { x = cx - area.left; y = cy - area.top; }
    else { x = this.drawPos.x * area.width; y = this.drawPos.y * area.height; }
    x = Math.max(4, Math.min(area.width - bar.offsetWidth - 4, x));
    y = Math.max(4, Math.min(area.height - bar.offsetHeight - 4, y));
    bar.style.transform = 'none'; bar.style.left = x + 'px'; bar.style.top = y + 'px';
    if (cx != null) this.drawPos = { x: x / area.width, y: y / area.height };
  },
  placeFavBar(cx, cy) {
    const bar = $('favBar'), area = $('chartArea').getBoundingClientRect();
    if (bar.classList.contains('hidden')) return;
    let x, y;
    if (cx != null) { x = cx - area.left; y = cy - area.top; }
    else if (this.favPos) { x = this.favPos.x * area.width; y = this.favPos.y * area.height; }
    else { x = 12; y = 34; }
    x = Math.max(4, Math.min(area.width - bar.offsetWidth - 4, x));
    y = Math.max(4, Math.min(area.height - bar.offsetHeight - 4, y));
    bar.style.left = x + 'px'; bar.style.top = y + 'px';
    if (cx != null) this.favPos = { x: x / area.width, y: y / area.height };
  },
  onAutoChanged() { $('btnAutoScale').classList.toggle('active', this.chart.auto); },

  /* ---------- horní lišta, účet ---------- */
  updateTop() {
    const t = this.clock();
    $('curTime').textContent = Util.fmtDateDay(t);
    $('curTime').title = 'Aktuální čas replaye (konec poslední odehrané svíčky)';
    $('sessBadges').innerHTML = this.openSessions(t).map(ms =>
      `<span class="sbadge" style="color:${ms.color};border-color:${ms.color}55;background:${ms.color}18" title="${ms.name} je otevřená">${ms.short}</span>`).join('');
    const pct = this.s.cur / (this.ds.n - 1) * 100;
    $('progress').style.width = pct.toFixed(2) + '%';
  },
  updateAccount() {
    const s = this.s;
    let fl = 0; for (const p of s.positions) fl += this.floating(p);
    const eq = s.balance + fl, net = s.balance - s.startBalance;
    $('acBal').textContent = Util.money(s.balance);
    $('acEq').textContent = Util.money(eq);
    $('acFl').textContent = Util.smoney(fl); $('acFl').className = fl > 0 ? 'pos' : fl < 0 ? 'neg' : '';
    $('acNet').textContent = `${Util.smoney(net)} (${(net / s.startBalance * 100).toFixed(2)} %)`;
    $('acNet').className = net > 0 ? 'pos' : net < 0 ? 'neg' : '';
    $('cntPos').textContent = s.positions.length || '';
    $('cntPos2').textContent = (s.positions.length + s.orders.length) || '';
    $('acPill').textContent = Util.money(eq);
    $('cntOrd').textContent = s.orders.length || '';
    $('cntHist').textContent = s.history.length || '';
  },

  /* ---------- spodní panel ---------- */
  renderTab() {
    if (!this.s) return;
    const box = $('tabContent');
    if (box.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    for (const b of document.querySelectorAll('#tabs [data-tab]')) b.classList.toggle('active', b.dataset.tab === this.tab);
    const s = this.s, d = this.digits(), f = v => v == null ? '—' : v.toFixed(d);
    const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
    let h = '';
    if (this.tab === 'positions') {
      if (!s.positions.length) h = '<p class="empty">Žádné otevřené pozice. Vstup přes panel vpravo.</p>';
      else {
        h = `<table><tr><th>#</th><th>Směr</th><th>Loty</th><th>Otevřeno</th><th>Vstup</th><th>SL</th><th>TP</th><th>Cena</th><th>${this.isFut() ? 'Body' : 'Pips'}</th><th>P/L</th><th></th></tr>`;
        for (const p of s.positions) {
          const cur = p.side === 'buy' ? this.bid() : this.ask();
          const pp = (p.side === 'buy' ? cur - p.entry : p.entry - cur) / this.pip();
          const fl = this.floating(p);
          h += `<tr><td>${p.id}</td><td class="${p.side}">${p.side.toUpperCase()}</td><td>${this.lotsTxt(p.lots, p.micro)}</td><td>${Util.fmtDate(p.openTime)}</td><td>${f(p.entry)}</td>
            <td><input class="cell" data-pos="${p.id}" data-field="sl" value="${p.sl ?? ''}" placeholder="—"></td>
            <td><input class="cell" data-pos="${p.id}" data-field="tp" value="${p.tp ?? ''}" placeholder="—"></td>
            <td>${f(cur)}</td><td class="${cls(pp)}">${pp.toFixed(1)}</td><td class="${cls(fl)}"><b>${Util.smoney(fl)}</b></td>
            <td class="acts"><button data-act="be" data-id="${p.id}" title="Posunout SL na vstup">BE</button><button data-act="close" data-id="${p.id}" class="danger">Zavřít</button></td></tr>`;
        }
        h += '</table>';
      }
    } else if (this.tab === 'orders') {
      if (!s.orders.length) h = '<p class="empty">Žádné čekající příkazy.</p>';
      else {
        h = `<table><tr><th>#</th><th>Typ</th><th>Loty</th><th>Zadáno</th><th>Cena</th><th>SL</th><th>TP</th><th></th></tr>`;
        for (const o of s.orders) {
          h += `<tr><td>${o.id}</td><td class="${o.side}">${o.side.toUpperCase()} ${o.type.toUpperCase()}</td><td>${this.lotsTxt(o.lots, o.micro)}</td><td>${Util.fmtDate(o.time)}</td>
            <td><input class="cell" data-ord="${o.id}" data-field="price" value="${o.price}"></td>
            <td><input class="cell" data-ord="${o.id}" data-field="sl" value="${o.sl ?? ''}" placeholder="—"></td>
            <td><input class="cell" data-ord="${o.id}" data-field="tp" value="${o.tp ?? ''}" placeholder="—"></td>
            <td class="acts"><button data-act="cancel" data-id="${o.id}" class="danger">Zrušit</button></td></tr>`;
        }
        h += '</table>';
      }
    } else if (this.tab === 'history') {
      if (!s.history.length) h = '<p class="empty">Zatím žádné uzavřené obchody.</p>';
      else {
        h = `<div class="tabbar"><button class="btn" data-act="export">⬇ Export CSV</button></div>
          <table><tr><th>#</th><th>Směr</th><th>Loty</th><th>Otevřeno</th><th>Vstup</th><th>Zavřeno</th><th>Výstup</th><th>Důvod</th><th>${this.isFut() ? 'Body' : 'Pips'}</th><th>R</th><th>P/L</th><th>Zůstatek</th><th>Poznámka</th></tr>`;
        for (const x of [...s.history].reverse()) {
          h += `<tr><td>${x.id}</td><td class="${x.side}">${x.side.toUpperCase()}</td><td>${this.lotsTxt(x.lots, x.micro)}</td><td>${Util.fmtDate(x.openTime)}</td><td>${f(x.entry)}</td>
            <td>${Util.fmtDate(x.closeTime)}</td><td>${f(x.exit)}</td><td>${esc(x.reason)}</td><td class="${cls(x.pips)}">${x.pips.toFixed(1)}</td>
            <td class="${cls(x.r)}">${x.r == null ? '—' : x.r.toFixed(2)}</td><td class="${cls(x.pnl)}"><b>${Util.smoney(x.pnl)}</b></td><td>${Util.money(x.balance)}</td>
            <td><input class="cell note" data-hist="${x.id}" value="${esc(x.note || '')}" placeholder="…"></td></tr>`;
        }
        h += '</table>';
      }
    } else if (this.tab === 'stats') {
      h = this.statsHtml();
    }
    box.innerHTML = h;
    if (this.tab === 'stats') this.drawEquity();
  },

  computeStats() {
    const s = this.s, H = s.history, n = H.length;
    const wins = H.filter(x => x.pnl > 0), losses = H.filter(x => x.pnl <= 0);
    const gp = wins.reduce((a, x) => a + x.pnl, 0), gl = -losses.reduce((a, x) => a + x.pnl, 0);
    const net = gp - gl;
    let bal = s.startBalance, peak = bal, mdd = 0, mddPct = 0, cw = 0, cl = 0, mcw = 0, mcl = 0, hold = 0;
    for (const x of H) {
      bal += x.pnl; if (bal > peak) peak = bal;
      const dd = peak - bal; if (dd > mdd) mdd = dd; if (dd / peak > mddPct) mddPct = dd / peak;
      if (x.pnl > 0) { cw++; cl = 0; } else { cl++; cw = 0; }
      mcw = Math.max(mcw, cw); mcl = Math.max(mcl, cl);
      hold += x.closeTime - x.openTime;
    }
    const rs = H.filter(x => x.r != null).map(x => x.r);
    const longs = H.filter(x => x.side === 'buy'), shorts = H.filter(x => x.side === 'sell');
    const wr = arr => arr.length ? (arr.filter(x => x.pnl > 0).length / arr.length * 100).toFixed(1) + ' %' : '—';
    return {
      n, wins: wins.length, losses: losses.length, winRate: n ? wins.length / n * 100 : 0,
      net, gp, gl, pf: gl > 0 ? gp / gl : (gp > 0 ? Infinity : 0),
      avgWin: wins.length ? gp / wins.length : 0, avgLoss: losses.length ? -gl / losses.length : 0,
      exp: n ? net / n : 0, avgR: rs.length ? rs.reduce((a, b) => a + b, 0) / rs.length : null, totR: rs.reduce((a, b) => a + b, 0),
      best: n ? Math.max(...H.map(x => x.pnl)) : 0, worst: n ? Math.min(...H.map(x => x.pnl)) : 0,
      mdd, mddPct: mddPct * 100, mcw, mcl, hold: n ? hold / n : 0,
      longs: longs.length, shorts: shorts.length, wrL: wr(longs), wrS: wr(shorts),
      ret: (s.balance - s.startBalance) / s.startBalance * 100,
    };
  },
  statsHtml() {
    const st = this.computeStats();
    const cls = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
    const card = (k, v, c = '') => `<div class="stat"><span>${k}</span><b class="${c}">${v}</b></div>`;
    return `<div class="stats">
      <div class="tabbar"><button class="btn primary" data-act="analytics">📊 Kompletní analytika session</button></div>
      <div class="statgrid">
        ${card('Čistý zisk', Util.smoney(st.net), cls(st.net))}
        ${card('Výnos', st.ret.toFixed(2) + ' %', cls(st.ret))}
        ${card('Obchodů', st.n)}
        ${card('Win rate', st.winRate.toFixed(1) + ' %')}
        ${card('Profit factor', st.pf === Infinity ? '∞' : st.pf.toFixed(2))}
        ${card('Expectancy / obchod', Util.smoney(st.exp), cls(st.exp))}
        ${card('Průměrné R', st.avgR == null ? '—' : st.avgR.toFixed(2) + ' R', cls(st.avgR))}
        ${card('Celkem R', st.totR.toFixed(2) + ' R', cls(st.totR))}
        ${card('Prům. zisk', Util.money(st.avgWin), 'pos')}
        ${card('Prům. ztráta', Util.money(st.avgLoss), 'neg')}
        ${card('Nejlepší obchod', Util.smoney(st.best), cls(st.best))}
        ${card('Nejhorší obchod', Util.smoney(st.worst), cls(st.worst))}
        ${card('Max. drawdown', Util.money(st.mdd) + ` (${st.mddPct.toFixed(2)} %)`, st.mdd ? 'neg' : '')}
        ${card('Série výher / proher', `${st.mcw} / ${st.mcl}`)}
        ${card('Long / Short', `${st.longs} (${st.wrL}) / ${st.shorts} (${st.wrS})`)}
        ${card('Prům. doba držení', st.n ? Util.durFmt(st.hold) : '—')}
      </div>
      <div class="equity"><div class="eqtitle">Equity křivka (uzavřené obchody)</div><canvas id="eqCanvas"></canvas></div>
    </div>`;
  },
  drawEquity() {
    const cv = $('eqCanvas'); if (!cv) return;
    const r = cv.parentElement.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
    const W = Math.floor(r.width) - 2, H = Math.floor(r.height) - 26;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    const c = cv.getContext('2d'); c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const s = this.s, pts = [s.startBalance, ...s.history.map(x => x.balance)];
    if (pts.length < 2) { c.fillStyle = '#8a8f9c'; c.font = '12px Segoe UI'; c.fillText('Zatím žádná data', 10, 20); return; }
    let lo = Math.min(...pts), hi = Math.max(...pts); if (hi === lo) { hi += 1; lo -= 1; }
    const pad = 8, x = i => pad + i / (pts.length - 1) * (W - pad * 2), y = v => pad + (hi - v) / (hi - lo) * (H - pad * 2);
    c.strokeStyle = '#2a2e39'; c.setLineDash([3, 3]); c.beginPath(); c.moveTo(0, y(s.startBalance)); c.lineTo(W, y(s.startBalance)); c.stroke(); c.setLineDash([]);
    const up = pts[pts.length - 1] >= s.startBalance;
    c.beginPath(); pts.forEach((v, i) => i ? c.lineTo(x(i), y(v)) : c.moveTo(x(i), y(v)));
    c.strokeStyle = up ? '#26a69a' : '#ef5350'; c.lineWidth = 2; c.stroke();
    c.lineTo(x(pts.length - 1), H); c.lineTo(x(0), H); c.closePath();
    c.fillStyle = up ? 'rgba(38,166,154,0.12)' : 'rgba(239,83,80,0.12)'; c.fill();
  },

  exportCSV() {
    const s = this.s, d = this.digits();
    const rows = [['id', 'side', 'lots', 'open_time', 'entry', 'close_time', 'exit', 'sl', 'tp', 'reason', 'pips', 'r', 'pnl', 'balance', 'note']];
    for (const x of s.history) rows.push([x.id, x.side, x.lots, Util.fmtDate(x.openTime), x.entry.toFixed(d), Util.fmtDate(x.closeTime), x.exit.toFixed(d),
      x.sl ?? '', x.tp ?? '', x.reason, x.pips.toFixed(1), x.r == null ? '' : x.r.toFixed(2), x.pnl.toFixed(2), x.balance.toFixed(2), '"' + (x.note || '').replace(/"/g, '""') + '"']);
    const blob = new Blob([rows.map(r => r.join(',')).join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    a.download = `${s.name.replace(/[^\w\-]+/g, '_')}_obchody.csv`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },

  /* ---------- modální okno session ---------- */
  nf: { inst: 'NQ', bal: 100000, custom: false, name: '', strategy: '', err: false, endMode: 'auto', end: null },
  metaInst(m) { return getInstrument(m.instrument || m.symbol); },

  async showSessions() {
    this.stop();
    const sessions = this.loadSessions().sort((a, b) => (b.updated || 0) - (a.updated || 0));
    const metas = (await DB.listMeta().catch(() => [])).sort((a, b) => b.created - a.created);
    this._metas = metas;
    const sessHtml = sessions.length ? sessions.map(s => {
      const meta = this.metaFor(s, metas);
      return `<div class="item${this.s && this.s.id === s.id ? ' current' : ''}">
        <div><b>${esc(s.name)}</b>${s.strategy ? ` <span class="badge">${esc(s.strategy)}</span>` : ''}<small>${esc(s.symbol)} · ${s.curTime ? Util.fmtDate(s.curTime) : ''} · ${Util.money(s.balance)} · ${s.history.length} obchodů${meta ? '' : ' · <span class="neg">data chybí</span>'}</small></div>
        <div class="acts"><button class="btn primary" data-act="open" data-id="${s.id}">Otevřít</button><button class="btn" data-act="dupSession" data-id="${s.id}" title="Duplikovat">⧉</button><button class="btn danger" data-act="delSession" data-id="${s.id}" title="Smazat">✕</button></div></div>`;
    }).join('') : '<p class="muted">Zatím žádná session. Vytvoř novou vpravo.</p>';
    const dataHtml = metas.length ? metas.map(m => `<div class="item"><div><b>${esc(m.symbol)}</b> <span class="badge">${Util.tfName(m.baseSec)}</span><small>${esc(m.name)} · ${Util.fmtDate(m.from, false)} → ${Util.fmtDate(m.to, false)} · ${m.n.toLocaleString('cs-CZ')} barů</small></div>
        <div class="acts">${this.isWeb() ? '' : `<label class="btn" title="Přidat nová data ze CSV (např. po novém stažení) – session pokračují">⟳ Aktualizovat<input type="file" class="upFile" data-id="${m.id}" accept=".csv,.txt" multiple hidden></label>`}<button class="btn danger" data-act="delData" data-id="${m.id}" title="Smazat data">✕</button></div></div>`).join('') : (this.isWeb() ? `<p class="muted">${this._srvBusy ? 'Data se právě stahují z webu…' : 'Zatím žádná data – stáhnou se z webu.'}</p>` : '<p class="muted">Žádná data. Importuj CSV nebo vygeneruj demo.</p>');

    const web = this.isWeb();
    $('modal').innerHTML = `
      <div class="mhead"><h2>Nová session a data</h2>${this.s || !this.dashHidden() ? '<button class="btn" data-act="closeModal">✕ Zavřít</button>' : ''}</div>
      <div class="mgrid">
        <div class="mcol"><h3>Nová session</h3><div class="form" id="newForm"></div></div>
        <div class="mcol"><h3>Uložené session</h3><div class="list">${sessHtml}</div></div>
      </div>
      <details class="datasec"${metas.length ? '' : ' open'}>
        <summary><h3>Data (${metas.length})</h3></summary>
        <div class="list">${dataHtml}</div>
        ${web ? `<div class="import">
          <button class="btn primary" data-act="srvdata" title="Data se stahují samy při otevření aplikace – tímhle si můžeš ručně ověřit, že máš nejnovější">☁ Zkontrolovat nová data z webu</button>
        </div>
        <div id="imStatus" class="muted"></div>
        <p class="hint">Svíčky NQ a ES se stahují automaticky z webu – na každém počítači při prvním otevření, pak už jen novinky. Nic není potřeba importovat.</p>` : `<div class="import">
          <label>Trh<select id="imInst">${INSTRUMENTS.map(i => `<option value="${i.id}"${i.id === this.nf.inst ? ' selected' : ''}>${esc(i.name)}</option>`).join('')}</select></label>
          <label>Posun času (h)<input id="imShift" type="number" value="0" step="0.5"></label>
          <label class="btn primary file">📂 Importovat CSV…<input type="file" id="imFile" accept=".csv,.txt" multiple hidden></label>
          <button class="btn" data-act="demo">Vygenerovat demo data</button>
        </div>
        <div class="import">
          <button class="btn primary" data-act="srvdata" title="Stáhne z webu svíčky NQ a ES, které na tomto počítači chybí nebo jsou zastaralé">☁ Stáhnout / aktualizovat data z webu</button>
          <label class="btn file" title="Vyber složku C:\\fxreplay\\data – načtou se všechny roční soubory NQ_M1_2010.csv … ES_M1_2026.csv (z „Stahnout dlouha data.bat“), každý trh do jedné sady dat">📁 Načíst celou složku data (NQ + ES, všechny roky)…<input type="file" id="imFolder" webkitdirectory multiple hidden></label>
        </div>
        <div id="imStatus" class="muted"></div>
        <p class="hint">Podporované formáty: MT4/MT5 export, HistData.com, Dukascopy, TradingView export, NinjaTrader, obecné CSV s hlavičkou open/high/low/close.
        Můžeš vybrat víc souborů najednou – spojí se do jedné řady. Nejlepší je M1, vyšší timeframy se dopočítají.</p>`}
      </details>`;
    $('modalBg').classList.remove('hidden');
    this.renderNewForm();
  },

  renderNewForm() {
    const nf = this.nf, metas = this._metas || [];
    const strategies = [...new Set(this.loadSessions().map(s => s.strategy).filter(Boolean))];
    const withData = new Set(metas.map(m => (this.metaInst(m) || {}).id));
    const main = ['NQ', 'ES'], others = INSTRUMENTS.filter(i => !main.includes(i.id));
    const inst = INSTRUMENTS.find(i => i.id === nf.inst) || INSTRUMENTS[0];
    const instMetas = metas.filter(m => (this.metaInst(m) || {}).id === inst.id);
    if (!instMetas.find(m => m.id === nf.dataId)) { nf.dataId = instMetas[0] ? instMetas[0].id : null; nf.start = null; }
    const meta = instMetas.find(m => m.id === nf.dataId);
    if (meta && !nf.start) nf.start = Util.toInput(meta.from + Math.min(30 * 86400, (meta.to - meta.from) * 0.2));
    const chip = (id, label, act, active, dot) => `<button class="chip${active ? ' active' : ''}" data-act="${act}" data-id="${id}">${label}${dot ? '<i class="dot"></i>' : ''}</button>`;

    $('newForm').innerHTML = `
      <label><span>Název session <span class="req">*</span></span>
        <input id="nfName" class="${nf.err ? 'invalid' : ''}" placeholder="Pojmenuj session" value="${esc(nf.name)}"></label>
      ${nf.err ? '<div class="errmsg">Toto pole je povinné.</div>' : ''}

      <div class="flabel">Trh <span class="req">*</span></div>
      <div class="chips">
        ${main.map(id => chip(id, id, 'nfInst', nf.inst === id, withData.has(id))).join('')}
        <select id="nfOther" class="chipsel${main.includes(nf.inst) ? '' : ' active'}">
          <option value="">Další trhy…</option>
          ${others.map(i => `<option value="${i.id}"${nf.inst === i.id ? ' selected' : ''}>${esc(i.name)}${withData.has(i.id) ? ' ●' : ''}</option>`).join('')}
        </select>
      </div>
      <div class="hint">${esc(inst.name)} · ${inst.kind === 'fut' ? `1 bod = ${inst.pipValue} $ / kontrakt, tick ${inst.tick}` : `1 pip = ${inst.pipValue} $ / lot`} · nastaví se automaticky</div>
      ${meta ? (instMetas.length > 1 ? `<label>Data<select id="nfData">${instMetas.map(m => `<option value="${m.id}"${m.id === nf.dataId ? ' selected' : ''}>${Util.tfName(m.baseSec)} · ${Util.fmtDate(m.from, false)} → ${Util.fmtDate(m.to, false)}</option>`).join('')}</select></label>` : '')
        : `<div class="nodata">Pro ${inst.id} zatím nemáš data. <button class="btn" data-act="demoInst">Vygenerovat demo ${inst.id}</button> nebo importuj CSV dole v sekci Data.</div>`}

      <div class="flabel">Velikost účtu <span class="req">*</span></div>
      <div class="chips">
        ${[10000, 50000, 100000, 250000].map(v => chip(v, '$' + v / 1000 + 'K', 'nfBal', !nf.custom && nf.bal === v)).join('')}
        ${chip('c', 'Vlastní', 'nfCustom', nf.custom)}
      </div>
      ${nf.custom ? `<input id="nfBalCustom" type="number" min="1" step="any" value="${nf.bal}" placeholder="Velikost účtu v $">` : ''}

      <label>Strategie
        <input id="nfStrategy" list="nfStrategies" placeholder="Vyber strategii nebo napiš novou" value="${esc(nf.strategy)}">
        <datalist id="nfStrategies">${strategies.map(x => `<option value="${esc(x)}">`).join('')}</datalist></label>

      ${meta ? `<label>Začátek replaye (${Util.tzShort()})<input type="datetime-local" id="nfStart" value="${nf.start}" min="${Util.toInput(meta.from)}" max="${Util.toInput(meta.to)}"></label>
      <div class="flabel">Konec session</div>
      <div class="chips">
        ${chip('auto', 'Automaticky', 'nfEnd', nf.endMode !== 'custom')}
        ${chip('custom', 'Vlastní datum', 'nfEnd', nf.endMode === 'custom')}
      </div>
      ${nf.endMode === 'custom' ? `<input type="datetime-local" id="nfEndDate" value="${nf.end || Util.toInput(meta.to)}" min="${Util.toInput(meta.from)}">`
        : `<div class="hint">Skončí s posledními dostupnými daty (teď ${Util.fmtDate(meta.to, false)}). Po aktualizaci dat jde pokračovat.</div>`}` : ''}
      <button class="btn primary big" data-act="create"${meta ? '' : ' disabled'}>Vytvořit a spustit</button>`;
  },
  hideModal() { $('modalBg').classList.add('hidden'); },

  async createSession() {
    const nf = this.nf;
    if (!nf.name.trim()) { nf.err = true; this.renderNewForm(); $('nfName').focus(); return; }
    const meta = (this._metas || []).find(m => m.id === nf.dataId);
    const inst = INSTRUMENTS.find(i => i.id === nf.inst);
    if (!meta || !inst) { this.toast('Pro zvolený trh nejsou data', 'bad'); return; }
    if (!(nf.bal > 0)) { this.toast('Zadej velikost účtu', 'bad'); return; }
    if (!this.ds || this.ds.meta.id !== meta.id) this.ds = await Data.load(meta);
    const t = Util.fromInput(nf.start || '');
    let cur = isNaN(t) ? 0 : Data.lowerBound(this.ds.t, t);
    cur = Math.max(0, Math.min(this.ds.n - 2, cur));
    const tfs = Data.availableTFs(this.ds);
    let endTime = null;
    if (nf.endMode === 'custom') {
      endTime = Util.fromInput(nf.end || '');
      if (isNaN(endTime) || endTime <= this.ds.t[cur]) { this.toast('Konec musí být po začátku replaye', 'bad'); return; }
    }
    const s = {
      id: 's' + Date.now().toString(36), name: nf.name.trim(), strategy: nf.strategy.trim(), datasetId: meta.id, symbol: inst.id,
      cur, tf: (tfs.find(x => x.id === 'M15') || tfs[0]).id, startBalance: nf.bal, balance: nf.bal,
      settings: { tick: inst.tick, pipSize: inst.pip, pipValue: inst.pipValue, spreadPips: inst.spread, commission: inst.commission, digits: inst.digits, step: inst.step, kind: inst.kind },
      orders: [], positions: [], history: [], drawings: [], nextId: 1, created: Date.now(), updated: Date.now(),
      startTime: this.ds.t[cur], endTime, timeSpent: 0, timeLog: {}, finished: false,
    };
    if (inst.kind === 'fut') { this.tk.sl = 20; this.tk.tp = 40; }
    nf.name = ''; nf.err = false; nf.start = null; nf.end = null;
    this.s = s; this.saveNow();
    await this.openSession(s);
  },

  async importFiles(files) {
    const st = $('imStatus');
    try {
      st.textContent = 'Načítám ' + files.length + ' soubor(ů)…';
      await new Promise(r => setTimeout(r, 30));
      const shift = parseFloat($('imShift').value) || 0;
      const parts = []; let bad = 0;
      for (const f of files) {
        st.textContent = 'Zpracovávám ' + f.name + '…';
        await new Promise(r => setTimeout(r, 10));
        const p = Data.parseCSV(await f.text(), shift); bad += p.bad; parts.push(p);
      }
      const bars = Data.merge(parts);
      const inst = $('imInst').value;
      const meta = Data.makeMeta(files.map(f => f.name).join(', ').slice(0, 120), inst, bars);
      meta.instrument = inst;
      st.textContent = 'Ukládám…';
      await DB.save(meta, bars);
      this.toast(`Importováno ${meta.n.toLocaleString('cs-CZ')} barů (${Util.tfName(meta.baseSec)})${bad ? `, přeskočeno ${bad} řádků` : ''}`, 'good');
      this.nf.inst = inst; this.nf.dataId = meta.id; this.nf.start = null;
      await this.showSessions();
    } catch (e) {
      console.error(e); st.innerHTML = `<span class="neg">Chyba: ${esc(e.message)}</span>`;
    }
  },
  /**
   * Načte celou složku data: roční soubory SYM_M1_RRRR.csv (HistData) se po trzích spojí do jedné sady.
   * Existující sada stejného trhu z ročních souborů se doplní (stejné id). Demo (syntetická) data
   * stejného trhu se smažou a jejich session se přepojí na skutečná data.
   */
  async importFolder(files, opts = {}) {
    const st = $('imStatus') || { set textContent(v) {}, set innerHTML(v) {} };
    const tick = msg => { st.textContent = msg; if (opts.status) opts.status(msg); return new Promise(r => setTimeout(r, 15)); };
    try {
      const groups = {};
      for (const f of files) {
        const m = f.name.match(/^([A-Z0-9]+)_M1_(\d{4})\.csv$/i);
        if (m && getInstrument(m[1].toUpperCase())) (groups[m[1].toUpperCase()] = groups[m[1].toUpperCase()] || []).push(f);
      }
      const syms = Object.keys(groups);
      if (!syms.length) { st.innerHTML = '<span class="neg">Ve složce nejsou soubory typu NQ_M1_2024.csv – spusť nejdřív „Stahnout dlouha data.bat“.</span>'; return; }
      this.saveNow();
      const metas = await DB.listMeta();
      const sessions = this.loadSessions();
      const report = [];
      for (const sym of syms) {
        const fl = groups[sym].sort((a, b) => a.name.localeCompare(b.name));
        const parts = [];
        for (const f of fl) { await tick(`${sym}: načítám ${f.name} (${parts.length + 1}/${fl.length})…`); parts.push(Data.parseCSV(await f.text(), 0)); }
        await tick(`${sym}: spojuji ${fl.length} souborů…`);
        const old = metas.find(m => m.src === 'histdata' && (m.instrument || m.symbol) === sym);
        if (old) { const ob = await DB.getBars(old.id); if (ob) parts.unshift({ t: Array.from(ob.t), o: Array.from(ob.o), h: Array.from(ob.h), l: Array.from(ob.l), c: Array.from(ob.c) }); }
        const bars = Data.merge(parts);
        parts.length = 0;
        const y = d => new Date(d * 1000).getUTCFullYear();
        const meta = old || Data.makeMeta('', sym, bars);
        Object.assign(meta, {
          name: `${sym} index M1 (HistData) ${y(bars.t[0])}–${y(bars.t[bars.t.length - 1])}`, instrument: sym, src: 'histdata',
          n: bars.t.length, from: bars.t[0], to: bars.t[bars.t.length - 1], price: bars.c[bars.c.length - 1],
        });
        await tick(`${sym}: ukládám ${meta.n.toLocaleString('cs-CZ')} barů…`);
        await DB.save(meta, bars);
        // demo data stejného trhu pryč, jejich session na skutečná data
        for (const d of metas.filter(m => /^Demo /.test(m.name) && (m.instrument || m.symbol) === sym)) {
          await DB.remove(d.id);
          for (const s of sessions) if (s.datasetId === d.id) s.datasetId = meta.id;
        }
        report.push(`${sym}: ${meta.n.toLocaleString('cs-CZ')} barů, ${Util.fmtDate(meta.from, false)} → ${Util.fmtDate(meta.to, false)}`);
        if (this.ds && this.ds.meta.id === meta.id) {
          // otevřená session běží dál na rozšířených datech (index svíčky podle času)
          const t = this.s ? this.now() : null;
          this.ds = Data.build(meta, bars);
          if (this.s && this.s.datasetId === meta.id) {
            this.s.cur = Math.max(0, Math.min(this.ds.n - 1, Data.lowerBound(this.ds.t, t)));
            this.tfd = Data.getTF(this.ds, this.s.tf);
            this.refresh();
          }
        }
      }
      this.saveSessions(sessions);
      if (this.s) { const cur = sessions.find(s => s.id === this.s.id); if (cur && cur.datasetId !== this.s.datasetId) { this.ds = null; await this.openSession(cur); } }
      this.toast('Načteno – ' + report.join(' · '), 'good');
      if (opts.auto) { if (!this.dashHidden()) this.renderDash(); return true; }
      await this.showSessions();
      $('imStatus').textContent = '✓ ' + report.join(' · ');
      return true;
    } catch (e) { console.error(e); st.innerHTML = `<span class="neg">Chyba: ${esc(e.message)}</span>`; if (opts.auto) throw e; }
  },

  /* ---------- data z webu (data/web/manifest.json na GitHub Pages) ---------- */
  /** Webová verze (GitHub Pages) – data se stahují sama, ruční import není potřeba. */
  isWeb() { return (/^https?:/.test(location.protocol) && location.hostname !== 'localhost') || !!localStorage.getItem('fxr.forceWeb'); },
  /** Stáhne svíčky, které tomuto počítači chybí nebo jsou novější na serveru. Funguje jen přes http(s). */
  async syncServerData(manual) {
    if (!/^https?:/.test(location.protocol) || this._srvBusy) {
      if (manual) this.toast('Stažení ze serveru funguje jen ve webové verzi aplikace', 'bad');
      return;
    }
    this._srvBusy = true;
    const pill = $('srvPill') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'srvPill' }));
    const show = msg => { pill.textContent = '⬇ ' + msg; pill.classList.remove('hidden'); };
    try {
      const r = await fetch('data/web/manifest.json', { cache: 'no-cache' });
      if (!r.ok) { if (manual) this.toast('Na serveru nejsou žádná data (data/web/manifest.json)', 'bad'); return; }
      const man = await r.json();
      const metas = await DB.listMeta();
      const need = [];
      for (const sym of [...new Set(man.files.map(f => f.sym))]) {
        if (!getInstrument(sym)) continue;
        const local = metas.find(m => m.src === 'histdata' && (m.instrument || m.symbol) === sym);
        const fl = man.files.filter(f => f.sym === sym && (!local || f.to > local.to + 60));
        need.push(...fl);
      }
      if (!need.length) { if (manual) this.toast('Data jsou aktuální', 'good'); return; }
      const mb = need.reduce((a, f) => a + (f.bytes || 0), 0) / 1e6;
      show(`Stahuji data ze serveru (${need.length} souborů, ${mb.toFixed(0)} MB)…`);
      let n = 0;
      const files = need.map(f => ({
        name: f.file.replace(/\.gz$/, ''),
        text: async () => {
          show(`Stahuji ${f.sym} ${f.year} (${++n}/${need.length})…`);
          const res = await fetch('data/web/' + f.file, { cache: 'no-cache' });
          if (!res.ok) throw new Error(`${f.file}: HTTP ${res.status}`);
          const buf = new Uint8Array(await res.arrayBuffer());
          if (buf[0] === 0x1f && buf[1] === 0x8b) return await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
          return new TextDecoder().decode(buf);
        },
      }));
      await this.importFolder(files, { auto: true, status: m => { if (!/^.+: načítám/.test(m)) show(m); } });
    } catch (e) {
      console.error(e); this.toast('Stažení dat ze serveru selhalo: ' + e.message, 'bad');
    } finally {
      this._srvBusy = false; pill.classList.add('hidden');
    }
  },

  /** Přidá nová data do existující datové sady (stejné id → session dál fungují). */
  async updateDataset(id, files) {
    const st = $('imStatus');
    try {
      const meta = this._metas.find(m => m.id === id);
      st.textContent = 'Načítám…';
      await new Promise(r => setTimeout(r, 30));
      const old = await DB.getBars(id);
      const parts = [{ t: Array.from(old.t), o: Array.from(old.o), h: Array.from(old.h), l: Array.from(old.l), c: Array.from(old.c) }];
      for (const f of files) parts.push(Data.parseCSV(await f.text(), 0));
      const bars = Data.merge(parts);
      const added = bars.t.length - meta.n;
      Object.assign(meta, { n: bars.t.length, from: bars.t[0], to: bars.t[bars.t.length - 1], price: bars.c[bars.c.length - 1] });
      await DB.save(meta, bars);
      if (this.ds && this.ds.meta.id === id) {
        this.saveNow();
        this.ds = Data.build(meta, bars);
        if (this.s && this.s.datasetId === id) { await this.openSession(this.s); await this.showSessions(); }
      }
      this.toast(`Data ${meta.symbol} aktualizována: +${added.toLocaleString('cs-CZ')} barů, nově do ${Util.fmtDate(meta.to)}`, 'good');
      await this.showSessions();
    } catch (e) { console.error(e); st.innerHTML = `<span class="neg">Chyba: ${esc(e.message)}</span>`; }
  },
  async makeDemo(instId) {
    const inst = INSTRUMENTS.find(i => i.id === instId) || INSTRUMENTS[0];
    if ($('imStatus')) $('imStatus').textContent = 'Generuji…';
    await new Promise(r => setTimeout(r, 30));
    const bars = Data.makeDemo(inst);
    const meta = Data.makeMeta(`Demo ${inst.id} (syntetická data)`, inst.id, bars);
    meta.instrument = inst.id;
    await DB.save(meta, bars);
    this.nf.inst = inst.id; this.nf.dataId = meta.id; this.nf.start = null;
    await this.showSessions();
  },

  async modalAction(act, id) {
    const list = this.loadSessions();
    switch (act) {
      case 'closeModal': this.hideModal(); break;
      case 'open': {
        const s = list.find(x => x.id === id);
        try { this.saveNow(); await this.openSession(s); } catch (e) { this.toast(e.message, 'bad'); }
        break;
      }
      case 'dupSession': {
        const s = list.find(x => x.id === id); if (!s) break;
        const c = JSON.parse(JSON.stringify(s)); c.id = 's' + Date.now().toString(36); c.name += ' (kopie)'; c.updated = Date.now();
        list.push(c); this.saveSessions(list); this.showSessions(); break;
      }
      case 'delSession': {
        const s = list.find(x => x.id === id);
        if (!confirm(`Smazat session „${s.name}“ včetně historie obchodů?`)) break;
        this.saveSessions(list.filter(x => x.id !== id));
        if (this.s && this.s.id === id) { this.s = null; this.chart.setSource(null, -1, null, 5); }
        this.showSessions(); break;
      }
      case 'delData': {
        const used = list.filter(x => x.datasetId === id).length;
        if (!confirm(`Smazat tato data?${used ? ` Používá je ${used} session – ty pak nepůjdou otevřít.` : ''}`)) break;
        await DB.remove(id);
        if (this.ds && this.ds.meta.id === id) { this.ds = null; this.s = null; this.chart.setSource(null, -1, null, 5); }
        this.showSessions(); break;
      }
      case 'create': this.createSession(); break;
      case 'demo': this.makeDemo($('imInst').value); break;
      case 'srvdata': this.hideModal(); this.syncServerData(true); break;
      case 'demoInst': this.makeDemo(this.nf.inst); break;
      case 'nfInst': this.nf.inst = id; this.renderNewForm(); break;
      case 'nfBal': this.nf.bal = +id; this.nf.custom = false; this.renderNewForm(); break;
      case 'nfEnd': this.nf.endMode = id; if (id === 'custom' && !this.nf.end) { const m = (this._metas || []).find(x => x.id === this.nf.dataId); if (m) this.nf.end = Util.toInput(m.to); } this.renderNewForm(); break;
      case 'nfCustom': this.nf.custom = true; this.renderNewForm(); $('nfBalCustom').focus(); $('nfBalCustom').select(); break;
    }
  },

  /* ---------- měnitelná velikost panelů ---------- */
  initSplitters() {
    const app = $('app');
    let lay = {};
    try { lay = JSON.parse(localStorage.getItem('fxr.layout') || '{}'); } catch { }
    const apply = () => {
      app.style.setProperty('--sideW', (lay.side || 260) + 'px');
      app.style.setProperty('--bottomH', (lay.bottom || 210) + 'px');
      app.classList.toggle('side-hidden', !!lay.sideHidden);
      $('chartCol').classList.toggle('nobottom', !!lay.bottomCollapsed);
      $('railOrder').classList.toggle('on', !lay.sideHidden);
      $('btnPositions').classList.toggle('on', !lay.bottomCollapsed);
      $('railPos').classList.toggle('on', !lay.bottomCollapsed && this.tab !== 'stats');
      $('railStats').classList.toggle('on', !lay.bottomCollapsed && this.tab === 'stats');
    };
    const save = () => localStorage.setItem('fxr.layout', JSON.stringify(lay));
    this.layout = lay; this.applyLayout = () => { apply(); save(); };
    apply();
    const drag = (el, cls, onMove) => {
      el.addEventListener('mousedown', e => {
        e.preventDefault();
        el.classList.add('drag'); document.body.classList.add('resizing', cls);
        const mv = ev => { onMove(ev); apply(); };
        const up = () => {
          window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up);
          el.classList.remove('drag'); document.body.classList.remove('resizing', cls);
          save(); if (this.tab === 'stats') this.drawEquity();
        };
        window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up);
      });
    };
    drag($('splitSide'), 'col', e => {
      lay.sideHidden = false;
      lay.side = Math.round(Math.max(200, Math.min(window.innerWidth * 0.6, window.innerWidth - e.clientX - 2)));
    });
    drag($('splitBottom'), 'row', e => {
      const h = $('rangeBar').getBoundingClientRect().top - e.clientY - 2;
      lay.bottomCollapsed = h < 60;
      lay.bottom = Math.round(Math.max(80, Math.min(window.innerHeight * 0.75, h)));
    });
    $('splitSide').addEventListener('dblclick', () => this.showOrderPanel(false));
    $('splitBottom').addEventListener('dblclick', () => { lay.bottomCollapsed = !lay.bottomCollapsed; this.applyLayout(); });
  },

  /* ---------- toast ---------- */
  toast(msg, kind = '') {
    const el = document.createElement('div');
    el.className = 'toast ' + kind; el.textContent = msg;
    $('toasts').appendChild(el);
    while ($('toasts').children.length > 5) $('toasts').firstChild.remove();
    setTimeout(() => el.classList.add('out'), 3200);
    setTimeout(() => el.remove(), 3700);
  },

  /* ---------- události ---------- */
  bindUI() {
    $('btnSessions').onclick = () => this.showDash('overview');
    $('railDash').onclick = () => this.showDash('overview');
    $('railOrder').onclick = () => this.showOrderPanel();
    $('btnSideClose').onclick = () => this.showOrderPanel(false);
    $('railPos').onclick = () => this.showBottom(this.tab === 'stats' ? 'positions' : this.tab);
    $('railStats').onclick = () => this.showBottom('stats');
    $('btnPositions').onclick = () => this.showBottom(this.tab === 'stats' ? 'positions' : this.tab);
    $('btnSplit').onclick = e => { e.stopPropagation(); const r = $('btnSplit').getBoundingClientRect(); setTimeout(() => this.showMenu(this.splitItems(), r.left - 150, r.bottom + 6), 0); };
    $('btnFull').onclick = () => { if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen && document.documentElement.requestFullscreen(); };
    $('btnAutoScale').onclick = () => { this.chart.auto = true; this.onAutoChanged(); this.chart.requestRender(); };
    $('ranges').onclick = e => { const b = e.target.closest('[data-r]'); if (b) this.setRange(b.dataset.r); };
    $('qBuy').onclick = () => this.quickTrade('buy');
    $('qSell').onclick = () => this.quickTrade('sell');
    $('tkRiskChips').onclick = e => {
      const b = e.target.closest('[data-v]'); if (!b || !this.s) return;
      if (this.tk.sizeMode !== 'risk') { this.tk.sizeMode = 'risk'; this.applyUnits && this.applyUnits(); }
      this.tk.size = +b.dataset.v; $('tkSize').value = this.tk.size; this.updateTicket(); this.chart.requestRender();
    };
    $('tfBtn').onclick = e => {
      e.stopPropagation();
      const m = $('tfMenu'), r = $('tfBtn').getBoundingClientRect();
      m.classList.toggle('hidden'); m.style.left = r.left + 'px'; m.style.top = (r.bottom + 6) + 'px';
    };
    $('tfButtons').onclick = e => {
      const f = e.target.closest('[data-fav]'); if (f) { e.stopPropagation(); this.toggleTfFav(f.dataset.fav); return; }
      const b = e.target.closest('[data-tf]'); if (b && this.s) { this.setTF(b.dataset.tf); $('tfMenu').classList.add('hidden'); }
    };
    $('tfFav').onclick = e => { const b = e.target.closest('[data-tf]'); if (b && this.s) this.setTF(b.dataset.tf); };
    $('btnStepTf').onclick = e => {
      e.stopPropagation(); if (!this.s) return;
      const r = $('btnStepTf').getBoundingClientRect(), cur = this.stepTf || this.s.tf;
      const items = Data.availableTFs(this.ds).map(t => [t.id === cur ? '●' : '', `Skákat po svíčkách ${t.label}${t.id === this.s.tf ? ' (TF grafu)' : ''}`, '', () => { this.stepTf = t.id; this.updateStepLbl(); }]);
      setTimeout(() => { this.showMenu(items, r.left, r.top - 10); const m = $('chartMenu'); m.style.top = Math.max(4, r.top - m.offsetHeight - 6) + 'px'; }, 0);
    };
    $('btnPlay').onclick = () => this.togglePlay();
    $('btnStep').onclick = () => this.step('tf');
    $('btnStepBase').onclick = () => this.step('base');
    $('speed').onchange = () => { if (this.playing) this.play(); };
    $('btnSkip').onclick = e => { e.stopPropagation(); this.toggleSkipMenu(undefined, $('btnSkip')); };
    $('btnCal').onclick = e => { e.stopPropagation(); this.toggleSkipMenu(undefined, $('btnCal')); };
    $('railSettings').onclick = e => { e.stopPropagation(); this.toggleColors(); };
    $('colorPanel').addEventListener('input', e => { const k = e.target.dataset.col; if (k) this.setColor(k, e.target.value); });
    $('colorPanel').onclick = e => {
      const p = e.target.closest('[data-preset]'); if (p) { this.applyColorPreset(p.dataset.preset); return; }
      const c = e.target.closest('[data-clear]'); if (c) this.setColor(c.dataset.clear, '');
    };
    $('skipMenu').onclick = e => {
      if (e.target.id === 'btnJump') return this.jump();
      const b = e.target.closest('.mi'); if (!b || b.disabled) return;
      this.toggleSkipMenu(false);
      if (b.dataset.end) { if (confirm('Ukončit session? Otevřené pozice se zavřou za trh a čekající příkazy se zruší.')) this.finishSession(true); return; }
      if (b.dataset.skip != null) this.skipToTime(this._skipC[+b.dataset.skip], this.SKIPS[+b.dataset.skip].label);
      else this.skipToTime(this._skipRel[+b.dataset.rel], b.querySelector('span').textContent);
    };
    $('skipMenu').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'jumpDate') this.jump(); });
    document.addEventListener('mousedown', e => {
      if (!e.target.closest('#skipMenu, #btnSkip, #btnCal')) this.toggleSkipMenu(false);
      if (!e.target.closest('#colorPanel, #railSettings')) $('colorPanel').classList.add('hidden');
      if (!e.target.closest('#tfMenu, #tfBtn')) $('tfMenu').classList.add('hidden');
      if (!e.target.closest('#chartMenu')) this.hideChartMenu();
    });
    $('chartMenu').onclick = e => {
      const b = e.target.closest('.mi'); if (!b || b.disabled) return;
      const fn = this._menuActs[+b.dataset.i]; this.hideChartMenu(); fn && fn();
    };
    window.addEventListener('blur', () => this.hideChartMenu());
    window.addEventListener('resize', () => this.hideChartMenu());
    $('tzSel').innerHTML = Util.TZS.map(z => `<option value="${z.id}"${z.id === Util.TZ ? ' selected' : ''}>${z.short} · ${z.name}</option>`).join('');
    $('tzSel').onchange = e => this.setTZ(e.target.value);

    $('tools').onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.tool) {
        // klik na hvězdičku v pravém horním rohu nástroje = přidat/odebrat z oblíbených
        const r = b.getBoundingClientRect();
        if (e.clientX > r.right - 14 && e.clientY < r.top + 14) { this.toggleFav(b.dataset.tool); return; }
        this.chart.setTool(b.dataset.tool);
      }
      else if (b.id === 'btnMagnet') { const r = b.getBoundingClientRect(); setTimeout(() => this.showMenu(this.magnetItems(), r.right + 6, r.top), 0); }
      else if (b.id === 'btnClearDrawings') { if (this.s && this.s.drawings.length && confirm('Smazat všechny kresby?')) { this.s.drawings = []; this.chart.selected = null; this.onDrawingsChanged(); } }
      else if (b.id === 'btnAutoScale') { this.chart.auto = true; this.onAutoChanged(); this.chart.requestRender(); }
      else if (b.id === 'btnResetView') this.chart.resetView();
      else if (b.id === 'btnFavs') { const r = b.getBoundingClientRect(); setTimeout(() => this.showMenu(this.favItems(), r.right + 6, r.top), 0); }
      else if (b.id === 'btnSplit') { const r = b.getBoundingClientRect(); setTimeout(() => this.showMenu(this.splitItems(), r.right + 6, r.top), 0); }
    };

    // tiket
    const tk = this.tk;
    const upd = () => { tk.src = null; tk.placed = null; this.updateTicket(); this.chart.requestRender(); };
    const show = () => { tk.preview = true; };
    $('tkBuy').onclick = () => { show(); if (tk.side !== 'buy') { tk.lock = null; tk.side = 'buy'; if (tk.type !== 'market') this.defaultEntry(); } upd(); };
    $('tkSell').onclick = () => { show(); if (tk.side !== 'sell') { tk.lock = null; tk.side = 'sell'; if (tk.type !== 'market') this.defaultEntry(); } upd(); };
    $('tkType').onclick = e => {
      const b = e.target.closest('[data-v]'); if (!b || !this.s) return;
      // opětovný klik na aktivní typ = skrýt / zobrazit náhled na grafu
      if (tk.type === b.dataset.v) { tk.preview = !tk.preview; upd(); return; }
      tk.type = b.dataset.v; tk.preview = true; if (tk.type !== 'market') this.defaultEntry(); upd();
    };
    $('tkSizeMode').onclick = e => {
      const b = e.target.closest('[data-v]'); if (!b || !this.s || tk.sizeMode === b.dataset.v) return;
      const lots = this.ticketLots();
      tk.sizeMode = b.dataset.v; tk.size = tk.sizeMode === 'lots' ? (this.isMicro() ? Math.round((lots || 0.1) * 10) : (lots || this.lotStep())) : 1;
      this.applyUnits();
      $('tkSize').value = tk.size; upd();
    };
    $('tkEntry').oninput = e => { show(); const v = parseFloat(e.target.value); if (!isNaN(v)) { tk.entry = v; upd(); } };
    $('tkSl').oninput = e => { show(); this.unlockLevels(); tk.sl = parseFloat(e.target.value) || 0; upd(); };
    $('tkTp').oninput = e => { show(); this.unlockLevels(); tk.tp = parseFloat(e.target.value) || 0; upd(); };
    $('tkSize').oninput = e => { show(); tk.size = parseFloat(e.target.value) || 0; upd(); };
    $('tkSlOn').onchange = e => { tk.slOn = e.target.checked; upd(); };
    $('tkTpOn').onchange = e => { tk.tpOn = e.target.checked; upd(); };
    $('tkPreview').onchange = e => { tk.preview = e.target.checked; upd(); };
    $('tkSubmit').onclick = () => this.submitTicket();
    $('tkMicro').onchange = e => this.setMicro(e.target.checked);
    $('tkSummary').onclick = e => { if (e.target.closest('[data-micro]')) this.setMicro(true); };
    $('tkSrc').onclick = e => { if (e.target.closest('.unlock')) { this.unlockLevels(); this.updateTicket(); this.chart.requestRender(); } };
    $('btnCloseAll').onclick = () => { if (this.s && this.s.positions.length && confirm('Zavřít všechny pozice za trh?')) this.closeAll(); };

    // spodní panel
    $('tabs').onclick = e => {
      if (e.target.closest('#btnCollapse')) { this.showBottom(); return; }
      const b = e.target.closest('[data-tab]'); if (b) { this.tab = b.dataset.tab; if (this.layout.bottomCollapsed) { this.layout.bottomCollapsed = false; this.applyLayout(); } this.renderTab(); }
    };
    $('tabContent').onclick = e => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const id = +b.dataset.id;
      if (b.dataset.act === 'close') this.closeManual(id);
      if (b.dataset.act === 'be') this.breakEven(id);
      if (b.dataset.act === 'cancel') this.cancelOrder(id);
      if (b.dataset.act === 'export') this.exportCSV();
      if (b.dataset.act === 'analytics') this.showDash('analytics', this.s.id);
    };
    $('tabContent').addEventListener('change', e => {
      const el = e.target; if (!el.dataset.field && !el.dataset.hist) return;
      if (el.dataset.hist) { const x = this.s.history.find(h => h.id === +el.dataset.hist); if (x) x.note = el.value; this.scheduleSave(); return; }
      const v = el.value.trim() === '' ? null : parseFloat(el.value.replace(',', '.'));
      const obj = el.dataset.pos ? this.s.positions.find(p => p.id === +el.dataset.pos) : this.s.orders.find(o => o.id === +el.dataset.ord);
      if (!obj) return;
      if (el.dataset.field === 'price' && v == null) return;
      obj[el.dataset.field] = v == null || isNaN(v) ? null : this.rp(v);
      el.blur(); this.refresh(); this.scheduleSave();
    });
    $('tabContent').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });

    // modal
    $('modal').onclick = e => { const b = e.target.closest('[data-act]'); if (b) this.modalAction(b.dataset.act, b.dataset.id); };
    $('modal').addEventListener('change', e => {
      if (e.target.id === 'imFile' && e.target.files.length) this.importFiles([...e.target.files]);
      if (e.target.id === 'imFolder' && e.target.files.length) this.importFolder([...e.target.files]);
      if (e.target.classList.contains('upFile') && e.target.files.length) this.updateDataset(e.target.dataset.id, [...e.target.files]);
      if (e.target.id === 'nfData') { this.nf.dataId = e.target.value; this.nf.start = null; this.renderNewForm(); }
      if (e.target.id === 'nfOther' && e.target.value) { this.nf.inst = e.target.value; this.renderNewForm(); }
      if (e.target.id === 'imInst') this.nf.inst = e.target.value;
    });
    $('modal').addEventListener('input', e => {
      const nf = this.nf, id = e.target.id;
      if (id === 'nfName') { nf.name = e.target.value; if (nf.err && nf.name.trim()) { nf.err = false; e.target.classList.remove('invalid'); const m = e.target.closest('.form').querySelector('.errmsg'); if (m) m.remove(); } }
      if (id === 'nfStrategy') nf.strategy = e.target.value;
      if (id === 'nfBalCustom') nf.bal = parseFloat(e.target.value) || 0;
      if (id === 'nfStart') nf.start = e.target.value;
      if (id === 'nfEndDate') nf.end = e.target.value;
    });
    $('modal').addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.closest('#newForm') && e.target.tagName === 'INPUT') this.createSession(); });
    $('modalBg').onclick = e => { if (e.target === $('modalBg') && (this.s || !this.dashHidden())) this.hideModal(); };

    // klávesnice
    document.addEventListener('keydown', e => {
      if (e.target.matches('input, select, textarea')) return;
      if (!$('modalBg').classList.contains('hidden')) { if (e.key === 'Escape' && (this.s || !this.dashHidden())) this.hideModal(); return; }
      if (!this.dashHidden()) { if (e.key === 'Escape' && this.s) this.dashAction('back'); return; }
      if (!this.s) return;
      const tools = { v: 'cursor', h: 'hline', j: 'hray', t: 'trend', r: 'ray', b: 'rect', f: 'fib', l: 'long', s: 'short' };
      if (e.key === 'ArrowRight') { e.preventDefault(); this.step(e.shiftKey ? 'base' : 'tf'); }
      else if (e.key === ' ') { e.preventDefault(); this.togglePlay(); }
      else if (e.key === 'Delete' || e.key === 'Backspace') { this.chart.deleteSelected(); }
      else if (e.key === 'Escape' && !$('chartMenu').classList.contains('hidden')) this.hideChartMenu();
      else if (e.key === 'Escape' && !$('skipMenu').classList.contains('hidden')) this.toggleSkipMenu(false);
      else if (e.altKey && e.code === 'KeyR') { e.preventDefault(); this.chart.resetView(); }
      else if (e.altKey && e.shiftKey && (e.code === 'KeyB' || e.code === 'KeyS') && this.chart.mouse) {
        e.preventDefault();
        const p = this.chart.priceAt(this.chart.mouse.y), inst = getInstrument(this.s.symbol), tick = this.s.settings.tick || (inst && inst.tick) || 0;
        const pr = tick ? this.rp(Math.round(p / tick) * tick) : this.rp(p), side = e.code === 'KeyB' ? 'buy' : 'sell';
        const type = side === 'buy' ? (pr < this.ask() ? 'limit' : 'stop') : (pr > this.bid() ? 'limit' : 'stop');
        this.quickOrder(side, type, pr, this.ticketLots() || this.lotStep());
      }
      else if (e.key === 'Escape') { this.chart.setTool('cursor'); if (this.chart.selected) { this.chart.selected = null; this.onSelectDrawing(null); } else if (this.tk.lock) this.unlockLevels(); this.updateTicket(); this.chart.requestRender(); }
      else if (e.ctrlKey || e.altKey || e.metaKey) return;
      else if (tools[e.key.toLowerCase()]) this.chart.setTool(tools[e.key.toLowerCase()]);
      else if (e.key.toLowerCase() === 'a') { this.chart.auto = true; this.onAutoChanged(); this.chart.requestRender(); }
      else if (e.key.toLowerCase() === 'm') { const m = this.chart.magnet; this.setMagnet(!m ? 'weak' : m === 'weak' ? 'strong' : ''); this.toast('Magnet: ' + ({ '': 'vypnuto', weak: 'slabý', strong: 'silný' })[this.chart.magnet || '']); }
      else if (/^[1-9]$/.test(e.key)) { const b = $('tfFav').children[+e.key - 1]; if (b) this.setTF(b.dataset.tf); }
    });
    // tlačítka po kliknutí ztratí fokus (aby mezerník nespouštěl poslední kliknuté tlačítko)
    document.addEventListener('mouseup', () => { const a = document.activeElement; if (a && a.tagName === 'BUTTON') a.blur(); });
    window.addEventListener('beforeunload', () => this.saveNow());
    this.initSplitters();
    window.addEventListener('resize', () => { if (this.tab === 'stats') this.drawEquity(); });
  },
};


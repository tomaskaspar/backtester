'use strict';
/*
 * Cloudová synchronizace session přes Firebase Firestore (stejný princip jako TomasFinance):
 * anonymní přihlášení + náhodný 8místný kód, pod kterým jsou uložené session.
 *   backtester/{kód}                 – kořenový dokument (jen kvůli ověření, že kód existuje)
 *   backtester/{kód}/sessions/{id}   – { json: celá session jako text, updated, name }
 * Svíčky se nesynchronizují (jsou moc velké) – na každém PC se jednou načte složka data.
 * Bez internetu / bez konfigurace aplikace normálně funguje jen lokálně.
 */
const Cloud = {
  KEY: 'fxr.cloudCode', OFF: 'fxr.cloudOff',
  app: null, db: null, auth: null, code: null, unsub: null,
  cache: {}, pend: {}, del: new Set(), timer: null,

  available() { return typeof firebase !== 'undefined' && typeof FIREBASE_CONFIG !== 'undefined' && !!FIREBASE_CONFIG.apiKey; },
  init() {
    if (this.db) return true;
    if (!this.available()) return false;
    try {
      this.app = firebase.initializeApp(FIREBASE_CONFIG, 'backtester');
      this.auth = this.app.auth();
      this.db = this.app.firestore();
      return true;
    } catch (e) { console.error(e); return false; }
  },
  genCode() {
    const ch = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', r = new Uint32Array(8);
    crypto.getRandomValues(r);
    return Array.from(r, x => ch[x % ch.length]).join('');
  },
  clean(code) { return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); },
  pretty(code) { return code ? code.slice(0, 4) + '-' + code.slice(4) : ''; },
  signIn() {
    return new Promise((res, rej) => {
      const off = this.auth.onAuthStateChanged(u => {
        off();
        if (u) res(u); else this.auth.signInAnonymously().then(c => res(c.user)).catch(rej);
      }, rej);
    });
  },
  col(code = this.code) { return this.db.collection('backtester').doc(code).collection('sessions'); },
  writeLocal(list) { localStorage.setItem('fxr.sessions', JSON.stringify(list)); },

  /** Připojení: create = nový kód (nahraje místní session), jinak přihlášení existujícím kódem (sloučí). */
  async connect(code, create) {
    if (!this.init()) throw new Error('Cloud není k dispozici (chybí internet nebo konfigurace Firebase).');
    code = this.clean(code);
    if (code.length !== 8) throw new Error('Kód má 8 znaků (písmena a číslice).');
    await this.signIn();
    const root = this.db.collection('backtester').doc(code);
    if (create) await root.set({ created: firebase.firestore.FieldValue.serverTimestamp() });
    else if (!(await root.get()).exists) throw new Error('Tento kód neexistuje. Zkontroluj ho, nebo vytvoř nový.');

    const snap = await this.col(code).get();
    const local = App.loadSessions(), changed = [];
    this.cache = {};
    snap.forEach(d => {
      const j = d.data().json; if (!j) return;
      this.cache[d.id] = j;
      let r; try { r = JSON.parse(j); } catch { return; }
      const i = local.findIndex(x => x.id === r.id);
      if (i < 0) { local.push(r); changed.push(r.id); }
      else if ((r.updated || 0) > (local[i].updated || 0)) { local[i] = r; changed.push(r.id); }
    });
    this.writeLocal(local);
    this.code = code;
    localStorage.setItem(this.KEY, code);
    localStorage.removeItem(this.OFF);
    this.queue(local);          // místní session, které v cloudu nejsou (nebo jsou novější), se nahrají
    this.subscribe();
    if (changed.length) App.onCloudChange(changed);
    return code;
  },

  subscribe() {
    if (this.unsub) this.unsub();
    this.unsub = this.col().onSnapshot(snap => {
      const changed = [];
      let list = null;
      for (const ch of snap.docChanges()) {
        if (ch.doc.metadata.hasPendingWrites) continue;
        const id = ch.doc.id;
        list = list || App.loadSessions();
        if (ch.type === 'removed') {
          if (!(id in this.cache)) continue;
          delete this.cache[id];
          const i = list.findIndex(x => x.id === id);
          if (i >= 0) { list.splice(i, 1); changed.push(id); }
          continue;
        }
        const j = ch.doc.data().json;
        if (!j || this.cache[id] === j || this.pend[id]) continue;
        let r; try { r = JSON.parse(j); } catch { continue; }
        this.cache[id] = j;
        const i = list.findIndex(x => x.id === id);
        if (i >= 0 && (list[i].updated || 0) > (r.updated || 0)) continue; // místní je novější
        if (i >= 0) list[i] = r; else list.push(r);
        changed.push(id);
      }
      if (changed.length) { this.writeLocal(list); App.onCloudChange(changed); }
    }, e => App.toast('Cloud: ' + e.message, 'bad'));
  },

  /** Zavolá se při každém uložení session – změny se pošlou do cloudu (seskupené, max. jednou za 3 s). */
  queue(list) {
    if (!this.code) return;
    const ids = new Set();
    for (const s of list) {
      ids.add(s.id);
      const j = JSON.stringify(s);
      if (this.cache[s.id] !== j) { this.pend[s.id] = j; this.del.delete(s.id); }
    }
    for (const id in this.cache) if (!ids.has(id) && !this.pend[id]) this.del.add(id);
    if (Object.keys(this.pend).length || this.del.size) { clearTimeout(this.timer); this.timer = setTimeout(() => this.flush(), 3000); }
  },
  async flush() {
    clearTimeout(this.timer);
    if (!this.code || (!Object.keys(this.pend).length && !this.del.size)) return;
    const pend = this.pend, del = this.del, col = this.col();
    this.pend = {}; this.del = new Set();
    const batch = this.db.batch();
    for (const id in pend) {
      let meta = {}; try { const s = JSON.parse(pend[id]); meta = { updated: s.updated || Date.now(), name: s.name || '' }; } catch { /* nic */ }
      batch.set(col.doc(id), { json: pend[id], ...meta });
      this.cache[id] = pend[id];
    }
    for (const id of del) { batch.delete(col.doc(id)); delete this.cache[id]; }
    try { await batch.commit(); }
    catch (e) {
      console.error(e);
      for (const id in pend) { delete this.cache[id]; if (!this.pend[id]) this.pend[id] = pend[id]; }
      App.toast('Synchronizace selhala: ' + e.message, 'bad');
    }
  },

  disconnect() {
    this.flush();
    if (this.unsub) this.unsub();
    this.unsub = null; this.code = null; this.cache = {}; this.pend = {}; this.del = new Set();
    localStorage.removeItem(this.KEY);
  },

  /* ---------- přihlašovací okno ---------- */
  showLogin(msg) {
    let el = $('login');
    if (!el) {
      el = document.createElement('div'); el.id = 'login'; document.body.appendChild(el);
      el.onclick = e => { const b = e.target.closest('[data-l]'); if (b) this.loginAction(b.dataset.l); };
      el.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.id === 'lgCode') this.loginAction('join'); e.stopPropagation(); });
    }
    const ok = this.init();
    let body;
    if (this._newCode) {
      body = 'NEWCODE';
    } else if (this.code) {
      body = `<h2>☁ Přihlášeno</h2>
        <p>Tvůj kód:</p><div class="lgcode">${this.pretty(this.code)}</div>
        <p class="muted">Na jiném počítači otevři aplikaci a zadej tenhle kód – uvidíš stejné session, obchody i statistiky.
        Svíčky se nesynchronizují: na novém PC je jednou načti přes 🗂 Data → 📁 Načíst celou složku data.</p>
        <div class="lgrow"><button class="btn" data-l="copy">Zkopírovat kód</button><button class="btn danger" data-l="logout">Odhlásit</button><button class="btn primary" data-l="close">Hotovo</button></div>`;
    }
    if (body === 'NEWCODE') {
      body = `<h2>Tvůj nový kód</h2><div class="lgcode">${this.pretty(this._newCode)}</div>
        <p><b>Ulož si ho</b> (poznámky v mobilu, správce hesel…). Bez něj se ke svým session na jiném počítači nedostaneš.
        Nikomu ho neposílej – kdo zná kód, vidí tvoje data.</p>
        <div class="lgrow"><button class="btn" data-l="copy">Zkopírovat kód</button><button class="btn primary" data-l="close">Mám ho uložený, pokračovat</button></div>`;
    } else if (!body) {
      body = `<h2>◆ Backtester</h2>
        <p>Přihlas se svým kódem – session, obchody a statistiky pak máš na každém počítači.</p>
        <div class="lgrow"><input id="lgCode" placeholder="např. K7M2-QX9P" maxlength="9" autocomplete="off" spellcheck="false"${ok ? '' : ' disabled'}>
          <button class="btn primary" data-l="join"${ok ? '' : ' disabled'}>Přihlásit</button></div>
        <div class="lgor">nebo</div>
        <button class="btn full" data-l="create"${ok ? '' : ' disabled'}>Nemám kód – vytvořit nový</button>
        ${ok ? '' : '<p class="neg">Cloud není dostupný (bez internetu?). Můžeš pokračovat jen na tomto počítači.</p>'}
        <button class="btn link" data-l="skip">Pokračovat bez přihlášení (jen na tomto počítači)</button>`;
    }
    el.innerHTML = `<div class="lgbox">${body}<div id="lgMsg">${msg ? esc(msg) : ''}</div></div>`;
    el.classList.remove('hidden');
    const inp = $('lgCode'); if (inp) setTimeout(() => inp.focus(), 30);
  },
  hideLogin() { const el = $('login'); if (el) el.classList.add('hidden'); this._newCode = null; if (!App.dashHidden()) App.renderDash(); },
  async loginAction(a) {
    const msg = t => { const m = $('lgMsg'); if (m) m.innerHTML = t; };
    if (a === 'skip') { localStorage.setItem(this.OFF, '1'); this.hideLogin(); return; }
    if (a === 'close') { this.hideLogin(); return; }
    if (a === 'copy') { const c = this.pretty(this.code || this._newCode); navigator.clipboard.writeText(c).then(() => App.toast('Kód zkopírován', 'good'), () => msg('Kopírování se nepovedlo – opiš si kód ručně.')); return; }
    if (a === 'logout') {
      if (!confirm('Odhlásit? Session zůstanou na tomto počítači, jen se přestanou synchronizovat.')) return;
      this.disconnect(); this.showLogin(); App.renderDash(); return;
    }
    if (a === 'join' || a === 'create') {
      const code = a === 'create' ? this.genCode() : this.clean(($('lgCode') || {}).value);
      if (a === 'join' && code.length !== 8) { msg('<span class="neg">Kód má 8 znaků.</span>'); return; }
      msg('Připojuji…');
      try {
        await this.connect(code, a === 'create');
        if (a === 'create') { this._newCode = code; this.showLogin(); }
        else { App.toast('Přihlášeno – session se synchronizují', 'good'); this.hideLogin(); }
      } catch (e) {
        console.error(e);
        const t = /permission|insufficient/i.test(e.message)
          ? 'Firebase zatím nepovoluje ukládat data backtesteru – do pravidel Firestore je potřeba přidat sekci „backtester“ (návod v README).'
          : e.message;
        msg(`<span class="neg">${esc(t)}</span>`);
      }
    }
  },
};

window.addEventListener('visibilitychange', () => { if (document.hidden) Cloud.flush(); });
window.addEventListener('pagehide', () => Cloud.flush());

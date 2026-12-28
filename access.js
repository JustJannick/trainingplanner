/* Access approval for JustJannick's apps (Accomplishments and justHealth).
 *
 * Signing in isn't enough to use an app: the owner has to approve each new person first.
 * The real lock is in the Firestore security rules (see the setup guide). This script is
 * the friendly side of it: it shows new people a "waiting for approval" screen, opens the
 * app by itself once they're approved, and gives the owner a panel to approve, deny or
 * remove people. The same file is used by both apps.
 *
 *   AccessGate.init({FB, fs, app: 'justHealth', signOut, accent, accentInk, font, scheme})
 *   await AccessGate.check(user)   resolves once this person may use the app
 *   AccessGate.reset()             call when the person signs out
 *   AccessGate.isOwner()           true for the owner
 *   AccessGate.openPanel()         the owner's approval panel
 *   AccessGate.onChange(cb)        cb({owner, waiting}) whenever that changes
 */
(function () {
  'use strict';
  const COL = 'appAccess';
  let O = null, user = null, owner = false, all = [], ownSub = null, allSub = null, gateResolve = null, passed = false;
  let root = null, gate = null, panel = null, pill = null, checkingTimer = null;
  const subs = new Set();
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const okKey = uid => 'ag.ok.' + uid;
  const remember = ok => { try { ok ? localStorage.setItem(okKey(user.uid), '1') : localStorage.removeItem(okKey(user.uid)); } catch (e) {} };
  const remembered = () => { try { return localStorage.getItem(okKey(user.uid)) === '1'; } catch (e) { return false; } };
  const ownerKey = uid => 'ag.owner.' + uid;
  const wasOwner = () => { try { return localStorage.getItem(ownerKey(user.uid)) === '1'; } catch (e) { return false; } };
  function pass(how) { if (gateResolve) { const r = gateResolve; gateResolve = null; passed = true; hideGate(); r(how); } }
  const waitingCount = () => all.filter(a => a.status === 'pending').length;
  const notify = () => { const s = {owner, waiting: owner ? waitingCount() : 0}; subs.forEach(cb => { try { cb(s); } catch (e) {} }); updatePill(); };
  const fmt = ms => ms ? new Date(ms).toLocaleDateString(undefined, {month: 'short', day: 'numeric', year: 'numeric'}) : '';

  function style() {
    if (document.getElementById('ag-style')) return;
    const st = document.createElement('style'); st.id = 'ag-style';
    st.textContent = `
#ag-root{--ag-bg:#f3f5f9;--ag-card:#fff;--ag-ink:#121522;--ag-mute:#59627a;--ag-line:#dde2ec;--ag-soft:#eef1f7;font-family:var(--ag-font);color:var(--ag-ink)}
#ag-root.ag-dark{--ag-bg:#141626;--ag-card:#1f2236;--ag-ink:#ecebf2;--ag-mute:#a6a4bb;--ag-line:#34374f;--ag-soft:#272a42}
#ag-root *{box-sizing:border-box}
.ag-gate,.ag-panel{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:24px;overflow:auto;font-size:16px;line-height:1.5}
.ag-gate{background:var(--ag-bg)}
.ag-panel{background:rgba(6,8,16,.62)}
.ag-card{width:min(440px,100%);padding:28px;border:1px solid var(--ag-line);border-radius:18px;background:var(--ag-card);box-shadow:0 18px 50px rgba(0,0,0,.18)}
.ag-panel .ag-card{width:min(640px,100%);max-height:calc(100dvh - 48px);overflow:auto}
.ag-card h2{margin:0 0 8px;font-size:22px;line-height:1.25;font-weight:750;letter-spacing:-.01em}
.ag-card h3{margin:22px 0 8px;font-size:14px;font-weight:700;color:var(--ag-mute)}
.ag-card p{margin:0 0 12px;color:var(--ag-mute)}
.ag-card p b{color:var(--ag-ink);font-weight:600;word-break:break-word}
.ag-btns{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
.ag-btn{display:inline-flex;align-items:center;justify-content:center;height:40px;padding:0 16px;border-radius:10px;border:1px solid var(--ag-line);background:transparent;color:var(--ag-ink);font:inherit;font-size:15px;font-weight:600;cursor:pointer}
.ag-btn:hover{background:var(--ag-soft)}
.ag-btn.pri{background:var(--ag-accent);border-color:transparent;color:var(--ag-accent-ink)}
.ag-btn.pri:hover{filter:brightness(1.08)}
.ag-btn.sm{height:34px;padding:0 12px;font-size:14px}
.ag-btn:focus-visible{outline:2px solid var(--ag-accent);outline-offset:2px}
.ag-id{display:flex;align-items:center;gap:8px;margin:6px 0 4px;padding:8px 10px;border-radius:10px;background:var(--ag-soft)}
.ag-id code{flex:1;min-width:0;overflow-wrap:anywhere;font-size:14px}
.ag-row{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 0;border-top:1px solid var(--ag-line)}
.ag-row:first-of-type{border-top:0}
.ag-who{min-width:0}
.ag-who b{display:block;font-weight:600;overflow-wrap:anywhere}
.ag-who span{display:block;font-size:13px;color:var(--ag-mute)}
.ag-acts{display:flex;flex-wrap:wrap;gap:6px;justify-content:flex-end}
.ag-none{margin:0;color:var(--ag-mute);font-size:14px}
.ag-pill{position:fixed;left:16px;bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147482000;height:40px;padding:0 16px;border:0;border-radius:20px;background:var(--ag-accent);color:var(--ag-accent-ink);font:inherit;font-size:14px;font-weight:650;box-shadow:0 8px 24px rgba(0,0,0,.3);cursor:pointer}
@media (max-width:520px){.ag-row{flex-direction:column;align-items:stretch}.ag-acts{justify-content:flex-start}.ag-card{padding:22px}}`;
    document.head.appendChild(st);
  }
  function ensureRoot() {
    if (root && root.isConnected) return root;
    root = document.createElement('div'); root.id = 'ag-root';
    root.style.setProperty('--ag-accent', O.accent || '#1747c9');
    root.style.setProperty('--ag-accent-ink', O.accentInk || '#fff');
    root.style.setProperty('--ag-font', O.font || 'system-ui,-apple-system,"Segoe UI",Roboto,sans-serif');
    const mq = window.matchMedia ? matchMedia('(prefers-color-scheme: dark)') : null;
    const scheme = () => root.classList.toggle('ag-dark', O.scheme === 'dark' || (O.scheme !== 'light' && !!(mq && mq.matches)));
    scheme(); if (mq && mq.addEventListener) mq.addEventListener('change', scheme);
    document.body.appendChild(root);
    return root;
  }

  /* ---------- the screen people see until they're approved ---------- */
  function showGate(kind) {
    clearTimeout(checkingTimer);
    ensureRoot();
    if (!gate) { gate = document.createElement('div'); gate.className = 'ag-gate'; gate.setAttribute('role', 'dialog'); gate.setAttribute('aria-modal', 'true'); gate.setAttribute('aria-labelledby', 'ag-gtitle'); root.appendChild(gate); }
    const who = `<b>${esc(user.email || user.displayName || 'your account')}</b>`;
    const app = esc(O.app);
    const out = '<button class="ag-btn" type="button" data-ag="out">Sign out</button>';
    const S = {
      checking: ['Checking your access', `<p>One moment...</p>`, ''],
      waiting: ['Waiting for approval', `<p>You're signed in as ${who}. The owner needs to approve your account before you can use ${app}.</p><p>This page opens by itself as soon as you're approved.</p>`, out],
      denied: ["You don't have access", `<p>${who} hasn't been approved to use ${app}.</p>`, out],
      removed: ['Your access was removed', `<p>${who} can no longer use ${app}.</p>`, out],
      offline: ["You're offline", `<p>Connect to the internet so ${app} can check your access.</p>`, '<button class="ag-btn pri" type="button" data-ag="retry">Try again</button>' + out],
      setup: ['Access approval isn\'t set up yet', `<p>${app} needs its new Firestore rules before anyone can use it. If this is your app, put this user ID into the rules, as the setup guide describes.</p>
        <div class="ag-id"><code>${esc(user.uid)}</code><button class="ag-btn sm" type="button" data-ag="copy">Copy</button></div>`, out],
      error: ["Couldn't check your access", `<p>Reload the page to try again.</p>`, '<button class="ag-btn pri" type="button" data-ag="reload">Reload</button>' + out],
    }[kind];
    gate.innerHTML = `<div class="ag-card"><h2 id="ag-gtitle">${S[0]}</h2>${S[1]}${S[2] ? `<div class="ag-btns">${S[2]}</div>` : ''}</div>`;
    gate.querySelectorAll('[data-ag]').forEach(b => b.addEventListener('click', () => {
      const k = b.dataset.ag;
      if (k === 'out') O.signOut();
      if (k === 'reload') location.reload();
      if (k === 'retry') { const u = user, r = gateResolve; stopSubs(); user = u; gateResolve = r; watchOwn(); }
      if (k === 'copy') {
        const done = () => { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy'; }, 1600); };
        if (navigator.clipboard) navigator.clipboard.writeText(user.uid).then(done, () => {}); else done();
      }
    }));
    const f = gate.querySelector('.ag-btn.pri') || gate.querySelector('.ag-btn'); if (f && kind !== 'checking') f.focus();
  }
  function hideGate() { clearTimeout(checkingTimer); if (gate) { gate.remove(); gate = null; } }

  /* ---------- owner: is this the owner? (only the owner may list everyone's access) ---------- */
  function watchAll() {
    return new Promise(res => {
      let settled = false; const fin = v => { if (!settled) { settled = true; clearTimeout(t); res(v); } };
      const t = setTimeout(() => fin(false), 8000);
      allSub = FB().onSnapshot(FB().collection(O.fs, COL), snap => {
        if (snap.metadata && snap.metadata.fromCache) return; // only the server can say who the owner is
        all = snap.docs.map(d => Object.assign({id: d.id}, d.data()));
        if (!owner) {
          owner = true; remember(true);
          try { localStorage.setItem(ownerKey(user.uid), '1'); } catch (e) {}
          hideGate(); pass('owner');
          // A request the owner's own device made while it was slow to answer: not needed
          if (all.some(a => a.id === user.uid && a.status === 'pending')) FB().deleteDoc(FB().doc(O.fs, COL, user.uid)).catch(() => {});
        }
        fin(true); notify(); renderPanel();
      }, () => { allSub = null; fin(false); });
    });
  }

  /* ---------- everyone else: their own request ---------- */
  function watchOwn() {
    const ref = FB().doc(O.fs, COL, user.uid);
    let asked = false;
    ownSub = FB().onSnapshot(ref, snap => {
      if (owner) return;
      const d = snap.exists() ? snap.data() : null;
      if (!d) {
        if (snap.metadata && snap.metadata.fromCache) return; // wait for the server's answer
        if (passed) { if (wasOwner()) return; remember(false); showGate('removed'); return; }
        if (!asked) {
          asked = true;
          FB().setDoc(ref, {status: 'pending', email: user.email || '', name: user.displayName || '', requestedAt: Date.now(), apps: [O.app]})
            .catch(e => showGate(e && e.code === 'permission-denied' ? 'setup' : 'error'));
        }
        showGate('waiting'); return;
      }
      if (d.status === 'approved') { remember(true); hideGate(); pass('approved'); return; }
      remember(false);
      showGate(passed ? 'removed' : d.status === 'denied' ? 'denied' : 'waiting');
    }, e => {
      const code = e && e.code;
      if (code === 'permission-denied') { showGate('setup'); return; }
      if (passed) return; // already open from an earlier approval on this device
      showGate(code === 'unavailable' || !navigator.onLine ? 'offline' : 'error');
    });
  }

  function stopSubs() {
    if (ownSub) { try { ownSub(); } catch (e) {} ownSub = null; }
    if (allSub) { try { allSub(); } catch (e) {} allSub = null; }
  }

  async function check(u) {
    reset(); style(); ensureRoot();
    user = u;
    return new Promise(resolve => {
      gateResolve = resolve;
      // Approved on this device before: open straight away (also offline), and keep checking in the background
      if (remembered()) pass('remembered');
      else checkingTimer = setTimeout(() => { if (!passed) showGate('checking'); }, 500);
      watchAll().then(isOwner => { if (user && user.uid === u.uid && !isOwner) watchOwn(); });
    });
  }

  function reset() {
    stopSubs(); hideGate(); closePanel();
    user = null; owner = false; all = []; gateResolve = null; passed = false;
    notify();
  }

  /* ---------- the owner's approval panel ---------- */
  function setStatus(id, status) {
    const a = all.find(x => x.id === id); if (!a) return;
    const data = Object.assign({}, a); delete data.id;
    data.status = status; data.decidedAt = Date.now();
    FB().setDoc(FB().doc(O.fs, COL, id), data).catch(e => alert('That change didn\'t save: ' + (e.code || e.message)));
  }
  function removeEntry(id) { FB().deleteDoc(FB().doc(O.fs, COL, id)).catch(() => {}); }
  function row(a) {
    const name = a.name && a.email ? `<b>${esc(a.name)}</b><span>${esc(a.email)}</span>` : `<b>${esc(a.email || a.name || a.id)}</b>`;
    const when = a.status === 'pending' ? `Asked ${fmt(a.requestedAt)}` : a.status === 'approved' ? `Approved ${fmt(a.decidedAt)}` : `Turned away ${fmt(a.decidedAt)}`;
    const apps = (a.apps || []).length ? ` in ${esc(a.apps.join(' and '))}` : '';
    const label = esc(a.name || a.email || 'this person');
    const acts = a.status === 'pending'
      ? `<button class="ag-btn pri sm" data-set="approved" data-id="${esc(a.id)}" aria-label="Approve ${label}">Approve</button><button class="ag-btn sm" data-set="denied" data-id="${esc(a.id)}" aria-label="Deny ${label}">Deny</button>`
      : a.status === 'approved'
      ? `<button class="ag-btn sm" data-set="denied" data-id="${esc(a.id)}" aria-label="Remove access for ${label}">Remove access</button>`
      : `<button class="ag-btn sm" data-set="approved" data-id="${esc(a.id)}" aria-label="Approve ${label}">Approve</button><button class="ag-btn sm" data-del="${esc(a.id)}" aria-label="Forget ${label}">Forget</button>`;
    return `<div class="ag-row"><div class="ag-who">${name}<span>${when}${apps}</span></div><div class="ag-acts">${acts}</div></div>`;
  }
  function renderPanel() {
    if (!panel) return;
    const by = st => all.filter(a => a.status === st).sort((x, y) => (y.requestedAt || 0) - (x.requestedAt || 0));
    const sec = (title, list, none) => `<h3>${title} (${list.length})</h3>${list.length ? list.map(row).join('') : `<p class="ag-none">${none}</p>`}`;
    const card = panel.querySelector('.ag-card'), y = card ? card.scrollTop : 0;
    panel.innerHTML = `<div class="ag-card"><h2 id="ag-ptitle">Who can use your apps</h2>
      <p>New people sign in, then wait here until you approve them. Approval covers both Accomplishments and justHealth. You always have access.</p>
      ${sec('Waiting for approval', by('pending'), 'No one is waiting.')}
      ${sec('Approved', by('approved'), 'No one else has access yet.')}
      ${by('denied').length ? sec('No access', by('denied'), '') : ''}
      <div class="ag-btns"><button class="ag-btn pri" type="button" data-close>Done</button></div></div>`;
    panel.querySelector('.ag-card').scrollTop = y;
    panel.querySelectorAll('[data-set]').forEach(b => b.addEventListener('click', () => setStatus(b.dataset.id, b.dataset.set)));
    panel.querySelectorAll('[data-del]').forEach(b => b.addEventListener('click', () => removeEntry(b.dataset.del)));
    panel.querySelector('[data-close]').addEventListener('click', closePanel);
  }
  function openPanel() {
    if (!owner) return;
    ensureRoot();
    if (!panel) {
      panel = document.createElement('div'); panel.className = 'ag-panel';
      panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-labelledby', 'ag-ptitle');
      panel.addEventListener('click', e => { if (e.target === panel) closePanel(); });
      root.appendChild(panel);
    }
    renderPanel(); updatePill();
    const b = panel.querySelector('[data-close]'); if (b) b.focus();
  }
  function closePanel() { if (panel) { panel.remove(); panel = null; } updatePill(); }
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && panel) { e.stopPropagation(); closePanel(); } }, true);

  /* A small reminder for the owner when someone is waiting */
  function updatePill() {
    const n = owner ? waitingCount() : 0;
    if (!n || panel || O.pill === false) { if (pill) { pill.remove(); pill = null; } return; }
    ensureRoot();
    if (!pill) { pill = document.createElement('button'); pill.type = 'button'; pill.className = 'ag-pill'; pill.addEventListener('click', openPanel); root.appendChild(pill); }
    pill.textContent = n === 1 ? '1 person is waiting for approval' : `${n} people are waiting for approval`;
  }

  const FB = () => O.FB;
  window.AccessGate = {
    init(opts) { O = Object.assign({app: 'this app', signOut: () => {}}, opts); },
    check, reset, openPanel,
    isOwner: () => owner,
    waiting: () => owner ? waitingCount() : 0,
    onChange(cb) { subs.add(cb); return () => subs.delete(cb); },
  };
})();

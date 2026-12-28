// justHealth service worker: makes the app installable and usable offline.
// Bump VERSION on every release so installed apps notice the update and show "Update now".
const VERSION = '2026-12-28.1';
const SHELL = 'tp-shell-' + VERSION;
const FONTS = 'tp-fonts-1';
const THUMBS = 'tp-thumbs-1';
const FILES = ['./', 'index.html', 'fb.js', 'access.js', 'config.js', 'manifest.webmanifest',
  'img/bg.webp', 'icons/jt2-192.png', 'icons/jt2-512.png', 'icons/jt2-apple-180.png', 'icons/badge-96.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(FILES.map(u => new Request(u, { cache: 'reload' })))));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    // tp-media-* held the old exercise library pictures; they are no longer used, so free the space
    .then(keys => Promise.all(keys.filter(k => (k.startsWith('tp-shell-') && k !== SHELL) || k.startsWith('tp-media-')).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('message', e => { if (e.data === 'skip') self.skipWaiting(); });

async function cacheFirst(name, req) {
  const c = await caches.open(name);
  const hit = await c.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok || res.type === 'opaque') c.put(req, res.clone());
  return res;
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.hostname === 'fonts.googleapis.com' || u.hostname === 'fonts.gstatic.com') { e.respondWith(cacheFirst(FONTS, req)); return; }
  // YouTube thumbnails on the Inspiration tab, kept so they show offline too
  if (u.hostname === 'i.ytimg.com') { e.respondWith(cacheFirst(THUMBS, req)); return; }
  if (u.origin !== location.origin) return;
  if (req.mode === 'navigate') {
    e.respondWith(caches.open(SHELL).then(c => c.match('index.html')).then(hit => hit || fetch(req)));
    return;
  }
  e.respondWith(caches.open(SHELL).then(c => c.match(req, { ignoreSearch: true })).then(hit => hit || fetch(req)));
});

// Reminders: the helper in .github/workflows/reminders.yml sends a push with {title, body, wid, tag, at},
// or for the Mindful eating check-in {kind: 'eat', day}.
self.addEventListener('push', e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (x) { d = { body: e.data ? e.data.text() : '' }; }
  const eat = d.kind === 'eat';
  const wid = d.wid || '';
  const start = !eat && d.start !== false;
  e.waitUntil(self.registration.showNotification(d.title || (eat ? 'Mindful eating' : 'Time to train'), {
    body: d.body || (eat ? 'Did you eat mindfully today?' : 'Tap to open justHealth'),
    icon: 'icons/jt2-192.png',
    badge: 'icons/badge-96.png',
    tag: d.tag || (eat ? 'jt-eat' : 'jt-reminder'),
    renotify: true,
    timestamp: d.at || Date.now(),
    data: eat ? { kind: 'eat', day: d.day || '' } : { wid, start },
    actions: eat ? [{ action: 'yes', title: 'Yes' }, { action: 'no', title: 'No' }]
      : [{ action: 'start', title: wid && start ? 'Start workout' : 'Open justHealth' }]
  }));
});

// Tapping a notification opens justHealth. A workout reminder starts that workout; the Mindful eating
// buttons save the answer; tapping the Mindful eating text just opens the Weekly Goals.
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const data = e.notification.data || {};
  const scope = self.registration.scope;
  let url, msg;
  if (data.kind === 'eat') {
    const v = e.action === 'yes' || e.action === 'no' ? e.action : '';
    url = new URL(v ? './?eat=' + v + '&day=' + encodeURIComponent(data.day || '') : './#week', scope).href;
    msg = v ? { t: 'eat', v, day: data.day || '' } : { t: 'goals' };
  } else {
    const wid = data.wid || '';
    const start = data.start !== false;
    url = start ? new URL('./?start=' + encodeURIComponent(wid), scope).href : new URL('./#setup', scope).href;
    msg = start ? { t: 'start', wid } : null;
  }
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = list.find(c => c.url.startsWith(scope));
    if (win) {
      try { await win.focus(); } catch (x) {}
      if (msg) win.postMessage(msg);
      return;
    }
    await self.clients.openWindow(url);
  })());
});

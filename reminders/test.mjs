// Checks for core.mjs with an in-memory stand-in for Firestore. Run: node test.mjs
import assert from 'node:assert/strict';
import { run, zoned, latestOcc, localDate, tzParts } from './core.mjs';

// ---- a tiny Firestore look-alike (only what core.mjs uses)
function fakeDb(init) {
  const m = new Map(Object.entries(init));
  const snap = p => ({ exists: m.has(p), data: () => structuredClone(m.get(p)), id: p.split('/').pop(), ref: ref(p) });
  const ref = p => ({
    path: p, id: p.split('/').pop(),
    get: async () => snap(p),
    set: async d => { m.set(p, structuredClone(d)); },
    create: async d => { if (m.has(p)) throw new Error('exists'); m.set(p, structuredClone(d)); },
    update: async d => { m.set(p, { ...m.get(p), ...d }); },
    delete: async () => { m.delete(p); }
  });
  const kids = col => [...m.keys()].filter(k => k.startsWith(col + '/') && k.split('/').length === col.split('/').length + 1);
  const q = (paths, f) => ({ where: (fld, op, v) => q(paths, d => d[fld] === v), get: async () => ({ docs: paths.filter(p => !f || f(m.get(p))).map(snap) }) });
  return {
    m,
    doc: ref,
    collection: col => q(kids(col)),
    collectionGroup: name => q([...m.keys()].filter(k => k.split('/').slice(-2, -1)[0] === name)),
    runTransaction: async fn => fn({ get: r => r.get(), update: (r, d) => r.update(d) })
  };
}
function harness(data, at) {
  const db = fakeDb(data), sent = [], logs = [];
  let clock = at;
  const push = {
    keys: null, gone: new Set(),
    setKeys(k) { this.keys = k; },
    async send(sub, payload, opt) { if (this.gone.has(sub.endpoint)) { const e = new Error('gone'); e.statusCode = 410; throw e; } sent.push({ sub, payload, opt }); }
  };
  const opts = { db, push, genKeys: () => ({ publicKey: 'PUB', privateKey: 'PRIV' }), now: () => clock, sleep: async ms => { clock += ms; }, log: s => logs.push(s) };
  return { db, push, sent, logs, opts, go: () => run(opts), set: t => { clock = t; }, get clock() { return clock; } };
}
const TZ = 'America/Chicago';
const at = (s, tz = TZ) => { const [d, t] = s.split(' '); const [y, mo, da] = d.split('-').map(Number); const [h, mi] = t.split(':').map(Number); return zoned(y, mo, da, h, mi, tz); };
const U = 'users/u1/';
const base = (extra = {}) => ({
  [U + 'cfg/main']: { unit: 'kg' },
  [U + 'workouts/w1']: { name: 'Core Stability & Anti-Rotation Strength' },
  [U + 'workouts/w2']: { name: 'Static Exercises' },
  [U + 'push/d1']: { endpoint: 'https://push.example/phone', keys: { p256dh: 'x', auth: 'y' } },
  [U + 'reminders/r1']: { days: [1, 3, 5], time: '07:00', tz: TZ, wid: 'w1', on: true, last: 0 },
  ...extra
});
let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log('ok -', name); };

// ---- time zone maths
await test('7:00 in Chicago is 13:00 UTC in winter, 12:00 UTC in summer', () => {
  assert.equal(new Date(at('2026-12-25 07:00')).toISOString(), '2026-12-25T13:00:00.000Z');
  assert.equal(new Date(at('2026-07-10 07:00')).toISOString(), '2026-07-10T12:00:00.000Z');
  assert.equal(new Date(at('2026-12-25 07:00', 'Europe/Copenhagen')).toISOString(), '2026-12-25T06:00:00.000Z');
});
await test('DST change days resolve to the right moment', () => {
  assert.equal(new Date(at('2026-03-08 07:00')).toISOString(), '2026-03-08T12:00:00.000Z');
  assert.equal(new Date(at('2026-11-01 07:00')).toISOString(), '2026-11-01T13:00:00.000Z');
});
await test('latest occurrence picks the last matching weekday', () => {
  const r = { days: [1, 3, 5], time: '07:00', tz: TZ };
  assert.equal(latestOcc(r, at('2026-12-25 07:02')), at('2026-12-25 07:00'));   // Friday
  assert.equal(latestOcc(r, at('2026-12-25 06:59')), at('2026-12-23 07:00'));   // back to Wednesday
  assert.equal(latestOcc(r, at('2026-12-27 12:00')), at('2026-12-25 07:00'));   // Sunday -> Friday
  assert.equal(localDate(at('2026-12-25 23:30'), TZ), '2026-12-25');
  assert.equal(tzParts(at('2026-12-25 07:00'), TZ).wd, 5);
});

// ---- runs
await test('first run makes keys and shares the public key', async () => {
  const h = harness(base(), at('2026-12-24 12:00'));
  const o = await h.go();
  assert.deepEqual(h.db.m.get('server/vapid').publicKey, 'PUB');
  assert.equal(h.db.m.get(U + 'cfg/push').vapid, 'PUB');
  assert.equal(o.published, 1);
  const o2 = await h.go();
  assert.equal(o2.published, 0, 'not written again');
});
await test('due in 3 minutes: waits for the minute, sends once', async () => {
  const h = harness(base(), at('2026-12-25 06:57'));
  const o = await h.go();
  assert.equal(o.sent, 1);
  assert.equal(h.clock, at('2026-12-25 07:00'));
  const p = h.sent[0].payload;
  assert.equal(p.wid, 'w1');
  assert.match(p.body, /^Core Stability/);
  assert.equal(h.sent[0].opt.urgency, 'high');
  assert.equal(h.db.m.get(U + 'reminders/r1').last, at('2026-12-25 07:00'));
  h.set(at('2026-12-25 07:03'));
  assert.equal((await h.go()).sent, 0, 'a later run does not send it again');
});
await test('20 minutes late still sends; 50 minutes late is skipped', async () => {
  let h = harness(base(), at('2026-12-25 07:20'));
  assert.equal((await h.go()).sent, 1);
  h = harness(base(), at('2026-12-25 07:50'));
  const o = await h.go();
  assert.equal(o.sent, 0); assert.equal(o.skipped, 1);
  assert.equal(h.db.m.get(U + 'reminders/r1').last, at('2026-12-25 07:00'));
});
await test('a reminder saved after its time today does not fire', async () => {
  const h = harness(base({ [U + 'reminders/r1']: { days: [5], time: '07:00', tz: TZ, wid: 'w1', on: true, last: at('2026-12-25 07:10') } }), at('2026-12-25 07:15'));
  assert.equal((await h.go()).sent, 0);
});
await test('not on other days, not when off', async () => {
  let h = harness(base(), at('2026-12-24 07:00'));   // Thursday
  assert.equal((await h.go()).sent, 0);
  h = harness(base({ [U + 'reminders/r1']: { days: [5], time: '07:00', tz: TZ, wid: 'w1', on: false } }), at('2026-12-25 07:01'));
  assert.equal((await h.go()).sent, 0);
});
await test('skips when that workout is already done today', async () => {
  const h = harness(base({ [U + 'sessions/s1']: { date: '2026-12-25', wid: 'w1' } }), at('2026-12-25 07:01'));
  const o = await h.go();
  assert.equal(o.sent, 0); assert.equal(o.skipped, 1);
});
await test("today's plan: first planned workout not yet done; nothing planned = no reminder", async () => {
  const r = { days: [5], time: '07:00', tz: TZ, wid: '', on: true };
  let h = harness(base({ [U + 'reminders/r1']: r, [U + 'plan/2026-12-25']: { items: [{ id: 'a', wid: 'w1' }, { id: 'b', wid: 'w2' }] }, [U + 'sessions/s1']: { date: '2026-12-25', wid: 'w1' } }), at('2026-12-25 07:01'));
  await h.go();
  assert.equal(h.sent[0].payload.wid, 'w2');
  assert.match(h.sent[0].payload.body, /^Static Exercises/);
  h = harness(base({ [U + 'reminders/r1']: r }), at('2026-12-25 07:01'));
  assert.equal((await h.go()).sent, 0);
});
await test('a deleted workout sends nothing', async () => {
  const h = harness(base({ [U + 'reminders/r1']: { days: [5], time: '07:00', tz: TZ, wid: 'gone', on: true } }), at('2026-12-25 07:01'));
  assert.equal((await h.go()).sent, 0);
});
await test('every device gets it; a dead device is removed', async () => {
  const h = harness(base({ [U + 'push/d2']: { endpoint: 'https://push.example/laptop', keys: { p256dh: 'a', auth: 'b' } }, [U + 'push/d3']: { endpoint: 'https://push.example/old', keys: { p256dh: 'a', auth: 'b' } } }), at('2026-12-25 07:01'));
  h.push.gone.add('https://push.example/old');
  const o = await h.go();
  assert.equal(o.sent, 2); assert.equal(o.removed, 1);
  assert.equal(h.db.m.has(U + 'push/d3'), false);
});
await test('a bad time zone falls back to UTC', async () => {
  const h = harness(base({ [U + 'reminders/r1']: { days: [5], time: '13:00', tz: 'Not/AZone', wid: 'w1', on: true } }), Date.UTC(2026, 11, 25, 13, 1));
  assert.equal((await h.go()).sent, 1);
});
await test('logs never show names, ids or addresses', async () => {
  const h = harness(base({ [U + 'push/d3']: { endpoint: 'https://push.example/old', keys: { p256dh: 'a', auth: 'b' } } }), at('2026-12-25 06:57'));
  h.push.gone.add('https://push.example/old');
  await h.go();
  const all = h.logs.join('\n');
  for (const bad of ['u1', 'w1', 'Core Stability', 'push.example', 'r1']) assert.ok(!all.includes(bad), 'log shows ' + bad);
});
await test('test mode sends one test to every device and nothing else', async () => {
  const h = harness(base({ [U + 'push/d2']: { endpoint: 'https://wns2-bn3p.notify.windows.com/w/?token=abc', keys: { p256dh: 'a', auth: 'b' }, name: 'Windows computer' } }), at('2026-12-25 07:01'));
  h.opts.test = true;
  const o = await h.go();
  assert.equal(o.sent, 2);
  assert.ok(h.sent.every(x => x.payload.start === false && x.payload.wid === ''));
  assert.equal(h.db.m.get(U + 'reminders/r1').last, 0, 'reminders untouched');
  assert.ok(h.logs.some(l => l.startsWith('Windows computer via Microsoft push')));
  assert.ok(!h.logs.join().includes('token=abc'));
});
await test('reminder log names the device kind and push service only', async () => {
  const h = harness(base({ [U + 'push/d1']: { endpoint: 'https://fcm.googleapis.com/fcm/send/xyz', keys: { p256dh: 'x', auth: 'y' }, name: 'Android phone' } }), at('2026-12-25 07:01'));
  await h.go();
  assert.ok(h.logs.some(l => l.includes('Android phone via Google push')), h.logs.join(' / '));
  assert.ok(!h.logs.join().includes('xyz'));
});
await test('Mindful eating: asks with Yes/No data, skips once answered', async () => {
  const r = { kind: 'eat', days: [0, 1, 2, 3, 4, 5, 6], time: '19:00', tz: TZ, wid: '', on: true, last: 0 };
  let h = harness(base({ [U + 'reminders/r1']: r }), at('2026-12-26 18:57'));
  const o = await h.go();
  assert.equal(o.sent, 1);
  assert.equal(h.clock, at('2026-12-26 19:00'));
  assert.deepEqual({ k: h.sent[0].payload.kind, d: h.sent[0].payload.day, t: h.sent[0].payload.title }, { k: 'eat', d: '2026-12-26', t: 'Mindful eating' });
  h = harness(base({ [U + 'reminders/r1']: r, [U + 'habits/2026-12-26']: { mindful: false } }), at('2026-12-26 19:01'));
  const o2 = await h.go();
  assert.equal(o2.sent, 0); assert.equal(o2.skipped, 1);
  h = harness(base({ [U + 'reminders/r1']: r, [U + 'habits/2026-12-25']: { mindful: true } }), at('2026-12-26 19:01'));
  assert.equal((await h.go()).sent, 1, "yesterday's answer doesn't count for today");
});
console.log(`\n${n} checks passed`);

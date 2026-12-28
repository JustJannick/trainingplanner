// justHealth reminders: the logic. send.mjs connects it to Firestore and web push.
//
// Data (all under users/{uid}/, written by the app):
//   reminders/{id}  {days: [0-6, 0 = Sunday], time: 'HH:MM', tz: 'America/Chicago', wid: workout id or '' for
//                    "today's planned workout", kind: 'eat' for the Mindful eating check-in, on: true, last: ms handled}
//   habits/{date}   {mindful: true | false}  the Mindful eating answer for that day
//   push/{id}       {endpoint, keys: {p256dh, auth}}  one per phone or computer with notifications on
//   cfg/push        {vapid: public key}  written here so the app can subscribe
// Server only (no app access): server/vapid {publicKey, privateKey}, created on the first run.
//
// The workflow runs every 5 minutes, but GitHub can start it late. So each run also handles reminders due in the
// next 5 minutes (waiting until their minute), and still sends ones up to 40 minutes late.
// Logs are public in a public repository, so they never include names, ids or addresses.

export const AHEAD = 5 * 60e3;
export const LATE = 40 * 60e3;
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const pad = n => String(n).padStart(2, '0');

export function validTZ(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return !!tz; } catch (e) { return false; }
}

// Wall-clock parts of a moment in a time zone.
export function tzParts(ts, tz) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit',
    day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(new Date(ts)).map(x => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second, wd: WD.indexOf(p.weekday) };
}

// The moment when the wall clock in tz shows y-m-d h:mi.
export function zoned(y, m, d, h, mi, tz) {
  const want = Date.UTC(y, m - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 3; i++) {
    const p = tzParts(t, tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
    if (shown === want) break;
    t += want - shown;
  }
  return t;
}

export const localDate = (ts, tz) => { const p = tzParts(ts, tz); return `${p.y}-${pad(p.m)}-${pad(p.d)}`; };

// The latest scheduled moment at or before ref, or null.
export function latestOcc(r, ref) {
  const [h, mi] = r.time.split(':').map(Number);
  const base = tzParts(ref, r.tz);
  for (let back = 0; back < 8; back++) {
    const day = new Date(Date.UTC(base.y, base.m - 1, base.d - back));
    if (!r.days.includes(day.getUTCDay())) continue;
    const t = zoned(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), h, mi, r.tz);
    if (t <= ref) return t;
  }
  return null;
}

// Which push service an address belongs to (safe to log: no ids).
export function service(endpoint) {
  let h = '';
  try { h = new URL(endpoint).hostname; } catch (e) { return 'unknown service'; }
  return /fcm\.googleapis|android\.googleapis/.test(h) ? 'Google push (Chrome, Samsung Internet)'
    : /notify\.windows\.com/.test(h) ? 'Microsoft push (Edge)'
    : /mozilla/.test(h) ? 'Mozilla push (Firefox)'
    : /push\.apple\.com/.test(h) ? 'Apple push (Safari)' : 'other push service';
}
const devLabel = x => String(x.name || 'Device').replace(/[^A-Za-z ]/g, '').slice(0, 30) || 'Device';

const clean = m => String(m || '').replace(/users\/[^/\s'"]+/g, 'users/…');

export async function run({ db, push, genKeys, test = false, now = () => Date.now(), sleep = ms => new Promise(r => setTimeout(r, ms)), log = console.log }) {
  const out = { published: 0, due: 0, sent: 0, skipped: 0, removed: 0, failed: 0 };

  // 1. Keys for web push, made once and kept where only this helper can read them.
  const kref = db.doc('server/vapid');
  let ks = await kref.get();
  let keys = ks.exists ? ks.data() : null;
  if (!keys || !keys.publicKey || !keys.privateKey) {
    const k = genKeys();
    try { await kref.create({ publicKey: k.publicKey, privateKey: k.privateKey, created: now() }); keys = k; log('Created the notification keys.'); }
    catch (e) { ks = await kref.get(); keys = ks.data(); }
  }
  push.setKeys(keys);

  // Test mode (Run workflow → tick "Send a test notification"): one test to every device, nothing else.
  if (test) {
    const subs = await db.collectionGroup('push').get();
    const payload = { title: 'Test from the reminder helper', body: 'Reminders can reach this device. Tap to open justHealth.', wid: '', start: false, tag: 'jt-test-server', at: now() };
    let n = 0;
    for (const s of subs.docs) {
      const seg = s.ref.path.split('/');
      if (seg.length !== 4 || seg[0] !== 'users') continue;
      const x = s.data() || {};
      if (!x.endpoint || !x.keys) continue;
      n++;
      try { const r = await push.send({ endpoint: x.endpoint, keys: x.keys }, payload, { TTL: 600, urgency: 'high' }); out.sent++; log(`${devLabel(x)} via ${service(x.endpoint)}: accepted (${(r && r.statusCode) || 'ok'}).`); }
      catch (e) {
        const c = e && e.statusCode;
        if (c === 404 || c === 410) { await s.ref.delete(); out.removed++; log(`${devLabel(x)} via ${service(x.endpoint)}: no longer exists (${c}), removed it.`); }
        else { out.failed++; log(`${devLabel(x)} via ${service(x.endpoint)}: failed (${c || clean(e && e.message)}).`); }
      }
    }
    if (!n) log('No device has notifications on.');
    return out;
  }

  // 2. Tell each justHealth user the public key, so the app can turn notifications on.
  const cfg = await db.collectionGroup('cfg').get();
  const users = new Map();
  for (const d of cfg.docs) {
    const seg = d.ref.path.split('/');
    if (seg.length !== 4 || seg[0] !== 'users') continue;
    const u = users.get(seg[1]) || {};
    if (seg[3] === 'main') u.main = true;
    if (seg[3] === 'push') u.key = (d.data() || {}).vapid;
    users.set(seg[1], u);
  }
  for (const [uid, u] of users) {
    if (u.main && u.key !== keys.publicKey) { await db.doc(`users/${uid}/cfg/push`).set({ vapid: keys.publicKey, upd: now() }); out.published++; }
  }

  // 3. Reminders that are due now or within the next few minutes.
  const rs = await db.collectionGroup('reminders').get();
  const t0 = now();
  const jobs = [];
  for (const d of rs.docs) {
    const seg = d.ref.path.split('/');
    if (seg.length !== 4 || seg[0] !== 'users') continue;
    const r = d.data() || {};
    if (!r.on || !Array.isArray(r.days) || !r.days.length || !/^\d{2}:\d{2}$/.test(r.time || '')) continue;
    const rr = { ...r, tz: validTZ(r.tz) ? r.tz : 'UTC' };
    const occ = latestOcc(rr, t0 + AHEAD);
    if (occ == null || occ <= (r.last || 0)) continue;
    if (t0 - occ > LATE) {
      await d.ref.update({ last: occ });
      out.skipped++;
      log(`A reminder came due ${Math.round((t0 - occ) / 60e3)} min ago, too late to send. Skipped it.`);
      continue;
    }
    jobs.push({ uid: seg[1], ref: d.ref, r: rr, occ });
  }
  out.due = jobs.length;
  jobs.sort((a, b) => a.occ - b.occ);

  for (const j of jobs) {
    const wait = j.occ - now();
    if (wait > 1000) { log(`Waiting ${Math.round(wait / 1000)} s for a reminder's minute.`); await sleep(wait); }
    try { await fire(j); } catch (e) { out.failed++; log('A reminder failed: ' + clean(e && e.message)); }
  }
  return out;

  async function fire(j) {
    // Claim it, so an overlapping run can't send it twice.
    const mine = await db.runTransaction(async tx => {
      const s = await tx.get(j.ref);
      const r = s.exists ? s.data() : null;
      if (!r || !r.on || (r.last || 0) >= j.occ) return false;
      tx.update(j.ref, { last: j.occ, sent: now() });
      return true;
    });
    if (!mine) return;

    const base = `users/${j.uid}/`;
    const day = localDate(j.occ, j.r.tz);
    let payload, topic;
    if (j.r.kind === 'eat') {
      // Mindful eating check-in: skip once that day is answered.
      const h = await db.doc(base + 'habits/' + day).get();
      const v = h.exists ? (h.data() || {}).mindful : undefined;
      if (typeof v === 'boolean') { out.skipped++; log('Mindful eating is already answered today, so no reminder.'); return; }
      payload = { title: 'Mindful eating', body: 'Did you eat mindfully today?', kind: 'eat', day, wid: '', tag: 'jt-eat', at: j.occ };
      topic = 'jteat';
    } else {
    const sess = await db.collection(base + 'sessions').where('date', '==', day).get();
    const done = new Set(sess.docs.map(d => (d.data() || {}).wid).filter(Boolean));
    let wid = j.r.wid || '';
    if (!wid) {
      const p = await db.doc(base + 'plan/' + day).get();
      const items = (p.exists && (p.data() || {}).items) || [];
      const it = items.find(x => x && x.wid && !done.has(x.wid));
      if (!it) { out.skipped++; log('Nothing (left) on the plan today, so no reminder.'); return; }
      wid = it.wid;
    } else if (done.has(wid)) { out.skipped++; log('That workout is already done today, so no reminder.'); return; }

    const w = await db.doc(base + 'workouts/' + wid).get();
    if (!w.exists) { out.skipped++; log('The reminder’s workout was deleted, so no reminder.'); return; }
    const name = String((w.data() || {}).name || 'Your workout').slice(0, 80);
    payload = { title: 'Time to train', body: `${name} · tap to start`, wid, tag: 'jt-' + j.ref.id, at: j.occ };
    topic = ('jt' + j.ref.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32);
    }

    const subs = await db.collection(base + 'push').get();
    let n = 0;
    for (const s of subs.docs) {
      const x = s.data() || {};
      if (!x.endpoint || !x.keys) continue;
      try { const res = await push.send({ endpoint: x.endpoint, keys: x.keys }, payload, { TTL: 3600, urgency: 'high', topic }); n++; out.sent++; log(`  ${devLabel(x)} via ${service(x.endpoint)}: accepted (${(res && res.statusCode) || 'ok'}).`); }
      catch (e) {
        const c = e && e.statusCode;
        if (c === 404 || c === 410) { await s.ref.delete(); out.removed++; log(`  ${devLabel(x)}: no longer takes notifications (${c}), removed it.`); }
        else { out.failed++; log(`  ${devLabel(x)} via ${service(x.endpoint)}: failed (${c || clean(e && e.message)}).`); }
      }
    }
    log(n ? `Sent a reminder to ${n} device${n > 1 ? 's' : ''}.` : 'A reminder was due, but no device has notifications on.');
  }
}

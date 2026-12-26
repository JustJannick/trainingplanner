// Runs in GitHub Actions (.github/workflows/reminders.yml). Needs the FIREBASE_SA secret:
// the service account key file from Firebase console > Project settings > Service accounts.
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import webpush from 'web-push';
import { run } from './core.mjs';

const raw = process.env.FIREBASE_SA;
if (!raw) {
  console.log('The FIREBASE_SA secret is missing. See "Reminders" in the README for the one-time setup.');
  process.exit(1);
}
let sa;
try { sa = JSON.parse(raw); } catch (e) {
  console.log('FIREBASE_SA isn’t valid JSON. Paste the whole downloaded key file, from { to }.');
  process.exit(1);
}

initializeApp({ credential: cert(sa) });
const db = getFirestore();
const SUBJECT = 'https://justjannick.github.io/trainingplanner/';
const push = {
  setKeys: k => webpush.setVapidDetails(SUBJECT, k.publicKey, k.privateKey),
  send: (sub, payload, opt) => webpush.sendNotification(sub, JSON.stringify(payload), opt)
};

run({ db, push, genKeys: () => webpush.generateVAPIDKeys(), test: process.env.TEST === 'true' })
  .then(o => console.log(`Done. Due: ${o.due}, sent: ${o.sent}, skipped: ${o.skipped}, devices removed: ${o.removed}, failed: ${o.failed}, keys shared: ${o.published}.`))
  .catch(e => {
    console.log('Reminders failed: ' + String((e && e.message) || e).replace(/users\/[^/\s'"]+/g, 'users/…'));
    process.exit(1);
  });

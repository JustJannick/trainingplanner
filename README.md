# justHealth

(Called justTrain until December 2026. The repository and web address keep the name trainingplanner.)

A personal gym training app: plan workouts per gym, schedule them on a week board, log sets with a rest timer, track progress, keep your own how-to photos and videos per exercise, and collect videos and pictures that keep you going on the Inspiration tab. Installable on Android and laptops (it's a Progressive Web App) and works offline. Data syncs between devices through Firebase.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole app: layout, styles and code |
| `config.js` | Firebase project settings (public identifiers, not secrets) |
| `fb.js` | Firebase JS SDK v13 (app, auth, firestore) bundled into one file, exposed as `window.FB` (Apache-2.0) |
| `sw.js` | Service worker: offline cache and update prompt |
| `manifest.webmanifest`, `icons/` | What makes it installable as an app (icons made from the owner's picture) |
| `img/bg.webp` | The same picture, shown faded behind the app |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |
| `reminders/`, `.github/workflows/reminders.yml` | The reminder helper: a GitHub Action that sends workout reminders as notifications (see [Reminders](#reminders)) |

## Data model (Cloud Firestore)

Everything lives under `users/{uid}/`. The security rules only let a signed-in user read or write their own folder, and only once the owner has approved them (Accomplishments shares this project and these rules). New people who sign in get a request in `appAccess/{uid}` and see a "waiting for approval" screen (`access.js`) until the owner approves them from **Account → Manage access**:

```
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // You, the owner: always allowed, and the only one who can approve people.
    // Replace PASTE_YOUR_USER_ID with your User UID from Firebase console > Authentication > Users.
    function isOwner() {
      return request.auth != null && request.auth.uid == 'PASTE_YOUR_USER_ID';
    }

    // Everyone else needs an approved entry in appAccess.
    function isApproved() {
      return isOwner() || (request.auth != null
        && exists(/databases/$(database)/documents/appAccess/$(request.auth.uid))
        && get(/databases/$(database)/documents/appAccess/$(request.auth.uid)).data.status == 'approved');
    }

    // Each person's own data (justHealth and Accomplishments): only them, and only once approved.
    match /users/{uid}/{document=**} {
      allow read, write: if request.auth != null && request.auth.uid == uid && isApproved();
    }

    // Access requests. A new person can only ask for access for themselves;
    // only the owner can see the list and approve, deny or remove people.
    match /appAccess/{uid} {
      allow get: if isOwner() || (request.auth != null && request.auth.uid == uid);
      allow list, update, delete: if isOwner();
      allow create: if request.auth != null && request.auth.uid == uid
        && request.resource.data.status == 'pending'
        && request.resource.data.keys().hasOnly(['status', 'email', 'name', 'requestedAt', 'apps']);
    }
  }
}
```

- `cfg/main`: folders (one per gym, with a plate colour), the weight unit, and `goals` (weekly goal rings: `{cat: str|end|mob|sta, kind: w (workout count) | d (distance of an exercise), name, wid?, n}`; defaults live in `DEF_GOALS` in index.html until edited)
- `cfg/active`: the workout in progress, if any
- `cfg/videos`: your own YouTube videos, `list` of `{k, name, url}` where `k` is the exercise name in lower case
- `photos/{id}`: your own photos, one per document: `{k, name, data, th, w, h, upd}`. `k` is the exercise name in lower case, `data` a JPEG (max 1280 px) and `th` a small thumbnail, both as data URLs, so no Firebase Storage is needed. Up to 6 per exercise
- Your own videos are `photos/{id}` documents with `kind: 'v'`, a poster frame in `data`, and `dur, size, mime, parts`. The video itself is split into `vparts/{id}-{n}` documents of about 680 KB (`{v, i, d}`, base64). Files over 5 MB, or not MP4/WebM, are shrunk in the browser first (720 px, played through once and re-recorded, up to 90 seconds). Up to 3 per exercise. Backup files leave videos out
- `workouts/{id}`: workout templates (`ex` = exercises, each with `sets`, `rest`, `ss` = superset with next, `focus` = str/end/mob/sta override; empty means auto-detected from the name and type, with stretches counted as mobility)
- `insp/{id}`: the Inspiration tab, one document per item: `{id, title, text, cat, kind, url?, created, upd}`. `kind` is `yt` (a YouTube link in `url`), `p` (a photo) or `v` (a video). A photo or video is a `photos/{id}` document with `k: 'insp:<item id>'` (videos keep their pieces in `vparts`, like exercise videos). `cat` is a category id from `cfg/main.icats` (`[{id, name, c}]`, `c` = colour 0–7; defaults live in `DEF_ICATS` in index.html until edited in Setup). Today's pick is a shuffled round through all items, the same all day on every device
- `plan/{YYYY-MM-DD}`: workouts scheduled on a day
- `sessions/{id}`: logged workouts with the sets that were done. Workouts logged for an earlier day (Week → tap the workout → Log as done, or History → Log a past workout) get that date, a 12:00 start and an estimated duration
- `reminders/{id}`: `{days: [0-6, 0 = Sunday], time: 'HH:MM', tz, wid ('' = today's planned workout), kind ('eat' = Mindful eating check-in), on, last, created}`. Workout reminders also show on the Week board from `created` on
- `habits/{YYYY-MM-DD}`: `{date, mindful: true | false}`, the Mindful eating answer for that day (no document = not answered)
- `cfg/main.mindful`: `{target: 0-7 (0 hides it), seeded}`. `seeded` marks that the default 7 PM Mindful eating reminder was made once
- `push/{id}`: one per phone or computer with notifications on: `{endpoint, keys, name, tz, vapid}`
- `cfg/push`: `{vapid}`, the public notification key, written by the reminder helper
- Outside `users/`: `server/vapid` holds the notification key pair. Only the helper (with the service account) can read it; the Firestore rules give the app no access

## Reminders

Reminders arrive as normal notifications on your phone or computer, even when justHealth is closed. Tapping one opens the app and starts that workout. Set them in **Setup → Reminders**.

Web apps can't schedule notifications on the device itself, so a small helper sends them: the **Reminders** GitHub Action in this repository. It runs every 5 minutes, reads your reminders from Firestore and sends a push to each device that has notifications on. It costs nothing (Actions are free for public repositories, and Firebase Cloud Messaging is free).

### One-time setup (about 5 minutes)

1. **Get a key for the helper.** In the [Firebase console](https://console.firebase.google.com/), open the `trainingplanner` project, click the gear ⚙ → **Project settings** → **Service accounts** → **Generate new private key** → **Generate key**. A `.json` file downloads. It's a password for your database, so don't share it or put it in a chat.
2. **Give it to GitHub.** In this repository, go to **Settings** → **Secrets and variables** → **Actions** → **New repository secret**. Name: `FIREBASE_SA`. Secret: open the downloaded file in a text editor (Notepad is fine), select everything, copy and paste it. Click **Add secret**.
3. **Run it once now.** Go to the **Actions** tab. If GitHub asks, click **I understand my workflows, go ahead and enable them**. Click **Reminders** → **Run workflow** → **Run workflow**. After about a minute it shows a green tick. This first run creates the notification keys and shares the public one with the app.
4. **Turn on notifications** on each phone or computer: in justHealth, **Setup → Reminders → Turn on notifications**, then **Allow**. Use **Show a test notification** to check it.
5. Delete the downloaded `.json` file. GitHub keeps the secret encrypted.

### On-time trigger (recommended)

GitHub's own 5-minute schedule is best effort: it can start runs late, and on new accounts it sometimes doesn't start them at all. A free external timer makes it dependable: [cron-job.org](https://cron-job.org) asks GitHub to run the helper every 5 minutes.

1. **Make a GitHub token that can only start this workflow.** GitHub → your picture → **Settings** → **Developer settings** → **Personal access tokens** → **Fine-grained tokens** → **Generate new token**. Name: `justHealth reminders`. Expiration: the longest offered. Repository access: **Only select repositories** → `trainingplanner`. Permissions → Repository permissions → **Actions: Read and write**. **Generate token** and copy it (starts with `github_pat_`; GitHub shows it only once).
2. **Create the timer.** Sign up at cron-job.org, then **Create cronjob**:
   - URL: `https://api.github.com/repos/JustJannick/trainingplanner/actions/workflows/reminders.yml/dispatches`
   - Execution schedule: **Every 5 minutes**
   - Advanced → Request method: **POST**
   - Advanced → Headers: `Authorization` = `Bearer github_pat_…` (your token), `Accept` = `application/vnd.github+json`, `X-GitHub-Api-Version` = `2022-11-28`, `Content-Type` = `application/json`
   - Advanced → Request body: `{"ref":"main"}`
3. **Test run** should answer `204 No Content`, and a new run appears under **Actions → Reminders**. Save the job.

When the token expires, the timer's runs fail with `401`; make a new token and replace it in the `Authorization` header.

### Good to know

- **Timing.** The helper handles reminders due in the next 5 minutes and waits for their minute, so they're usually on time. GitHub sometimes starts runs late when it's busy, so a reminder can occasionally arrive a few minutes late. One more than 40 minutes late is skipped.
- **Skipped days.** No reminder if that workout is already logged today. With *Today's planned workout*, the first workout on that day's Week board that isn't done yet is used, and days with nothing planned get no reminder.
- **Logs are public** in a public repository, so the helper only logs counts, never names, workouts or devices.
- **If reminders stop:** check **Actions → Reminders** for a red cross. GitHub pauses scheduled workflows after 60 days without activity in the repository; the helper re-enables itself monthly, but if it's shown as disabled, click **Enable workflow**.
- **Checking that a device gets pushes:** **Actions → Reminders → Run workflow**, tick *Send a test notification to every device now*, **Run workflow**. Every registered device should show “Test from the reminder helper” within a minute, and the run's log lists each device kind with the push service's answer. **Setup → Reminders** lists the devices reminders go to.
- **Testing the helper locally:** `cd reminders && npm install && npm test` runs the checks in `test.mjs` with a fake database.

## Releasing a change

1. Edit the files.
2. Bump `VERSION` in `sw.js` and `APPV` in `index.html` (same value, e.g. `2026-12-01.1`).
3. Commit and push to `main`. GitHub Pages publishes it within a minute or two, and installed apps show **Update now** the next time they open online.

The app used to include an 876-exercise picture library (Free Exercise DB) and an Exercises tab; both were removed in December 2026. Older workouts may still carry a `lib` field on exercises; it is ignored.

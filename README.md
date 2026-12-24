# justTrain

A personal gym training app: plan workouts per gym, schedule them on a week board, log sets with a rest timer, track progress, and look up how to do 876 exercises. Installable on Android and laptops (it's a Progressive Web App) and works offline. Data syncs between devices through Firebase.

## Files

| File | What it is |
|---|---|
| `index.html` | The whole app: layout, styles and code |
| `config.js` | Firebase project settings (public identifiers, not secrets) |
| `fb.js` | Firebase JS SDK v13 (app, auth, firestore) bundled into one file, exposed as `window.FB` (Apache-2.0) |
| `sw.js` | Service worker: offline cache and update prompt |
| `manifest.webmanifest`, `icons/` | What makes it installable as an app (icons made from the owner's picture) |
| `img/bg.webp` | The same picture, shown faded behind the app |
| `lib/ex.json` | Exercise library index: names, muscles, equipment, instructions |
| `lib/c/<n>.json` | Exercise pictures: looping 2-frame WebP animations, base64, 5 exercises per file (exercise `NNNN` is in file `floor(NNNN/5)`) |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

Exercise data, photos and instructions come from [Free Exercise DB](https://github.com/yuhonas/free-exercise-db) (public domain).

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

    // Each person's own data (justTrain and Accomplishments): only them, and only once approved.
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
- `cfg/videos`: your own YouTube videos, `list` of `{k, name, url}` where `k` is the exercise name in lower case, or `lib:<library id>` for one saved from the Exercises tab
- `photos/{id}`: your own photos, one per document: `{k, name, data, th, w, h, upd}`. `k` is the exercise name in lower case, `data` a JPEG (max 1280 px) and `th` a small thumbnail, both as data URLs, so no Firebase Storage is needed. Up to 6 per exercise
- Your own videos are `photos/{id}` documents with `kind: 'v'`, a poster frame in `data`, and `dur, size, mime, parts`. The video itself is split into `vparts/{id}-{n}` documents of about 680 KB (`{v, i, d}`, base64). Files over 5 MB, or not MP4/WebM, are shrunk in the browser first (720 px, played through once and re-recorded, up to 90 seconds). Up to 3 per exercise. Backup files leave videos out
- An exercise's `lib` is a Free Exercise DB id, empty for the automatic name match, or `-` when library photos are turned off
- `workouts/{id}`: workout templates (`ex` = exercises, each with `sets`, `rest`, `ss` = superset with next, `lib` = linked library exercise id, `focus` = str/end/mob/sta override; empty means auto-detected from the name, type and library category, with stretches counted as mobility)
- `plan/{YYYY-MM-DD}`: workouts scheduled on a day
- `sessions/{id}`: logged workouts with the sets that were done. Workouts logged for an earlier day (Week → tap the workout → Log as done, or History → Log a past workout) get that date, a 12:00 start and an estimated duration

## Releasing a change

1. Edit the files.
2. Bump `VERSION` in `sw.js` and `APPV` in `index.html` (same value, e.g. `2026-12-01.1`).
3. Commit and push to `main`. GitHub Pages publishes it within a minute or two, and installed apps show **Update now** the next time they open online.

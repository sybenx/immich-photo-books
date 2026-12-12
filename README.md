# immich-photo-books

A web app that makes printable photo books from an Immich library. It runs in one container next to Immich. People sign in with their Immich email and password; the server then creates an Immich API key for itself in that person's account, keeps the key, and discards the password. The browser only talks to this app. A book is stored as Immich asset IDs in page slots, so nothing is uploaded while editing. Export renders print-ready PDFs from the originals. Behavior follows Google Photos photo books.

## Status

Milestone 2 of 4: a book can be made from an album, a person and date range, or photos picked by hand from the timeline (whole days at once). Books are listed on the home screen and open read-only; editing is milestone 3.

| Milestone | State |
| --- | --- |
| 1. Skeleton: sign in, list albums and people | done |
| 2. Auto-build a book from an album, person + dates, or a selection | done |
| 3. Editor | not started |
| 4. PDF export (Blurb Small Square 7 x 7) | not started |

Auto-build (`server/src/autobuild.ts`):

1. Photos only; videos and trashed items are skipped.
2. Immich duplicate groups keep their best copy. Shots under 90 s apart whose thumbhashes look the same keep the best one.
3. Very dark shots (thumbhash average brightness under 0.12) are set aside. Set-aside photos come back if fewer than 20 remain.
4. Score: favorite +3, EXIF rating, named people +1.5 (+0.3 each extra), short side under 1200 px −1.5, PNG without camera make (screenshot) −2, dark −3.
5. All favorites go in. The remaining pages are shared out across events (3 h gaps) and moments (20 min gaps) by the square root of their size, best score first within each.
6. At most 140 pages, oldest first, one photo per page (`single-fit` layout). The best-scoring page photo is the cover. Everything else from the source goes to the "not used" tray.

Fewer than 20 usable photos is refused with the count.

Checked against Immich 3.4.2 (`/api/spec.json`).

## Install

Copy `docker-compose.example.yml` to `docker-compose.yml`, set the Immich network and URL, and run `docker compose up -d`. The app listens on port 3000 in the container.

| Variable | Default | Meaning |
| --- | --- | --- |
| `IMMICH_URL` | none (required) | Immich base URL as seen from the container, e.g. `http://immich-server:2283`. |
| `DATA_DIR` | `./data` (`/data` in the image) | Holds `books.sqlite` (users, sign-in sessions, books). Mount a volume here. |
| `PORT` | `3000` | HTTP port. |
| `SECURE_COOKIE` | `false` | Set `true` when served over https. |
| `IMMICH_API_KEY` | none | Optional. Skips sign-in and uses this one key's library for everyone. |

Sign-in uses `POST /api/auth/login`, then `POST /api/api-keys` with a bearer token to create a key named "Photo books" with `user.read`, `album.read`, `person.read`, `asset.read`, `asset.view`, `asset.download`, `duplicate.read`, then `POST /api/auth/logout`. Signing in again reuses the stored key while Immich still accepts it. If the key is deleted in Immich, the app asks the person to sign in again and makes a new one. Immich accounts that only sign in through OAuth have no password and cannot use this yet.

Sign-in cookies last 400 days and are renewed on use. After 5 wrong passwords in 15 minutes from one address or for one email, sign-in waits until the oldest is 15 minutes old (`server/src/limit.ts`; behind Cloudflare the address comes from `cf-connecting-ip`). Each person sees only their own library and books.

## Layout

```
server/src/      Node server (TypeScript, run with Node 24 type stripping, no build step)
  main.ts        HTTP routes: status, sign-in, albums, people, image proxy, static web app
  routes-books.ts  /api/books (create, list, open, delete, last page) and /api/timeline
  autobuild.ts   Picks and orders photos for a new book (pure functions)
  books.ts       Book storage
  auth.ts        Sign-in sessions (cookie, hashed token in SQLite)
  immich.ts      Immich client and the response types used
  db.ts          SQLite (node:sqlite), migrations, settings
  config.ts      Environment
server/test/     node:test tests (npm test)
shared/          Page layouts and printer profiles, used by server and web
web/             Browser app (React + Vite), built to web/dist and served by the server
```

## Build

Requires Node 24.

```
npm install
npm run dev          # server on :3000, set IMMICH_URL and DATA_DIR
npm run dev:web      # Vite on :5173, proxies /api to :3000
npm run typecheck
npm test
npm run build        # builds web/dist
docker build -t immich-photo-books .
```

## Release

Bump `version` in `package.json`, tag `vX.Y.Z`, then build and push the image:

```
docker build -t ghcr.io/sybenx/immich-photo-books:X.Y.Z -t ghcr.io/sybenx/immich-photo-books:latest .
docker push ghcr.io/sybenx/immich-photo-books:X.Y.Z
docker push ghcr.io/sybenx/immich-photo-books:latest
```

Database migrations run on start and are append-only (`server/src/db.ts`).

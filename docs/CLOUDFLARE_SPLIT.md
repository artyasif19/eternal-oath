# Split hosting: Cloudflare Pages (client) + Render (server)

## Why

Render's free plan bandwidth is tiny (5 GB/month at time of writing) and the
game client + models are ~55 MB per cold load, so a few dozen loads suspend
the service for the rest of the month. Cloudflare Pages serves static files
with unmetered bandwidth. The Node/Socket.IO server traffic (room snapshots,
inputs, chat) is kilobytes per second, so it can stay on Render free.

```
Browser ──► Cloudflare Pages   index.html, JS/CSS, /models/*, /textures/*
        └─► Render (Singapore) /api/* + Socket.IO only (SERVE_STATIC=0)
```

Invite links use the page origin, so partners always land on Pages.

## One-time setup

### 1. Cloudflare Pages (static client)

1. Create a free account at <https://dash.cloudflare.com> (no card needed
   for Pages free tier).
2. **Workers & Pages → Create → Pages → Connect to Git**, authorize GitHub,
   pick the `eternal-oath` repository, production branch `main`.
3. Build settings:
   - Framework preset: **None**
   - Build command: `npm run build:client`
   - Build output directory: `dist/client`
   - Root directory: `/` (leave default)
4. **Settings → Environment variables** (Production; add to Preview too if
   previews should use the live server):
   - `VITE_SERVER_URL` = `https://eternal-oath.onrender.com`
   - (Optional, only if the build image defaults to an old Node:)
     `NODE_VERSION` = `20`
5. Deploy. The game is then at `https://<project>.pages.dev`
   (project name defaults from the repo; `wrangler.toml` suggests
   `eternal-oath`, i.e. `https://eternal-oath.pages.dev` if available).

Every push to `main` then auto-deploys the client. `public/_headers`
(long-cache for `/assets/*`, 30-day cache for `/models/*` + `/textures/*`,
security headers) and `public/_redirects` (SPA fallback) are copied into
the output by Vite automatically.

Alternative without Git integration:
`VITE_SERVER_URL=https://eternal-oath.onrender.com npm run build:client`
then `npx wrangler pages deploy dist/client --project-name eternal-oath`.

### 2. Render (API + Socket.IO server)

In the existing `eternal-oath` web service → **Environment**:

- `ALLOWED_ORIGINS` = `https://eternal-oath.pages.dev`
  (use the real Pages URL from step 1; comma-separate extras, e.g. a custom
  domain. `https://*.pages.dev` preview origins are allowed by default —
  set `ALLOW_PAGES_DEV_ORIGINS=0` to allow only the exact origins listed.)
- `SERVE_STATIC` = `0` (server stops serving the client/models; `/` returns
  a small JSON pointer, `/api/health` and Socket.IO keep working)
- Keep `NODE_ENV=production`, `DISABLE_TUNNEL=1`. `PORT` is set by Render.

Build/start can stay as-is (`npm install --include=dev && npm run build`,
`npm start`); `render.yaml` in the repo now builds only the server
(`npm run build:server`) for blueprint deploys. To roll back to same-origin
hosting, remove `SERVE_STATIC` (or set `1`) and restore the full build.

### 3. Verify

- `https://<project>.pages.dev` loads the game; models come from Pages
  (DevTools → Network: `/models/*` on the pages.dev origin).
- `https://eternal-oath.onrender.com/api/health` returns `{"ok":true,...}`.
- Create a room on Pages, copy the invite link (it must be a pages.dev URL),
  join from a second browser/phone.

## Honest caveats

- **The current Render suspension does not end because of this split.** If
  the free bandwidth/hours for the month are exhausted, the server stays
  suspended until the monthly reset (or a paid upgrade), so multiplayer
  stays down until then even though the Pages client will load. The split
  prevents it happening again: after the reset, Render only serves
  API/socket traffic.
- Render free still sleeps after ~15 min idle; the first connection after
  sleep takes ~30–60 s to wake. The Pages client itself loads instantly.
- Room saves still live on Render's ephemeral disk (unchanged).
- Pages limits: 25 MB per file, 20,000 files per deployment. The current
  client output is ~115 files with the largest model under 5 MB, so both
  are comfortably satisfied (see the split report for measured numbers).

## Local development (unchanged)

`npm run dev` — Vite on :5173 proxies `/api` and `/socket.io` to the server
on :3001. `VITE_SERVER_URL` stays unset, so everything is same-origin.
To test split mode locally: build with
`VITE_SERVER_URL=http://localhost:3001 npm run build:client`, serve
`dist/client` on any other port, and run the server with
`ALLOWED_ORIGINS=http://localhost:<port> SERVE_STATIC=0 npm start`
(after `npm run build:server`). localhost origins are always CORS-allowed.

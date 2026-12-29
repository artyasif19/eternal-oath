# ETERNAL OATH — Two Souls, One Destiny

A playable 3D online co-op Soulslike dark fantasy RPG built with **Three.js**, **TypeScript**, **Node.js**, and **Socket.IO**.

---

## Features Implemented

- **Character Creator (Live 3D Preview + Persistent Storage)**:
  - Gender: Male & Female protagonists with articulated 3D skeletons and animations (idle, walk, run, sprint, jump, dodge roll, 3-hit combos, heavy slam, block, cast, revive, emotes, hit, downed/death).
  - Customization: Name, 5 Hairstyles, 6 Hair Colors, 5 Skin Tones, 4 Facial Presets, 5 Armor Presets.
  - 4 Classes: **Knight**, **Warrior**, **Mage**, **Assassin** with distinct starting weapons, stats, and `[Q]` Special Abilities.
- **Authoritative Online 2-Player Co-Op**:
  - Private rooms with unique 6-character codes & shareable invite URLs (`?room=XXXXXX`).
  - Real-time server-authoritative sync of positions, rotations, animations, combat hits, enemy & boss HP/stagger, loot, shrines, co-op twin-pad doors, deaths, and revives.
  - Persistent room saves (`server/data/rooms.json`) + reconnect token in `localStorage`.
  - **Eternal Bond (`[B]`)**: When both players stand near each other, weaving Eternal Bond grants a shared cooperative shield, glowing tether beam, and stamina boost.
- **Three Connected Open-World Regions**:
  1. **The Forgotten Kingdom** — Shrine of Awakening, Destroyed Village, Stone Bridge over misty river gorge, Abandoned Castle, Graveyard, and **Boss 1: The Ashen Warden**.
  2. **The Whispering Forest** — Giant ancient trees, glowing flora, Shadow Wolves, Duskfang Spiders, Thornbound Stalkers, Co-Op Twin Seal Gate, and **Boss 2: The Hollow Beast**.
  3. **The Sunken Ruins** — Underground cavern descent, glowing statues, flame/spike traps, rare relics, **Boss 3: The Queen of Shadows**, Oath-Sealed Sanctum Gate, and **Boss 4: Malakor, The Fallen King**.

---

## Running Locally

```bash
npm install
npm run dev
```

- Client dev server: `http://localhost:5173`
- Authoritative multiplayer server: `http://localhost:3001`

### Production Build & Single-Server Run

```bash
npm run build
npm start
```

The Node.js server serves both the built Three.js client and Socket.IO multiplayer on `http://localhost:3001` (or `process.env.PORT`).

---

## Playing Online Together Over the Internet (Bangladesh ↔ Philippines)

Because **ETERNAL OATH** runs both the game client and the Socket.IO server from one Node process in production:

1. **Instant Live Link from Your PC (Zero Setup)**:
   - Run `npm run build` and `npm start`
   - On Windows, the server automatically launches `server/bin/cloudflared.exe` and prints a live `https://...trycloudflare.com` URL.
   - Click **Copy Invite Link** in-game and send the **Internet Invite Link** (`https://.../?room=XXXXXX`) to your partner!
   - *(Note: this link stays live as long as your PC and the Node server are running.)*

2. **Permanent 24/7 Public Hosting (Free Cloud — Best for Bangladesh ↔ Philippines)**:
   - A **Singapore** server sits right between Bangladesh and the Philippines (~35–55ms ping for both players).
   - Ready-to-deploy configs are included: `render.yaml` (configured for `region: singapore`), `Dockerfile`, `.gitignore`, and `.dockerignore`.
   - **Render (Blueprint / Web Service)**:
     1. Push this `eternal-oath` folder to a GitHub repository.
     2. Go to [render.com](https://render.com) -> **New +** -> **Blueprint** (or **Web Service**), connect your repo, and Render will auto-read `render.yaml` (`region: singapore`, `npm install && npm run build`, `npm start`, `DISABLE_TUNNEL=1`).
     3. Share your permanent `https://<your-app>.onrender.com` URL with your partner (or anyone worldwide)!

---

## Controls

- `WASD`: Move
- `Mouse`: Camera Rotation (click world to lock cursor)
- `Shift`: Sprint
- `Left Click`: Light Attack (3-hit combo)
- `Right Click (Hold)`: Block | `Right Click (Tap)` or `R`: Heavy Attack
- `Space`: Dodge Roll | `V`: Jump
- `Q`: Class Special Ability
- `B`: Eternal Bond (Cooperative Shield when near partner)
- `T` / `F` / `Middle Click`: Lock-On Targeting
- `E`: Interact (Eternal Shrines, Chests, Collectibles, Revive Downed Partner)
- `H`: Drink Crimson Healing Potion
- `1 / 2 / 3`: Emotes (Wave, Sit, Point)
- `Tab`: Equipment, Weapon Forge, Attributes & World Progress
- `Escape`: Pause Menu

---

## Premium Transformation v2 (`transformation/premium-v2`)

A full presentation/gameplay transformation preserving multiplayer, progression,
bosses, classes and saves. See `docs/AUDIT_AND_UPGRADE_PLAN.md` for the audit and
honest gaps, and the delivery notes for verification results.

- **Visuals**: dark-fantasy art direction (deep green/charcoal/weathered stone/
  dark silver/antique gold/subtle crimson), blue-grey region fog, candle/moonlight
  balance, player-following shadow frustum, denser instanced world dressing,
  per-region atmosphere particles (embers/fireflies/ash), dielectric water,
  Low/Medium/High/Ultra presets + adaptive quality.
- **Character studio**: main menu (Continue/New Adventure/Character/Multiplayer/
  Settings/Credits), drag-rotate/pinch-zoom 3D preview, 12 hairstyle variants,
  14 hair colours, 10 skin tones with undertones, 10 eye colours, accessories,
  outfit/cloak colours, reset, persistent appearance synced in co-op.
  Note: hairstyles/accessories/cloak are procedural attachments over the bundled
  CC0 stylised models — premium stylised polish, not photorealistic characters.
- **Gameplay feel**: analog walk/jog/sprint (server-scaled), accel/decel shaping,
  backstep, parry ring, input buffering, over-shoulder camera with collision
  pull-in, lock-on switching (Z/X), telegraph rings on every enemy/boss wind-up,
  boss phase auras, damage-number + reduced-shake settings.
- **Server**: payload sanitisation, per-socket rate limits, connection caps,
  structured logging, richer `/api/health`, graceful SIGTERM shutdown saving
  rooms, enemy/boss AI discipline (target stickiness, anti-kite, phase specials).
  Still authoritative for damage/loot/progression; file persistence remains
  (Postgres/accounts are a future phase).
- **Audio**: fully procedural WebAudio — region ambience, exploration/combat
  music crossfade, footsteps, UI sounds, music/SFX volume settings. No
  unlicensed music files.
- **Controls added**: Alt walk, G / Shift+LMB heavy, Z/X lock switch, wheel zoom
  (flick while locked = switch target), mobile SWAP weapon + hold-to-charge.

---

## Split Hosting: Cloudflare Pages + Render (recommended)

The static client and ~55 MB of models are served by **Cloudflare Pages**
(unmetered bandwidth); the Node/Socket.IO server stays on **Render**
(Singapore) serving only `/api` + sockets, so Render's small free bandwidth
allowance is no longer burned by game downloads.

- Pages build: `npm run build:client`, output `dist/client`,
  env `VITE_SERVER_URL=https://eternal-oath.onrender.com`
- Render env: `ALLOWED_ORIGINS=https://<project>.pages.dev`, `SERVE_STATIC=0`
- Same-origin hosting and local dev keep working with `VITE_SERVER_URL` unset.

Full runbook: [`docs/CLOUDFLARE_SPLIT.md`](docs/CLOUDFLARE_SPLIT.md).

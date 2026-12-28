# ETERNAL OATH — Audit & Upgrade Plan (transformation/premium-v2)

Date: 2026-12-28 · Live: https://eternal-oath.onrender.com · Source: https://github.com/artyasif19/eternal-oath
Branch: `transformation/premium-v2` (local only; `main` kept intact as backup; production untouched)

## 1. Baseline verification (before modifications)

| Check | Command | Result |
|---|---|---|
| Install | `npm install --include=dev` | OK — 155 packages, ~18s |
| Typecheck | `npm run typecheck` | PASS (client + server tsconfig) |
| Build | `npm run build` | PASS — client JS 815.95 kB (gzip 216.43 kB), CSS 13.92 kB; Vite warns chunk >500 kB |
| Production server | `PORT=3101 DISABLE_TUNNEL=1 npm start` | Starts; log: authoritative server on :3101 |
| Health | `curl http://localhost:3101/api/health` | 200 `{"ok":true,"game":"ETERNAL OATH","activeRooms":0,...}` |
| Page | `curl http://localhost:3101/` | Serves built index.html |
| Live site | browser fetch | Loads; "98 / 100 3D models & HDRI loaded" |

## 2. Architecture (as found)

- **Client**: Three.js 0.172 + TypeScript + Vite 6. `client/src/main.ts` boot,
  `game/GameEngine.ts` (868 lines: renderer, EffectComposer + UnrealBloom, ACES tone
  mapping exposure 1.15, PCFSoft shadows, FogExp2), `game/worldBuilder.ts` (1088:
  3 regions, day/night + weather fog blending), `game/characterMesh.ts` /
  `enemyMesh.ts` (GLB rigs + retargeted animation), `game/assetLoader.ts`,
  `game/graphicsSettings.ts` (presets persisted to localStorage), `game/vfx.ts`,
  `game/pbrTextures.ts`, `ui/CharacterCreator.ts`, `ui/GameHUD.ts`,
  `ui/MobileControls.ts`, `audio/soundEngine.ts` (procedural WebAudio), `styles.css`.
- **Server**: Node + Express + Socket.IO. `server/index.ts` (HTTP, health, socket
  routing: join/create room, player_input, combat_action, interact, emote,
  equip_item, upgrade_weapon, allocate_stat, ping), `server/gameRoom.ts`
  (1895 lines: authoritative simulation — enemies, bosses, loot, shrines, co-op
  doors, Eternal Bond, revives), `server/persistence.ts` (rooms.json file store).
- **Shared**: `shared/types.ts` (protocol + appearance incl. optional eye/facial-hair/
  body-build), `shared/gameData.ts` (classes/weapons/enemies/bosses),
  `shared/worldLayout.ts` (region layout/colliders/spawns).
- **Deploy**: `render.yaml` — Render free, Singapore, `npm install --include=dev &&
  npm run build`, `npm start`, health `/api/health`, `DISABLE_TUNNEL=1`. Dockerfile too.

## 3. Assets (as found)

- `public/` ≈ 52 MB, 104 files. ~100 GLB models + 1 HDRI + 6 PBR textures, all local
  (no hotlinking). Quaternius (CC0) characters/village/nature/weapons, KayKit (CC0)
  adventurers + skeletons with embedded animations, Poly Haven CC0 HDRI/PBR,
  Three.js MIT stork. See ASSET_MANIFEST.md.
- **Honest ceiling**: these are stylised low-poly CC0 models. No amount of lighting
  turns them into Elden Ring / Black Myth-grade realistic humans with facial
  morphs, strand hair and cloth simulation in a browser on free Render. The
  transformation therefore maximises presentation (lighting, fog, materials,
  density, UI, feel) with legitimate assets and states the gap plainly.
  True premium characters require licensed/commissioned realistic GLB characters
  + facial rigs + hair cards — a future asset phase, not a code fix.

## 4. Systems audit

- **Creator**: male/female distinct models, 4 classes, name, 5 hairstyles,
  6 hair colours, 5 skin tones, 4 face presets, 5 armour presets, live 3D preview,
  localStorage persistence. Gaps vs spec: hairstyle count, colour palette breadth,
  eye/outfit/cloak customisation, studio presentation, reset.
- **Controller/camera/combat**: WASD + mouse camera, sprint, dodge roll, jump,
  3-hit light combo, heavy, block, class special (Q), Eternal Bond (B), lock-on,
  potions, emotes, equipment/forge/attributes (Tab). Gaps: accel/decel feel,
  backstep/parry clarity, camera collision/sensitivity settings, hit feedback,
  damage-number toggle.
- **Multiplayer/authority**: private rooms, 6-char invite codes + `?room=` links,
  server-authoritative HP/damage/loot/boss state, reconnect token, persistent
  rooms.json. Gaps: payload sanitisation depth, rate limiting, teleport/speed
  validation, structured logging, graceful shutdown, richer health.
- **World**: 3 connected regions, 4 bosses (Ashen Warden, Hollow Beast, Queen of
  Shadows, Malakor), shrines/chests/collectibles/traps/co-op doors, day/night +
  weather. Gaps: dressing density, per-region atmosphere particles, material polish.
- **Performance bottlenecks**: 816 kB single JS chunk; ~52 MB public assets loaded
  up-front (98-100 models); bloom always in composer; shadow map up to 2048;
  many unique GLB materials → draw calls. Mobile needs aggressive preset scaling.
  Free Render: cold starts/sleep, single instance, file-based persistence is
  ephemeral across deploys/restarts — Postgres needed for real accounts (future).
- **Audio**: procedural WebAudio only (no licensed music files). Gaps: ambience
  layering, combat/exploration transitions, volume settings wiring.
- **Broken/weak**: no test suite; chunk-size warning; appearance fields
  (eye/facial) exist in protocol but limited UI; settings surface incomplete.

## 5. Prioritised upgrade plan (this branch)

1. **Visual identity** — art-direction palette, fog/lighting balance, per-region
   atmosphere particles, denser hand-placed dressing from bundled assets,
   Low/Medium/High/Ultra + adaptive quality, mobile degradation.
2. **Creator** — cinematic studio UI, 12 hairstyle variants, full spec hair-colour
   palette, more skin tones/undertones, eye colours, outfit/cloak colours,
   weapon/shield choice, reset, persist/restore, appearance sync (existing protocol
   + additive optional fields cloakColor/outfitColor/accessory).
3. **UI/UX** — premium main menu (Continue/New/Character/Multiplayer/Settings/
   Credits, all wired), HUD polish, settings persisted (`eo-settings`) and applied,
   inventory polish, responsive/mobile safe-area.
4. **Gameplay feel** — accel/decel, backstep, parry window, camera smoothing/
   collision/distance/sensitivity, lock-on switching, trails/particles/shake
   (reduced-shake option), damage-number toggle, enemy/boss phase presentation.
   Server remains damage/loot authority.
5. **Server hardening + AI** — sanitisation/clamps, rate limits, teleport checks,
   logging/health/shutdown, enemy patrol/aggro discipline, boss phase thresholds
   with telegraphs.
6. **Audio** — layered procedural ambience, footsteps/UI/combat variation,
   exploration↔combat crossfade, volume controls. No unlicensed music.
7. **Verify & package** — typecheck + build, production server smoke (health, page,
   socket), source zip + patch vs main + delivery notes with deploy steps.

## 6. Explicitly NOT in this session (honest gaps)

- Photorealistic characters/faces/hair (needs licensed asset phase; see §3).
- 12 unique modelled hairstyles per gender — delivered as 12 variants using
  existing hair meshes/materials/scale where genuine; labelled honestly.
- WebGPU, KTX2/Draco pipeline, LOD streaming (asset pipeline phase).
- Accounts/auth + Postgres persistence, matchmaking, friends list (backend phase;
  file persistence + reconnect tokens remain, documented).
- Recorded orchestral soundtrack (procedural audio only, licence-safe).
- Guaranteed 60 FPS claims — headless verification cannot measure real GPU FPS;
  presets/adaptive quality are the mechanism, numbers must be measured on device.

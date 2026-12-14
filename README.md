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

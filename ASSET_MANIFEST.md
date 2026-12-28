# ETERNAL OATH — Asset Manifest

All 3D models, animations, HDRIs, and PBR textures bundled in `public/models/` and `public/textures/` are verified CC0 1.0 Public Domain / MIT open-licensed assets loaded locally at runtime (zero external hotlinking).

| Asset Name | Category | Original Source | License | Local File Path | Animations | Textures |
|---|---|---|---|---|---|---|
| KnightCharacter | Player / Boss / Cursed Knight | Quaternius (Single Knight Pack) | CC0 1.0 | `public/models/chars/q_knight.glb` | Yes (12 embedded) | Material PBR |
| Man Adventurer | Player (Male Mage/Assassin) | Quaternius (Modular Men) | CC0 1.0 | `public/models/chars/q_man_adv.glb` | Retargeted | Material PBR |
| Man King | Player / Fallen King Boss | Quaternius (Modular Men) | CC0 1.0 | `public/models/chars/q_man_king.glb` | Retargeted | Material PBR |
| Woman Medieval | Player (Female Warrior/Assassin) | Quaternius (Modular Women) | CC0 1.0 | `public/models/chars/q_woman_med.glb` | Retargeted | Material PBR |
| Woman Soldier | Player (Female Knight) | Quaternius (Modular Women) | CC0 1.0 | `public/models/chars/q_woman_soldier.glb` | Retargeted | Material PBR |
| Woman Witch | Player (Female Mage) / Queen Boss | Quaternius (Modular Women) | CC0 1.0 | `public/models/chars/q_woman_witch.glb` | Retargeted | Material PBR |
| KayKit Knight / Barbarian / Mage / Rogue | Animation Source & Orc/Troll Rigs | KayKit Adventures 1.0 | CC0 1.0 | `public/models/chars/kk_*.glb` | Yes (76 embedded) | Embedded / Vertex |
| Skeleton Warrior / Mage / Minion | Enemies & Soul Wraith | KayKit Skeletons 1.0 | CC0 1.0 | `public/models/enemies/kk_skel_*.glb` | Yes (95 embedded) | Material PBR |
| Spider | Enemy (Giant Spider) | Quaternius (Easy Enemies) | CC0 1.0 | `public/models/enemies/q_spider.glb` | Yes (5 embedded) | Material PBR |
| Wolf | Enemy (Shadow Wolf) | Quaternius (Animals Pack) | CC0 1.0 | `public/models/enemies/q_wolf.glb` | Yes (12 embedded) | Material PBR |
| Stag | Enemy & Hollow Beast Boss | Quaternius (Animals Pack) | CC0 1.0 | `public/models/enemies/q_stag.glb` | Yes (13 embedded) | Material PBR |
| Deer & Fox | Ambient Wildlife | Quaternius (Animals Pack) | CC0 1.0 | `public/models/wildlife/deer.glb`, `fox.glb` | Yes (12–13 embedded) | Material PBR |
| Stork (Flying Bird) | Ambient Sky Wildlife | Three.js Examples | MIT | `public/models/wildlife/bird.glb` | Yes (`storkFly_B_`) | Vertex Color |
| Sword, Katana, Claymore, Spear, Dagger, Axe, Club | Weapons | Quaternius (Medieval Weapons / Knight) | CC0 1.0 | `public/models/weapons/*.glb` | Attached to hand bone | Material PBR |
| Shields (Round, Iron, Heater, Tower) & Helmets | Shields & Armor | Quaternius (Medieval Weapons / Knight) | CC0 1.0 | `public/models/weapons/shield*.glb`, `helmet_*.glb` | Attached to hand/head | Material PBR |
| Houses, Inn, Blacksmith, Mill, Well, Bell Tower, Market Stall | Medieval Village | Quaternius (Medieval Village Pack) | CC0 1.0 | `public/models/env/*.glb` | Static | Material PBR |
| Castle Towers, Walls, Gate, Bridge, Banner, Watchtower | Castle & Bridges | Quaternius (Modular Medieval Pack) | CC0 1.0 | `public/models/env/*.glb` | Static | Material PBR |
| Trees, Pines, Willows, Dead Trees, Bushes, Grass, Flowers, Ferns, Rocks | Nature & Vegetation | Quaternius (Nature Pack) & Ember Game | CC0 1.0 | `public/models/env/*.glb` | Wind sway | Material PBR |
| Chests, Crates, Barrels, Carts, Haystacks, Benches, Tables, Chairs, Torches, Bonfires, Columns, Gravestones | Village & Dungeon Props | Quaternius & KayKit Dungeon 1.0 | CC0 1.0 | `public/models/props/*.glb` | Static | Material PBR |
| Potsdamer Platz 1K HDRI | Sky Reflections / IBL | Poly Haven (via Quaternius Showcase) | CC0 1.0 | `public/models/hdri/sky.hdr` | N/A | 1K Equirectangular HDR |
| Aerial Grass & Rock 1K PBR | Terrain Albedo/Normal/Roughness | Poly Haven (`aerial_grass_rock`) | CC0 1.0 | `public/textures/grass_*_1k.jpg` | N/A | 1K Diff/Nor/Rough |
| Cobblestone Floor 04 1K PBR | Road & Village Stone PBR | Poly Haven (`cobblestone_floor_04`) | CC0 1.0 | `public/textures/cobble_*_1k.jpg` | N/A | 1K Diff/Nor/Rough |

## Transformation v2 note (2026-12-28)

No new third-party assets were added in the premium-v2 transformation. All new
visuals are code-generated from the bundled CC0/MIT assets above: material tint
passes, instanced dressing, procedural hair/accessory/cloak attachments,
particles, sky/water shaders and procedural WebAudio. Licences above remain the
complete list. Realistic character models, modelled hairstyles, KTX2/Draco
compression and a recorded soundtrack remain future licensed-asset work.

## Sketchfab prototype additions (2026-12-28, branch `prototype/sketchfab-assets`)

Downloaded by Asif from Sketchfab (logged-in free downloads), optimised for
web (textures capped 512–1024 JPEG, axes normalised to +Y/grip origin,
Sword of Miracle decimated 26,068 → 9,147 tris, female-hair pack split).
All CC BY 4.0 — attribution also shown in in-game Credits.

| Asset | Use | Author (Sketchfab) | Licence | File | Source |
|---|---|---|---|---|---|
| Stylized dagger | Emberfang Dagger weapon | Agata Wilczek | CC BY 4.0 | `public/models/sketchfab/emberfang_dagger.glb` | https://sketchfab.com/3d-models/stylized-dagger-f051afb0125f419fa4a4108adb7f4f53 |
| Stylized Sword | Oathrune Sword weapon | Agata Wilczek | CC BY 4.0 | `public/models/sketchfab/oathrune_sword.glb` | https://sketchfab.com/3d-models/stylized-sword-28897cc3c47a452ebd5624c758b6dce4 |
| The Morning Star (Stylized Flail) | Morning Star weapon | Moon Cube Studios | CC BY 4.0 | `public/models/sketchfab/morning_star.glb` | https://sketchfab.com/3d-models/the-morning-star-stylized-flail-5162a24129f74cc99747fd08ca910db0 |
| Sword of Miracle Free | Miracle Blade weapon | Art_workshop | CC BY 4.0 | `public/models/sketchfab/miracle_blade.glb` | https://sketchfab.com/3d-models/sword-of-miracle-free-a163029fb3d74626bbb1711bd8840c46 |
| Fantasy Helmet Low Poly | Crusader Great Helm | badbanshee | CC BY 4.0 | `public/models/sketchfab/crusader_helm.glb` | https://sketchfab.com/3d-models/fantasy-helmet-low-poly-ecc1611f5087463995e20b36e58d4e01 |
| Stylized Tomb | Graveyard/ruins tombs (instanced) | Wah Marco | CC BY 4.0 | `public/models/sketchfab/stylized_tomb.glb` | https://sketchfab.com/3d-models/stylized-tomb-c5de58f39dee4e3fb5e8896b3a2f80c6 |
| Female hairs (4 of 8 styles split out) | Hairstyles 12–15 | miccall | CC BY 4.0 | `public/models/sketchfab/hair_*.glb` | https://sketchfab.com/3d-models/female-hairs-0a391b6508a241f4b0b399f403ee4602 |
| Medieval Castle | PENDING — downloaded on Asif's PC (`E:\GameASSest\medieval_castle.glb`, 38.8MB), transfer to build VM timed out; not integrated | Uğur Yakışık | CC BY 4.0 | — | https://sketchfab.com/3d-models/medieval-castle-2964776c3847493ba908fd192e071ca3 |

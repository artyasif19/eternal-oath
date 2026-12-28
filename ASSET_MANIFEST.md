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

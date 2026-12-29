# ETERNAL OATH Gameplay v3 — shared contract (branch feature/gameplay-v3)

All three workstreams MUST follow this exactly. Server-authoritative; validate/clamp every payload; old saves must load (all new snapshot/player fields optional-or-defaulted server-side, client must tolerate absence with `??` defaults).

## Shared types (shared/types.ts — server workstream owns)
- `DifficultyId = 'easy'|'normal'|'hard'|'nightmare'`
- BossId += `'thornmother' | 'drowned_choirmaster'` (2 new bosses)
- AnimState += `'drink' | 'hurt' | 'parry_success' | 'boss_phase'` (keep existing)
- CombatActionType += `'use_flask' | 'bond_heal'` (keep 'use_potion' as alias if present)
- EmoteType += `'bow' | 'cheer'`
- PlayerState += optional: `flasks?: number; maxFlasks?: number; exhausted?: boolean; emblemId?: string; statusEffects?: Array<{kind:'burn'|'frost'|'poison'; remaining:number}>; characterChangeCooldown?: number; drinkTimer?: number`
- BossState += optional: `respawnTimer?: number; rematchLevel?: number; enraged?: boolean; firstKillDone?: boolean`
- New interfaces:
  - `PuzzleNodeState { id:string; label:string; pos:Vec3; active:boolean }`
  - `PuzzleState { id:string; name:string; region:RegionId; hint:string; solved:boolean; progress:number; nodes:PuzzleNodeState[]; rewardLabel:string }`
  - `MarkerState { id:string; playerId:string; kind:'danger'|'loot'|'here'|'boss'; pos:Vec3; expiresAt:number }`
  - `StoryState { chapter:number; chapterTitle:string; objectiveId:string; objectiveText:string; objectiveHint?:string; completed:string[]; journal:Array<{id:string;title:string;text:string}> }`
  - `BondHealState { charge:number; maxCharge:number; cooldown:number; ready:boolean }` (charge 0..100)
- RoomSnapshot += optional: `difficulty?: DifficultyId; bondHeal?: BondHealState; puzzles?: PuzzleState[]; markers?: MarkerState[]; story?: StoryState`
- WorldEventPacket.kind += `'bond_heal'|'flask_used'|'puzzle_progress'|'puzzle_solved'|'boss_respawn'|'story_beat'|'shop_purchase'|'marker'|'quick_chat'|'character_changed'|'difficulty_changed'`
- CharacterAppearance += optional `emblemId?: string` (0..5 as string ids: 'oath','knight','warrior','mage','assassin','dragon')

## Shared data (shared/gameData.ts — server workstream owns)
- `DIFFICULTIES: Record<DifficultyId,{id;name;desc;enemyHp;enemyDamage;enemySpeed;bossHp;bossDamage;rewardMult;goldMult;xpMult;flasks}>`
  easy .75/.7/.9 boss .8/.75 reward .8 gold .8 xp .9 flasks 6; normal 1/1/1 1/1 1/1/1 flasks 5; hard 1.35/1.3/1.08 boss 1.4/1.35 reward 1.5 gold 1.5 xp 1.4 flasks 4; nightmare 1.8/1.65/1.15 boss 1.9/1.7 reward 2.2 gold 2.2 xp 2 flasks 3.
- `BALANCE` constants documenting before/after: player walk 5.2→4.4, jog/sprint 8.5→6.6 (check actual current values in code and record real before numbers), player damage scale 0.78, stamina regen 26/s→13/s with 0.9s delay, sprint drain, dodge 22, heavy costs unchanged-ish, exhausted at 0 stamina until 30%.
- `SHOP_ITEMS`: id, name, desc, price, kind ('flask_upgrade'|'consumable'|'weapon'|'helmet'|'emblem'|'respec'|'character_change'), refId. Must include Sketchfab gear unlocks: emberfang_dagger 600, oathrune_sword 1200, morning_star 1000, miracle_blade 3000, crusader_helm 900, flask upgrade 800 (repeatable, +1 max flask to cap 8), ember tonic consumable 120 (+1 flask charge now, capped), emblems 250 each, respec 400, character change 300.
- `STORY_CHAPTERS` + objectives chain + journal lore; `QUICK_CHAT_KEYWORDS = ['Help!','Boss here!','Heal please','Wait','Go!','Puzzle here','Loot here','Well fought','Thank you','Sorry']`
- BOSS_DEFS entries for 2 new bosses using existing models (thornmother: forest, stag/wolf-like; drowned_choirmaster: ruins, wraith-like) with rewards.
- EMBLEMS list id/name/colors/symbol.

## Socket protocol (server/index.ts + gameRoom.ts — server owns; client emits exactly these)
Existing: create_room/join_room {playerToken, appearance, difficulty?} (create_room difficulty sets room difficulty; join ignores), player_input, combat_action {action, aimYaw}, interact, chat_message {message}, emote {emote}, equip_item, upgrade_weapon, allocate_stat, ping_check/report_ping.
New client→server:
- `set_difficulty {difficulty}` (host/slot0 or any? — slot0 only, not during boss fight; broadcast snapshot + world_event difficulty_changed)
- `bond_heal {}` (also combat_action 'bond_heal')
- `ping_marker {kind, pos:{x,z}}` (server clamps to world bounds, 8s expiry, max 4/player)
- `quick_chat {keyword}` (must be in QUICK_CHAT_KEYWORDS; broadcast chat_message + world_event quick_chat)
- `puzzle_interact {puzzleId, nodeId}` (server validates distance ≤6m to node)
- `shop_buy {itemId}` (server validates near lit shrine ≤8m, gold, ownership; world_event shop_purchase / server_error)
- `shrine_rest {}` (near shrine: refill flasks, heal, respawn normal enemies, save; cooldown)
- `shrine_travel {shrineId}` (to lit shrine, not in boss fight, costs 25 gold or free — pick 25)
- `boss_rematch {bossId}` (near shrine or arena, boss defeated, costs ember shards/gold scaling; respawns boss rematchLevel+1)
- `change_character {appearance, classId}` (near shrine, 300 gold first? — appearance free at shrine, class change 300 gold + 60s cooldown; sanitize appearance; sync partner)
- `set_emblem {emblemId}`
Server→client: room_snapshot (extended), world_event (extended kinds), chat_message, server_error {code,message}.

## Gameplay rules (server owns logic; client mirrors for UI only)
- Flasks replace potions as limited heal: flasks/maxFlasks from difficulty (+upgrades), heal 45% maxHp over drink 1.1s vulnerable (interrupt on hit >15 dmg), refill on shrine rest/death respawn. Keep potions field synced = flasks for back-compat.
- Bond heal: charge 0..100, +1 per 12 boss damage dealt by either, +25 on revive, +10 on perfect parry; usable only during active boss fight (boss state not dormant/dead and player in arena radius+10) OR solo anywhere at 100; heals both connected alive players 35% maxHp, cooldown 45s, consumes all charge. Solo: heals self 45%.
- Boss respawn: after defeat respawnTimer 300s auto-revive at rematchLevel+1 (story firstKillDone preserved, reduced rewards 40% gold/xp, no duplicate unique reward), or instant shrine rematch for 150+100*level gold. Enrage at <20% hp phase3: +25% damage/speed. Adds at phase transitions for some bosses. Anti-kite: ranged punish if target >18m for >4s.
- Puzzles (≥2): (1) Rune sequence in Forgotten Kingdom — 4 rune stones, correct order shown by lore/hint, wrong resets progress; reward chest/gold+shards. (2) Brazier order in Sunken Ruins or pressure plates co-op with timed solo alternative (plates stay 6s). Server-synced, objective hint, reset on failure, solved persisted.
- Story/objectives: chapter chain driven by real state (light shrine → defeat Warden → solve puzzle → Beast → Queen → new bosses → Fallen King → rematch mastery). objectiveText updates in snapshot; journal entries unlock; rewards on chapter completion.
- Status effects: burn (emberfang/miracle chance), frost (queen/new boss slows), poison (spider/thornmother) — server ticks, snapshot statusEffects.
- Perfect parry: parry within window → stagger enemy, +bond charge, brief slow-mo flag via world_event.
- Poise: player poise from armor; heavy hits interrupt drink/cast only above threshold.

## Client engine/world (client/src/game/*, audio — engine workstream owns)
- Movement speeds/stamina mirror BALANCE (client prediction feel only; server authoritative). Dodge roll anim, drink anim, hurt flinch, combo variety (attack1/2/3 distinct), idle breathing, boss telegraph/phase VFX, weapon trails kept.
- Emblems: procedural canvas textures (sigil drawn) applied as decal planes on shield front + sword blade/flat; emblemId from appearance; class default.
- Environment: streets/paths (cobble path strips between village/shrines), bushes, instanced grass + tall grass with wind sway shader/material offset, tree variety (pine/willow/dead/oak via existing models), rocks variety; quality-preset counts (Low minimal), instancing/culling.
- Puzzle/boss/marker/bond VFX rendering from snapshot; new boss meshes from existing enemy models scaled/recolored distinctly; shrine shop visual cue.
- Bug fixes: splayed sword hand, huge shield scale, beard on Clean Shaven (facialHair 0 = none), muddy Low spawn ground, font loading fallback.

## UI (client/src/ui/*, main.ts, styles.css, index.html — UI workstream owns)
- Menu: difficulty selector (persist localStorage), Controls button (PC+phone) opening controls panel (keyboard/mouse + touch lists), story intro panel.
- HUD: difficulty badge, flask UI (count pips + key R / touch button), bond heal meter + button (key G), objective tracker + journal button/panel, quick-chat keyword wheel (key T / touch button), ping marker button (key V / touch), shop panel at shrine (key B or interact prompt; buy buttons emit shop_buy), shrine menu (rest/travel/rematch/change character), character change reusing creator in-game, emblem picker in creator, boss respawn timer on boss bar/nameplate, status effect icons, exhausted stamina flash.
- MobileControls: add heal, bond, ping, quick-chat buttons without overlap at 412x915 + 915x412; safe areas.
- All new UI must tolerate missing snapshot fields (defaults).

## Verification (coordinator)
typecheck+build, health, extended socket tests, screenshots desktop+Poco both orientations, report in deliverables/gameplay-v3/.

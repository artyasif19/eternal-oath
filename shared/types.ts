export type Gender = 'male' | 'female';

export type ClassId = 'knight' | 'warrior' | 'mage' | 'assassin';

export type DifficultyId = 'easy' | 'normal' | 'hard' | 'nightmare';

export type StatusEffectKind = 'burn' | 'frost' | 'poison';

export type BodyBuild = 'slender' | 'balanced' | 'broad';

export type LootRarity = 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary';

export type WeaponId =
  | 'longsword'
  | 'katana'
  | 'greatsword'
  | 'spear'
  | 'twin_daggers'
  | 'war_axe'
  | 'magic_staff'
  | 'moonlit_blade'
  | 'abyssal_halberd'
  | 'sunfire_staff'
  // Sketchfab prototype (CC BY, see ASSET_MANIFEST.md)
  | 'emberfang_dagger'
  | 'oathrune_sword'
  | 'morning_star'
  | 'miracle_blade';

export type ShieldId =
  | 'none'
  | 'wooden_shield'
  | 'iron_shield'
  | 'knight_shield'
  | 'tower_shield';

export type HelmetId =
  | 'none'
  | 'iron_helm'
  | 'knight_helm'
  | 'royal_crown'
  | 'crusader_helm';

export type ArmorId =
  | 'oathkeeper'
  | 'wanderer'
  | 'royal_vestments'
  | 'shadow_silk'
  | 'ashen_plate';

export type GlovesId = 'leather_gloves' | 'iron_gauntlets' | 'royal_cuffs';
export type BootsId = 'traveler_boots' | 'steel_greaves' | 'shadow_treads';

export type RegionId = 'forgotten_kingdom' | 'whispering_forest' | 'sunken_ruins';

export type EnemyType =
  | 'cursed_knight'
  | 'skeleton_warrior'
  | 'shadow_wolf'
  | 'giant_spider'
  | 'corrupted_soldier'
  | 'forest_monster'
  | 'orc'
  | 'troll'
  | 'soul_wraith'
  | 'ghost';

export type BossId =
  | 'ashen_warden'
  | 'hollow_beast'
  | 'queen_of_shadows'
  | 'fallen_king'
  | 'thornmother'
  | 'drowned_choirmaster';

export type AnimState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sprint'
  | 'jump'
  | 'fall'
  | 'dodge'
  | 'attack1'
  | 'attack2'
  | 'attack3'
  | 'heavy'
  | 'charged'
  | 'special'
  | 'block'
  | 'parry'
  | 'cast'
  | 'hit'
  | 'downed'
  | 'dead'
  | 'reviving'
  | 'emote_wave'
  | 'emote_sit'
  | 'emote_point'
  | 'drink'
  | 'hurt'
  | 'parry_success'
  | 'boss_phase'
  | 'emote_bow'
  | 'emote_cheer';

export type WeatherType =
  | 'sunny'
  | 'cloudy'
  | 'overcast'
  | 'light_rain'
  | 'heavy_rain'
  | 'fog'
  | 'thunderstorm';

export type TimePhase = 'sunrise' | 'morning' | 'afternoon' | 'sunset' | 'night';

export interface WorldEnvironmentState {
  timeOfDay: number; // 0..1 (0.25 = sunrise, 0.5 = noon, 0.75 = sunset, 0.0/1.0 = midnight)
  phase: TimePhase;
  weather: WeatherType;
  weatherTimer: number;
  lightningFlash: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CharacterAppearance {
  gender: Gender;
  name: string;
  hairStyle: number; // 0..15 (12-15 = Sketchfab GLB styles)
  hairColor: string;
  skinTone: string;
  facePreset: number; // 0..3
  eyeShape?: number; // 0..2
  eyeColor?: string;
  facialHair?: number; // 0..3
  bodyBuild?: BodyBuild;
  /** Optional cloak tint, '#rrggbb' hex. Sanitized server-side. */
  cloakColor?: string;
  /** Optional outfit tint, '#rrggbb' hex. Sanitized server-side. */
  outfitColor?: string;
  /** Optional accessory preset index, 0..7 (0 = none). Sanitized server-side. */
  accessory?: number;
  armorPreset: ArmorId;
  classId: ClassId;
  startingWeapon?: WeaponId;
  startingShield?: ShieldId;
  /** Emblem id ('oath'|'knight'|'warrior'|'mage'|'assassin'|'dragon'). Sanitized server-side. */
  emblemId?: string;
}

export interface PlayerStats {
  vigor: number;
  strength: number;
  dexterity: number;
  intelligence: number;
}

export interface PlayerState {
  id: string;
  playerToken: string;
  slot: 0 | 1;
  connected: boolean;
  appearance: CharacterAppearance;
  pos: Vec3;
  velY: number;
  yaw: number;
  animState: AnimState;
  animTimer: number;
  comboStep: number;
  hp: number;
  maxHp: number;
  stamina: number;
  maxStamina: number;
  mana: number;
  maxMana: number;
  shieldHp: number;
  level: number;
  xp: number;
  xpToNext: number;
  skillPoints: number;
  gold: number;
  stats: PlayerStats;
  equippedWeapon: WeaponId;
  equippedShield: ShieldId;
  equippedHelmet: HelmetId;
  equippedArmor: ArmorId;
  equippedGloves: GlovesId;
  equippedBoots: BootsId;
  unlockedWeapons: WeaponId[];
  unlockedShields: ShieldId[];
  unlockedHelmets: HelmetId[];
  unlockedArmors: ArmorId[];
  unlockedGloves: GlovesId[];
  unlockedBoots: BootsId[];
  weaponUpgrades: Record<string, number>;
  potions: number;
  maxPotions: number;
  emberShards: number;
  blocking: boolean;
  blockStartedAt: number;
  iFrames: number;
  specialCooldown: number;
  eternalBondTimer: number;
  eternalBondCooldown: number;
  downed: boolean;
  bleedoutTimer: number;
  reviveProgress: number;
  dead: boolean;
  lastShrineId: string;
  pingMs: number;
  // --- Gameplay v3 (optional for old saves/clients; server always sets) ---
  flasks?: number;
  maxFlasks?: number;
  exhausted?: boolean;
  emblemId?: string;
  ownedEmblems?: string[];
  flaskUpgrades?: number;
  characterChangeCredit?: boolean;
  statusEffects?: Array<{ kind: StatusEffectKind; remaining: number }>;
  characterChangeCooldown?: number;
  drinkTimer?: number;
}

export type EnemyAIState =
  | 'idle'
  | 'patrol'
  | 'detect'
  | 'chase'
  | 'windup'
  | 'attack'
  | 'recover'
  | 'staggered'
  | 'retreat'
  | 'dead';

export interface EnemyState {
  id: string;
  type: EnemyType;
  region: RegionId;
  spawnPos: Vec3;
  pos: Vec3;
  yaw: number;
  hp: number;
  maxHp: number;
  stagger: number;
  maxStagger: number;
  state: EnemyAIState;
  stateTimer: number;
  targetPlayerId: string | null;
  attackKind: 'melee' | 'lunge' | 'ranged';
  attackVariant: number;
  /** 0..1 windup progress while state==='windup' (1 = strike lands); 0 otherwise. For telegraph VFX. */
  telegraph?: number;
  invisibleTimer: number;
  blocking: boolean;
  respawnTimer: number;
}

export type BossAIState =
  | 'dormant'
  | 'intro'
  | 'idle'
  | 'chase'
  | 'windup'
  | 'attack'
  | 'recover'
  | 'staggered'
  | 'dead';

export interface BossState {
  id: BossId;
  name: string;
  title: string;
  region: RegionId;
  arenaCenter: Vec3;
  arenaRadius: number;
  pos: Vec3;
  yaw: number;
  hp: number;
  maxHp: number;
  stagger: number;
  maxStagger: number;
  phase: 1 | 2 | 3;
  state: BossAIState;
  stateTimer: number;
  currentAttack: string;
  /** 0..1 windup progress while state==='windup' (1 = strike lands); 0 otherwise. For telegraph VFX. */
  telegraph?: number;
  targetPlayerId: string | null;
  introShown: boolean;
  defeated: boolean;
  // --- Gameplay v3 ---
  respawnTimer?: number;
  rematchLevel?: number;
  enraged?: boolean;
  firstKillDone?: boolean;
}

export interface ShrineState {
  id: string;
  name: string;
  region: RegionId;
  pos: Vec3;
  lit: boolean;
}

export interface ChestState {
  id: string;
  kind: 'chest' | 'crate';
  rarity: LootRarity;
  region: RegionId;
  pos: Vec3;
  yaw: number;
  opened: boolean;
  rewardType: 'weapon' | 'shield' | 'helmet' | 'armor' | 'gloves' | 'boots' | 'shards' | 'potion_upgrade' | 'gold';
  rewardId: string;
  rewardLabel: string;
  goldBonus?: number;
}

export interface CollectibleState {
  id: string;
  region: RegionId;
  pos: Vec3;
  collected: boolean;
  kind: 'ember_shard' | 'lore_scroll' | 'soul_bloom';
  label: string;
  loreText?: string;
}

export interface CoopDoorState {
  id: string;
  name: string;
  region: RegionId;
  pos: Vec3;
  yaw: number;
  width: number;
  padA: Vec3;
  padB: Vec3;
  padAActive: boolean;
  padBActive: boolean;
  open: boolean;
}

export interface TrapState {
  id: string;
  region: RegionId;
  pos: Vec3;
  kind: 'flame_vent' | 'spike_rune';
  active: boolean;
  timer: number;
}

export interface ProjectileState {
  id: string;
  ownerId: string;
  isEnemy: boolean;
  kind:
    | 'astral_bolt'
    | 'astral_comet'
    | 'shadow_orb'
    | 'fire_wave'
    | 'venom_spit'
    | 'web_shot'
    | 'boulder_throw'
    | 'soul_bolt'
    | 'ghost_wisp'
    | 'lunar_arc';
  pos: Vec3;
  vel: Vec3;
  radius: number;
  damage: number;
  ttl: number;
}

export interface WorldEventPacket {
  id: string;
  kind:
    | 'damage_number'
    | 'parry_spark'
    | 'boss_intro'
    | 'boss_victory'
    | 'shrine_lit'
    | 'loot_found'
    | 'eternal_bond'
    | 'player_revived'
    | 'door_opened'
    | 'trap_burst'
    | 'critical_hit'
    | 'lore_discovered'
    | 'knockback'
    | 'toast'
    | 'bond_heal'
    | 'flask_used'
    | 'puzzle_progress'
    | 'puzzle_solved'
    | 'boss_respawn'
    | 'story_beat'
    | 'shop_purchase'
    | 'marker'
    | 'quick_chat'
    | 'character_changed'
    | 'difficulty_changed';
  pos?: Vec3;
  targetId?: string;
  value?: number;
  rarity?: LootRarity;
  isCrit?: boolean;
  isHeal?: boolean;
  title?: string;
  message?: string;
  /** Perfect-parry slow-motion cue for the client. */
  slowMo?: boolean;
}

export interface PuzzleNodeState {
  id: string;
  label: string;
  pos: Vec3;
  active: boolean;
}

export interface PuzzleState {
  id: string;
  name: string;
  region: RegionId;
  hint: string;
  solved: boolean;
  progress: number;
  nodes: PuzzleNodeState[];
  rewardLabel: string;
}

export interface MarkerState {
  id: string;
  playerId: string;
  kind: 'danger' | 'loot' | 'here' | 'boss';
  pos: Vec3;
  expiresAt: number;
}

export interface StoryState {
  chapter: number;
  chapterTitle: string;
  objectiveId: string;
  objectiveText: string;
  objectiveHint?: string;
  completed: string[];
  journal: Array<{ id: string; title: string; text: string }>;
}

export interface BondHealState {
  charge: number; // 0..100
  maxCharge: number;
  cooldown: number;
  ready: boolean;
}

export interface RoomSnapshot {
  roomCode: string;
  serverTime: number;
  environment: WorldEnvironmentState;
  players: PlayerState[];
  enemies: EnemyState[];
  bosses: BossState[];
  shrines: ShrineState[];
  chests: ChestState[];
  collectibles: CollectibleState[];
  coopDoors: CoopDoorState[];
  traps: TrapState[];
  projectiles: ProjectileState[];
  // --- Gameplay v3 (client must default when absent) ---
  difficulty?: DifficultyId;
  bondHeal?: BondHealState;
  puzzles?: PuzzleState[];
  markers?: MarkerState[];
  story?: StoryState;
}

export interface PlayerMoveInput {
  moveX: number;
  moveZ: number;
  cameraYaw: number;
  sprint: boolean;
  jump: boolean;
  blocking: boolean;
  lockTargetId: string | null;
}

export type CombatActionType =
  | 'light_attack'
  | 'heavy_attack'
  | 'charged_attack'
  | 'dodge'
  | 'special_ability'
  | 'use_potion'
  | 'use_flask'
  | 'bond_heal'
  | 'eternal_bond'
  | 'cycle_weapon';

export type EmoteType = 'wave' | 'sit' | 'point' | 'bow' | 'cheer';

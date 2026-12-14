export type Gender = 'male' | 'female';

export type ClassId = 'knight' | 'warrior' | 'mage' | 'assassin';

export type WeaponId =
  | 'longsword'
  | 'greatsword'
  | 'twin_daggers'
  | 'magic_staff'
  | 'moonlit_blade'
  | 'abyssal_halberd'
  | 'sunfire_staff';

export type ArmorId =
  | 'oathkeeper'
  | 'wanderer'
  | 'royal_vestments'
  | 'shadow_silk'
  | 'ashen_plate';

export type RegionId = 'forgotten_kingdom' | 'whispering_forest' | 'sunken_ruins';

export type EnemyType =
  | 'cursed_knight'
  | 'skeleton_warrior'
  | 'shadow_wolf'
  | 'giant_spider'
  | 'corrupted_soldier'
  | 'forest_monster';

export type BossId =
  | 'ashen_warden'
  | 'hollow_beast'
  | 'queen_of_shadows'
  | 'fallen_king';

export type AnimState =
  | 'idle'
  | 'walk'
  | 'run'
  | 'sprint'
  | 'jump'
  | 'dodge'
  | 'attack1'
  | 'attack2'
  | 'attack3'
  | 'heavy'
  | 'special'
  | 'block'
  | 'cast'
  | 'hit'
  | 'downed'
  | 'dead'
  | 'reviving'
  | 'emote_wave'
  | 'emote_sit'
  | 'emote_point';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface CharacterAppearance {
  gender: Gender;
  name: string;
  hairStyle: number; // 0..4
  hairColor: string;
  skinTone: string;
  facePreset: number; // 0..3
  armorPreset: ArmorId;
  classId: ClassId;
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
  stats: PlayerStats;
  equippedWeapon: WeaponId;
  equippedArmor: ArmorId;
  unlockedWeapons: WeaponId[];
  unlockedArmors: ArmorId[];
  weaponUpgrades: Record<string, number>;
  potions: number;
  maxPotions: number;
  emberShards: number;
  blocking: boolean;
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
}

export type EnemyAIState = 'patrol' | 'chase' | 'windup' | 'attack' | 'recover' | 'staggered' | 'dead';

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
  targetPlayerId: string | null;
  introShown: boolean;
  defeated: boolean;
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
  region: RegionId;
  pos: Vec3;
  yaw: number;
  opened: boolean;
  rewardType: 'weapon' | 'armor' | 'shards' | 'potion_upgrade';
  rewardId: string;
  rewardLabel: string;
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
  kind: 'astral_bolt' | 'astral_comet' | 'shadow_orb' | 'fire_wave' | 'venom_spit' | 'lunar_arc';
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
    | 'toast';
  pos?: Vec3;
  targetId?: string;
  value?: number;
  isCrit?: boolean;
  isHeal?: boolean;
  title?: string;
  message?: string;
}

export interface RoomSnapshot {
  roomCode: string;
  serverTime: number;
  players: PlayerState[];
  enemies: EnemyState[];
  bosses: BossState[];
  shrines: ShrineState[];
  chests: ChestState[];
  collectibles: CollectibleState[];
  coopDoors: CoopDoorState[];
  traps: TrapState[];
  projectiles: ProjectileState[];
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
  | 'dodge'
  | 'special_ability'
  | 'use_potion'
  | 'eternal_bond';

export type EmoteType = 'wave' | 'sit' | 'point';

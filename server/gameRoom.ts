import { Server } from 'socket.io';
import {
  AnimState,
  ArmorId,
  BodyBuild,
  BootsId,
  BossState,
  CharacterAppearance,
  ChestState,
  ClassId,
  CollectibleState,
  CombatActionType,
  CoopDoorState,
  DifficultyId,
  EmoteType,
  EnemyState,
  Gender,
  GlovesId,
  HelmetId,
  MarkerState,
  PlayerMoveInput,
  PlayerState,
  PlayerStats,
  ProjectileState,
  PuzzleState,
  RoomSnapshot,
  ShieldId,
  ShrineState,
  StatusEffectKind,
  StoryState,
  TimePhase,
  TrapState,
  Vec3,
  WeaponId,
  WeatherType,
  WorldEnvironmentState,
  WorldEventPacket
} from '../shared/types.js';
import {
  ARMORS,
  BALANCE,
  BOOTS,
  BOSS_DEFS,
  CLASSES,
  computeMaxHp,
  computeMaxMana,
  computeMaxStamina,
  defaultEmblemForClass,
  DIFFICULTIES,
  EMBLEMS,
  ENEMY_DEFS,
  GLOVES,
  HELMETS,
  QUICK_CHAT_KEYWORDS,
  SHIELDS,
  SHOP_ITEMS,
  STORY_CHAPTERS,
  WEAPONS
} from '../shared/gameData.js';
import {
  createInitialBosses,
  createInitialChests,
  createInitialCollectibles,
  createInitialCoopDoors,
  createInitialEnemies,
  createInitialPuzzles,
  createInitialShrines,
  createInitialTraps,
  getTerrainHeight,
  PUZZLE_ORDER,
  resolveWorldCollisions
} from '../shared/worldLayout.js';
import { PersistedRoomData, RoomStore } from './persistence.js';

interface SocketBinding {
  playerId: string;
  input: PlayerMoveInput;
}

function dist2D(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function dist3D(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function normalizeAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function angleDiff(a: number, b: number): number {
  return Math.abs(normalizeAngle(a - b));
}

let nextIdCounter = 1;
function uid(prefix: string): string {
  nextIdCounter += 1;
  return `${prefix}_${Date.now().toString(36)}_${nextIdCounter}`;
}

// ---------------------------------------------------------------------------
// Input sanitization. The server is authoritative: clients only ever send
// intent (move axes, action names, appearance choices). Every value that
// arrives over a socket is treated as hostile until it passes through here.
// Damage, loot, XP and positions are never accepted from the client.
// ---------------------------------------------------------------------------

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{8,128}$/;
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function clampInt(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, Math.round(v)));
}

function clampNum(v: unknown, min: number, max: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(min, Math.min(max, v));
}

function sanitizeHexColor(v: unknown, fallback: string): string {
  return typeof v === 'string' && HEX_COLOR_RE.test(v) ? v.toLowerCase() : fallback;
}

function sanitizeName(v: unknown): string {
  if (typeof v !== 'string') return 'Ashen Wanderer';
  // Letters/numbers (any script), spaces and a few name punctuation marks.
  // Strips control chars and HTML metacharacters so the name is safe to
  // render anywhere, then caps length.
  const cleaned = v
    .replace(/[^\p{L}\p{N} .'_’-]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 20)
    .trim();
  return cleaned.length >= 1 ? cleaned : 'Ashen Wanderer';
}

function enumKey<T extends string>(table: Record<string, unknown>, v: unknown, fallback: T): T {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(table, v)
    ? (v as T)
    : fallback;
}

/** Validate/normalize a client-supplied appearance; never throws. */
const EMBLEM_IDS: ReadonlySet<string> = new Set(EMBLEMS.map((e) => e.id));
// Shop/boss-reward gear must never be free starting gear (creator preview
// lists Sketchfab weapons; owning them is earned via shop_buy / boss kills).
const STARTING_WEAPONS: ReadonlySet<string> = new Set([
  'longsword', 'katana', 'greatsword', 'spear', 'twin_daggers', 'war_axe', 'magic_staff'
]);
const STARTING_SHIELDS: ReadonlySet<string> = new Set([
  'none', 'wooden_shield', 'iron_shield', 'knight_shield'
]);

export function sanitizeDifficulty(raw: unknown): DifficultyId {
  return raw === 'easy' || raw === 'hard' || raw === 'nightmare' ? raw : 'normal';
}

export function sanitizeAppearance(raw: unknown): CharacterAppearance {
  const a: Record<string, unknown> = isRecord(raw) ? raw : {};
  const classId = enumKey<ClassId>(CLASSES, a.classId, 'knight');
  const cls = CLASSES[classId];
  const startWeaponRaw = enumKey<WeaponId>(WEAPONS, a.startingWeapon, cls.startingWeapon);
  const startShieldRaw = enumKey<ShieldId>(SHIELDS, a.startingShield, cls.startingShield);
  const armorRaw = enumKey<ArmorId>(ARMORS, a.armorPreset, cls.startingArmor);
  const appearance: CharacterAppearance = {
    gender: a.gender === 'female' ? ('female' as Gender) : 'male',
    name: sanitizeName(a.name),
    hairStyle: clampInt(a.hairStyle, 0, 15, 0),
    hairColor: sanitizeHexColor(a.hairColor, '#18181f'),
    skinTone: sanitizeHexColor(a.skinTone, '#e2b698'),
    facePreset: clampInt(a.facePreset, 0, 3, 0),
    eyeShape: clampInt(a.eyeShape, 0, 2, 0),
    eyeColor: sanitizeHexColor(a.eyeColor, '#38bdf8'),
    facialHair: clampInt(a.facialHair, 0, 3, 0),
    bodyBuild: (['slender', 'balanced', 'broad'].includes(a.bodyBuild as string)
      ? a.bodyBuild
      : 'balanced') as BodyBuild,
    // Ashen plate is the Warden's reward (warriors start in it by class).
    armorPreset:
      armorRaw === 'ashen_plate' && cls.startingArmor !== 'ashen_plate'
        ? cls.startingArmor
        : armorRaw,
    classId,
    startingWeapon: STARTING_WEAPONS.has(startWeaponRaw) ? startWeaponRaw : cls.startingWeapon,
    startingShield: STARTING_SHIELDS.has(startShieldRaw) ? startShieldRaw : cls.startingShield,
    emblemId:
      typeof a.emblemId === 'string' && EMBLEM_IDS.has(a.emblemId)
        ? a.emblemId
        : defaultEmblemForClass(classId)
  };
  // Optional additive fields: only carried through when well-formed, so old
  // clients/saves without them stay byte-compatible.
  if (typeof a.cloakColor === 'string' && HEX_COLOR_RE.test(a.cloakColor)) {
    appearance.cloakColor = a.cloakColor.toLowerCase();
  }
  if (typeof a.outfitColor === 'string' && HEX_COLOR_RE.test(a.outfitColor)) {
    appearance.outfitColor = a.outfitColor.toLowerCase();
  }
  if (typeof a.accessory === 'number' && Number.isFinite(a.accessory)) {
    appearance.accessory = clampInt(a.accessory, 0, 7, 0);
  }
  return appearance;
}

/** Reconnect token: opaque client-generated id. Returns null if malformed. */
export function sanitizePlayerToken(raw: unknown): string | null {
  return typeof raw === 'string' && TOKEN_RE.test(raw) ? raw : null;
}

/**
 * Validate/normalize movement intent. Axes are clamped to unit magnitude so
 * a tampered client cannot exceed the server-side speed cap; cameraYaw is
 * wrapped to [-PI, PI]. No client position is ever read.
 */
export function sanitizeMoveInput(raw: unknown): PlayerMoveInput {
  const i: Record<string, unknown> = isRecord(raw) ? raw : {};
  let moveX = clampNum(i.moveX, -1, 1, 0);
  let moveZ = clampNum(i.moveZ, -1, 1, 0);
  const mag = Math.hypot(moveX, moveZ);
  if (mag > 1) {
    moveX /= mag;
    moveZ /= mag;
  }
  const yawRaw = typeof i.cameraYaw === 'number' && Number.isFinite(i.cameraYaw) ? i.cameraYaw : 0;
  const cameraYaw = Math.atan2(Math.sin(yawRaw), Math.cos(yawRaw));
  return {
    moveX,
    moveZ,
    cameraYaw,
    sprint: i.sprint === true,
    jump: i.jump === true,
    blocking: i.blocking === true,
    lockTargetId:
      typeof i.lockTargetId === 'string' && ID_RE.test(i.lockTargetId) ? i.lockTargetId : null
  };
}

export const COMBAT_ACTIONS: ReadonlySet<string> = new Set([
  'light_attack',
  'heavy_attack',
  'charged_attack',
  'dodge',
  'special_ability',
  'use_potion',
  'use_flask',
  'bond_heal',
  'eternal_bond',
  'cycle_weapon'
]);

export const EMOTES: ReadonlySet<string> = new Set(['wave', 'sit', 'point', 'bow', 'cheer']);
export const EQUIP_KINDS: ReadonlySet<string> = new Set([
  'weapon',
  'shield',
  'helmet',
  'armor',
  'gloves',
  'boots'
]);
export const ALLOCATABLE_STATS: ReadonlySet<string> = new Set([
  'vigor',
  'strength',
  'dexterity',
  'intelligence'
]);

/** Chat text: plain text only, length-capped, control/HTML chars stripped. */
export function sanitizeChatText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
    .trim();
  return cleaned.length >= 1 ? cleaned : null;
}

/** Server-internal AI bookkeeping (never sent in snapshots). */
interface AiMemory {
  /** Total windup duration, for telegraph progress. */
  windupTotal: number;
  /** Seconds until the next special/closing attack is allowed. */
  specialCooldown: number;
  /** Seconds of post-stagger poise (stagger builds at half rate). */
  poiseTimer: number;
  /** How long the current target has stayed at kiting range. */
  kiteTimer: number;
  /** Boss: signature attack queued by a phase transition. */
  pendingSpecial: boolean;
  /** Boss: last attack used, to avoid monotonous repeats. */
  lastAttack: string;
  repeatCount: number;
  /** Boss phase combo: a follow-up strike is queued after recovery. */
  pendingCombo: boolean;
  comboCount: number;
  /** Boss teleport (Choirmaster) cooldown. */
  teleportCooldown: number;
  /** Connected-player count the boss HP was scaled for. */
  scaledPlayers: number;
  /** Adds already summoned this fight (cap). */
  addsSummoned: number;
}

function freshAiMemory(): AiMemory {
  return {
    windupTotal: 0,
    specialCooldown: 0,
    poiseTimer: 0,
    kiteTimer: 0,
    pendingSpecial: false,
    lastAttack: '',
    repeatCount: 0,
    pendingCombo: false,
    comboCount: 0,
    teleportCooldown: 0,
    scaledPlayers: 0,
    addsSummoned: 0
  };
}

export class GameRoom {
  public readonly roomCode: string;
  public readonly createdAt: number;
  private io: Server;
  private store: RoomStore;

  public players: PlayerState[] = [];
  public enemies: EnemyState[] = [];
  public bosses: BossState[] = [];
  public shrines: ShrineState[] = [];
  public chests: ChestState[] = [];
  public collectibles: CollectibleState[] = [];
  public coopDoors: CoopDoorState[] = [];
  public traps: TrapState[] = [];
  public projectiles: ProjectileState[] = [];
  public sharedLastShrineId = 'shrine_awakening';
  // --- Gameplay v3 room state ---
  public difficulty: DifficultyId = 'normal';
  public puzzles: PuzzleState[] = [];
  public markers: MarkerState[] = [];
  public bondCharge = 0;
  public bondCooldown = 0;
  public story: StoryState = {
    chapter: 1,
    chapterTitle: STORY_CHAPTERS[0].title,
    objectiveId: STORY_CHAPTERS[0].objectiveId,
    objectiveText: STORY_CHAPTERS[0].objectiveText,
    objectiveHint: STORY_CHAPTERS[0].objectiveHint,
    completed: [],
    journal: []
  };
  private playerMeta: Map<string, { stamDelay: number; statusTick: number; restCooldown: number }> =
    new Map();
  private entityStatus: Map<
    string,
    { kind: StatusEffectKind; remaining: number; tick: number; attackerId: string }
  > = new Map();
  private rootZones: Array<{ pos: Vec3; radius: number; timer: number; damage: number }> = [];
  public environment: WorldEnvironmentState = {
    timeOfDay: 0.42, // Morning-afternoon bright start -> sunset -> starry night -> sunrise
    phase: 'morning',
    weather: 'sunny',
    weatherTimer: 65,
    lightningFlash: 0
  };

  private socketToPlayer: Map<string, SocketBinding> = new Map();
  private enemyAi: Map<string, AiMemory> = new Map();
  private bossAi: Map<string, AiMemory> = new Map();
  private tickHandle: NodeJS.Timeout | null = null;
  private lastTickTime = Date.now();
  private tickCounter = 0;

constructor(
    roomCode: string,
    io: Server,
    store: RoomStore,
    saved?: PersistedRoomData,
    difficulty?: unknown
  ) {
    this.roomCode = roomCode.toUpperCase();
    this.io = io;
    this.store = store;
    this.difficulty = saved ? sanitizeDifficulty(saved.difficulty) : sanitizeDifficulty(difficulty);

    // World content always comes from the layout (positions/names are never
    // trusted from a save); a save only overlays progress flags by id. This
    // also merges v3 content (new bosses/puzzles) into pre-v3 saves.
    this.bosses = createInitialBosses();
    this.shrines = createInitialShrines();
    this.chests = createInitialChests();
    this.collectibles = createInitialCollectibles();
    this.coopDoors = createInitialCoopDoors();
    this.puzzles = createInitialPuzzles();

    if (saved) {
      this.createdAt = saved.createdAt;
      this.players = saved.players.slice(0, 2).map((raw) => this.normalizeLoadedPlayer(raw));
      const savedBoss = new Map((saved.bosses || []).map((b) => [b.id, b]));
      for (const b of this.bosses) {
        const sb = savedBoss.get(b.id);
        if (!sb) continue; // new v3 boss in an old save: fresh dormant
        b.defeated = sb.defeated === true;
        b.firstKillDone = sb.firstKillDone === true || b.defeated;
        b.rematchLevel = clampInt(sb.rematchLevel, 0, 99, 0);
        b.introShown = sb.introShown === true;
        b.respawnTimer = b.defeated
          ? sb.respawnTimer === undefined
            ? BALANCE.bossRespawnSec // pre-v3 save: start the respawn clock now
            : clampNum(sb.respawnTimer, 0, BALANCE.bossRespawnSec, BALANCE.bossRespawnSec)
          : 0;
        b.enraged = false;
        b.state = b.defeated ? 'dead' : 'dormant';
        b.hp = b.defeated ? 0 : b.maxHp;
        b.targetPlayerId = null;
        // Respawn clock already elapsed in the save: revive on load.
        if (b.defeated && sb.respawnTimer !== undefined && b.respawnTimer <= 0) {
          this.reviveBoss(b, (b.rematchLevel || 0) + 1);
        }
      }
      const overlay = <T extends { id: string }>(list: T[], savedList: T[] | undefined, apply: (cur: T, old: T) => void) => {
        const byId = new Map((savedList || []).map((x) => [x.id, x]));
        for (const cur of list) {
          const old = byId.get(cur.id);
          if (old) apply(cur, old);
        }
      };
      overlay(this.shrines, saved.shrines, (c, o) => { c.lit = o.lit === true || c.lit; });
      overlay(this.chests, saved.chests, (c, o) => { c.opened = o.opened === true; });
      overlay(this.collectibles, saved.collectibles, (c, o) => { c.collected = o.collected === true; });
      overlay(this.coopDoors, saved.coopDoors, (c, o) => { c.open = o.open === true; });
      overlay(this.puzzles, saved.puzzles, (c, o) => {
        c.solved = o.solved === true;
        c.progress = c.solved ? c.nodes.length : clampInt(o.progress, 0, c.nodes.length, 0);
        const activeIds = new Set((o.nodes || []).filter((n) => n && n.active).map((n) => n.id));
        for (const n of c.nodes) n.active = c.solved || activeIds.has(n.id);
        // Progress must match the active prefix of the solution order.
        const order = PUZZLE_ORDER[c.id] || [];
        let prefix = 0;
        while (prefix < order.length && c.nodes.find((n) => n.id === order[prefix])?.active) prefix += 1;
        if (!c.solved && prefix !== c.progress) {
          c.progress = prefix;
          for (const n of c.nodes) n.active = order.slice(0, prefix).includes(n.id);
        }
      });
      this.sharedLastShrineId = this.shrines.some((sh) => sh.id === saved.sharedLastShrineId)
        ? saved.sharedLastShrineId
        : 'shrine_awakening';
      this.bondCharge = clampNum(saved.bondHeal?.charge, 0, 100, 0);
      this.bondCooldown = clampNum(saved.bondHeal?.cooldown, 0, BALANCE.bondHealCooldownSec, 0);
      const now = Date.now();
      this.markers = (saved.markers || [])
        .filter((m) => m && typeof m.expiresAt === 'number' && m.expiresAt > now)
        .slice(0, 8)
        .map((m) => ({
          id: typeof m.id === 'string' ? m.id.slice(0, 64) : uid('mark'),
          playerId: typeof m.playerId === 'string' ? m.playerId.slice(0, 64) : '',
          kind: (['danger', 'loot', 'here', 'boss'].includes(m.kind) ? m.kind : 'here') as MarkerState['kind'],
          pos: {
            x: clampNum(m.pos?.x, -178, 176, 0),
            y: clampNum(m.pos?.y, -20, 40, 0),
            z: clampNum(m.pos?.z, -172, 82, 0)
          },
          expiresAt: Math.min(m.expiresAt, now + 8000)
        }));
      // Story: restore completed set (no re-reward), or derive silently for
      // pre-v3 saves so finished chapters are not rewarded twice.
      const known = new Set(STORY_CHAPTERS.map((c) => c.objectiveId));
      const savedCompleted = Array.isArray(saved.story?.completed)
        ? saved.story.completed.filter((id) => known.has(id))
        : null;
      if (savedCompleted) {
        this.story.completed = [...new Set(savedCompleted)];
      } else {
        for (const ch of STORY_CHAPTERS) {
          if (this.objectiveSatisfied(ch.objectiveId)) this.story.completed.push(ch.objectiveId);
          else break;
        }
      }
      this.refreshStory(false);
    } else {
      this.createdAt = Date.now();
      this.refreshStory(false);
    }

    this.enemies = createInitialEnemies();
    this.traps = createInitialTraps();
    this.rescaleEnemies(false);
    for (const b of this.bosses) {
      b.maxHp = this.scaledBossMaxHp(b, 1);
      if (!b.defeated) b.hp = b.maxHp;
    }
  }

  /** Sanitize a persisted player; every numeric/array field is clamped and
   *  derived maxima recomputed, so corrupt saves cannot poison the room. */
  private normalizeLoadedPlayer(raw: PlayerState): PlayerState {
    const p: PlayerState = { ...raw };
    p.appearance = sanitizeAppearance(raw.appearance);
    const cls = CLASSES[p.appearance.classId];
    const stat = (v: unknown, fb: number) => clampInt(v, 1, 99, fb);
    p.stats = {
      vigor: stat(raw.stats?.vigor, cls.baseStats.vigor),
      strength: stat(raw.stats?.strength, cls.baseStats.strength),
      dexterity: stat(raw.stats?.dexterity, cls.baseStats.dexterity),
      intelligence: stat(raw.stats?.intelligence, cls.baseStats.intelligence)
    };
    p.level = clampInt(raw.level, 1, 99, 1);
    p.xp = clampNum(raw.xp, 0, 1_000_000, 0);
    p.xpToNext = clampNum(raw.xpToNext, 40, 1_000_000, 120);
    p.skillPoints = clampInt(raw.skillPoints, 0, 200, 0);
    p.gold = clampInt(raw.gold, 0, 999_999, 0);
    p.emberShards = clampInt(raw.emberShards, 0, 9999, 0);
    p.maxHp = computeMaxHp(p.stats, p.level);
    p.hp = clampNum(raw.hp, 1, p.maxHp, p.maxHp);
    p.maxStamina = computeMaxStamina(p.stats);
    p.stamina = clampNum(raw.stamina, 0, p.maxStamina, p.maxStamina);
    p.maxMana = computeMaxMana(p.stats);
    p.mana = clampNum(raw.mana, 0, p.maxMana, p.maxMana);
    p.shieldHp = clampNum(raw.shieldHp, 0, 500, 0);
    p.pos =
      raw.pos && Number.isFinite(raw.pos.x) && Number.isFinite(raw.pos.y) && Number.isFinite(raw.pos.z)
        ? { x: clampNum(raw.pos.x, -178, 176, 0), y: clampNum(raw.pos.y, -20, 40, 0), z: clampNum(raw.pos.z, -172, 82, 16) }
        : { x: 0, y: 0, z: 16 };
    const validList = <T extends string>(list: unknown, table: Record<string, unknown>, fb: T[]): T[] => {
      const out = Array.isArray(list)
        ? (list.filter((x) => typeof x === 'string' && Object.prototype.hasOwnProperty.call(table, x)) as T[])
        : [];
      return [...new Set([...fb, ...out])];
    };
    p.unlockedWeapons = validList(raw.unlockedWeapons, WEAPONS, [cls.startingWeapon]);
    p.unlockedShields = validList(raw.unlockedShields, SHIELDS, ['none', 'wooden_shield']);
    p.unlockedHelmets = validList(raw.unlockedHelmets, HELMETS, ['none']);
    p.unlockedArmors = validList(raw.unlockedArmors, ARMORS, [cls.startingArmor]);
    p.unlockedGloves = validList(raw.unlockedGloves, GLOVES, ['leather_gloves']);
    p.unlockedBoots = validList(raw.unlockedBoots, BOOTS, ['traveler_boots']);
    if (!p.unlockedWeapons.includes(p.equippedWeapon)) p.equippedWeapon = p.unlockedWeapons[0];
    if (!p.unlockedShields.includes(p.equippedShield)) p.equippedShield = 'none';
    if (!p.unlockedHelmets.includes(p.equippedHelmet)) p.equippedHelmet = 'none';
    if (!p.unlockedArmors.includes(p.equippedArmor)) p.equippedArmor = cls.startingArmor;
    if (!p.unlockedGloves.includes(p.equippedGloves)) p.equippedGloves = 'leather_gloves';
    if (!p.unlockedBoots.includes(p.equippedBoots)) p.equippedBoots = 'traveler_boots';
    p.weaponUpgrades = {};
    if (isRecord(raw.weaponUpgrades)) {
      for (const [k, v] of Object.entries(raw.weaponUpgrades)) {
        if (Object.prototype.hasOwnProperty.call(WEAPONS, k)) {
          p.weaponUpgrades[k] = clampInt(v, 0, 5, 0);
        }
      }
    }
    // Flasks: pre-v3 saves carry potions/maxPotions (base 4 + upgrades).
    p.flaskUpgrades = clampInt(
      raw.flaskUpgrades ?? Math.max(0, (raw.maxPotions || 4) - 4),
      0,
      BALANCE.maxFlaskCap,
      0
    );
    p.maxFlasks = this.maxFlasksFor(p);
    p.flasks = clampInt(raw.flasks ?? raw.potions, 0, p.maxFlasks, p.maxFlasks);
    p.emblemId =
      typeof raw.emblemId === 'string' && EMBLEM_IDS.has(raw.emblemId)
        ? raw.emblemId
        : p.appearance.emblemId || defaultEmblemForClass(p.appearance.classId);
    p.ownedEmblems = [
      ...new Set([
        'oath',
        defaultEmblemForClass(p.appearance.classId),
        p.emblemId,
        ...(Array.isArray(raw.ownedEmblems)
          ? raw.ownedEmblems.filter((x) => typeof x === 'string' && EMBLEM_IDS.has(x))
          : [])
      ])
    ];
    p.appearance.emblemId = p.emblemId;
    p.exhausted = false;
    p.statusEffects = [];
    p.drinkTimer = 0;
    p.characterChangeCooldown = clampNum(raw.characterChangeCooldown, 0, BALANCE.classChangeCooldownSec, 0);
    p.characterChangeCredit = raw.characterChangeCredit === true;
    p.blocking = false;
    p.blockStartedAt = 0;
    p.iFrames = 0;
    p.specialCooldown = clampNum(raw.specialCooldown, 0, 60, 0);
    p.eternalBondTimer = 0;
    p.eternalBondCooldown = clampNum(raw.eternalBondCooldown, 0, 120, 0);
    p.downed = false;
    p.dead = false;
    p.bleedoutTimer = 0;
    p.reviveProgress = 0;
    p.animState = 'idle';
    p.animTimer = 0;
    p.comboStep = 0;
    p.velY = 0;
    p.connected = false;
    p.slot = raw.slot === 1 ? 1 : 0;
    p.pingMs = 0;
    if (!this.shrines.some((sh) => sh.id === p.lastShrineId)) p.lastShrineId = 'shrine_awakening';
    this.syncFlasks(p);
    return p;
  }

  public start() {
    if (this.tickHandle) return;
    this.lastTickTime = Date.now();
    this.tickHandle = setInterval(() => this.tick(), 50); // 20 Hz authoritative tick
  }

  public stop() {
    if (this.tickHandle) {
      clearInterval(this.tickHandle);
      this.tickHandle = null;
    }
    this.saveState();
  }

  public hasConnectedPlayers(): boolean {
    return this.socketToPlayer.size > 0;
  }

  public getConnectedCount(): number {
    return this.socketToPlayer.size;
  }

  public saveState() {
    this.store.set({
      roomCode: this.roomCode,
      createdAt: this.createdAt,
      updatedAt: Date.now(),
      players: this.players,
      bosses: this.bosses,
      shrines: this.shrines,
      chests: this.chests,
      collectibles: this.collectibles,
      coopDoors: this.coopDoors,
      sharedLastShrineId: this.sharedLastShrineId,
      difficulty: this.difficulty,
      puzzles: this.puzzles,
      bondHeal: {
        charge: this.bondCharge,
        maxCharge: 100,
        cooldown: this.bondCooldown,
        ready: this.bondCharge >= 100 && this.bondCooldown <= 0
      },
      story: this.story,
      markers: this.markers.filter((m) => m.expiresAt > Date.now())
    });
  }

  public joinPlayer(
    socketId: string,
    rawPlayerToken: string,
    rawAppearance: CharacterAppearance
  ): { ok: true; player: PlayerState } | { ok: false; error: string } {
    const playerToken = sanitizePlayerToken(rawPlayerToken);
    if (!playerToken) {
      return { ok: false, error: 'Invalid soul token. Refresh the page and try again.' };
    }
    const appearance = sanitizeAppearance(rawAppearance);
    // Reconnecting an existing disconnected player by token (or updating same-socket)
    const existing = this.players.find((p) => p.playerToken === playerToken);
    if (existing && (!existing.connected || this.players.length >= 2)) {
      // Disconnect any stale socket bound to same player
      for (const [sid, b] of this.socketToPlayer.entries()) {
        if (b.playerId === existing.id) {
          this.socketToPlayer.delete(sid);
        }
      }
      existing.connected = true;
      // Cosmetic refresh only: reconnecting must not change class or grant
      // starting gear (that path is change_character at a shrine / shop).
      appearance.classId = existing.appearance.classId;
      appearance.startingWeapon = existing.equippedWeapon;
      appearance.startingShield = existing.equippedShield;
      appearance.armorPreset = existing.equippedArmor;
      appearance.emblemId = existing.emblemId || appearance.emblemId;
      existing.appearance = appearance;
      if (existing.downed || existing.dead) this.respawnPlayerAtShrine(existing);
      this.bindSocket(socketId, existing.id);
      this.saveState();
      return { ok: true, player: existing };
    }

    // If token matched an already-connected player while room has a free slot, spawn a second soul
    const effectiveToken =
      existing && existing.connected ? `${playerToken}_${Date.now().toString(36)}` : playerToken;

    if (this.players.length >= 2) {
      // Check if one of the two slots is disconnected and caller wants to take over?
      // To protect exact 2-player co-op & avoid kicking partner, only allow if <2 players total OR replace disconnected slot if explicitly full
      const disconnectedSlot = this.players.find((p) => !p.connected);
      if (!disconnectedSlot) {
        return { ok: false, error: 'This Eternal Oath room already has 2/2 bound souls.' };
      }
      // Replace disconnected guest slot if a new partner joins with fresh browser
      const idx = this.players.indexOf(disconnectedSlot);
      this.markers = this.markers.filter((m) => m.playerId !== disconnectedSlot.id);
      this.playerMeta.delete(disconnectedSlot.id);
      const newPlayer = this.createNewPlayer(disconnectedSlot.slot, playerToken, appearance);
      this.players[idx] = newPlayer;
      this.bindSocket(socketId, newPlayer.id);
      this.saveState();
      return { ok: true, player: newPlayer };
    }

    const slot: 0 | 1 = this.players.length === 0 ? 0 : this.players[0].slot === 0 ? 1 : 0;
    const player = this.createNewPlayer(slot, effectiveToken, appearance);
    this.players.push(player);
    this.bindSocket(socketId, player.id);
    this.saveState();
    return { ok: true, player };
  }

  private bindSocket(socketId: string, playerId: string) {
    this.socketToPlayer.set(socketId, {
      playerId,
      input: {
        moveX: 0,
        moveZ: 0,
        cameraYaw: 0,
        sprint: false,
        jump: false,
        blocking: false,
        lockTargetId: null
      }
    });
  }

  private createNewPlayer(
    slot: 0 | 1,
    playerToken: string,
    appearance: CharacterAppearance
  ): PlayerState {
    const cls = CLASSES[appearance.classId];
    const stats: PlayerStats = { ...cls.baseStats };
    const maxHp = computeMaxHp(stats, 1);
    const maxStamina = computeMaxStamina(stats);
    const maxMana = computeMaxMana(stats);

    const shrine =
      this.shrines.find((s) => s.id === this.sharedLastShrineId) || this.shrines[0];
    const offsetX = slot === 0 ? -1.8 : 1.8;
    const spawnX = shrine.pos.x + offsetX;
    const spawnZ = shrine.pos.z + 2.5;
    const spawnY = getTerrainHeight(spawnX, spawnZ);

    const unlockedArmors: ArmorId[] = [cls.startingArmor];
    if (!unlockedArmors.includes(appearance.armorPreset)) {
      unlockedArmors.push(appearance.armorPreset);
    }

    const startWeapon: WeaponId =
      appearance.startingWeapon && WEAPONS[appearance.startingWeapon]
        ? appearance.startingWeapon
        : cls.startingWeapon;
    const startShield: ShieldId =
      appearance.startingShield && SHIELDS[appearance.startingShield]
        ? appearance.startingShield
        : cls.startingShield;
    const unlockedWeapons: WeaponId[] = [cls.startingWeapon];
    if (!unlockedWeapons.includes(startWeapon)) unlockedWeapons.push(startWeapon);
    const unlockedShields: ShieldId[] = ['none', 'wooden_shield'];
    if (!unlockedShields.includes(startShield)) unlockedShields.push(startShield);

    return {
      id: uid('p'),
      playerToken,
      slot,
      connected: true,
      appearance,
      pos: { x: spawnX, y: spawnY, z: spawnZ },
      velY: 0,
      yaw: Math.PI, // Facing north toward bridge & castle
      animState: 'idle',
      animTimer: 0,
      comboStep: 0,
      hp: maxHp,
      maxHp,
      stamina: maxStamina,
      maxStamina,
      mana: maxMana,
      maxMana,
      shieldHp: 0,
      level: 1,
      xp: 0,
      xpToNext: 120,
      skillPoints: 0,
      gold: 25,
      stats,
      equippedWeapon: startWeapon,
      equippedShield: startShield,
      equippedHelmet: 'none',
      equippedArmor: appearance.armorPreset,
      equippedGloves: 'leather_gloves',
      equippedBoots: 'traveler_boots',
      unlockedWeapons,
      unlockedShields,
      unlockedHelmets: ['none', 'iron_helm'], // crusader_helm is a shop unlock in v3
      unlockedArmors,
      unlockedGloves: ['leather_gloves'],
      unlockedBoots: ['traveler_boots'],
      weaponUpgrades: { [startWeapon]: 0 },
      potions: DIFFICULTIES[this.difficulty].flasks,
      maxPotions: DIFFICULTIES[this.difficulty].flasks,
      flasks: DIFFICULTIES[this.difficulty].flasks,
      maxFlasks: DIFFICULTIES[this.difficulty].flasks,
      flaskUpgrades: 0,
      exhausted: false,
      emblemId: appearance.emblemId || defaultEmblemForClass(appearance.classId),
      ownedEmblems: [
        ...new Set([
          'oath',
          defaultEmblemForClass(appearance.classId),
          appearance.emblemId || defaultEmblemForClass(appearance.classId)
        ])
      ],
      statusEffects: [],
      drinkTimer: 0,
      characterChangeCooldown: 0,
      characterChangeCredit: false,
      emberShards: 1,
      blocking: false,
      blockStartedAt: 0,
      iFrames: 0,
      specialCooldown: 0,
      eternalBondTimer: 0,
      eternalBondCooldown: 0,
      downed: false,
      bleedoutTimer: 0,
      reviveProgress: 0,
      dead: false,
      lastShrineId: shrine.id,
      pingMs: 0
    };
  }

  public disconnectSocket(socketId: string) {
    const binding = this.socketToPlayer.get(socketId);
    if (!binding) return;
    const p = this.players.find((pl) => pl.id === binding.playerId);
    if (p) {
      p.connected = false;
      p.blocking = false;
      // Neutralize held-input state so a reconnect never inherits a stuck
      // block/sprint from the dropped socket.
      binding.input = sanitizeMoveInput(null);
    }
    this.socketToPlayer.delete(socketId);
    this.saveState();
  }

  public handleMoveInput(socketId: string, input: PlayerMoveInput) {
    const binding = this.socketToPlayer.get(socketId);
    if (!binding) return;
    binding.input = sanitizeMoveInput(input);
  }

  public handlePing(socketId: string, pingMs: number) {
    const p = this.getPlayerBySocket(socketId);
    if (p && typeof pingMs === 'number' && Number.isFinite(pingMs)) {
      p.pingMs = Math.max(0, Math.min(999, Math.round(pingMs)));
    }
  }

  /** Minimal identity for server-originated messages (e.g. chat relay). */
  public getBoundPlayer(socketId: string): { id: string; name: string } | null {
    const p = this.getPlayerBySocket(socketId);
    return p ? { id: p.id, name: p.appearance.name } : null;
  }

  private getPlayerBySocket(socketId: string): PlayerState | undefined {
    const b = this.socketToPlayer.get(socketId);
    if (!b) return undefined;
    return this.players.find((p) => p.id === b.playerId);
  }

  private aiFor(map: Map<string, AiMemory>, id: string): AiMemory {
    let mem = map.get(id);
    if (!mem) {
      mem = freshAiMemory();
      map.set(id, mem);
    }
    return mem;
  }

  private emitEvent(ev: Omit<WorldEventPacket, 'id'>) {
    this.io.to(this.roomCode).emit('world_event', {
      id: uid('ev'),
      ...ev
    });
  }


  // ---------------------------------------------------------------------
  // Gameplay v3 helpers + socket handlers (server-authoritative)
  // ---------------------------------------------------------------------

  private diff() {
    return DIFFICULTIES[this.difficulty];
  }

  private maxFlasksFor(p: PlayerState): number {
    return Math.min(
      BALANCE.maxFlaskCap,
      this.diff().flasks + clampInt(p.flaskUpgrades, 0, BALANCE.maxFlaskCap, 0)
    );
  }

  /** potions/maxPotions mirror flasks/maxFlasks for back-compat clients. */
  private syncFlasks(p: PlayerState) {
    p.maxFlasks = this.maxFlasksFor(p);
    p.flasks = clampInt(p.flasks, 0, p.maxFlasks, p.maxFlasks);
    p.potions = p.flasks ?? 0;
    p.maxPotions = p.maxFlasks ?? 0;
  }

  private refillFlasks(p: PlayerState) {
    this.syncFlasks(p);
    p.flasks = p.maxFlasks;
    p.potions = p.flasks ?? 0;
  }

  private meta(p: PlayerState) {
    let m = this.playerMeta.get(p.id);
    if (!m) {
      m = { stamDelay: 0, statusTick: 0, restCooldown: 0 };
      this.playerMeta.set(p.id, m);
    }
    return m;
  }

  /** Spend stamina; returns false if unaffordable or exhausted (heavy/dodge). */
  private spendStamina(p: PlayerState, cost: number, allowExhausted = false): boolean {
    if (p.exhausted && !allowExhausted) return false;
    if (p.stamina < cost) return false;
    p.stamina = Math.max(0, p.stamina - cost);
    this.meta(p).stamDelay = BALANCE.staminaRegenDelaySec;
    if (p.stamina <= 0) p.exhausted = true;
    return true;
  }

  private gainBond(amount: number) {
    this.bondCharge = Math.max(0, Math.min(100, this.bondCharge + amount));
  }

  private errorTo(socketId: string, code: string, message: string) {
    this.io.to(socketId).emit('server_error', { code, message });
  }

  private rescaleEnemies(preserveRatio: boolean) {
    const d = this.diff();
    for (const e of this.enemies) {
      const def = ENEMY_DEFS[e.type];
      const ratio = preserveRatio && e.maxHp > 0 ? e.hp / e.maxHp : 1;
      e.maxHp = Math.round(def.maxHp * d.enemyHp);
      e.hp = e.state === 'dead' ? 0 : Math.max(1, Math.round(e.maxHp * ratio));
    }
  }

  private scaledBossMaxHp(b: BossState, playerCount: number): number {
    const def = BOSS_DEFS[b.id];
    const coopMult = playerCount >= 2 ? 1.45 : 1;
    const rematchMult = 1 + (b.rematchLevel || 0) * 0.25;
    return Math.round(def.maxHp * this.diff().bossHp * coopMult * rematchMult);
  }

  private connectedAlive(): PlayerState[] {
    return this.players.filter((p) => p.connected && !p.dead && !p.downed);
  }

  private activeBossFor(p: PlayerState) {
    return this.bosses.find(
      (b) =>
        !b.defeated &&
        b.state !== 'dormant' &&
        b.state !== 'dead' &&
        dist2D(p.pos, b.arenaCenter) <= b.arenaRadius + 10
    );
  }

  private anyBossActive(): boolean {
    return this.bosses.some((b) => !b.defeated && b.state !== 'dormant' && b.state !== 'dead');
  }

  private nearLitShrine(p: PlayerState, maxDist: number) {
    return this.shrines.find((s) => s.lit && dist2D(p.pos, s.pos) <= maxDist);
  }

  private objectiveSatisfied(objectiveId: string): boolean {
    const bossDone = (id: string) => {
      const b = this.bosses.find((x) => x.id === id);
      return !!b && (b.firstKillDone === true || b.defeated);
    };
    switch (objectiveId) {
      case 'light_shrine':
        return this.shrines.filter((s) => s.lit).length >= 2;
      case 'defeat_ashen_warden':
        return bossDone('ashen_warden');
      case 'solve_puzzle':
        return this.puzzles.some((pz) => pz.solved);
      case 'defeat_hollow_beast':
        return bossDone('hollow_beast');
      case 'defeat_thornmother':
        return bossDone('thornmother');
      case 'defeat_queen_of_shadows':
        return bossDone('queen_of_shadows');
      case 'defeat_drowned_choirmaster':
        return bossDone('drowned_choirmaster');
      case 'defeat_fallen_king':
        return bossDone('fallen_king');
      case 'rematch_mastery':
        return this.bosses.some(
          (b) => b.firstKillDone && (b.rematchLevel || 0) >= 1 && b.defeated
        );
      default:
        return false;
    }
  }

  /** Advance the story chain over satisfied objectives; optionally reward. */
  private refreshStory(reward: boolean) {
    for (const ch of STORY_CHAPTERS) {
      if (this.story.completed.includes(ch.objectiveId)) continue;
      if (!this.objectiveSatisfied(ch.objectiveId)) break;
      this.story.completed.push(ch.objectiveId);
      if (reward) {
        const gold = Math.round(ch.rewardGold * this.diff().goldMult);
        for (const pl of this.connectedAlive()) pl.gold += gold;
        this.grantTeamXp(ch.rewardXp);
        this.emitEvent({
          kind: 'story_beat',
          title: `Chapter ${ch.chapter}: ${ch.title}`,
          message: `Objective complete — +${gold} Gold. Journal updated: ${ch.journalTitle}`
        });
      }
    }
    const next = STORY_CHAPTERS.find((c) => !this.story.completed.includes(c.objectiveId));
    if (next) {
      this.story.chapter = next.chapter;
      this.story.chapterTitle = next.title;
      this.story.objectiveId = next.objectiveId;
      this.story.objectiveText = next.objectiveText;
      this.story.objectiveHint = next.objectiveHint;
    } else {
      const last = STORY_CHAPTERS[STORY_CHAPTERS.length - 1];
      this.story.chapter = last.chapter;
      this.story.chapterTitle = last.title;
      this.story.objectiveId = 'oath_endures';
      this.story.objectiveText = 'The oath endures — rematch bosses and master the realm';
      this.story.objectiveHint = 'Bosses respawn after 300s or via shrine rematch, stronger each time.';
    }
    this.story.journal = [
      {
        id: 'journal_intro',
        title: 'Two Souls, One Destiny',
        text: 'Bound by an oath older than the curse, two souls wake beneath a broken crown.'
      },
      ...STORY_CHAPTERS.filter((c) => this.story.completed.includes(c.objectiveId)).map((c) => ({
        id: `journal_${c.objectiveId}`,
        title: c.journalTitle,
        text: c.journalText
      }))
    ];
  }

  public handleSetDifficulty(socketId: string, raw: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p) return;
    if (raw !== 'easy' && raw !== 'normal' && raw !== 'hard' && raw !== 'nightmare') {
      this.errorTo(socketId, 'bad_difficulty', 'Unknown difficulty.');
      return;
    }
    if (p.slot !== 0) {
      this.errorTo(socketId, 'not_host', 'Only the host (first soul) can change difficulty.');
      return;
    }
    if (this.anyBossActive()) {
      this.errorTo(socketId, 'boss_active', 'Difficulty cannot change during a boss fight.');
      return;
    }
    if (raw === this.difficulty) return;
    this.difficulty = raw;
    this.rescaleEnemies(true);
    for (const b of this.bosses) {
      const ratio = b.maxHp > 0 ? b.hp / b.maxHp : 1;
      b.maxHp = this.scaledBossMaxHp(b, Math.max(1, this.connectedAlive().length));
      b.hp = b.defeated ? 0 : Math.max(1, Math.round(b.maxHp * ratio));
      const mem = this.bossAi.get(b.id);
      if (mem) mem.scaledPlayers = Math.max(1, this.connectedAlive().length);
    }
    for (const pl of this.players) this.syncFlasks(pl);
    this.emitEvent({
      kind: 'difficulty_changed',
      title: 'DIFFICULTY CHANGED',
      message: `${p.appearance.name} set the realm to ${DIFFICULTIES[raw].name}.`
    });
    this.saveState();
  }

  private tryBondHeal(p: PlayerState) {
    if (p.dead || p.downed) return;
    if (this.bondCooldown > 0) {
      this.emitEvent({ kind: 'toast', targetId: p.id, message: `Bond Heal recharging (${Math.ceil(this.bondCooldown)}s)` });
      return;
    }
    if (this.bondCharge < 100) {
      this.emitEvent({ kind: 'toast', targetId: p.id, message: `Bond Heal needs full charge (${Math.floor(this.bondCharge)}/100)` });
      return;
    }
    const alive = this.connectedAlive();
    const solo = alive.length <= 1;
    if (!solo && !this.activeBossFor(p)) {
      this.emitEvent({ kind: 'toast', targetId: p.id, message: 'Bond Heal can only be unleashed during a boss fight!' });
      return;
    }
    const ratio = solo ? BALANCE.bondHealSoloRatio : BALANCE.bondHealRatio;
    for (const pl of alive) {
      const heal = Math.round(pl.maxHp * ratio);
      pl.hp = Math.min(pl.maxHp, pl.hp + heal);
      pl.statusEffects = [];
      this.emitEvent({ kind: 'damage_number', pos: pl.pos, value: heal, isHeal: true });
    }
    this.bondCharge = 0;
    this.bondCooldown = BALANCE.bondHealCooldownSec;
    this.emitEvent({
      kind: 'bond_heal',
      pos: p.pos,
      title: 'BOND HEAL',
      message: solo ? 'The oath mends your wounds.' : 'The bond mends both souls!'
    });
    this.saveState();
  }

  public handleBondHeal(socketId: string) {
    const p = this.getPlayerBySocket(socketId);
    if (p) this.tryBondHeal(p);
  }

  public handlePingMarker(socketId: string, rawKind: unknown, rawPos: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead) return;
    const kind = (['danger', 'loot', 'here', 'boss'].includes(rawKind as string)
      ? rawKind
      : 'here') as MarkerState['kind'];
    const posRaw = isRecord(rawPos) ? rawPos : {};
    const x = clampNum(posRaw.x, -178, 176, p.pos.x);
    const z = clampNum(posRaw.z, -172, 82, p.pos.z);
    const mine = this.markers.filter((m) => m.playerId === p.id);
    if (mine.length >= 4) {
      const oldest = mine.sort((a, b) => a.expiresAt - b.expiresAt)[0];
      this.markers = this.markers.filter((m) => m.id !== oldest.id);
    }
    const marker: MarkerState = {
      id: uid('mark'),
      playerId: p.id,
      kind,
      pos: { x, y: getTerrainHeight(x, z), z },
      expiresAt: Date.now() + 8000
    };
    this.markers.push(marker);
    this.emitEvent({ kind: 'marker', pos: marker.pos, targetId: p.id, title: kind, message: `${p.appearance.name} marked ${kind}` });
  }

  public handleQuickChat(socketId: string, raw: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p) return;
    if (typeof raw !== 'string' || !(QUICK_CHAT_KEYWORDS as readonly string[]).includes(raw)) {
      this.errorTo(socketId, 'bad_quick_chat', 'Unknown quick-chat keyword.');
      return;
    }
    this.io.to(this.roomCode).emit('chat_message', {
      id: uid('chat'),
      playerId: p.id,
      name: p.appearance.name,
      message: raw,
      at: Date.now()
    });
    this.emitEvent({ kind: 'quick_chat', pos: p.pos, targetId: p.id, message: raw });
  }

  public handlePuzzleInteract(socketId: string, rawPuzzleId: unknown, rawNodeId: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    const puzzle = this.puzzles.find((pz) => pz.id === rawPuzzleId);
    const node = puzzle?.nodes.find((n) => n.id === rawNodeId);
    if (!puzzle || !node) {
      this.errorTo(socketId, 'bad_puzzle', 'Unknown puzzle or node.');
      return;
    }
    if (puzzle.solved) {
      this.emitEvent({ kind: 'toast', targetId: p.id, message: `${puzzle.name} is already solved.` });
      return;
    }
    if (dist2D(p.pos, node.pos) > 6) {
      this.errorTo(socketId, 'too_far', `Move closer to the ${node.label}.`);
      return;
    }
    const order = PUZZLE_ORDER[puzzle.id] || puzzle.nodes.map((n) => n.id);
    if (node.active) return; // already lit in this attempt: no reset
    if (order[puzzle.progress] === node.id) {
      node.active = true;
      puzzle.progress += 1;
      if (puzzle.progress >= order.length) {
        puzzle.solved = true;
        const baseGold = puzzle.id === 'puzzle_braziers' ? 350 : 300;
        const gold = Math.round(baseGold * this.diff().goldMult);
        for (const pl of this.connectedAlive()) {
          pl.gold += gold;
          pl.emberShards += 2;
        }
        this.emitEvent({
          kind: 'puzzle_solved',
          pos: node.pos,
          title: puzzle.name.toUpperCase(),
          message: `Solved by ${p.appearance.name}! +${gold} Gold, +2 Ember Shards (shared).`
        });
        this.refreshStory(true);
      } else {
        this.emitEvent({
          kind: 'puzzle_progress',
          pos: node.pos,
          title: puzzle.name,
          message: `${node.label} wakes (${puzzle.progress}/${order.length}).`
        });
      }
    } else {
      puzzle.progress = 0;
      for (const n of puzzle.nodes) n.active = false;
      this.emitEvent({
        kind: 'puzzle_progress',
        pos: node.pos,
        title: puzzle.name,
        message: `Wrong order — the ${node.label} forgets. ${puzzle.hint}`
      });
    }
    this.saveState();
  }

  private doRespec(p: PlayerState): boolean {
    const base = CLASSES[p.appearance.classId].baseStats;
    const refund =
      Math.max(0, p.stats.vigor - base.vigor) +
      Math.max(0, p.stats.strength - base.strength) +
      Math.max(0, p.stats.dexterity - base.dexterity) +
      Math.max(0, p.stats.intelligence - base.intelligence);
    if (refund <= 0) return false;
    p.stats = { ...base };
    p.skillPoints += refund;
    p.maxHp = computeMaxHp(p.stats, p.level);
    p.hp = Math.min(p.hp, p.maxHp);
    p.maxStamina = computeMaxStamina(p.stats);
    p.stamina = Math.min(p.stamina, p.maxStamina);
    p.maxMana = computeMaxMana(p.stats);
    p.mana = Math.min(p.mana, p.maxMana);
    return true;
  }

  public handleShopBuy(socketId: string, rawItemId: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    const item = SHOP_ITEMS.find((i) => i.id === rawItemId);
    if (!item) {
      this.errorTo(socketId, 'bad_item', 'Unknown shop item.');
      return;
    }
    if (!this.nearLitShrine(p, 8)) {
      this.errorTo(socketId, 'no_shrine', 'The shrine shop requires a lit shrine nearby.');
      return;
    }
    const owned =
      (item.kind === 'weapon' && p.unlockedWeapons.includes(item.refId as WeaponId)) ||
      (item.kind === 'helmet' && p.unlockedHelmets.includes(item.refId as HelmetId)) ||
      (item.kind === 'emblem' && (p.ownedEmblems || []).includes(item.refId));
    if (owned) {
      this.errorTo(socketId, 'already_owned', `You already own ${item.name}.`);
      return;
    }
    if (item.kind === 'flask_upgrade' && this.maxFlasksFor(p) >= BALANCE.maxFlaskCap) {
      this.errorTo(socketId, 'flask_cap', 'Your flask is already at maximum capacity.');
      return;
    }
    if (item.kind === 'consumable' && (p.flasks || 0) >= this.maxFlasksFor(p)) {
      this.errorTo(socketId, 'flask_full', 'Your flasks are already full.');
      return;
    }
    if (item.kind === 'character_change' && p.characterChangeCredit) {
      this.errorTo(socketId, 'already_owned', 'You already hold a Rite of New Form.');
      return;
    }
    if (item.kind === 'respec') {
      const base = CLASSES[p.appearance.classId].baseStats;
      const allocated =
        Math.max(0, p.stats.vigor - base.vigor) + Math.max(0, p.stats.strength - base.strength) +
        Math.max(0, p.stats.dexterity - base.dexterity) + Math.max(0, p.stats.intelligence - base.intelligence);
      if (allocated <= 0) {
        this.errorTo(socketId, 'nothing_to_respec', 'No allocated stat points to refund.');
        return;
      }
    }
    if (p.gold < item.price) {
      this.errorTo(socketId, 'not_enough_gold', `${item.name} costs ${item.price} gold; you have ${p.gold}.`);
      return;
    }
    p.gold -= item.price;
    if (item.kind === 'weapon') {
      p.unlockedWeapons.push(item.refId as WeaponId);
      p.equippedWeapon = item.refId as WeaponId;
      if (p.weaponUpgrades[item.refId] === undefined) p.weaponUpgrades[item.refId] = 0;
    } else if (item.kind === 'helmet') {
      p.unlockedHelmets.push(item.refId as HelmetId);
      p.equippedHelmet = item.refId as HelmetId;
    } else if (item.kind === 'flask_upgrade') {
      p.flaskUpgrades = (p.flaskUpgrades || 0) + 1;
      this.refillFlasks(p);
    } else if (item.kind === 'consumable') {
      this.syncFlasks(p);
      p.flasks = Math.min(p.maxFlasks || 0, (p.flasks || 0) + 1);
      p.potions = p.flasks;
    } else if (item.kind === 'emblem') {
      p.ownedEmblems = [...new Set([...(p.ownedEmblems || []), item.refId])];
      p.emblemId = item.refId;
      p.appearance.emblemId = item.refId;
    } else if (item.kind === 'respec') {
      this.doRespec(p);
    } else if (item.kind === 'character_change') {
      p.characterChangeCredit = true;
    }
    this.emitEvent({
      kind: 'shop_purchase',
      pos: p.pos,
      targetId: p.id,
      title: 'SHRINE SHOP',
      message: `${p.appearance.name} bought ${item.name} for ${item.price} gold.`
    });
    this.saveState();
  }

  private respawnNormalEnemies() {
    this.enemies = this.enemies.filter((e) => !e.id.startsWith('add_'));
    for (const e of this.enemies) {
      const def = ENEMY_DEFS[e.type];
      e.maxHp = Math.round(def.maxHp * this.diff().enemyHp);
      e.hp = e.maxHp;
      e.stagger = 0;
      e.state = 'patrol';
      e.telegraph = 0;
      e.targetPlayerId = null;
      e.blocking = false;
      e.invisibleTimer = 0;
      e.respawnTimer = 0;
      this.enemyAi.delete(e.id);
      this.entityStatus.delete(e.id);
      e.pos = { ...e.spawnPos };
    }
  }

  public handleShrineRest(socketId: string) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    const shrine = this.shrines.find((s) => dist2D(p.pos, s.pos) <= 6);
    if (!shrine) {
      this.errorTo(socketId, 'no_shrine', 'Rest requires an Eternal Shrine nearby.');
      return;
    }
    const m = this.meta(p);
    if (m.restCooldown > 0) return;
    m.restCooldown = 3;
    const firstLit = !shrine.lit;
    shrine.lit = true;
    this.sharedLastShrineId = shrine.id;
    for (const pl of this.players) {
      pl.lastShrineId = shrine.id;
      if (pl.connected && !pl.dead && !pl.downed) {
        pl.hp = pl.maxHp;
        pl.mana = pl.maxMana;
        pl.stamina = pl.maxStamina;
        pl.exhausted = false;
        pl.statusEffects = [];
        this.refillFlasks(pl);
      }
    }
    this.respawnNormalEnemies();
    this.emitEvent({
      kind: 'shrine_lit',
      pos: shrine.pos,
      title: firstLit ? 'ETERNAL SHRINE KINDLED' : 'RESTED AT SHRINE',
      message: `${shrine.name} — health and flasks restored; foes return to the wilds.`
    });
    this.refreshStory(true);
    this.saveState();
  }

  public handleShrineTravel(socketId: string, rawShrineId: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    const shrine = this.shrines.find((s) => s.id === rawShrineId);
    if (!shrine || !shrine.lit) {
      this.errorTo(socketId, 'shrine_unlit', 'Fast travel requires a lit shrine.');
      return;
    }
    if (!this.nearLitShrine(p, 8)) {
      this.errorTo(socketId, 'no_shrine', 'Stand at a lit shrine to travel.');
      return;
    }
    if (this.activeBossFor(p)) {
      this.errorTo(socketId, 'boss_active', 'Cannot travel during a boss fight.');
      return;
    }
    if (dist2D(p.pos, shrine.pos) < 8) {
      this.errorTo(socketId, 'already_there', 'You are already at that shrine.');
      return;
    }
    if (p.gold < BALANCE.shrineTravelGold) {
      this.errorTo(socketId, 'not_enough_gold', `Shrine travel costs ${BALANCE.shrineTravelGold} gold.`);
      return;
    }
    p.gold -= BALANCE.shrineTravelGold;
    p.pos = {
      x: shrine.pos.x + (p.slot === 0 ? -1.6 : 1.6),
      y: shrine.pos.y,
      z: shrine.pos.z + 2.4
    };
    p.velY = 0;
    p.lastShrineId = shrine.id;
    this.sharedLastShrineId = shrine.id;
    p.iFrames = Math.max(p.iFrames, 1);
    this.emitEvent({ kind: 'toast', pos: shrine.pos, targetId: p.id, message: `${p.appearance.name} travelled to ${shrine.name}.` });
    this.saveState();
  }

  private reviveBoss(b: BossState, level: number) {
    b.rematchLevel = clampInt(level, 0, 99, 0);
    b.defeated = false;
    b.enraged = false;
    b.phase = 1;
    b.stagger = 0;
    b.state = 'dormant';
    b.stateTimer = 0;
    b.telegraph = 0;
    b.targetPlayerId = null;
    b.introShown = false;
    b.respawnTimer = 0;
    b.pos = { ...b.arenaCenter };
    b.maxHp = this.scaledBossMaxHp(b, Math.max(1, this.connectedAlive().length));
    b.hp = b.maxHp;
    this.bossAi.delete(b.id);
    this.entityStatus.delete(b.id);
    // firstKillDone is preserved across rematches/respawns.
  }

  public handleBossRematch(socketId: string, rawBossId: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    if (typeof rawBossId !== 'string' || !Object.prototype.hasOwnProperty.call(BOSS_DEFS, rawBossId)) {
      this.errorTo(socketId, 'bad_boss', 'Unknown boss.');
      return;
    }
    const b = this.bosses.find((x) => x.id === rawBossId);
    if (!b || !b.defeated) {
      this.errorTo(socketId, 'boss_alive', 'That boss has not been defeated.');
      return;
    }
    const nearShrine = !!this.nearLitShrine(p, 8);
    const nearArena = dist2D(p.pos, b.arenaCenter) <= b.arenaRadius + 4;
    if (!nearShrine && !nearArena) {
      this.errorTo(socketId, 'too_far', 'Rematch from a lit shrine or the boss arena.');
      return;
    }
    const cost = BALANCE.bossRematchBaseGold + BALANCE.bossRematchPerLevelGold * (b.rematchLevel || 0);
    if (p.gold < cost) {
      this.errorTo(socketId, 'not_enough_gold', `Rematch costs ${cost} gold; you have ${p.gold}.`);
      return;
    }
    p.gold -= cost;
    this.reviveBoss(b, (b.rematchLevel || 0) + 1);
    this.emitEvent({
      kind: 'boss_respawn',
      pos: b.pos,
      title: 'REMATCH',
      message: `${b.name} returns at rematch level ${b.rematchLevel}!`
    });
    this.saveState();
  }

  public handleChangeCharacter(socketId: string, rawAppearance: unknown, rawClassId: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    if (!this.nearLitShrine(p, 8)) {
      this.errorTo(socketId, 'no_shrine', 'Changing form requires a lit shrine nearby.');
      return;
    }
    // Malformed appearance must never reset the character to defaults.
    if (!isRecord(rawAppearance)) {
      this.errorTo(socketId, 'bad_payload', 'Character change request was malformed.');
      return;
    }
    const appearance = sanitizeAppearance(
      isRecord(rawAppearance)
        ? { ...rawAppearance, classId: typeof rawClassId === 'string' ? rawClassId : rawAppearance.classId }
        : rawAppearance
    );
    // Omitted emblem keeps the currently worn one (sanitize defaults it).
    if (
      !isRecord(rawAppearance) ||
      typeof rawAppearance.emblemId !== 'string' ||
      !EMBLEM_IDS.has(rawAppearance.emblemId)
    ) {
      appearance.emblemId = p.emblemId;
    }
    const oldClass = p.appearance.classId;
    const classChanged = appearance.classId !== oldClass;
    if (classChanged) {
      if ((p.characterChangeCooldown || 0) > 0) {
        this.errorTo(socketId, 'cooldown', `Class change recharging (${Math.ceil(p.characterChangeCooldown || 0)}s).`);
        return;
      }
      if (!p.characterChangeCredit && p.gold < BALANCE.classChangeGold) {
        this.errorTo(socketId, 'not_enough_gold', `Class change costs ${BALANCE.classChangeGold} gold.`);
        return;
      }
      if (p.characterChangeCredit) p.characterChangeCredit = false;
      else p.gold -= BALANCE.classChangeGold;
      p.characterChangeCooldown = BALANCE.classChangeCooldownSec;
      // Allocated points are refunded; stats reset to the new class base.
      const oldBase = CLASSES[oldClass].baseStats;
      const allocated =
        Math.max(0, p.stats.vigor - oldBase.vigor) + Math.max(0, p.stats.strength - oldBase.strength) +
        Math.max(0, p.stats.dexterity - oldBase.dexterity) + Math.max(0, p.stats.intelligence - oldBase.intelligence);
      p.skillPoints += allocated;
      p.stats = { ...CLASSES[appearance.classId].baseStats };
      const hpRatio = p.maxHp > 0 ? p.hp / p.maxHp : 1;
      p.maxHp = computeMaxHp(p.stats, p.level);
      p.hp = Math.max(1, Math.round(p.maxHp * hpRatio));
      p.maxStamina = computeMaxStamina(p.stats);
      p.stamina = Math.min(p.stamina, p.maxStamina);
      p.maxMana = computeMaxMana(p.stats);
      p.mana = Math.min(p.mana, p.maxMana);
      const cls = CLASSES[appearance.classId];
      if (!p.unlockedWeapons.includes(cls.startingWeapon)) p.unlockedWeapons.push(cls.startingWeapon);
      if (!p.unlockedArmors.includes(cls.startingArmor)) p.unlockedArmors.push(cls.startingArmor);
      if (!p.unlockedShields.includes(cls.startingShield)) p.unlockedShields.push(cls.startingShield);
      p.equippedWeapon = cls.startingWeapon;
      p.equippedArmor = cls.startingArmor;
      p.equippedShield = cls.startingShield;
      p.ownedEmblems = [...new Set([...(p.ownedEmblems || []), defaultEmblemForClass(appearance.classId)])];
    }
    // Emblem: only owned (or the new class default) may be worn.
    const wantedEmblem = appearance.emblemId || p.emblemId || 'oath';
    const emblemOk =
      (p.ownedEmblems || []).includes(wantedEmblem) ||
      wantedEmblem === defaultEmblemForClass(appearance.classId);
    appearance.emblemId = emblemOk ? wantedEmblem : p.emblemId;
    appearance.startingWeapon = p.equippedWeapon;
    appearance.startingShield = p.equippedShield;
    appearance.armorPreset = p.equippedArmor;
    p.appearance = appearance;
    p.emblemId = appearance.emblemId;
    this.emitEvent({
      kind: 'character_changed',
      pos: p.pos,
      targetId: p.id,
      message: classChanged
        ? `${p.appearance.name} is reborn as a ${CLASSES[appearance.classId].name}!`
        : `${p.appearance.name} changed their form at the shrine.`
    });
    this.saveState();
  }

  public handleSetEmblem(socketId: string, raw: unknown) {
    const p = this.getPlayerBySocket(socketId);
    if (!p) return;
    if (typeof raw !== 'string' || !EMBLEM_IDS.has(raw)) {
      this.errorTo(socketId, 'bad_emblem', 'Unknown emblem.');
      return;
    }
    const allowed =
      raw === 'oath' ||
      raw === defaultEmblemForClass(p.appearance.classId) ||
      (p.ownedEmblems || []).includes(raw);
    if (!allowed) {
      this.errorTo(socketId, 'emblem_locked', 'That emblem must be bought at a shrine shop first.');
      return;
    }
    p.emblemId = raw;
    p.appearance.emblemId = raw;
    p.ownedEmblems = [...new Set([...(p.ownedEmblems || []), raw])];
    this.emitEvent({ kind: 'character_changed', pos: p.pos, targetId: p.id, message: `${p.appearance.name} bears a new emblem.` });
    this.saveState();
  }

  private applyStatusToPlayer(p: PlayerState, kind: StatusEffectKind, duration: number) {
    if (p.dead || p.downed) return;
    p.statusEffects = p.statusEffects || [];
    const existing = p.statusEffects.find((s) => s.kind === kind);
    if (existing) existing.remaining = Math.max(existing.remaining, duration);
    else p.statusEffects.push({ kind, remaining: duration });
  }

  private applyStatusToEntity(id: string, kind: StatusEffectKind, duration: number, attackerId: string) {
    const existing = this.entityStatus.get(id);
    if (existing && existing.kind === kind) {
      existing.remaining = Math.max(existing.remaining, duration);
      existing.attackerId = attackerId;
    } else {
      this.entityStatus.set(id, { kind, remaining: duration, tick: 0, attackerId });
    }
  }

  private spawnBossAdds(b: BossState) {
    const mem = this.aiFor(this.bossAi, b.id);
    const aliveAdds = this.enemies.filter((e) => e.id.startsWith(`add_${b.id}_`) && e.state !== 'dead').length;
    if (mem.addsSummoned >= 4 || aliveAdds >= 3) return;
    const types: Partial<Record<string, EnemyState['type'][]>> = {
      hollow_beast: ['shadow_wolf', 'shadow_wolf'],
      thornmother: ['giant_spider', 'shadow_wolf'],
      queen_of_shadows: ['ghost', 'soul_wraith'],
      drowned_choirmaster: ['ghost', 'ghost'],
      fallen_king: ['skeleton_warrior', 'cursed_knight']
    };
    const list = types[b.id];
    if (!list) return;
    for (const type of list) {
      if (mem.addsSummoned >= 4) break;
      const def = ENEMY_DEFS[type];
      const ang = Math.random() * Math.PI * 2;
      const x = b.pos.x + Math.sin(ang) * 5;
      const z = b.pos.z + Math.cos(ang) * 5;
      const maxHp = Math.round(def.maxHp * this.diff().enemyHp);
      this.enemies.push({
        id: `add_${b.id}_${uid('a')}`,
        type,
        region: b.region,
        spawnPos: { x, y: getTerrainHeight(x, z), z },
        pos: { x, y: getTerrainHeight(x, z), z },
        yaw: ang,
        hp: maxHp,
        maxHp,
        stagger: 0,
        maxStagger: def.maxStagger,
        state: 'chase',
        stateTimer: 0,
        targetPlayerId: b.targetPlayerId,
        attackKind: def.attackKind,
        attackVariant: 0,
        telegraph: 0,
        invisibleTimer: 0,
        blocking: false,
        respawnTimer: 0
      });
      mem.addsSummoned += 1;
    }
    this.emitEvent({ kind: 'toast', pos: b.pos, title: b.name, message: 'Minions answer the call!' });
  }

  public handleCombatAction(socketId: string, action: CombatActionType, aimYaw?: number) {
    if (!COMBAT_ACTIONS.has(action)) return;
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;

    if (typeof aimYaw === 'number' && Number.isFinite(aimYaw)) {
      p.yaw = Math.atan2(Math.sin(aimYaw), Math.cos(aimYaw));
    }

    if (action === 'use_potion' || action === 'use_flask') {
      // Limited flask: 1.1s vulnerable drink, heal lands on completion
      // (updatePlayers), interrupted by a heavy hit. potions mirrors flasks.
      this.syncFlasks(p);
      if ((p.drinkTimer || 0) > 0) return;
      if ((p.flasks || 0) <= 0) {
        this.emitEvent({ kind: 'toast', targetId: p.id, message: 'No flasks left — rest at a shrine.' });
        return;
      }
      if (p.hp >= p.maxHp) return;
      p.flasks = (p.flasks || 0) - 1;
      p.potions = p.flasks;
      p.drinkTimer = BALANCE.flaskDrinkSec;
      p.blocking = false;
      p.animState = 'drink';
      p.animTimer = BALANCE.flaskDrinkSec;
      this.emitEvent({ kind: 'flask_used', pos: p.pos, targetId: p.id, message: `${p.appearance.name} drinks from the flask…` });
      return;
    }

    if (action === 'bond_heal') {
      this.tryBondHeal(p);
      return;
    }

    if (action === 'eternal_bond') {
      this.tryActivateEternalBond(p);
      return;
    }

    if (action === 'cycle_weapon') {
      if (p.unlockedWeapons.length > 1) {
        const idx = p.unlockedWeapons.indexOf(p.equippedWeapon);
        p.equippedWeapon = p.unlockedWeapons[(idx + 1) % p.unlockedWeapons.length];
        this.emitEvent({
          kind: 'toast',
          targetId: p.id,
          message: `Equipped ${WEAPONS[p.equippedWeapon].name}`
        });
      }
      return;
    }

    // Cannot interrupt an active attack or hitstun unless dodging out of recovery
    const lockedStates: AnimState[] = ['attack1', 'attack2', 'attack3', 'heavy', 'charged', 'special', 'dodge', 'hit', 'hurt', 'drink'];
    if (lockedStates.includes(p.animState) && p.animTimer > 0.14) {
      return;
    }

    const weapon = WEAPONS[p.equippedWeapon];

    if (action === 'dodge') {
      if (!this.spendStamina(p, BALANCE.dodgeStaminaCost)) return;
      p.blocking = false;
      p.animState = 'dodge';
      p.animTimer = 0.42;
      p.iFrames = 0.36;
      // Burst dash forward in player facing direction
      const b = [...this.socketToPlayer.values()].find((x) => x.playerId === p.id);
      if (b && (Math.abs(b.input.moveX) > 0.05 || Math.abs(b.input.moveZ) > 0.05)) {
        const moveAngle = Math.atan2(b.input.moveX, b.input.moveZ) + b.input.cameraYaw;
        p.yaw = moveAngle;
      }
      p.pos.x += Math.sin(p.yaw) * 3.1;
      p.pos.z += Math.cos(p.yaw) * 3.1;
      resolveWorldCollisions(p.pos, 0.55, this.coopDoors);
      p.pos.y = getTerrainHeight(p.pos.x, p.pos.z);
      return;
    }

    if (action === 'light_attack') {
      if (!this.spendStamina(p, weapon.lightStamina, true)) return;
      p.blocking = false;
      p.comboStep = (p.comboStep % 3) + 1;
      const anim: AnimState =
        p.comboStep === 1 ? 'attack1' : p.comboStep === 2 ? 'attack2' : 'attack3';
      p.animState = weapon.isRanged ? 'cast' : anim;
      p.animTimer = weapon.attackDuration;

      // Slight forward lunge on melee swings
      if (!weapon.isRanged) {
        p.pos.x += Math.sin(p.yaw) * 0.55;
        p.pos.z += Math.cos(p.yaw) * 0.55;
        resolveWorldCollisions(p.pos, 0.55, this.coopDoors);
      }

      const comboMult = p.comboStep === 1 ? 1.0 : p.comboStep === 2 ? 1.14 : 1.35;
      if (weapon.isRanged) {
        this.spawnPlayerProjectile(p, 'astral_bolt', this.computeWeaponDamage(p, comboMult));
      } else {
        this.performMeleeHit(p, comboMult, weapon.staggerDamage, weapon.range, weapon.arcRadians);
      }
      return;
    }

    if (action === 'heavy_attack' || action === 'charged_attack') {
      const isCharged = action === 'charged_attack';
      const stamCost = isCharged ? Math.round(weapon.heavyStamina * 1.25) : weapon.heavyStamina;
      if (!this.spendStamina(p, stamCost)) return;
      p.blocking = false;
      p.comboStep = 0;
      p.animState = weapon.isRanged ? 'cast' : isCharged ? 'charged' : 'heavy';
      p.animTimer = isCharged ? weapon.heavyDuration * 1.18 : weapon.heavyDuration;

      const mult = isCharged ? weapon.chargedMultiplier : weapon.heavyMultiplier;
      const stagMult = isCharged ? 2.4 : 1.75;

      if (!weapon.isRanged) {
        p.pos.x += Math.sin(p.yaw) * 0.9;
        p.pos.z += Math.cos(p.yaw) * 0.9;
        resolveWorldCollisions(p.pos, 0.55, this.coopDoors);
        this.performMeleeHit(
          p,
          mult,
          weapon.staggerDamage * stagMult,
          weapon.range + (isCharged ? 0.85 : 0.45),
          weapon.arcRadians + (isCharged ? 0.5 : 0.25),
          weapon.knockback * (isCharged ? 1.55 : 1.15)
        );
        if (p.equippedWeapon === 'moonlit_blade' || p.equippedWeapon === 'katana') {
          this.spawnPlayerProjectile(p, 'lunar_arc', this.computeWeaponDamage(p, isCharged ? 1.45 : 1.1));
        }
      } else {
        this.spawnPlayerProjectile(p, 'astral_comet', this.computeWeaponDamage(p, mult));
      }
      return;
    }

    if (action === 'special_ability') {
      const cls = CLASSES[p.appearance.classId];
      if (p.specialCooldown > 0 || p.mana < cls.specialManaCost) return;
      p.mana -= cls.specialManaCost;
      p.specialCooldown = cls.specialCooldown;
      p.blocking = false;
      p.animState = 'special';
      p.animTimer = 0.68;

      if (cls.id === 'mage') {
        this.spawnPlayerProjectile(p, 'astral_comet', this.computeWeaponDamage(p, 2.35), 1.4);
      } else if (cls.id === 'assassin') {
        p.iFrames = 0.45;
        p.pos.x += Math.sin(p.yaw) * 4.4;
        p.pos.z += Math.cos(p.yaw) * 4.4;
        resolveWorldCollisions(p.pos, 0.55, this.coopDoors);
        this.performMeleeHit(p, 2.1, 35, 3.8, Math.PI * 1.5);
      } else if (cls.id === 'knight') {
        p.shieldHp = Math.max(p.shieldHp, 55);
        this.performMeleeHit(p, 1.85, 65, 4.2, Math.PI * 1.6);
      } else {
        // Warrior Earthshatter Cleave
        this.performMeleeHit(p, 2.3, 75, 4.8, Math.PI * 2);
      }
      this.emitEvent({
        kind: 'parry_spark',
        pos: { x: p.pos.x + Math.sin(p.yaw) * 1.4, y: p.pos.y + 1.2, z: p.pos.z + Math.cos(p.yaw) * 1.4 },
        title: cls.specialName
      });
    }
  }

  private tryActivateEternalBond(p: PlayerState) {
    if (p.eternalBondCooldown > 0) {
      this.emitEvent({
        kind: 'toast',
        targetId: p.id,
        message: `Eternal Bond recharging (${Math.ceil(p.eternalBondCooldown)}s)`
      });
      return;
    }

    const partner = this.players.find((o) => o.id !== p.id && o.connected && !o.dead && !o.downed);
    if (!partner) {
      this.emitEvent({
        kind: 'toast',
        targetId: p.id,
        message: 'Eternal Bond requires your partner alive nearby!'
      });
      return;
    }

    if (dist2D(p.pos, partner.pos) > 8.5) {
      this.emitEvent({
        kind: 'toast',
        targetId: p.id,
        message: 'Stand closer to your partner (within 8.5m) to weave Eternal Bond!'
      });
      return;
    }

    for (const member of [p, partner]) {
      member.eternalBondTimer = 15;
      member.eternalBondCooldown = 34;
      member.shieldHp = Math.min(180, member.shieldHp + 130);
      member.hp = Math.min(member.maxHp, member.hp + 25);
      member.stamina = member.maxStamina;
      member.exhausted = false;
    }

    this.emitEvent({
      kind: 'eternal_bond',
      pos: p.pos,
      title: 'ETERNAL BOND AWAKENED',
      message: `${p.appearance.name} & ${partner.appearance.name} share an unbreakable luminous shield!`
    });
  }

  private computeWeaponDamage(p: PlayerState, mult: number): number {
    const weapon = WEAPONS[p.equippedWeapon];
    const upgradeLvl = p.weaponUpgrades[p.equippedWeapon] || 0;
    const statVal = p.stats[weapon.scalingStat];
    const raw = (weapon.baseDamage + upgradeLvl * 8 + (statVal - 8) * 2.4) * mult;
    const bondBonus = p.eternalBondTimer > 0 ? 1.15 : 1.0;
    return Math.max(1, Math.round(raw * bondBonus * BALANCE.playerDamageScale));
  }

  private performMeleeHit(
    p: PlayerState,
    dmgMult: number,
    staggerAmount: number,
    range: number,
    arc: number,
    knockbackScale?: number
  ) {
    const baseDmg = this.computeWeaponDamage(p, dmgMult);
    const kb = knockbackScale ?? WEAPONS[p.equippedWeapon].knockback;

    for (const e of this.enemies) {
      if (e.state === 'dead' || e.invisibleTimer > 0.25) continue;
      const d = dist2D(p.pos, e.pos);
      if (d > range) continue;
      const toEnemy = Math.atan2(e.pos.x - p.pos.x, e.pos.z - p.pos.z);
      // Accurate directional cone validation (only close point-blank <0.9m counts as body-contact)
      if (angleDiff(p.yaw, toEnemy) <= arc / 2 || d < 0.9) {
        this.damageEnemy(p, e, baseDmg, staggerAmount, kb);
      }
    }

    for (const b of this.bosses) {
      if (b.defeated || b.state === 'dormant' || b.state === 'dead') continue;
      const d = dist2D(p.pos, b.pos);
      if (d > range + 1.35) continue;
      const toBoss = Math.atan2(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
      if (angleDiff(p.yaw, toBoss) <= arc / 2 || d < 1.8) {
        this.damageBoss(p, b, baseDmg, staggerAmount);
      }
    }
  }

  private spawnPlayerProjectile(
    p: PlayerState,
    kind: ProjectileState['kind'],
    damage: number,
    speedScale = 1
  ) {
    const speed = (kind === 'lunar_arc' ? 22 : 24) * speedScale;
    this.projectiles.push({
      id: uid('proj'),
      ownerId: p.id,
      isEnemy: false,
      kind,
      pos: { x: p.pos.x + Math.sin(p.yaw) * 1.1, y: p.pos.y + 1.35, z: p.pos.z + Math.cos(p.yaw) * 1.1 },
      vel: { x: Math.sin(p.yaw) * speed, y: 0, z: Math.cos(p.yaw) * speed },
      radius: kind === 'astral_comet' ? 1.15 : 0.75,
      damage,
      ttl: 1.6
    });
  }

  private maybeApplyWeaponBurn(attacker: PlayerState, targetId: string) {
    const chance =
      attacker.equippedWeapon === 'emberfang_dagger' ? 0.25 :
      attacker.equippedWeapon === 'miracle_blade' ? 0.35 : 0;
    if (chance > 0 && Math.random() < chance) {
      this.applyStatusToEntity(targetId, 'burn', 4, attacker.id);
    }
  }

  private damageEnemy(attacker: PlayerState, e: EnemyState, dmg: number, staggerDmg: number, knockback = 2.0) {
    if (e.state === 'dead') return;
    this.maybeApplyWeaponBurn(attacker, e.id);
    let finalDmg = dmg;
    let isCrit = false;

    // Orc shield/guard block mitigation from front unless heavy/charged stagger breaks guard
    if (dmg > 0 && e.blocking && e.state !== 'staggered') {
      const toAttacker = Math.atan2(attacker.pos.x - e.pos.x, attacker.pos.z - e.pos.z);
      if (angleDiff(e.yaw, toAttacker) < 1.25) {
        finalDmg = Math.max(4, Math.round(dmg * 0.35));
        this.emitEvent({ kind: 'parry_spark', pos: e.pos });
        if (staggerDmg >= 35) {
          e.blocking = false;
          e.state = 'staggered';
          e.stateTimer = 2.0;
          this.emitEvent({ kind: 'critical_hit', pos: e.pos, message: 'GUARD BROKEN!' });
        }
      }
    }

    if (dmg > 0 && e.state === 'staggered') {
      finalDmg = Math.round(finalDmg * 1.85);
      isCrit = true;
      e.stagger = 0;
      e.state = 'recover';
      e.stateTimer = 0.5;
      // Brief poise so two players cannot chain-stagger-lock an enemy.
      this.aiFor(this.enemyAi, e.id).poiseTimer = 3.5;
    } else if (dmg > 0) {
      const poise = this.aiFor(this.enemyAi, e.id).poiseTimer > 0 ? 0.5 : 1;
      e.stagger += staggerDmg * poise;
      if (e.stagger >= e.maxStagger) {
        e.stagger = e.maxStagger;
        e.state = 'staggered';
        e.stateTimer = 2.6;
        this.emitEvent({ kind: 'critical_hit', pos: e.pos, message: 'STAGGERED!' });
      }
    }

    e.hp = Math.max(0, e.hp - finalDmg);
    e.targetPlayerId = attacker.id;
    e.invisibleTimer = 0;

    // Knockback away from attacker
    const kbAngle = Math.atan2(e.pos.x - attacker.pos.x, e.pos.z - attacker.pos.z);
    const kbForce = e.type === 'troll' ? knockback * 0.3 : knockback * 0.65;
    e.pos.x += Math.sin(kbAngle) * kbForce;
    e.pos.z += Math.cos(kbAngle) * kbForce;
    if (e.type !== 'ghost') resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
    e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);

    this.emitEvent({
      kind: 'damage_number',
      pos: { x: e.pos.x, y: e.pos.y + 1.6, z: e.pos.z },
      value: finalDmg,
      isCrit
    });

    if (e.hp <= 0) {
      e.state = 'dead';
      e.respawnTimer = 85;
      this.entityStatus.delete(e.id);
      const def = ENEMY_DEFS[e.type];
      const isAdd = e.id.startsWith('add_');
      const goldGain = isAdd ? 0 : Math.round(def.goldReward * this.diff().goldMult);
      if (!isAdd) this.grantTeamXp(def.xpReward);
      for (const pl of this.players) {
        if (pl.connected && !pl.dead) pl.gold += goldGain;
      }
      if (!isAdd && Math.random() < 0.3 * this.diff().rewardMult) {
        for (const pl of this.players) {
          if (pl.connected && !pl.dead) pl.emberShards += 1;
        }
        this.emitEvent({ kind: 'loot_found', pos: e.pos, rarity: 'uncommon', message: `+1 Ember Shard & +${goldGain} Gold` });
      }
    }
  }

  private damageBoss(attacker: PlayerState, b: BossState, dmg: number, staggerDmg: number) {
    if (b.state === 'intro' || b.defeated || b.state === 'dead' || b.state === 'dormant') return;
    this.maybeApplyWeaponBurn(attacker, b.id);
    let finalDmg = dmg;
    let isCrit = false;
    if (b.state === 'staggered') {
      finalDmg = Math.round(dmg * 1.75);
      isCrit = true;
      b.stagger = 0;
      b.state = 'recover';
      b.stateTimer = 0.7;
      this.aiFor(this.bossAi, b.id).poiseTimer = 4.5;
    } else {
      const poise = this.aiFor(this.bossAi, b.id).poiseTimer > 0 ? 0.5 : 1;
      b.stagger += staggerDmg * poise;
      if (b.stagger >= b.maxStagger) {
        b.stagger = b.maxStagger;
        b.state = 'staggered';
        b.stateTimer = 2.8;
        this.emitEvent({ kind: 'critical_hit', pos: b.pos, message: `${b.name} STAGGERED!` });
      }
    }

    b.hp = Math.max(0, b.hp - finalDmg);
    b.targetPlayerId = attacker.id;
    // Bond Heal charge: +1 per 12 boss damage dealt by either soul.
    this.gainBond(finalDmg / 12);

    // Phase transitions at 60% / 30% HP: brief roar recovery (a breather and
    // a readable tell), then the boss's signature special is guaranteed next.
    const hpRatio = b.hp / b.maxHp;
    const newPhase = hpRatio <= 0.3 ? 3 : hpRatio <= 0.6 ? 2 : 1;
    if (b.hp > 0 && newPhase > b.phase) {
      b.phase = newPhase as 1 | 2 | 3;
      const mem = this.aiFor(this.bossAi, b.id);
      mem.pendingSpecial = true;
      mem.specialCooldown = 0;
      mem.pendingCombo = false;
      if (b.state !== 'staggered') {
        b.state = 'recover';
        b.stateTimer = Math.max(b.stateTimer, 0.9);
        b.telegraph = 0;
      }
      this.emitEvent({
        kind: 'toast',
        pos: b.pos,
        title: b.name,
        message:
          b.phase === 3
            ? 'Phase III: Unleashes Abyssal Fury!'
            : 'Phase II: Stance Shattered — Attacks Intensify!'
      });
      // Some bosses summon adds on phase change (capped in spawnBossAdds).
      this.spawnBossAdds(b);
    }

    // Enrage below 20% HP: +25% damage/speed (applied in chase/execute).
    if (b.hp > 0 && !b.enraged && b.hp / b.maxHp < 0.2) {
      b.enraged = true;
      this.emitEvent({
        kind: 'toast',
        pos: b.pos,
        title: `${b.name} ENRAGED`,
        message: 'Below 20% health — faster and far more deadly!'
      });
    }

    this.emitEvent({
      kind: 'damage_number',
      pos: { x: b.pos.x, y: b.pos.y + 2.6, z: b.pos.z },
      value: finalDmg,
      isCrit
    });

    if (b.hp <= 0 && !b.defeated) {
      const isRepeat = b.firstKillDone === true;
      b.defeated = true;
      b.firstKillDone = true;
      b.enraged = false;
      b.state = 'dead';
      b.stateTimer = 4.0;
      b.respawnTimer = BALANCE.bossRespawnSec;
      b.telegraph = 0;
      this.entityStatus.delete(b.id);
      // Clear this boss's adds so they cannot farm/ambush after victory.
      this.enemies = this.enemies.filter((e) => !e.id.startsWith(`add_${b.id}_`));
      const def = BOSS_DEFS[b.id];
      const repeatMult = isRepeat ? 0.4 : 1;
      const xpGain = Math.round(def.xpReward * repeatMult);
      const goldGain = Math.round((def.goldReward || 200) * this.diff().goldMult * repeatMult);
      const shardGain = isRepeat ? 1 : Math.max(1, Math.round(2 * this.diff().rewardMult));
      this.grantTeamXp(xpGain);
      const rewardLabels: string[] = [
        `+${Math.round(xpGain * this.diff().xpMult)} XP`,
        `+${goldGain} Gold`,
        `+${shardGain} Ember Shards`
      ];
      if (isRepeat) rewardLabels.push(`Rematch Lv ${b.rematchLevel || 0} cleared (reduced rewards)`);

      for (const pl of this.players) {
        if (!pl.connected) continue;
        pl.emberShards += shardGain;
        pl.gold += goldGain;
        this.refillFlasks(pl);
        if (pl.downed) {
          pl.downed = false;
          pl.bleedoutTimer = 0;
          pl.reviveProgress = 0;
          pl.hp = Math.round(pl.maxHp * 0.5);
          pl.animState = 'idle';
        } else if (!pl.dead) {
          pl.hp = pl.maxHp;
        }
        // Unique rewards only on the first kill — never duplicated.
        if (!isRepeat && def.rewardWeapon && !pl.unlockedWeapons.includes(def.rewardWeapon)) {
          pl.unlockedWeapons.push(def.rewardWeapon);
        }
        if (!isRepeat && def.rewardArmor && !pl.unlockedArmors.includes(def.rewardArmor)) {
          pl.unlockedArmors.push(def.rewardArmor);
        }
      }
      if (!isRepeat && def.rewardWeapon) rewardLabels.push(WEAPONS[def.rewardWeapon].name);
      if (!isRepeat && def.rewardArmor) rewardLabels.push(ARMORS[def.rewardArmor].name);
      rewardLabels.push(`Respawns in ${BALANCE.bossRespawnSec}s or shrine rematch`);

      this.emitEvent({
        kind: 'boss_victory',
        pos: b.pos,
        title: `${def.name} VANQUISHED`,
        message: `Two Souls Triumphant — Rewards: ${rewardLabels.join(' • ')}`
      });
      this.refreshStory(true);
      this.saveState();
    }
  }

  private grantTeamXp(amount: number) {
    const scaled = Math.round(amount * this.diff().xpMult);
    for (const pl of this.players) {
      if (!pl.connected) continue;
      pl.xp += scaled;
      while (pl.xp >= pl.xpToNext && pl.level < 99) {
        pl.xp -= pl.xpToNext;
        pl.level += 1;
        pl.skillPoints += 1;
        pl.xpToNext = Math.round(pl.xpToNext * 1.28 + 40);
        pl.maxHp = computeMaxHp(pl.stats, pl.level);
        if (!pl.downed && !pl.dead) pl.hp = pl.maxHp;
        this.emitEvent({
          kind: 'toast',
          targetId: pl.id,
          title: 'LEVEL UP',
          message: `${pl.appearance.name} reached Level ${pl.level}! (+1 Skill Point)`
        });
      }
    }
  }

  public handleInteract(socketId: string) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;

    // 1. Revive downed partner
    const downedPartner = this.players.find(
      (o) => o.id !== p.id && o.connected && o.downed && dist2D(p.pos, o.pos) < 3.4
    );
    if (downedPartner) {
      downedPartner.reviveProgress = Math.min(1, downedPartner.reviveProgress + 0.45);
      p.animState = 'reviving';
      p.animTimer = 0.4;
      if (downedPartner.reviveProgress >= 1) {
        downedPartner.downed = false;
        downedPartner.reviveProgress = 0;
        downedPartner.bleedoutTimer = 0;
        downedPartner.hp = Math.round(downedPartner.maxHp * 0.5);
        downedPartner.animState = 'idle';
        this.gainBond(25);
        this.emitEvent({
          kind: 'player_revived',
          pos: downedPartner.pos,
          message: `${p.appearance.name} revived ${downedPartner.appearance.name}!`
        });
      }
      return;
    }

    // 2. Eternal Shrine
    for (const shrine of this.shrines) {
      if (dist2D(p.pos, shrine.pos) < 4.0) {
        const firstLit = !shrine.lit;
        shrine.lit = true;
        this.sharedLastShrineId = shrine.id;
        for (const pl of this.players) {
          pl.lastShrineId = shrine.id;
          if (pl.connected && !pl.dead && !pl.downed) {
            pl.hp = pl.maxHp;
            pl.mana = pl.maxMana;
            pl.stamina = pl.maxStamina;
            pl.exhausted = false;
            pl.statusEffects = [];
            this.refillFlasks(pl);
          }
        }
        // Respawn non-boss enemies like a Soulslike bonfire
        this.respawnNormalEnemies();
        this.emitEvent({
          kind: 'shrine_lit',
          pos: shrine.pos,
          title: firstLit ? 'ETERNAL SHRINE KINDLED' : 'RESTED AT SHRINE',
          message: `${shrine.name} — Health, Mana, and Flasks restored.`
        });
        this.refreshStory(true);
        this.saveState();
        return;
      }
    }

    // 3. Treasure Chests & Crates
    for (const chest of this.chests) {
      if (!chest.opened && dist2D(p.pos, chest.pos) < 3.5) {
        chest.opened = true;
        const goldGain = Math.round((chest.goldBonus || 25) * this.diff().goldMult);
        for (const pl of this.players) {
          if (!pl.connected) continue;
          pl.gold += goldGain;
          if (chest.rewardType === 'weapon') {
            const w = chest.rewardId as WeaponId;
            if (!pl.unlockedWeapons.includes(w)) pl.unlockedWeapons.push(w);
          } else if (chest.rewardType === 'shield') {
            const sh = chest.rewardId as ShieldId;
            if (!pl.unlockedShields.includes(sh)) pl.unlockedShields.push(sh);
          } else if (chest.rewardType === 'helmet') {
            const h = chest.rewardId as HelmetId;
            if (!pl.unlockedHelmets.includes(h)) pl.unlockedHelmets.push(h);
          } else if (chest.rewardType === 'armor') {
            const a = chest.rewardId as ArmorId;
            if (!pl.unlockedArmors.includes(a)) pl.unlockedArmors.push(a);
          } else if (chest.rewardType === 'gloves') {
            const g = chest.rewardId as GlovesId;
            if (!pl.unlockedGloves.includes(g)) pl.unlockedGloves.push(g);
          } else if (chest.rewardType === 'boots') {
            const b = chest.rewardId as BootsId;
            if (!pl.unlockedBoots.includes(b)) pl.unlockedBoots.push(b);
          } else if (chest.rewardType === 'potion_upgrade') {
            pl.flaskUpgrades = (pl.flaskUpgrades || 0) + 1;
            this.refillFlasks(pl);
          } else {
            pl.emberShards += 2;
          }
        }
        this.emitEvent({
          kind: 'loot_found',
          pos: chest.pos,
          rarity: chest.rarity,
          title: `${chest.rarity.toUpperCase()} ${chest.kind === 'crate' ? 'CRATE' : 'TREASURE'}`,
          message: `${chest.rewardLabel} (+${goldGain} Gold)`
        });
        this.saveState();
        return;
      }
    }

    // 4. Collectibles
    for (const col of this.collectibles) {
      if (!col.collected && dist2D(p.pos, col.pos) < 3.4) {
        col.collected = true;
        if (col.kind === 'ember_shard') {
          for (const pl of this.players) if (pl.connected) pl.emberShards += 1;
          this.emitEvent({ kind: 'loot_found', pos: col.pos, message: '+1 Ember Shard (Shared)' });
        } else if (col.kind === 'soul_bloom') {
          this.grantTeamXp(160);
          this.emitEvent({ kind: 'loot_found', pos: col.pos, message: `${col.label}: +160 XP` });
        } else if (col.kind === 'lore_scroll') {
          this.grantTeamXp(90);
          this.emitEvent({
            kind: 'lore_discovered',
            pos: col.pos,
            title: col.label,
            message: col.loreText || 'Ancient knowledge absorbed.'
          });
        }
        this.saveState();
        return;
      }
    }

    // 5. Co-op Door Solo-Channel Fallback if only 1 player is connected
    const connectedCount = this.players.filter((pl) => pl.connected).length;
    if (connectedCount <= 1) {
      for (const door of this.coopDoors) {
        if (!door.open && dist2D(p.pos, door.pos) < 6.5) {
          door.open = true;
          this.emitEvent({
            kind: 'door_opened',
            pos: door.pos,
            title: door.name,
            message: 'Solo Resonance unsealed the ancient gate!'
          });
          this.saveState();
          return;
        }
      }
    }
  }

  public handleEmote(socketId: string, emote: EmoteType) {
    if (!EMOTES.has(emote)) return;
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    p.animState =
      emote === 'wave' ? 'emote_wave'
      : emote === 'sit' ? 'emote_sit'
      : emote === 'bow' ? 'emote_bow'
      : emote === 'cheer' ? 'emote_cheer'
      : 'emote_point';
    p.animTimer = emote === 'sit' ? 4.5 : 1.8;
  }

  public handleEquipItem(
    socketId: string,
    kind: 'weapon' | 'shield' | 'helmet' | 'armor' | 'gloves' | 'boots',
    itemId: string
  ) {
    if (!EQUIP_KINDS.has(kind) || typeof itemId !== 'string' || !ID_RE.test(itemId)) return;
    const p = this.getPlayerBySocket(socketId);
    if (!p) return;
    if (kind === 'weapon' && p.unlockedWeapons.includes(itemId as WeaponId)) {
      p.equippedWeapon = itemId as WeaponId;
    } else if (kind === 'shield' && p.unlockedShields.includes(itemId as ShieldId)) {
      p.equippedShield = itemId as ShieldId;
    } else if (kind === 'helmet' && p.unlockedHelmets.includes(itemId as HelmetId)) {
      p.equippedHelmet = itemId as HelmetId;
    } else if (kind === 'armor' && p.unlockedArmors.includes(itemId as ArmorId)) {
      p.equippedArmor = itemId as ArmorId;
    } else if (kind === 'gloves' && p.unlockedGloves.includes(itemId as GlovesId)) {
      p.equippedGloves = itemId as GlovesId;
    } else if (kind === 'boots' && p.unlockedBoots.includes(itemId as BootsId)) {
      p.equippedBoots = itemId as BootsId;
    }
    this.saveState();
  }

  public handleUpgradeWeapon(socketId: string, weaponId: WeaponId) {
    if (typeof weaponId !== 'string' || !Object.prototype.hasOwnProperty.call(WEAPONS, weaponId)) return;
    const p = this.getPlayerBySocket(socketId);
    if (!p || !p.unlockedWeapons.includes(weaponId)) return;
    const current = p.weaponUpgrades[weaponId] || 0;
    const cost = current + 1;
    if (p.emberShards < cost || current >= 5) return;
    p.emberShards -= cost;
    p.weaponUpgrades[weaponId] = current + 1;
    this.emitEvent({
      kind: 'toast',
      targetId: p.id,
      title: 'WEAPON FORGED',
      message: `${WEAPONS[weaponId].name} upgraded to +${current + 1}!`
    });
    this.saveState();
  }

  public handleAllocateStat(socketId: string, stat: keyof PlayerStats) {
    if (!ALLOCATABLE_STATS.has(stat)) return;
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.skillPoints <= 0 || p.stats[stat] >= 60) return;
    p.skillPoints -= 1;
    p.stats[stat] += 1;
    p.maxHp = computeMaxHp(p.stats, p.level);
    p.maxStamina = computeMaxStamina(p.stats);
    p.maxMana = computeMaxMana(p.stats);
    p.hp = Math.min(p.maxHp, p.hp + 14);
    this.saveState();
  }

  private tick() {
    const now = Date.now();
    // dt is clamped so a stalled event loop can never integrate a huge
    // movement step (speed/teleport clamp) when it recovers.
    const dt = Math.max(0, Math.min(0.1, (now - this.lastTickTime) / 1000));
    this.lastTickTime = now;
    this.tickCounter += 1;

    try {
      this.tickInner(now, dt);
    } catch (err) {
      // A single corrupt entity must not crash the room for both players.
      if (this.tickCounter % 100 === 1) {
        console.error(
          JSON.stringify({
            level: 'error',
            event: 'room_tick_failed',
            message: err instanceof Error ? err.message : 'unknown'
          })
        );
      }
    }
  }

  private tickInner(now: number, dt: number) {
    if (this.bondCooldown > 0) this.bondCooldown = Math.max(0, this.bondCooldown - dt);
    if (this.markers.length) this.markers = this.markers.filter((m) => m.expiresAt > now);
    // Thornmother root zones: telegraphed delayed AoE.
    if (this.rootZones.length) {
      const zones = [];
      for (const z of this.rootZones) {
        z.timer -= dt;
        if (z.timer <= 0) {
          this.emitEvent({ kind: 'trap_burst', pos: z.pos, title: 'ROOT BURST' });
          for (const pl of this.connectedAlive()) {
            if (dist2D(pl.pos, z.pos) <= z.radius) {
              this.applyDamageToPlayer(pl, z.damage, z.pos, undefined, { statusKind: 'poison' });
            }
          }
        } else zones.push(z);
      }
      this.rootZones = zones;
    }
    this.tickEntityStatus(dt);
    this.updateEnvironment(dt);
    this.updatePlayers(dt);
    this.updateCoopDoors();
    this.updateTraps(dt);
    this.updateEnemies(dt);
    this.updateBosses(dt);
    this.updateProjectiles(dt);

    const snapshot: RoomSnapshot = {
      roomCode: this.roomCode,
      serverTime: now,
      environment: this.environment,
      players: this.players,
      enemies: this.enemies,
      bosses: this.bosses,
      shrines: this.shrines,
      chests: this.chests,
      collectibles: this.collectibles,
      coopDoors: this.coopDoors,
      traps: this.traps,
      projectiles: this.projectiles,
      difficulty: this.difficulty,
      bondHeal: {
        charge: Math.floor(this.bondCharge),
        maxCharge: 100,
        cooldown: this.bondCooldown,
        ready: this.bondCharge >= 100 && this.bondCooldown <= 0
      },
      puzzles: this.puzzles,
      markers: this.markers,
      story: this.story
    };
    this.io.to(this.roomCode).emit('room_snapshot', snapshot);
  }

  private updateEnvironment(dt: number) {
    // Full day/night cycle every ~6.5 minutes
    this.environment.timeOfDay = (this.environment.timeOfDay + dt / 390) % 1;
    const t = this.environment.timeOfDay;
    let phase: TimePhase = 'night';
    if (t >= 0.2 && t < 0.3) phase = 'sunrise';
    else if (t >= 0.3 && t < 0.48) phase = 'morning';
    else if (t >= 0.48 && t < 0.7) phase = 'afternoon';
    else if (t >= 0.7 && t < 0.82) phase = 'sunset';
    this.environment.phase = phase;

    this.environment.weatherTimer -= dt;
    if (this.environment.weatherTimer <= 0) {
      const weathers: WeatherType[] = [
        'sunny',
        'cloudy',
        'overcast',
        'light_rain',
        'heavy_rain',
        'fog',
        'thunderstorm'
      ];
      const next = weathers[Math.floor(Math.random() * weathers.length)];
      this.environment.weather = next;
      this.environment.weatherTimer = 50 + Math.random() * 45;
    }

    if (this.environment.lightningFlash > 0) {
      this.environment.lightningFlash = Math.max(0, this.environment.lightningFlash - dt * 3.5);
    } else if (this.environment.weather === 'thunderstorm' && Math.random() < dt * 0.14) {
      this.environment.lightningFlash = 1.0;
    }
  }

  private updatePlayers(dt: number) {
    for (const p of this.players) {
      if (!p.connected) continue;

      // Finite-position guard: recover at the shrine rather than letting a
      // NaN/Infinity poison snapshots, AI distances and saves.
      if (!Number.isFinite(p.pos.x) || !Number.isFinite(p.pos.y) || !Number.isFinite(p.pos.z)) {
        this.respawnPlayerAtShrine(p);
        continue;
      }

      if (p.iFrames > 0) p.iFrames = Math.max(0, p.iFrames - dt);
      if (p.specialCooldown > 0) p.specialCooldown = Math.max(0, p.specialCooldown - dt);
      if (p.eternalBondTimer > 0) {
        p.eternalBondTimer = Math.max(0, p.eternalBondTimer - dt);
        if (p.eternalBondTimer === 0) p.shieldHp = 0;
      }
      if (p.eternalBondCooldown > 0) p.eternalBondCooldown = Math.max(0, p.eternalBondCooldown - dt);
      if ((p.characterChangeCooldown || 0) > 0) {
        p.characterChangeCooldown = Math.max(0, (p.characterChangeCooldown || 0) - dt);
      }
      const pm = this.meta(p);
      if (pm.stamDelay > 0) pm.stamDelay = Math.max(0, pm.stamDelay - dt);
      if (pm.restCooldown > 0) pm.restCooldown = Math.max(0, pm.restCooldown - dt);

      // Status effects tick (burn/poison damage, frost slows in movement).
      if (p.statusEffects && p.statusEffects.length && !p.downed && !p.dead) {
        for (const st of p.statusEffects) st.remaining -= dt;
        p.statusEffects = p.statusEffects.filter((st) => st.remaining > 0);
        pm.statusTick += dt;
        if (pm.statusTick >= 1) {
          pm.statusTick = 0;
          for (const st of p.statusEffects) {
            const dps = st.kind === 'burn' ? 6 : st.kind === 'poison' ? 4 : 0;
            if (dps > 0) this.applyDamageToPlayer(p, dps, undefined, undefined, { status: true });
          }
        }
      }

      // Flask drink completion (interrupt handled in applyDamageToPlayer).
      if ((p.drinkTimer || 0) > 0 && !p.downed && !p.dead) {
        p.drinkTimer = Math.max(0, (p.drinkTimer || 0) - dt);
        if (p.drinkTimer === 0) {
          const heal = Math.round(p.maxHp * BALANCE.flaskHealRatio);
          p.hp = Math.min(p.maxHp, p.hp + heal);
          p.mana = Math.min(p.maxMana, p.mana + 12);
          if (p.animState === 'drink') p.animState = 'idle';
          this.emitEvent({ kind: 'damage_number', pos: p.pos, value: heal, isHeal: true });
        }
      }

      // Downed / bleedout logic
      if (p.downed) {
        p.bleedoutTimer -= dt;
        // Auto-revive progress if partner stands close
        const partner = this.players.find(
          (o) => o.id !== p.id && o.connected && !o.downed && !o.dead && dist2D(p.pos, o.pos) < 2.8
        );
        if (partner) {
          p.reviveProgress += dt * 0.35;
          if (p.reviveProgress >= 1) {
            p.downed = false;
            p.reviveProgress = 0;
            p.hp = Math.round(p.maxHp * 0.45);
            p.animState = 'idle';
            this.gainBond(25);
            this.emitEvent({
              kind: 'player_revived',
              pos: p.pos,
              message: `${partner.appearance.name} pulled ${p.appearance.name} back from the brink!`
            });
            continue;
          }
        }
        if (p.bleedoutTimer <= 0) {
          this.respawnPlayerAtShrine(p);
        }
        continue;
      }

      if (p.dead) {
        p.animTimer -= dt;
        if (p.animTimer <= 0) {
          this.respawnPlayerAtShrine(p);
        }
        continue;
      }

      const binding = [...this.socketToPlayer.values()].find((b) => b.playerId === p.id);
      const input = binding?.input;

      // Passive mana & stamina regen: 13/s after a 0.9s delay (v3 balance).
      const frosted = (p.statusEffects || []).some((st) => st.kind === 'frost');
      const stamRate =
        (p.blocking
          ? BALANCE.staminaRegenBlockingPerSec
          : p.eternalBondTimer > 0
            ? BALANCE.staminaRegenBondPerSec
            : BALANCE.staminaRegenPerSec) * (frosted ? 0.5 : 1);
      if (p.animState !== 'sprint' && pm.stamDelay <= 0) {
        p.stamina = Math.min(p.maxStamina, p.stamina + stamRate * dt);
      }
      if (p.exhausted && p.stamina >= p.maxStamina * BALANCE.exhaustedRecoveryRatio) {
        p.exhausted = false;
      }
      p.mana = Math.min(p.maxMana, p.mana + 3.8 * dt);

      if (p.animTimer > 0) {
        p.animTimer = Math.max(0, p.animTimer - dt);
        if (p.animTimer === 0) {
          p.animState = 'idle';
        }
      }

      const canMove = !['attack1', 'attack2', 'attack3', 'heavy', 'charged', 'special', 'dodge', 'hit', 'hurt', 'parry', 'parry_success', 'drink'].includes(
        p.animState
      );

      if (input && canMove) {
        const wantBlock = input.blocking && p.stamina > 2;
        if (wantBlock && !p.blocking) {
          p.blockStartedAt = Date.now();
        }
        p.blocking = wantBlock;
        const mag = Math.hypot(input.moveX, input.moveZ);
        const groundY = getTerrainHeight(p.pos.x, p.pos.z);
        const onGround = p.pos.y <= groundY + 0.08;

        if (input.jump && onGround && this.spendStamina(p, BALANCE.jumpStaminaCost)) {
          p.velY = 8.4;
          p.animState = 'jump';
          p.animTimer = 0.45;
        }

        if (!onGround && p.velY < -1.5 && p.animTimer <= 0.05) {
          p.animState = 'fall';
        }

        if (mag > 0.08) {
          // Analog magnitude is real: partial stick / Alt-walk (0.42) moves
          // slower. Sprint only at near-full intent. Server still caps speed.
          const analog = Math.min(1, Math.max(0.25, mag));
          const isSprinting =
            input.sprint && analog > 0.85 && p.stamina > 3 && !p.blocking && !p.exhausted;
          const baseSpeed = p.blocking
            ? BALANCE.playerBlockSpeed
            : isSprinting
              ? BALANCE.playerSprintSpeed
              : BALANCE.playerWalkSpeed;
          const speed = baseSpeed * (isSprinting ? 1 : analog) * (frosted ? 0.65 : 1);
          if (isSprinting) {
            p.stamina = Math.max(0, p.stamina - BALANCE.sprintStaminaDrainPerSec * dt);
            pm.stamDelay = BALANCE.staminaRegenDelaySec;
            if (p.stamina <= 0) p.exhausted = true;
          }
          const dirAngle = Math.atan2(input.moveX, input.moveZ) + input.cameraYaw;
          p.pos.x += Math.sin(dirAngle) * speed * dt;
          p.pos.z += Math.cos(dirAngle) * speed * dt;
          // Ease yaw toward travel direction (shortest arc) instead of snapping.
          let yawDelta = dirAngle - p.yaw;
          while (yawDelta > Math.PI) yawDelta -= Math.PI * 2;
          while (yawDelta < -Math.PI) yawDelta += Math.PI * 2;
          p.yaw += yawDelta * Math.min(1, dt * 14);

          if (onGround && p.animTimer <= 0.05) {
            p.animState = p.blocking ? 'block' : isSprinting ? 'sprint' : analog < 0.55 ? 'walk' : 'run';
          }
        } else if (onGround && p.animTimer <= 0.05) {
          p.animState = p.blocking ? 'block' : 'idle';
        }
      }

      // Gravity & terrain grounding
      p.velY -= 21 * dt;
      p.pos.y += p.velY * dt;
      resolveWorldCollisions(p.pos, 0.55, this.coopDoors);
      const floorY = getTerrainHeight(p.pos.x, p.pos.z);
      if (p.pos.y <= floorY) {
        p.pos.y = floorY;
        p.velY = 0;
      }
    }

    // If all connected players are downed simultaneously, respawn both at shrine
    const activePlayers = this.players.filter((p) => p.connected);
    if (activePlayers.length > 0 && activePlayers.every((p) => p.downed || p.dead)) {
      for (const p of activePlayers) {
        this.respawnPlayerAtShrine(p);
      }
      this.emitEvent({
        kind: 'toast',
        title: 'THE FLAME ENDURES',
        message: 'Both souls fell and awaken together at the Eternal Shrine.'
      });
    }
  }

  private respawnPlayerAtShrine(p: PlayerState) {
    const shrine =
      this.shrines.find((s) => s.id === p.lastShrineId) ||
      this.shrines.find((s) => s.id === this.sharedLastShrineId) ||
      this.shrines[0];
    p.pos = {
      x: shrine.pos.x + (p.slot === 0 ? -1.6 : 1.6),
      y: shrine.pos.y,
      z: shrine.pos.z + 2.4
    };
    p.velY = 0;
    p.downed = false;
    p.dead = false;
    p.bleedoutTimer = 0;
    p.reviveProgress = 0;
    p.hp = p.maxHp;
    p.stamina = p.maxStamina;
    p.mana = p.maxMana;
    p.exhausted = false;
    p.statusEffects = [];
    p.drinkTimer = 0;
    this.refillFlasks(p);
    p.animState = 'idle';
    p.iFrames = 1.5;

    // Reset dormant/undefeated bosses if no alive players remain inside their arena
    for (const b of this.bosses) {
      if (b.defeated) continue;
      const anyNear = this.players.some(
        (pl) => pl.connected && !pl.downed && !pl.dead && dist2D(pl.pos, b.arenaCenter) < b.arenaRadius + 4
      );
      if (!anyNear && b.state !== 'dormant') {
        b.state = 'dormant';
        b.maxHp = this.scaledBossMaxHp(b, Math.max(1, this.connectedAlive().length));
        b.hp = b.maxHp;
        b.stagger = 0;
        b.phase = 1;
        b.enraged = false;
        b.telegraph = 0;
        this.bossAi.delete(b.id);
        this.entityStatus.delete(b.id);
        b.pos = { ...b.arenaCenter };
      }
    }
  }

  private applyDamageToPlayer(
    p: PlayerState,
    rawDamage: number,
    attackerPos?: Vec3,
    attackerEnemy?: EnemyState,
    opts?: { status?: boolean; attackerBoss?: BossState; statusKind?: StatusEffectKind }
  ) {
    if (p.dead || p.downed) return;
    if (p.iFrames > 0 && !opts?.status) return;

    // Check parry & shield block facing attacker (status ticks bypass both)
    let dmg = rawDamage;
    if (!opts?.status && p.blocking && p.stamina > 6) {
      let blocked = true;
      if (attackerPos) {
        const toAttacker = Math.atan2(attackerPos.x - p.pos.x, attackerPos.z - p.pos.z);
        blocked = angleDiff(p.yaw, toAttacker) < 1.4;
      }
      if (blocked) {
        const shieldDef = SHIELDS[p.equippedShield] || SHIELDS.none;
        const heldSec = (Date.now() - p.blockStartedAt) / 1000;
        if (heldSec <= shieldDef.parryWindowSec) {
          // PERFECT PARRY: stagger attacker, +10 bond charge, slow-mo cue.
          p.animState = 'parry_success';
          p.animTimer = 0.35;
          p.iFrames = 0.4;
          this.gainBond(10);
          this.emitEvent({
            kind: 'parry_spark',
            pos: { x: p.pos.x, y: p.pos.y + 1.25, z: p.pos.z },
            title: 'PERFECT PARRY!',
            slowMo: true
          });
          if (attackerEnemy) {
            attackerEnemy.state = 'staggered';
            attackerEnemy.stateTimer = 2.6;
            attackerEnemy.stagger = attackerEnemy.maxStagger;
            attackerEnemy.telegraph = 0;
          }
          if (opts?.attackerBoss && opts.attackerBoss.state !== 'intro') {
            const b = opts.attackerBoss;
            b.stagger = b.maxStagger;
            b.state = 'staggered';
            b.stateTimer = 2.2;
            b.telegraph = 0;
            this.emitEvent({ kind: 'critical_hit', pos: b.pos, message: `${b.name} STAGGERED BY PARRY!` });
          }
          return;
        }
        p.stamina = Math.max(0, p.stamina - shieldDef.staminaDrain);
        this.meta(p).stamDelay = BALANCE.staminaRegenDelaySec;
        if (p.stamina <= 0) p.exhausted = true;
        dmg = Math.max(1, Math.round(rawDamage * (1 - shieldDef.blockMitigation)));
        this.emitEvent({
          kind: 'parry_spark',
          pos: { x: p.pos.x, y: p.pos.y + 1.2, z: p.pos.z }
        });
      }
    }

    const armorDef =
      (ARMORS[p.equippedArmor]?.defense ?? 10) +
      (HELMETS[p.equippedHelmet]?.defense ?? 0) +
      (GLOVES[p.equippedGloves]?.defense ?? 0) +
      (BOOTS[p.equippedBoots]?.defense ?? 0);
    if (!opts?.status) {
      dmg = Math.max(2, Math.round(dmg * (100 / (100 + armorDef * 2.1))));
    } else {
      dmg = Math.max(1, Math.round(dmg));
    }
    // Poise: armor poise raises the interrupt threshold for drink/cast.
    const poise = ARMORS[p.equippedArmor]?.poiseBonus ?? 0;
    if ((p.drinkTimer || 0) > 0 && dmg > BALANCE.flaskInterruptDamage + poise * 0.5) {
      p.drinkTimer = 0;
      this.emitEvent({ kind: 'toast', targetId: p.id, message: 'Flask drink interrupted!' });
    } else if (
      (p.animState === 'cast' || p.animState === 'special') &&
      rawDamage > 25 + poise
    ) {
      p.animTimer = Math.min(p.animTimer, 0.1);
    }
    if (opts?.statusKind && dmg > 0) {
      this.applyStatusToPlayer(p, opts.statusKind, opts.statusKind === 'frost' ? 3.5 : 4.5);
    }

    if (p.shieldHp > 0) {
      const absorbed = Math.min(p.shieldHp, dmg);
      p.shieldHp -= absorbed;
      dmg -= absorbed;
    }

    if (dmg > 0) {
      p.hp = Math.max(0, p.hp - dmg);
      if (!opts?.status) {
        p.animState = 'hurt';
        p.animTimer = 0.26;
      }
      this.emitEvent({
        kind: 'damage_number',
        pos: { x: p.pos.x, y: p.pos.y + 1.6, z: p.pos.z },
        value: dmg
      });
    }

    if (p.hp <= 0) {
      const hasAlivePartner = this.players.some(
        (o) => o.id !== p.id && o.connected && !o.dead && !o.downed
      );
      p.drinkTimer = 0;
      if (hasAlivePartner) {
        p.downed = true;
        p.bleedoutTimer = 22;
        p.reviveProgress = 0;
        p.animState = 'downed';
        this.emitEvent({
          kind: 'toast',
          title: 'ALLY FALLEN',
          message: `${p.appearance.name} is downed! Stand beside them and press E to revive!`
        });
      } else {
        p.dead = true;
        p.animState = 'dead';
        p.animTimer = 2.6;
        this.emitEvent({
          kind: 'toast',
          title: 'YOU FELL IN BATTLE',
          message: 'Returning to the last lit Eternal Shrine...'
        });
      }
    }
  }

  private updateCoopDoors() {
    for (const door of this.coopDoors) {
      if (door.open) continue;
      const alive = this.players.filter((p) => p.connected && !p.dead && !p.downed);
      door.padAActive = alive.some((p) => dist2D(p.pos, door.padA) < 2.5);
      door.padBActive = alive.some((p) => dist2D(p.pos, door.padB) < 2.5);

      if (door.padAActive && door.padBActive) {
        // Check that two distinct players are holding both seals
        const onA = alive.find((p) => dist2D(p.pos, door.padA) < 2.5);
        const onB = alive.find((p) => dist2D(p.pos, door.padB) < 2.5 && p.id !== onA?.id);
        if (onA && onB) {
          door.open = true;
          this.emitEvent({
            kind: 'door_opened',
            pos: door.pos,
            title: door.name,
            message: 'Both souls stood united! The ancient seal parts before you.'
          });
          this.saveState();
        }
      }
    }
  }

  private updateTraps(dt: number) {
    for (const trap of this.traps) {
      trap.timer += dt;
      const cycle = trap.timer % 4.5;
      const wasActive = trap.active;
      trap.active = cycle > 3.1;
      if (trap.active && !wasActive) {
        this.emitEvent({ kind: 'trap_burst', pos: trap.pos });
        for (const p of this.players) {
          if (p.connected && !p.dead && !p.downed && dist2D(p.pos, trap.pos) < 2.2) {
            this.applyDamageToPlayer(p, Math.round(22 * this.diff().enemyDamage), trap.pos);
          }
        }
      }
    }
  }

  private updateEnemies(dt: number) {
    // Boss adds never respawn: remove them once dead.
    if (this.enemies.some((e) => e.id.startsWith('add_') && e.state === 'dead')) {
      this.enemies = this.enemies.filter((e) => !(e.id.startsWith('add_') && e.state === 'dead'));
    }
    for (const e of this.enemies) {
      if (e.state === 'dead') {
        e.respawnTimer -= dt;
        if (e.respawnTimer <= 0) {
          const def = ENEMY_DEFS[e.type];
          e.maxHp = Math.round(def.maxHp * this.diff().enemyHp);
          e.hp = e.maxHp;
          e.stagger = 0;
          e.state = 'patrol';
          e.invisibleTimer = 0;
          e.blocking = false;
          e.telegraph = 0;
          e.targetPlayerId = null;
          this.enemyAi.delete(e.id);
          e.pos = { ...e.spawnPos };
        }
        continue;
      }

      const def = ENEMY_DEFS[e.type];
      const frostSlow = this.entityStatus.get(e.id)?.kind === 'frost' ? 0.65 : 1;
      const eSpeed = def.speed * this.diff().enemySpeed * frostSlow;
      const eDamage = Math.round(def.damage * this.diff().enemyDamage);
      const aggroRadius = def.aggroRadius * this.diff().aggression;
      const mem = this.aiFor(this.enemyAi, e.id);
      if (mem.poiseTimer > 0) mem.poiseTimer = Math.max(0, mem.poiseTimer - dt);
      if (mem.specialCooldown > 0) mem.specialCooldown = Math.max(0, mem.specialCooldown - dt);
      if (e.stateTimer > 0) e.stateTimer = Math.max(0, e.stateTimer - dt);
      if (e.invisibleTimer > 0) e.invisibleTimer = Math.max(0, e.invisibleTimer - dt);
      // Stagger bleeds off when not being hit, so posture breaks reward
      // sustained pressure rather than damage dealt minutes apart.
      if (e.state !== 'staggered' && e.stagger > 0) {
        e.stagger = Math.max(0, e.stagger - dt * (e.maxStagger * 0.06 + 2));
      }
      if (e.state !== 'windup') e.telegraph = 0;

      if (e.state === 'staggered') {
        e.blocking = false;
        if (e.stateTimer <= 0) {
          e.stagger = 0;
          e.state = e.hp < e.maxHp * 0.22 && (e.type === 'ghost' || e.type === 'shadow_wolf') ? 'retreat' : 'chase';
          e.stateTimer = 1.6;
        }
        continue;
      }

      // Find nearest valid player (respecting lit Shrine Sanctuary safe zones)
      let nearest: PlayerState | null = null;
      let nearestDist = Infinity;
      for (const p of this.players) {
        if (!p.connected || p.dead || p.downed) continue;
        const insideSafeShrine = this.shrines.some(
          (s) => s.lit && dist2D(p.pos, s.pos) < 10.5
        );
        if (insideSafeShrine) continue;
        const d = dist2D(e.pos, p.pos);
        if (d < nearestDist) {
          nearestDist = d;
          nearest = p;
        }
      }

      // Target stickiness: keep hunting the current target unless the other
      // soul is dramatically closer — prevents flip-flopping between partners.
      if (nearest && e.targetPlayerId && e.targetPlayerId !== nearest.id) {
        const current = this.players.find(
          (pl) => pl.id === e.targetPlayerId && pl.connected && !pl.dead && !pl.downed
        );
        if (current) {
          const curDist = dist2D(e.pos, current.pos);
          const currentSafe = this.shrines.some(
            (sh) => sh.lit && dist2D(current.pos, sh.pos) < 10.5
          );
          if (!currentSafe && curDist < aggroRadius * 1.7 && curDist < nearestDist + 6) {
            nearest = current;
            nearestDist = curDist;
          }
        }
      }

      if (e.state === 'idle') {
        if (nearest && nearestDist < aggroRadius) {
          e.targetPlayerId = nearest.id;
          e.state = 'detect';
          e.stateTimer = 0.45;
        } else if (e.stateTimer <= 0) {
          e.state = 'patrol';
          e.stateTimer = 2.5 + Math.random() * 2.0;
        }
        continue;
      }

      if (e.state === 'patrol') {
        if (nearest && nearestDist < aggroRadius) {
          e.targetPlayerId = nearest.id;
          e.state = 'detect';
          e.stateTimer = 0.45;
        } else {
          const distHome = dist2D(e.pos, e.spawnPos);
          // De-aggroed enemies recover while returning to patrol, so
          // poke-and-run kiting cannot whittle them down risk-free.
          if (e.hp < e.maxHp) {
            e.hp = Math.min(e.maxHp, e.hp + e.maxHp * 0.05 * dt);
          }
          if (e.stateTimer <= 0) {
            if (Math.random() < 0.3) {
              e.state = 'idle';
              e.stateTimer = 1.8;
              continue;
            }
            e.yaw = distHome > 5
              ? Math.atan2(e.spawnPos.x - e.pos.x, e.spawnPos.z - e.pos.z)
              : e.yaw + (Math.random() - 0.5) * 2.4;
            e.stateTimer = 2.2 + Math.random() * 2.0;
          }
          const patrolSpeed = eSpeed * (distHome > 10 ? 0.75 : 0.35);
          e.pos.x += Math.sin(e.yaw) * patrolSpeed * dt;
          e.pos.z += Math.cos(e.yaw) * patrolSpeed * dt;
          if (e.type !== 'ghost') resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
          e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
        }
        continue;
      }

      if (!nearest || dist2D(e.pos, e.spawnPos) > 36) {
        // Leash / lost target: break off and return to patrol (regen above).
        e.state = 'patrol';
        e.stateTimer = 0;
        e.targetPlayerId = null;
        e.blocking = false;
        e.telegraph = 0;
        mem.kiteTimer = 0;
        continue;
      }

      e.targetPlayerId = nearest.id;
      const toTarget = Math.atan2(nearest.pos.x - e.pos.x, nearest.pos.z - e.pos.z);

      if (e.state === 'detect') {
        e.yaw = toTarget;
        if (e.stateTimer <= 0) {
          e.state = 'chase';
        }
        continue;
      }

      if (e.state === 'retreat') {
        e.yaw = toTarget + Math.PI;
        e.pos.x += Math.sin(e.yaw) * eSpeed * 0.9 * dt;
        e.pos.z += Math.cos(e.yaw) * eSpeed * 0.9 * dt;
        if (e.type !== 'ghost') resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
        e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
        if (e.stateTimer <= 0) e.state = 'chase';
        continue;
      }

      if (e.state === 'chase') {
        e.yaw = toTarget;

        // Soul Wraith teleportation blink when distant
        if (e.type === 'soul_wraith' && nearestDist > 9 && Math.random() < dt * 0.55) {
          const ang = nearest.yaw + Math.PI * (0.6 + Math.random() * 0.8);
          e.pos.x = nearest.pos.x + Math.sin(ang) * 4.2;
          e.pos.z = nearest.pos.z + Math.cos(ang) * 4.2;
          resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
          e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
        }

        // Ghost temporary invisibility while stalking
        if (e.type === 'ghost' && nearestDist > 4.5 && e.invisibleTimer <= 0 && Math.random() < dt * 0.4) {
          e.invisibleTimer = 2.0;
        }

        // Orc raises shield/axe guard while approaching
        e.blocking = e.type === 'orc' && nearestDist > 3.2 && nearestDist < 8.0;

        // Troll medium-range boulder throw (cooldown-gated, telegraphed)
        if (
          e.type === 'troll' &&
          mem.specialCooldown <= 0 &&
          nearestDist > 5.2 &&
          nearestDist < 13 &&
          Math.random() < dt * 0.7
        ) {
          e.state = 'windup';
          e.attackVariant = 2; // Boulder throw
          e.stateTimer = 0.75;
          mem.windupTotal = e.stateTimer;
          mem.specialCooldown = 4.5;
          continue;
        }

        // Ranged enemies keep their preferred distance instead of firing
        // point-blank: back away when a player closes inside 4m.
        if (e.attackKind === 'ranged' && nearestDist < 4) {
          e.pos.x -= Math.sin(e.yaw) * eSpeed * 0.8 * dt;
          e.pos.z -= Math.cos(e.yaw) * eSpeed * 0.8 * dt;
          if (e.type !== 'ghost') resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
          e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
          continue;
        }

        if (nearestDist <= def.attackRange) {
          e.blocking = false;
          e.state = 'windup';
          e.attackVariant = Math.random() > 0.55 ? 1 : 0;
          e.stateTimer = e.attackKind === 'ranged' ? 0.65 : e.type === 'troll' ? 0.72 : 0.48;
          mem.windupTotal = e.stateTimer;
          mem.kiteTimer = 0;
        } else {
          // Anti-kite: melee enemies gain up to +30% catch-up speed the
          // longer/farther they are kept at range (still below player
          // sprint), so indefinite back-pedalling is not a free win.
          mem.kiteTimer += dt;
          const catchUp =
            e.attackKind === 'ranged'
              ? 1
              : 1 + Math.min(0.3, Math.max(0, nearestDist - def.attackRange) * 0.02 + mem.kiteTimer * 0.015);
          e.pos.x += Math.sin(e.yaw) * eSpeed * catchUp * dt;
          e.pos.z += Math.cos(e.yaw) * eSpeed * catchUp * dt;
          if (e.type !== 'ghost') resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
          e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
        }
      } else if (e.state === 'windup') {
        e.telegraph =
          mem.windupTotal > 0
            ? Math.max(0, Math.min(1, 1 - e.stateTimer / mem.windupTotal))
            : 0;
        // Tracking discipline: enemies turn freely early in the windup but
        // commit to their swing in the final 40%, so a timed side-dodge
        // genuinely escapes the arc.
        if ((e.telegraph ?? 0) < 0.6) {
          e.yaw = toTarget;
        } else {
          const turn = normalizeAngle(toTarget - e.yaw);
          const maxTurn = 1.6 * dt;
          e.yaw += Math.max(-maxTurn, Math.min(maxTurn, turn));
        }
        if (e.stateTimer <= 0) {
          e.telegraph = 0;
          e.state = 'attack';
          e.stateTimer = 0.32;
          e.invisibleTimer = 0;

          // Ranged enemies & special projectile variants
          if (e.type === 'troll' && e.attackVariant === 2) {
            this.projectiles.push({
              id: uid('eproj'),
              ownerId: e.id,
              isEnemy: true,
              kind: 'boulder_throw',
              pos: { x: e.pos.x, y: e.pos.y + 2.0, z: e.pos.z },
              vel: { x: Math.sin(e.yaw) * 14, y: 0, z: Math.cos(e.yaw) * 14 },
              radius: 0.95,
              damage: eDamage,
              ttl: 1.8
            });
          } else if (
            (e.type === 'soul_wraith' && e.attackVariant === 0) ||
            e.type === 'giant_spider' ||
            (e.type === 'ghost' && e.attackVariant === 1)
          ) {
            const pKind =
              e.type === 'soul_wraith'
                ? 'soul_bolt'
                : e.type === 'ghost'
                ? 'ghost_wisp'
                : e.attackVariant === 1
                ? 'web_shot'
                : 'venom_spit';
            this.projectiles.push({
              id: uid('eproj'),
              ownerId: e.id,
              isEnemy: true,
              kind: pKind,
              pos: { x: e.pos.x, y: e.pos.y + 1.2, z: e.pos.z },
              vel: { x: Math.sin(e.yaw) * 14.5, y: 0, z: Math.cos(e.yaw) * 14.5 },
              radius: 0.68,
              damage: eDamage,
              ttl: 2.1
            });
            if (e.type === 'giant_spider' && e.attackVariant === 1) {
              // Spider leap attack forward
              e.pos.x += Math.sin(e.yaw) * 2.4;
              e.pos.z += Math.cos(e.yaw) * 2.4;
              resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
              e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
            }
          } else {
            if (e.attackKind === 'lunge') {
              e.pos.x += Math.sin(e.yaw) * 2.1;
              e.pos.z += Math.cos(e.yaw) * 2.1;
              if (e.type !== 'ghost') resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
              e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
            }
            const hitRadius = e.type === 'troll' && e.attackVariant === 1 ? 4.8 : def.attackRange + 0.7;
            for (const p of this.players) {
              if (p.connected && !p.dead && !p.downed && dist2D(e.pos, p.pos) <= hitRadius) {
                const beforeHp = p.hp;
                this.applyDamageToPlayer(p, eDamage, e.pos, e, {
                  // Spiders poison via venom_spit projectiles (see updateProjectiles).
                  statusKind:
                    e.type === 'ghost' || e.type === 'soul_wraith' ? 'frost' : undefined
                });
                // Soul Wraith life-drain heal
                if (e.type === 'soul_wraith' && p.hp < beforeHp) {
                  e.hp = Math.min(e.maxHp, e.hp + 14);
                }
              }
            }
          }
        }
      } else if (e.state === 'attack') {
        if (e.stateTimer <= 0) {
          e.state = 'recover';
          e.stateTimer = e.type === 'troll' ? 0.95 : 0.7;
        }
      } else if (e.state === 'recover') {
        if (e.stateTimer <= 0) {
          e.state = 'chase';
        }
      }
    }

    // Separation: living enemies gently push apart so packs surround the
    // players instead of stacking into a single overlapping blob.
    for (let i = 0; i < this.enemies.length; i++) {
      const a = this.enemies[i];
      if (a.state === 'dead' || a.state === 'staggered') continue;
      for (let j = i + 1; j < this.enemies.length; j++) {
        const b = this.enemies[j];
        if (b.state === 'dead' || b.state === 'staggered') continue;
        const dx = b.pos.x - a.pos.x;
        const dz = b.pos.z - a.pos.z;
        const d = Math.hypot(dx, dz);
        if (d > 0.001 && d < 1.3) {
          const push = ((1.3 - d) / d) * 0.5 * dt * 2.2;
          a.pos.x -= dx * push;
          a.pos.z -= dz * push;
          b.pos.x += dx * push;
          b.pos.z += dz * push;
          a.pos.y = getTerrainHeight(a.pos.x, a.pos.z);
          b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
        }
      }
    }
  }

  private updateBosses(dt: number) {
    for (const b of this.bosses) {
      if (b.defeated || b.state === 'dead') {
        // Auto-respawn 300s after defeat at rematchLevel+1 (firstKillDone
        // and reduced repeat rewards are preserved in damageBoss).
        if (b.defeated && (b.respawnTimer || 0) > 0) {
          b.respawnTimer = Math.max(0, (b.respawnTimer || 0) - dt);
          if (b.respawnTimer === 0) {
            this.reviveBoss(b, (b.rematchLevel || 0) + 1);
            this.emitEvent({
              kind: 'boss_respawn',
              pos: b.pos,
              title: 'THE LEGEND RETURNS',
              message: `${b.name} has respawned at rematch level ${b.rematchLevel}.`
            });
            this.saveState();
          }
        }
        continue;
      }
      const def = BOSS_DEFS[b.id];

      const playersInArena = this.players.filter(
        (p) =>
          p.connected &&
          !p.dead &&
          !p.downed &&
          dist2D(p.pos, b.arenaCenter) <= b.arenaRadius + 1.5
      );

      if (b.state === 'dormant') {
        if (playersInArena.length > 0) {
          // Scale HP for difficulty + connected player count at fight start.
          const count = Math.max(1, this.connectedAlive().length);
          b.maxHp = this.scaledBossMaxHp(b, count);
          b.hp = b.maxHp;
          this.aiFor(this.bossAi, b.id).scaledPlayers = count;
          b.state = 'intro';
          b.stateTimer = 2.4;
          if (!b.introShown) {
            b.introShown = true;
            this.emitEvent({
              kind: 'boss_intro',
              pos: b.pos,
              title: def.name,
              message: `${def.title} — ${def.loreIntro}`
            });
          }
        }
        continue;
      }

      const mem = this.aiFor(this.bossAi, b.id);
      if (mem.poiseTimer > 0) mem.poiseTimer = Math.max(0, mem.poiseTimer - dt);
      if (mem.specialCooldown > 0) mem.specialCooldown = Math.max(0, mem.specialCooldown - dt);
      if (mem.teleportCooldown > 0) mem.teleportCooldown = Math.max(0, mem.teleportCooldown - dt);
      // Partner joined mid-fight: scale remaining HP up to co-op values.
      const aliveCount = this.connectedAlive().length;
      if (aliveCount >= 2 && mem.scaledPlayers === 1 && b.state !== 'intro') {
        const newMax = this.scaledBossMaxHp(b, 2);
        const ratio = b.maxHp > 0 ? b.hp / b.maxHp : 1;
        b.maxHp = newMax;
        b.hp = Math.max(1, Math.round(newMax * ratio));
        mem.scaledPlayers = 2;
      } else if (mem.scaledPlayers === 0) {
        mem.scaledPlayers = Math.max(1, aliveCount);
      }
      if (b.stateTimer > 0) b.stateTimer = Math.max(0, b.stateTimer - dt);
      if (b.state !== 'staggered' && b.stagger > 0) {
        b.stagger = Math.max(0, b.stagger - dt * (b.maxStagger * 0.045 + 1.5));
      }
      if (b.state !== 'windup') b.telegraph = 0;

      if (b.state === 'intro') {
        if (b.stateTimer <= 0) b.state = 'chase';
        continue;
      }

      if (playersInArena.length === 0) {
        // Check if anyone is just outside watching; only reset if everyone is far away
        const anyClose = this.players.some(
          (p) => p.connected && !p.dead && !p.downed && dist2D(p.pos, b.arenaCenter) < b.arenaRadius + 10
        );
        if (!anyClose) {
          b.state = 'dormant';
          b.maxHp = this.scaledBossMaxHp(b, Math.max(1, this.connectedAlive().length));
          b.hp = b.maxHp;
          b.stagger = 0;
          b.phase = 1;
          b.enraged = false;
          b.telegraph = 0;
          b.targetPlayerId = null;
          this.bossAi.delete(b.id);
          this.entityStatus.delete(b.id);
          this.enemies = this.enemies.filter((e) => !e.id.startsWith(`add_${b.id}_`));
          b.pos = { ...b.arenaCenter };
        }
        continue;
      }

      if (b.state === 'staggered') {
        if (b.stateTimer <= 0) {
          b.stagger = 0;
          b.state = 'chase';
        }
        continue;
      }

      // Pick target player
      let target = playersInArena[0];
      let bestDist = dist2D(b.pos, target.pos);
      for (const p of playersInArena) {
        const d = dist2D(b.pos, p.pos);
        if (d < bestDist) {
          bestDist = d;
          target = p;
        }
      }
      // Stick to the current target unless the partner is much closer, so
      // the boss commits to a soul instead of ping-ponging every tick.
      if (b.targetPlayerId && b.targetPlayerId !== target.id) {
        const current = playersInArena.find((pl) => pl.id === b.targetPlayerId);
        if (current) {
          const curDist = dist2D(b.pos, current.pos);
          if (curDist < bestDist + 5) {
            target = current;
            bestDist = curDist;
          }
        }
      }
      b.targetPlayerId = target.id;
      const toTarget = Math.atan2(target.pos.x - b.pos.x, target.pos.z - b.pos.z);

      if (b.state === 'chase') {
        b.yaw = toTarget;
        const engageRange =
          b.id === 'queen_of_shadows' || b.id === 'drowned_choirmaster'
            ? 11.5
            : b.id === 'thornmother'
              ? 4.6
              : 4.2;
        // Anti-kite: target held beyond 18m for over 4s earns a ranged punish.
        if (bestDist > 18) mem.kiteTimer += dt;
        else mem.kiteTimer = Math.max(0, mem.kiteTimer - dt * 2);

        // Drowned Choirmaster blinks to a ring around its target.
        if (
          b.id === 'drowned_choirmaster' &&
          mem.teleportCooldown <= 0 &&
          (bestDist < 5 || bestDist > 14)
        ) {
          mem.teleportCooldown = 6;
          const ang = Math.atan2(b.pos.x - target.pos.x, b.pos.z - target.pos.z) + Math.PI * 0.75;
          b.pos.x = target.pos.x + Math.sin(ang) * 8;
          b.pos.z = target.pos.z + Math.cos(ang) * 8;
          this.clampBossToArena(b);
          b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
          b.yaw = Math.atan2(target.pos.x - b.pos.x, target.pos.z - b.pos.z);
          this.emitEvent({ kind: 'parry_spark', pos: b.pos, title: 'CHOIR BLINK' });
        }

        if (mem.kiteTimer > 4 && mem.specialCooldown <= 0) {
          mem.kiteTimer = 0;
          mem.specialCooldown = 7;
          mem.comboCount = 0;
          b.state = 'windup';
          b.currentAttack = 'kite_punish';
          b.stateTimer = 0.9;
          mem.windupTotal = b.stateTimer;
          b.telegraph = 0;
        } else if (mem.pendingSpecial && bestDist <= engageRange + 4) {
          // Phase-transition signature attack, with a long readable tell.
          mem.pendingSpecial = false;
          mem.comboCount = 0;
          this.chooseBossAttack(b, bestDist, true);
        } else if (bestDist <= engageRange) {
          mem.kiteTimer = 0;
          mem.comboCount = 0;
          this.chooseBossAttack(b, bestDist, false);
        } else {
          const catchUp = 1 + Math.min(0.35, Math.max(0, bestDist - engageRange) * 0.025);
          const frostSlow = this.entityStatus.get(b.id)?.kind === 'frost' ? 0.65 : 1;
          const speed =
            def.speed *
            this.diff().enemySpeed *
            (b.phase >= 2 ? 1.18 : 1.0) *
            (b.enraged ? 1.25 : 1) *
            catchUp *
            frostSlow;
          b.pos.x += Math.sin(b.yaw) * speed * dt;
          b.pos.z += Math.cos(b.yaw) * speed * dt;
          this.clampBossToArena(b);
          b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
        }
      } else if (b.state === 'windup') {
        b.telegraph =
          mem.windupTotal > 0
            ? Math.max(0, Math.min(1, 1 - b.stateTimer / mem.windupTotal))
            : 0;
        // Commit late in the windup (see enemy tracking discipline).
        if ((b.telegraph ?? 0) < 0.55) {
          b.yaw = toTarget;
        } else {
          const turn = normalizeAngle(toTarget - b.yaw);
          const maxTurn = 1.1 * dt;
          b.yaw += Math.max(-maxTurn, Math.min(maxTurn, turn));
        }
        if (b.stateTimer <= 0) {
          b.telegraph = 0;
          this.executeBossAttack(b, playersInArena);
        }
      } else if (b.state === 'attack') {
        if (b.stateTimer <= 0) {
          b.state = 'recover';
          b.stateTimer = b.phase === 3 ? 0.55 : 0.85;
        }
      } else if (b.state === 'recover') {
        if (b.stateTimer <= 0) {
          if (mem.pendingCombo && playersInArena.length > 0) {
            mem.pendingCombo = false;
            mem.comboCount += 1;
            this.chooseBossAttack(b, bestDist, false, true);
          } else {
            b.state = 'chase';
          }
        }
      }
    }
  }

  /** Hard-clamp a boss inside its arena (chase, pounce, knockback-safe). */
  private clampBossToArena(b: BossState) {
    const fromCenter = dist2D(b.pos, b.arenaCenter);
    const maxR = Math.max(1, b.arenaRadius - 1.5);
    if (fromCenter > maxR) {
      const scale = maxR / fromCenter;
      b.pos.x = b.arenaCenter.x + (b.pos.x - b.arenaCenter.x) * scale;
      b.pos.z = b.arenaCenter.z + (b.pos.z - b.arenaCenter.z) * scale;
    }
  }

  /**
   * Pick the next attack. `signature` forces the boss's identity special
   * (phase transition / anti-kite) with a longer telegraph. Normal picks
   * avoid repeating the same attack three times running; phase 3 winds up
   * slightly faster but never below a readable 0.5s tell.
   */
  private chooseBossAttack(b: BossState, targetDist: number, signature: boolean, isCombo = false) {
    const mem = this.aiFor(this.bossAi, b.id);
    b.state = 'windup';
    const r = Math.random();
    if (signature) {
      b.currentAttack =
        b.id === 'queen_of_shadows'
          ? b.phase >= 3
            ? 'constellation_rain'
            : 'void_orb_volley'
          : b.id === 'ashen_warden'
            ? 'fire_wave'
            : b.id === 'hollow_beast'
              ? targetDist > 7
                ? 'shadow_pounce'
                : 'howl_barrage'
              : b.id === 'thornmother'
                ? 'root_zones'
                : b.id === 'drowned_choirmaster'
                  ? b.phase >= 3
                    ? 'choir_volley'
                    : 'frost_orbs'
                  : b.phase >= 3
                    ? 'cataclysm_slam'
                    : 'crimson_wave';
      b.stateTimer = 0.95;
    } else if (b.id === 'queen_of_shadows') {
      b.currentAttack = targetDist < 4.5 && r < 0.45 ? 'eclipse_nova' : b.phase >= 2 && r > 0.65 ? 'constellation_rain' : 'void_orb_volley';
      b.stateTimer = 0.72;
    } else if (b.id === 'drowned_choirmaster') {
      b.currentAttack =
        targetDist < 5 && r < 0.4
          ? 'frost_nova'
          : b.phase >= 2 && r > 0.62
            ? 'choir_volley'
            : r > 0.82
              ? 'teleport_strike'
              : 'frost_orbs';
      b.stateTimer = b.currentAttack === 'frost_nova' ? 0.8 : 0.7;
    } else if (b.id === 'thornmother') {
      b.currentAttack =
        b.phase >= 2 && r > 0.66
          ? 'root_zones'
          : targetDist > 6 && r > 0.45
            ? 'thorn_volley'
            : r > 0.5
              ? 'root_lunge'
              : 'thorn_sweep';
      b.stateTimer = b.currentAttack === 'root_zones' ? 0.9 : 0.62;
    } else if (b.id === 'ashen_warden') {
      b.currentAttack = b.phase >= 2 && r > 0.6 ? 'fire_wave' : r > 0.45 ? 'overhead_slam' : 'cinder_sweep';
      b.stateTimer = b.currentAttack === 'overhead_slam' ? 0.85 : 0.65;
    } else if (b.id === 'hollow_beast') {
      b.currentAttack = b.phase >= 2 && r > 0.62 ? 'howl_barrage' : r > 0.5 ? 'shadow_pounce' : 'feral_claw';
      b.stateTimer = 0.6;
    } else {
      // Fallen King
      b.currentAttack =
        b.phase === 3 && r > 0.65
          ? 'cataclysm_slam'
          : b.phase >= 2 && r > 0.45
          ? 'crimson_wave'
          : 'imperial_cleave';
      b.stateTimer = b.currentAttack === 'cataclysm_slam' ? 0.92 : 0.68;
    }

    if (!signature && b.currentAttack === mem.lastAttack && mem.repeatCount >= 2) {
      // Break monotony with the boss's basic strike.
      b.currentAttack =
        b.id === 'queen_of_shadows'
          ? 'void_orb_volley'
          : b.id === 'drowned_choirmaster'
            ? 'frost_orbs'
            : b.id === 'thornmother'
              ? 'thorn_sweep'
              : b.id === 'ashen_warden'
                ? 'cinder_sweep'
                : b.id === 'hollow_beast'
                  ? 'feral_claw'
                  : 'imperial_cleave';
    }
    if (b.currentAttack === mem.lastAttack) mem.repeatCount += 1;
    else {
      mem.lastAttack = b.currentAttack;
      mem.repeatCount = 1;
    }

    if (b.phase === 3 && !signature) {
      b.stateTimer = Math.max(0.5, b.stateTimer * 0.88);
    }
    if (isCombo) {
      // Combo follow-ups telegraph a little faster, never unreadably so.
      b.stateTimer = Math.max(0.45, b.stateTimer * 0.85);
    }
    mem.windupTotal = b.stateTimer;
    b.telegraph = 0;
  }

  private executeBossAttack(b: BossState, playersInArena: PlayerState[]) {
    const def = BOSS_DEFS[b.id];
    const mem = this.aiFor(this.bossAi, b.id);
    const phaseMult = b.phase === 1 ? 1.0 : b.phase === 2 ? 1.15 : 1.3;
    const dmgMult =
      phaseMult *
      this.diff().bossDamage *
      (b.enraged ? 1.25 : 1) *
      (1 + (b.rematchLevel || 0) * 0.08);
    b.state = 'attack';
    b.stateTimer = 0.38;
    const atk = b.currentAttack;

    // Phase combos: basic strikes may chain into a follow-up in phase 2+.
    const comboCap = b.phase >= 3 ? 2 : b.phase >= 2 ? 1 : 0;
    const rangedAtk = [
      'void_orb_volley', 'constellation_rain', 'fire_wave', 'crimson_wave',
      'howl_barrage', 'thorn_volley', 'root_zones', 'frost_orbs',
      'choir_volley', 'kite_punish'
    ].includes(atk);
    if (!rangedAtk && mem.comboCount < comboCap && Math.random() < 0.5) {
      mem.pendingCombo = true;
    }

    const spawnProj = (ang: number, kind: ProjectileState['kind'], speed: number, mult: number) => {
      this.projectiles.push({
        id: uid('bproj'),
        ownerId: b.id,
        isEnemy: true,
        kind,
        pos: { x: b.pos.x, y: b.pos.y + 2.0, z: b.pos.z },
        vel: { x: Math.sin(ang) * speed, y: 0, z: Math.cos(ang) * speed },
        radius: 0.9,
        damage: Math.round(def.damage * mult * dmgMult),
        ttl: 2.6
      });
    };

    if (atk === 'kite_punish') {
      // Anti-kite ranged punish, flavour per boss.
      const kind: ProjectileState['kind'] =
        b.id === 'thornmother' ? 'venom_spit'
        : b.id === 'ashen_warden' || b.id === 'fallen_king' ? 'fire_wave'
        : b.id === 'drowned_choirmaster' ? 'soul_bolt'
        : 'shadow_orb';
      for (let i = -1; i <= 1; i++) spawnProj(b.yaw + i * 0.14, kind, 19, 0.95);
      return;
    }

    if (atk === 'void_orb_volley' || atk === 'constellation_rain' || atk === 'frost_orbs' || atk === 'choir_volley') {
      const count =
        atk === 'constellation_rain' || atk === 'choir_volley' ? 5 : b.phase >= 3 ? 4 : 3;
      const spread = 0.24;
      for (let i = 0; i < count; i++) {
        const ang = b.yaw + (i - (count - 1) / 2) * spread;
        spawnProj(ang, atk.startsWith('frost') || atk === 'choir_volley' ? 'soul_bolt' : 'shadow_orb', 15, 0.85);
      }
      return;
    }

    if (atk === 'thorn_volley') {
      const count = b.phase >= 3 ? 6 : 4;
      for (let i = 0; i < count; i++) {
        spawnProj(b.yaw + (i - (count - 1) / 2) * 0.2, 'venom_spit', 16, 0.8);
      }
      return;
    }

    if (atk === 'root_zones') {
      // Delayed poison root bursts under each player (1.1s to escape).
      for (const pl of playersInArena) {
        const zonePos = { x: pl.pos.x, y: getTerrainHeight(pl.pos.x, pl.pos.z), z: pl.pos.z };
        this.rootZones.push({
          pos: zonePos,
          radius: 3,
          timer: 1.1,
          damage: Math.round(def.damage * 0.9 * dmgMult)
        });
        this.emitEvent({ kind: 'marker', pos: zonePos, title: 'danger', message: 'Roots stir beneath you!' });
      }
      return;
    }

    if (atk === 'fire_wave' || atk === 'crimson_wave' || atk === 'howl_barrage') {
      const count = b.phase >= 3 ? 6 : 4;
      for (let i = 0; i < count; i++) {
        const ang = b.yaw + (i / count) * Math.PI * 2;
        spawnProj(ang, atk === 'howl_barrage' ? 'venom_spit' : 'fire_wave', 13.5, 0.9);
      }
      return;
    }

    // Melee / Slam / Pounce / Lunge / Teleport-strike
    if (atk === 'shadow_pounce' || atk === 'root_lunge') {
      b.pos.x += Math.sin(b.yaw) * 4.5;
      b.pos.z += Math.cos(b.yaw) * 4.5;
      this.clampBossToArena(b);
      b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
    }
    if (atk === 'teleport_strike' && playersInArena.length > 0) {
      const target = playersInArena.reduce((a, c) =>
        dist2D(b.pos, c.pos) < dist2D(b.pos, a.pos) ? c : a
      );
      const behind = target.yaw + Math.PI;
      b.pos.x = target.pos.x + Math.sin(behind) * 2.6;
      b.pos.z = target.pos.z + Math.cos(behind) * 2.6;
      this.clampBossToArena(b);
      b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
      b.yaw = Math.atan2(target.pos.x - b.pos.x, target.pos.z - b.pos.z);
      this.emitEvent({ kind: 'parry_spark', pos: b.pos, title: 'CHOIR BLINK' });
    }

    const hitRadius =
      atk === 'cataclysm_slam' || atk === 'eclipse_nova' || atk === 'frost_nova'
        ? 7.2
        : atk === 'overhead_slam'
        ? 5.5
        : 4.8;
    const hitArc =
      atk === 'cataclysm_slam' || atk === 'eclipse_nova' || atk === 'frost_nova'
        ? Math.PI * 2
        : 2.3;
    const statusKind: StatusEffectKind | undefined =
      b.id === 'thornmother' ? 'poison'
      : b.id === 'drowned_choirmaster' || b.id === 'queen_of_shadows' ? 'frost'
      : b.id === 'ashen_warden' ? 'burn'
      : undefined;

    for (const p of playersInArena) {
      const d = dist2D(b.pos, p.pos);
      if (d <= hitRadius) {
        const toP = Math.atan2(p.pos.x - b.pos.x, p.pos.z - b.pos.z);
        if (angleDiff(b.yaw, toP) <= hitArc / 2 || d < 2.2) {
          this.applyDamageToPlayer(p, Math.round(def.damage * dmgMult), b.pos, undefined, {
            attackerBoss: b,
            statusKind
          });
        }
      }
    }
  }

  /** Burn/frost/poison on enemies & bosses (player status ticks in updatePlayers). */
  private tickEntityStatus(dt: number) {
    for (const [id, st] of [...this.entityStatus.entries()]) {
      st.remaining -= dt;
      st.tick += dt;
      if (st.remaining <= 0) {
        this.entityStatus.delete(id);
        continue;
      }
      if (st.tick < 1) continue;
      st.tick = 0;
      const attacker = this.players.find((pl) => pl.id === st.attackerId) || this.players[0];
      if (!attacker) continue;
      const dps = st.kind === 'burn' ? 7 : st.kind === 'poison' ? 5 : 0;
      if (dps <= 0) continue;
      const enemy = this.enemies.find((e) => e.id === id && e.state !== 'dead');
      if (enemy) {
        // Direct tick damage (no re-applying burn, no knockback).
        enemy.hp = Math.max(0, enemy.hp - dps);
        this.emitEvent({ kind: 'damage_number', pos: { x: enemy.pos.x, y: enemy.pos.y + 1.6, z: enemy.pos.z }, value: dps });
        if (enemy.hp <= 0) this.damageEnemy(attacker, enemy, 0, 0, 0);
        continue;
      }
      const boss = this.bosses.find((b) => b.id === id && !b.defeated && b.state !== 'dormant');
      if (boss) {
        boss.hp = Math.max(0, boss.hp - dps);
        this.gainBond(dps / 12);
        this.emitEvent({ kind: 'damage_number', pos: { x: boss.pos.x, y: boss.pos.y + 2.6, z: boss.pos.z }, value: dps });
        if (boss.hp <= 0) this.damageBoss(attacker, boss, 0, 0);
      }
    }
  }

  private updateProjectiles(dt: number) {
    const alive: ProjectileState[] = [];
    for (const proj of this.projectiles) {
      proj.ttl -= dt;
      if (proj.ttl <= 0) continue;
      proj.pos.x += proj.vel.x * dt;
      proj.pos.y += proj.vel.y * dt;
      proj.pos.z += proj.vel.z * dt;

      let hit = false;
      if (proj.isEnemy) {
        for (const p of this.players) {
          if (!p.connected || p.dead || p.downed) continue;
          if (dist3D(proj.pos, { x: p.pos.x, y: p.pos.y + 1.0, z: p.pos.z }) <= proj.radius + 0.65) {
            const statusKind: StatusEffectKind | undefined =
              proj.kind === 'venom_spit' || proj.ownerId === 'thornmother' ? 'poison'
              : proj.ownerId === 'drowned_choirmaster' || proj.ownerId === 'queen_of_shadows' ||
                  proj.kind === 'ghost_wisp' ? 'frost'
              : proj.kind === 'fire_wave' || proj.ownerId === 'ashen_warden' ? 'burn'
              : undefined;
            const ownerBoss = this.bosses.find((bb) => bb.id === proj.ownerId);
            this.applyDamageToPlayer(p, proj.damage, proj.pos, undefined, {
              statusKind,
              attackerBoss: ownerBoss
            });
            hit = true;
            break;
          }
        }
      } else {
        const attacker = this.players.find((p) => p.id === proj.ownerId);
        if (attacker) {
          for (const e of this.enemies) {
            if (e.state === 'dead') continue;
            if (dist3D(proj.pos, { x: e.pos.x, y: e.pos.y + 1.0, z: e.pos.z }) <= proj.radius + 0.85) {
              this.damageEnemy(attacker, e, proj.damage, proj.kind === 'astral_comet' ? 35 : 16);
              hit = true;
              break;
            }
          }
          if (!hit) {
            for (const b of this.bosses) {
              if (b.defeated || b.state === 'dormant' || b.state === 'dead') continue;
              if (dist3D(proj.pos, { x: b.pos.x, y: b.pos.y + 1.8, z: b.pos.z }) <= proj.radius + 1.65) {
                this.damageBoss(attacker, b, proj.damage, proj.kind === 'astral_comet' ? 42 : 18);
                hit = true;
                break;
              }
            }
          }
        }
      }

      if (!hit) {
        alive.push(proj);
      }
    }
    this.projectiles = alive;
  }
}

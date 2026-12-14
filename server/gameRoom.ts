import { Server } from 'socket.io';
import {
  AnimState,
  ArmorId,
  BossState,
  CharacterAppearance,
  ChestState,
  CollectibleState,
  CombatActionType,
  CoopDoorState,
  EmoteType,
  EnemyState,
  PlayerMoveInput,
  PlayerState,
  PlayerStats,
  ProjectileState,
  RoomSnapshot,
  ShrineState,
  TrapState,
  Vec3,
  WeaponId,
  WorldEventPacket
} from '../shared/types.js';
import {
  ARMORS,
  BOSS_DEFS,
  CLASSES,
  computeMaxHp,
  computeMaxMana,
  computeMaxStamina,
  ENEMY_DEFS,
  WEAPONS
} from '../shared/gameData.js';
import {
  createInitialBosses,
  createInitialChests,
  createInitialCollectibles,
  createInitialCoopDoors,
  createInitialEnemies,
  createInitialShrines,
  createInitialTraps,
  getTerrainHeight,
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

  private socketToPlayer: Map<string, SocketBinding> = new Map();
  private tickHandle: NodeJS.Timeout | null = null;
  private lastTickTime = Date.now();
  private tickCounter = 0;

  constructor(roomCode: string, io: Server, store: RoomStore, saved?: PersistedRoomData) {
    this.roomCode = roomCode.toUpperCase();
    this.io = io;
    this.store = store;

    if (saved) {
      this.createdAt = saved.createdAt;
      this.players = saved.players.map((p) => ({
        ...p,
        connected: false,
        velY: 0
      }));
      this.bosses = saved.bosses.map((b) => ({
        ...b,
        state: b.defeated ? 'dead' : 'dormant',
        targetPlayerId: null
      }));
      this.shrines = saved.shrines;
      this.chests = saved.chests;
      this.collectibles = saved.collectibles;
      this.coopDoors = saved.coopDoors;
      this.sharedLastShrineId = saved.sharedLastShrineId || 'shrine_awakening';
    } else {
      this.createdAt = Date.now();
      this.bosses = createInitialBosses();
      this.shrines = createInitialShrines();
      this.chests = createInitialChests();
      this.collectibles = createInitialCollectibles();
      this.coopDoors = createInitialCoopDoors();
    }

    this.enemies = createInitialEnemies();
    this.traps = createInitialTraps();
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
      sharedLastShrineId: this.sharedLastShrineId
    });
  }

  public joinPlayer(
    socketId: string,
    playerToken: string,
    appearance: CharacterAppearance
  ): { ok: true; player: PlayerState } | { ok: false; error: string } {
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
      existing.appearance = appearance;
      // Ensure starting weapon/armor from chosen class if freshly customized
      const cls = CLASSES[appearance.classId];
      if (!existing.unlockedWeapons.includes(cls.startingWeapon)) {
        existing.unlockedWeapons.push(cls.startingWeapon);
      }
      if (!existing.unlockedArmors.includes(appearance.armorPreset)) {
        existing.unlockedArmors.push(appearance.armorPreset);
      }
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
      stats,
      equippedWeapon: cls.startingWeapon,
      equippedArmor: appearance.armorPreset,
      unlockedWeapons: [cls.startingWeapon],
      unlockedArmors,
      weaponUpgrades: { [cls.startingWeapon]: 0 },
      potions: 4,
      maxPotions: 4,
      emberShards: 1,
      blocking: false,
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
    }
    this.socketToPlayer.delete(socketId);
    this.saveState();
  }

  public handleMoveInput(socketId: string, input: PlayerMoveInput) {
    const binding = this.socketToPlayer.get(socketId);
    if (!binding) return;
    binding.input = input;
  }

  public handlePing(socketId: string, pingMs: number) {
    const p = this.getPlayerBySocket(socketId);
    if (p) p.pingMs = Math.max(0, Math.min(999, Math.round(pingMs)));
  }

  private getPlayerBySocket(socketId: string): PlayerState | undefined {
    const b = this.socketToPlayer.get(socketId);
    if (!b) return undefined;
    return this.players.find((p) => p.id === b.playerId);
  }

  private emitEvent(ev: Omit<WorldEventPacket, 'id'>) {
    this.io.to(this.roomCode).emit('world_event', {
      id: uid('ev'),
      ...ev
    });
  }

  public handleCombatAction(socketId: string, action: CombatActionType, aimYaw?: number) {
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;

    if (typeof aimYaw === 'number' && !Number.isNaN(aimYaw)) {
      p.yaw = aimYaw;
    }

    if (action === 'use_potion') {
      if (p.potions > 0 && p.hp < p.maxHp) {
        p.potions -= 1;
        const heal = Math.round(p.maxHp * 0.48);
        p.hp = Math.min(p.maxHp, p.hp + heal);
        p.mana = Math.min(p.maxMana, p.mana + 18);
        this.emitEvent({ kind: 'damage_number', pos: p.pos, value: heal, isHeal: true });
      }
      return;
    }

    if (action === 'eternal_bond') {
      this.tryActivateEternalBond(p);
      return;
    }

    // Cannot interrupt an active attack or hitstun unless dodging out of recovery
    const lockedStates: AnimState[] = ['attack1', 'attack2', 'attack3', 'heavy', 'special', 'dodge', 'hit'];
    if (lockedStates.includes(p.animState) && p.animTimer > 0.14) {
      return;
    }

    const weapon = WEAPONS[p.equippedWeapon];

    if (action === 'dodge') {
      if (p.stamina < 16) return;
      p.stamina -= 16;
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
      if (p.stamina < weapon.lightStamina) return;
      p.stamina -= weapon.lightStamina;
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

    if (action === 'heavy_attack') {
      if (p.stamina < weapon.heavyStamina) return;
      p.stamina -= weapon.heavyStamina;
      p.blocking = false;
      p.comboStep = 0;
      p.animState = weapon.isRanged ? 'cast' : 'heavy';
      p.animTimer = weapon.heavyDuration;

      if (!weapon.isRanged) {
        p.pos.x += Math.sin(p.yaw) * 0.9;
        p.pos.z += Math.cos(p.yaw) * 0.9;
        resolveWorldCollisions(p.pos, 0.55, this.coopDoors);
        this.performMeleeHit(
          p,
          weapon.heavyMultiplier,
          weapon.staggerDamage * 1.75,
          weapon.range + 0.5,
          weapon.arcRadians + 0.4
        );
        if (p.equippedWeapon === 'moonlit_blade') {
          this.spawnPlayerProjectile(p, 'lunar_arc', this.computeWeaponDamage(p, 1.15));
        }
      } else {
        this.spawnPlayerProjectile(p, 'astral_comet', this.computeWeaponDamage(p, weapon.heavyMultiplier));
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
    return Math.round(raw * bondBonus);
  }

  private performMeleeHit(
    p: PlayerState,
    dmgMult: number,
    staggerAmount: number,
    range: number,
    arc: number
  ) {
    const baseDmg = this.computeWeaponDamage(p, dmgMult);

    for (const e of this.enemies) {
      if (e.state === 'dead') continue;
      const d = dist2D(p.pos, e.pos);
      if (d > range) continue;
      const toEnemy = Math.atan2(e.pos.x - p.pos.x, e.pos.z - p.pos.z);
      if (angleDiff(p.yaw, toEnemy) <= arc / 2 || d < 1.35) {
        this.damageEnemy(p, e, baseDmg, staggerAmount);
      }
    }

    for (const b of this.bosses) {
      if (b.defeated || b.state === 'dormant' || b.state === 'dead') continue;
      const d = dist2D(p.pos, b.pos);
      if (d > range + 1.4) continue;
      const toBoss = Math.atan2(b.pos.x - p.pos.x, b.pos.z - p.pos.z);
      if (angleDiff(p.yaw, toBoss) <= arc / 2 || d < 2.2) {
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

  private damageEnemy(attacker: PlayerState, e: EnemyState, dmg: number, staggerDmg: number) {
    let finalDmg = dmg;
    let isCrit = false;
    if (e.state === 'staggered') {
      finalDmg = Math.round(dmg * 1.85);
      isCrit = true;
      e.stagger = 0;
      e.state = 'recover';
      e.stateTimer = 0.5;
    } else {
      e.stagger += staggerDmg;
      if (e.stagger >= e.maxStagger) {
        e.stagger = e.maxStagger;
        e.state = 'staggered';
        e.stateTimer = 2.6;
        this.emitEvent({ kind: 'critical_hit', pos: e.pos, message: 'STAGGERED!' });
      }
    }

    e.hp = Math.max(0, e.hp - finalDmg);
    e.targetPlayerId = attacker.id;
    this.emitEvent({
      kind: 'damage_number',
      pos: { x: e.pos.x, y: e.pos.y + 1.6, z: e.pos.z },
      value: finalDmg,
      isCrit
    });

    if (e.hp <= 0) {
      e.state = 'dead';
      e.respawnTimer = 85;
      const def = ENEMY_DEFS[e.type];
      this.grantTeamXp(def.xpReward);
      if (Math.random() < 0.25) {
        for (const pl of this.players) {
          if (pl.connected && !pl.dead) {
            pl.emberShards += 1;
          }
        }
        this.emitEvent({ kind: 'loot_found', pos: e.pos, message: '+1 Ember Shard dropped!' });
      }
    }
  }

  private damageBoss(attacker: PlayerState, b: BossState, dmg: number, staggerDmg: number) {
    if (b.state === 'intro') return;
    let finalDmg = dmg;
    let isCrit = false;
    if (b.state === 'staggered') {
      finalDmg = Math.round(dmg * 1.75);
      isCrit = true;
      b.stagger = 0;
      b.state = 'recover';
      b.stateTimer = 0.7;
    } else {
      b.stagger += staggerDmg;
      if (b.stagger >= b.maxStagger) {
        b.stagger = b.maxStagger;
        b.state = 'staggered';
        b.stateTimer = 2.8;
        this.emitEvent({ kind: 'critical_hit', pos: b.pos, message: `${b.name} STAGGERED!` });
      }
    }

    b.hp = Math.max(0, b.hp - finalDmg);
    b.targetPlayerId = attacker.id;

    // Phase transitions
    const hpRatio = b.hp / b.maxHp;
    if (hpRatio <= 0.3 && b.phase < 3) {
      b.phase = 3;
      this.emitEvent({ kind: 'toast', title: b.name, message: 'Phase III: Unleashes Abyssal Fury!' });
    } else if (hpRatio <= 0.6 && b.phase < 2) {
      b.phase = 2;
      this.emitEvent({ kind: 'toast', title: b.name, message: 'Phase II: Stance Shattered — Attacks Intensify!' });
    }

    this.emitEvent({
      kind: 'damage_number',
      pos: { x: b.pos.x, y: b.pos.y + 2.6, z: b.pos.z },
      value: finalDmg,
      isCrit
    });

    if (b.hp <= 0 && !b.defeated) {
      b.defeated = true;
      b.state = 'dead';
      b.stateTimer = 4.0;
      const def = BOSS_DEFS[b.id];
      this.grantTeamXp(def.xpReward);
      const rewardLabels: string[] = [`+${def.xpReward} XP`, '+2 Ember Shards'];

      for (const pl of this.players) {
        pl.emberShards += 2;
        pl.potions = pl.maxPotions;
        pl.hp = pl.maxHp;
        if (def.rewardWeapon && !pl.unlockedWeapons.includes(def.rewardWeapon)) {
          pl.unlockedWeapons.push(def.rewardWeapon);
        }
        if (def.rewardArmor && !pl.unlockedArmors.includes(def.rewardArmor)) {
          pl.unlockedArmors.push(def.rewardArmor);
        }
      }
      if (def.rewardWeapon) rewardLabels.push(WEAPONS[def.rewardWeapon].name);
      if (def.rewardArmor) rewardLabels.push(ARMORS[def.rewardArmor].name);

      this.emitEvent({
        kind: 'boss_victory',
        pos: b.pos,
        title: `${def.name} VANQUISHED`,
        message: `Two Souls Triumphant — Rewards: ${rewardLabels.join(' • ')}`
      });
      this.saveState();
    }
  }

  private grantTeamXp(amount: number) {
    for (const pl of this.players) {
      if (!pl.connected) continue;
      pl.xp += amount;
      while (pl.xp >= pl.xpToNext) {
        pl.xp -= pl.xpToNext;
        pl.level += 1;
        pl.skillPoints += 1;
        pl.xpToNext = Math.round(pl.xpToNext * 1.28 + 40);
        pl.maxHp = computeMaxHp(pl.stats, pl.level);
        pl.hp = pl.maxHp;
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
      (o) => o.id !== p.id && o.downed && dist2D(p.pos, o.pos) < 3.4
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
          if (!pl.dead) {
            pl.hp = pl.maxHp;
            pl.mana = pl.maxMana;
            pl.stamina = pl.maxStamina;
            pl.potions = pl.maxPotions;
          }
        }
        // Respawn non-boss enemies like a Soulslike bonfire
        for (const e of this.enemies) {
          const def = ENEMY_DEFS[e.type];
          e.hp = def.maxHp;
          e.stagger = 0;
          e.state = 'patrol';
          e.pos = { ...e.spawnPos };
        }
        this.emitEvent({
          kind: 'shrine_lit',
          pos: shrine.pos,
          title: firstLit ? 'ETERNAL SHRINE KINDLED' : 'RESTED AT SHRINE',
          message: `${shrine.name} — Health, Mana, and Crimson Potions restored.`
        });
        this.saveState();
        return;
      }
    }

    // 3. Treasure Chests
    for (const chest of this.chests) {
      if (!chest.opened && dist2D(p.pos, chest.pos) < 3.5) {
        chest.opened = true;
        for (const pl of this.players) {
          if (chest.rewardType === 'weapon') {
            const w = chest.rewardId as WeaponId;
            if (!pl.unlockedWeapons.includes(w)) pl.unlockedWeapons.push(w);
          } else if (chest.rewardType === 'armor') {
            const a = chest.rewardId as ArmorId;
            if (!pl.unlockedArmors.includes(a)) pl.unlockedArmors.push(a);
          } else if (chest.rewardType === 'potion_upgrade') {
            pl.maxPotions += 1;
            pl.potions = pl.maxPotions;
          } else {
            pl.emberShards += 2;
          }
        }
        this.emitEvent({
          kind: 'loot_found',
          pos: chest.pos,
          title: 'TREASURE DISCOVERED',
          message: `Shared Loot Unlocked: ${chest.rewardLabel}`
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
          for (const pl of this.players) pl.emberShards += 1;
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
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.dead || p.downed) return;
    p.animState =
      emote === 'wave' ? 'emote_wave' : emote === 'sit' ? 'emote_sit' : 'emote_point';
    p.animTimer = emote === 'sit' ? 4.5 : 1.8;
  }

  public handleEquipItem(socketId: string, kind: 'weapon' | 'armor', itemId: string) {
    const p = this.getPlayerBySocket(socketId);
    if (!p) return;
    if (kind === 'weapon' && p.unlockedWeapons.includes(itemId as WeaponId)) {
      p.equippedWeapon = itemId as WeaponId;
    } else if (kind === 'armor' && p.unlockedArmors.includes(itemId as ArmorId)) {
      p.equippedArmor = itemId as ArmorId;
    }
    this.saveState();
  }

  public handleUpgradeWeapon(socketId: string, weaponId: WeaponId) {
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
    const p = this.getPlayerBySocket(socketId);
    if (!p || p.skillPoints <= 0) return;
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
    const dt = Math.min(0.1, (now - this.lastTickTime) / 1000);
    this.lastTickTime = now;
    this.tickCounter += 1;

    this.updatePlayers(dt);
    this.updateCoopDoors();
    this.updateTraps(dt);
    this.updateEnemies(dt);
    this.updateBosses(dt);
    this.updateProjectiles(dt);

    const snapshot: RoomSnapshot = {
      roomCode: this.roomCode,
      serverTime: now,
      players: this.players,
      enemies: this.enemies,
      bosses: this.bosses,
      shrines: this.shrines,
      chests: this.chests,
      collectibles: this.collectibles,
      coopDoors: this.coopDoors,
      traps: this.traps,
      projectiles: this.projectiles
    };
    this.io.to(this.roomCode).emit('room_snapshot', snapshot);
  }

  private updatePlayers(dt: number) {
    for (const p of this.players) {
      if (!p.connected) continue;

      if (p.iFrames > 0) p.iFrames = Math.max(0, p.iFrames - dt);
      if (p.specialCooldown > 0) p.specialCooldown = Math.max(0, p.specialCooldown - dt);
      if (p.eternalBondTimer > 0) {
        p.eternalBondTimer = Math.max(0, p.eternalBondTimer - dt);
        if (p.eternalBondTimer === 0) p.shieldHp = 0;
      }
      if (p.eternalBondCooldown > 0) p.eternalBondCooldown = Math.max(0, p.eternalBondCooldown - dt);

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

      // Passive mana & stamina regen
      const stamRate = p.blocking ? 8 : p.eternalBondTimer > 0 ? 34 : 26;
      if (p.animState !== 'sprint') {
        p.stamina = Math.min(p.maxStamina, p.stamina + stamRate * dt);
      }
      p.mana = Math.min(p.maxMana, p.mana + 3.8 * dt);

      if (p.animTimer > 0) {
        p.animTimer = Math.max(0, p.animTimer - dt);
        if (p.animTimer === 0) {
          p.animState = 'idle';
        }
      }

      const canMove = !['attack1', 'attack2', 'attack3', 'heavy', 'special', 'dodge', 'hit'].includes(
        p.animState
      );

      if (input && canMove) {
        p.blocking = input.blocking && p.stamina > 2;
        const mag = Math.hypot(input.moveX, input.moveZ);
        const groundY = getTerrainHeight(p.pos.x, p.pos.z);
        const onGround = p.pos.y <= groundY + 0.08;

        if (input.jump && onGround && p.stamina >= 10) {
          p.velY = 8.4;
          p.stamina -= 10;
          p.animState = 'jump';
          p.animTimer = 0.45;
        }

        if (mag > 0.08) {
          const isSprinting = input.sprint && p.stamina > 3 && !p.blocking;
          const speed = p.blocking ? 3.2 : isSprinting ? 9.4 : 6.1;
          if (isSprinting) {
            p.stamina = Math.max(0, p.stamina - 14 * dt);
          }
          const dirAngle = Math.atan2(input.moveX, input.moveZ) + input.cameraYaw;
          p.pos.x += Math.sin(dirAngle) * speed * dt;
          p.pos.z += Math.cos(dirAngle) * speed * dt;
          p.yaw = dirAngle;

          if (onGround && p.animTimer <= 0.05) {
            p.animState = p.blocking ? 'block' : isSprinting ? 'sprint' : 'run';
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
    p.potions = p.maxPotions;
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
        b.hp = b.maxHp;
        b.stagger = 0;
        b.phase = 1;
        b.pos = { ...b.arenaCenter };
      }
    }
  }

  private applyDamageToPlayer(p: PlayerState, rawDamage: number, attackerPos?: Vec3) {
    if (p.dead || p.downed || p.iFrames > 0) return;

    // Check block facing attacker
    let dmg = rawDamage;
    if (p.blocking && p.stamina > 8) {
      let blocked = true;
      if (attackerPos) {
        const toAttacker = Math.atan2(attackerPos.x - p.pos.x, attackerPos.z - p.pos.z);
        blocked = angleDiff(p.yaw, toAttacker) < 1.35;
      }
      if (blocked) {
        p.stamina = Math.max(0, p.stamina - 14);
        dmg = Math.max(2, Math.round(rawDamage * 0.24));
        this.emitEvent({
          kind: 'parry_spark',
          pos: { x: p.pos.x, y: p.pos.y + 1.2, z: p.pos.z }
        });
      }
    }

    const armorDef = ARMORS[p.equippedArmor]?.defense ?? 10;
    dmg = Math.max(3, Math.round(dmg * (100 / (100 + armorDef * 2.2))));

    if (p.shieldHp > 0) {
      const absorbed = Math.min(p.shieldHp, dmg);
      p.shieldHp -= absorbed;
      dmg -= absorbed;
    }

    if (dmg > 0) {
      p.hp = Math.max(0, p.hp - dmg);
      p.animState = 'hit';
      p.animTimer = 0.26;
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
            this.applyDamageToPlayer(p, 22, trap.pos);
          }
        }
      }
    }
  }

  private updateEnemies(dt: number) {
    for (const e of this.enemies) {
      if (e.state === 'dead') {
        e.respawnTimer -= dt;
        if (e.respawnTimer <= 0) {
          const def = ENEMY_DEFS[e.type];
          e.hp = def.maxHp;
          e.stagger = 0;
          e.state = 'patrol';
          e.pos = { ...e.spawnPos };
        }
        continue;
      }

      const def = ENEMY_DEFS[e.type];
      if (e.stateTimer > 0) e.stateTimer = Math.max(0, e.stateTimer - dt);

      if (e.state === 'staggered') {
        if (e.stateTimer <= 0) {
          e.stagger = 0;
          e.state = 'chase';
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

      if (e.state === 'patrol') {
        if (nearest && nearestDist < def.aggroRadius) {
          e.targetPlayerId = nearest.id;
          e.state = 'chase';
        } else {
          // Gentle patrol wander near spawn
          const distHome = dist2D(e.pos, e.spawnPos);
          if (e.stateTimer <= 0) {
            e.yaw = distHome > 5
              ? Math.atan2(e.spawnPos.x - e.pos.x, e.spawnPos.z - e.pos.z)
              : e.yaw + (Math.random() - 0.5) * 2.4;
            e.stateTimer = 2.0 + Math.random() * 2.0;
          }
          e.pos.x += Math.sin(e.yaw) * (def.speed * 0.35) * dt;
          e.pos.z += Math.cos(e.yaw) * (def.speed * 0.35) * dt;
          resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
          e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
        }
        continue;
      }

      if (!nearest || dist2D(e.pos, e.spawnPos) > 34) {
        e.state = 'patrol';
        e.targetPlayerId = null;
        continue;
      }

      e.targetPlayerId = nearest.id;
      const toTarget = Math.atan2(nearest.pos.x - e.pos.x, nearest.pos.z - e.pos.z);

      if (e.state === 'chase') {
        e.yaw = toTarget;
        if (nearestDist <= def.attackRange) {
          e.state = 'windup';
          e.stateTimer = e.attackKind === 'ranged' ? 0.65 : 0.48;
        } else {
          e.pos.x += Math.sin(e.yaw) * def.speed * dt;
          e.pos.z += Math.cos(e.yaw) * def.speed * dt;
          resolveWorldCollisions(e.pos, 0.55, this.coopDoors);
          e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
        }
      } else if (e.state === 'windup') {
        e.yaw = toTarget;
        if (e.stateTimer <= 0) {
          e.state = 'attack';
          e.stateTimer = 0.28;
          if (e.attackKind === 'ranged') {
            this.projectiles.push({
              id: uid('eproj'),
              ownerId: e.id,
              isEnemy: true,
              kind: 'venom_spit',
              pos: { x: e.pos.x, y: e.pos.y + 1.1, z: e.pos.z },
              vel: { x: Math.sin(e.yaw) * 14, y: 0, z: Math.cos(e.yaw) * 14 },
              radius: 0.65,
              damage: def.damage,
              ttl: 2.0
            });
          } else {
            if (e.attackKind === 'lunge') {
              e.pos.x += Math.sin(e.yaw) * 1.8;
              e.pos.z += Math.cos(e.yaw) * 1.8;
              e.pos.y = getTerrainHeight(e.pos.x, e.pos.z);
            }
            for (const p of this.players) {
              if (p.connected && !p.dead && !p.downed && dist2D(e.pos, p.pos) <= def.attackRange + 0.7) {
                this.applyDamageToPlayer(p, def.damage, e.pos);
              }
            }
          }
        }
      } else if (e.state === 'attack') {
        if (e.stateTimer <= 0) {
          e.state = 'recover';
          e.stateTimer = 0.7;
        }
      } else if (e.state === 'recover') {
        if (e.stateTimer <= 0) {
          e.state = 'chase';
        }
      }
    }
  }

  private updateBosses(dt: number) {
    for (const b of this.bosses) {
      if (b.defeated || b.state === 'dead') continue;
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

      if (b.stateTimer > 0) b.stateTimer = Math.max(0, b.stateTimer - dt);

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
          b.hp = b.maxHp;
          b.stagger = 0;
          b.phase = 1;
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
      b.targetPlayerId = target.id;
      const toTarget = Math.atan2(target.pos.x - b.pos.x, target.pos.z - b.pos.z);

      if (b.state === 'chase') {
        b.yaw = toTarget;
        const engageRange = b.id === 'queen_of_shadows' ? 11.5 : 4.2;
        if (bestDist <= engageRange) {
          this.chooseBossAttack(b, bestDist);
        } else {
          const speed = def.speed * (b.phase >= 2 ? 1.18 : 1.0);
          b.pos.x += Math.sin(b.yaw) * speed * dt;
          b.pos.z += Math.cos(b.yaw) * speed * dt;
          // Keep inside arena
          const fromCenter = dist2D(b.pos, b.arenaCenter);
          if (fromCenter > b.arenaRadius - 1.5) {
            const back = Math.atan2(b.arenaCenter.x - b.pos.x, b.arenaCenter.z - b.pos.z);
            b.pos.x += Math.sin(back) * 2 * dt;
            b.pos.z += Math.cos(back) * 2 * dt;
          }
          b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
        }
      } else if (b.state === 'windup') {
        b.yaw = toTarget;
        if (b.stateTimer <= 0) {
          this.executeBossAttack(b, playersInArena);
        }
      } else if (b.state === 'attack') {
        if (b.stateTimer <= 0) {
          b.state = 'recover';
          b.stateTimer = b.phase === 3 ? 0.55 : 0.85;
        }
      } else if (b.state === 'recover') {
        if (b.stateTimer <= 0) {
          b.state = 'chase';
        }
      }
    }
  }

  private chooseBossAttack(b: BossState, targetDist: number) {
    b.state = 'windup';
    const r = Math.random();
    if (b.id === 'queen_of_shadows') {
      b.currentAttack = targetDist < 4.5 && r < 0.45 ? 'eclipse_nova' : b.phase >= 2 && r > 0.65 ? 'constellation_rain' : 'void_orb_volley';
      b.stateTimer = 0.72;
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
  }

  private executeBossAttack(b: BossState, playersInArena: PlayerState[]) {
    const def = BOSS_DEFS[b.id];
    const phaseMult = b.phase === 1 ? 1.0 : b.phase === 2 ? 1.15 : 1.3;
    b.state = 'attack';
    b.stateTimer = 0.38;

    const atk = b.currentAttack;

    if (atk === 'void_orb_volley' || atk === 'constellation_rain') {
      const count = atk === 'constellation_rain' ? 5 : 3;
      const spread = 0.24;
      for (let i = 0; i < count; i++) {
        const ang = b.yaw + (i - (count - 1) / 2) * spread;
        this.projectiles.push({
          id: uid('bproj'),
          ownerId: b.id,
          isEnemy: true,
          kind: 'shadow_orb',
          pos: { x: b.pos.x, y: b.pos.y + 2.0, z: b.pos.z },
          vel: { x: Math.sin(ang) * 15, y: 0, z: Math.cos(ang) * 15 },
          radius: 0.9,
          damage: Math.round(def.damage * 0.85 * phaseMult),
          ttl: 2.6
        });
      }
      return;
    }

    if (atk === 'fire_wave' || atk === 'crimson_wave' || atk === 'howl_barrage') {
      const count = b.phase >= 3 ? 6 : 4;
      for (let i = 0; i < count; i++) {
        const ang = b.yaw + (i / count) * Math.PI * 2;
        this.projectiles.push({
          id: uid('bproj'),
          ownerId: b.id,
          isEnemy: true,
          kind: atk === 'howl_barrage' ? 'venom_spit' : 'fire_wave',
          pos: { x: b.pos.x, y: b.pos.y + 1.3, z: b.pos.z },
          vel: { x: Math.sin(ang) * 13.5, y: 0, z: Math.cos(ang) * 13.5 },
          radius: 0.95,
          damage: Math.round(def.damage * 0.9 * phaseMult),
          ttl: 2.2
        });
      }
      return;
    }

    // Melee / Slam / Pounce
    if (atk === 'shadow_pounce') {
      b.pos.x += Math.sin(b.yaw) * 4.5;
      b.pos.z += Math.cos(b.yaw) * 4.5;
      b.pos.y = getTerrainHeight(b.pos.x, b.pos.z);
    }

    const hitRadius =
      atk === 'cataclysm_slam' || atk === 'eclipse_nova'
        ? 7.2
        : atk === 'overhead_slam'
        ? 5.5
        : 4.8;
    const hitArc =
      atk === 'cataclysm_slam' || atk === 'eclipse_nova' ? Math.PI * 2 : 2.3;

    for (const p of playersInArena) {
      const d = dist2D(b.pos, p.pos);
      if (d <= hitRadius) {
        const toP = Math.atan2(p.pos.x - b.pos.x, p.pos.z - b.pos.z);
        if (angleDiff(b.yaw, toP) <= hitArc / 2 || d < 2.2) {
          this.applyDamageToPlayer(p, Math.round(def.damage * phaseMult), b.pos);
        }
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
            this.applyDamageToPlayer(p, proj.damage, proj.pos);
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

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Socket } from 'socket.io-client';
import {
  AnimState,
  CharacterAppearance,
  CombatActionType,
  EmoteType,
  PlayerMoveInput,
  PlayerState,
  RoomSnapshot,
  WorldEventPacket
} from '../../../shared/types';
import { getRegionAt, getTerrainHeight, resolveWorldCollisions } from '../../../shared/worldLayout';
import { SHIELDS, WEAPONS } from '../../../shared/gameData';
import { createCharacterRig, equipRigGear, HumanoidRig, updateHumanoidAnimation } from './characterMesh';
import { animateBossVisual, animateEnemyVisual, createBossVisual, createEnemyVisual, CreatureVisual } from './enemyMesh';
import { buildFantasyWorld, WorldHandles } from './worldBuilder';
import { VFXManager } from './vfx';
import { soundEngine } from '../audio/soundEngine';
import {
  GraphicsQualityMode,
  loadUserSettings,
  ResolvedGraphicsProfile,
  resolveGraphicsProfile
} from './graphicsSettings';

export interface ProjectedLabel {
  id: string;
  name: string;
  slot: 0 | 1;
  x: number;
  y: number;
  hpRatio: number;
  downed: boolean;
  connected: boolean;
  visible: boolean;
  isMe: boolean;
}

export interface FloatingDamageUI {
  id: string;
  text: string;
  x: number;
  y: number;
  opacity: number;
  isCrit: boolean;
  isHeal: boolean;
  /** Additive: relative font scale (crits/heals read larger). */
  scale?: number;
}

/**
 * Gameplay-facing settings read defensively from localStorage
 * `eo-settings` (owned by the UI layer). Both the current key names
 * (showDamageNumbers / mouseSensitivity / touchSensitivity) and the
 * aliases cameraSensitivity / damageNumbers are accepted.
 */
export interface GameplaySettings {
  mouseSensitivity: number;
  touchSensitivity: number;
  showDamageNumbers: boolean;
  reducedShake: boolean;
  cameraDistance: number | null;
  invertY: boolean;
}

const clampNum = (v: unknown, lo: number, hi: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : fallback;

function parseGameplaySettings(raw: string | null, legacySensitivity: number): GameplaySettings {
  const out: GameplaySettings = {
    mouseSensitivity: clampNum(legacySensitivity, 0.2, 3, 1),
    touchSensitivity: clampNum(legacySensitivity, 0.2, 3, 1),
    showDamageNumbers: true,
    reducedShake: false,
    cameraDistance: null,
    invertY: false
  };
  if (!raw) return out;
  try {
    const p = JSON.parse(raw) as Record<string, unknown>;
    const sens = p.mouseSensitivity ?? p.cameraSensitivity;
    if (typeof sens === 'number' && Number.isFinite(sens)) {
      // Values > 3 are treated as a percentage (e.g. 120 -> 1.2x).
      out.mouseSensitivity = clampNum(sens > 3 ? sens / 100 : sens, 0.2, 3, 1);
      out.touchSensitivity = out.mouseSensitivity;
    }
    if (typeof p.touchSensitivity === 'number') {
      out.touchSensitivity = clampNum(p.touchSensitivity, 0.2, 3, out.touchSensitivity);
    }
    const dmg = p.showDamageNumbers ?? p.damageNumbers;
    if (typeof dmg === 'boolean') out.showDamageNumbers = dmg;
    if (typeof p.reducedShake === 'boolean') out.reducedShake = p.reducedShake;
    if (typeof p.invertY === 'boolean') out.invertY = p.invertY;
    const dist = p.cameraDistance ?? p.cameraZoom;
    if (typeof dist === 'number' && Number.isFinite(dist)) {
      out.cameraDistance = clampNum(dist, 3.6, 10, 5.8);
    }
  } catch {
    // Corrupt settings record: keep defaults.
  }
  return out;
}

const LOCKED_ANIM_STATES: string[] = [
  'attack1', 'attack2', 'attack3', 'heavy', 'charged', 'special', 'dodge', 'hit',
  'drink', 'hurt', 'parry_success', 'boss_phase'
];

/**
 * v3 key map (engine-owned; T/B/Tab belong to the UI workstream):
 *  R flask · G bond heal · V ping marker (Shift+V loot) · E interact/puzzle
 *  F lock-on · Q special · C cycle weapon · Space dodge · J jump
 *  H heavy (also RMB tap / Shift+LMB) · Y eternal bond · Z/X cycle lock
 *  1-5 emotes (wave/sit/point/bow/cheer) · Esc pause
 *  UI-owned, NOT bound here: T quick chat · B shop/shrine · Tab journal
 */
export const ENGINE_KEY_MAP = {
  flask: 'R', bondHeal: 'G', ping: 'V', interact: 'E', lockOn: 'F',
  special: 'Q', cycleWeapon: 'C', dodge: 'Space', jump: 'J', heavy: 'H',
  eternalBond: 'Y', emotes: '1-5', pause: 'Esc'
} as const;

interface FloatingWorldText {
  id: string;
  pos: THREE.Vector3;
  text: string;
  life: number;
  maxLife: number;
  isCrit: boolean;
  isHeal: boolean;
  scale: number;
}

type BossStateLike = { respawnTimer?: number };
interface PlayerVisualEntry {
  rig: HumanoidRig;
  targetPos: THREE.Vector3;
  targetYaw: number;
  appearanceKey: string;
  vel: THREE.Vector3;
  prevAnim: AnimState | null;
}
interface CreatureVisualEntry {
  vis: CreatureVisual;
  targetPos: THREE.Vector3;
  targetYaw: number;
}

export class GameEngine {
  private container: HTMLElement;
  private socket: Socket;
  private localPlayerId: string;

  private renderer: THREE.WebGLRenderer;
  private composer: EffectComposer;
  private bloomPass: UnrealBloomPass;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private world: WorldHandles;
  private vfx: VFXManager;

  private playerRigs = new Map<string, PlayerVisualEntry>();
  private enemyVisuals = new Map<string, CreatureVisualEntry>();
  private bossVisuals = new Map<string, CreatureVisualEntry>();
  private prevEnemyState = new Map<string, string>();
  private prevBossState = new Map<string, string>();
  private prevBossPhase = new Map<string, number>();
  private wasExhausted = false;
  private snapshotReceivedAt = 0;

  public latestSnapshot: RoomSnapshot | null = null;
  private floatingTexts: FloatingWorldText[] = [];

  // Input & Camera state. Yaw/pitch have a target (raw mouse) and a
  // smoothed render value; movement/aim use the target for responsiveness.
  private keys = new Set<string>();
  private cameraYaw = 0;
  private cameraPitch = 0.34;
  private camYawTarget = 0;
  private camPitchTarget = 0.34;
  private cameraPos = new THREE.Vector3(0, 5.5, 22);
  private camFocus = new THREE.Vector3(0, 1.6, 14);
  private camLook = new THREE.Vector3(0, 1.6, 14);
  private camDistance = 5.8;
  private camDistanceUser = 5.8;
  private camShoulder = 0.45;
  private camFov = 60;
  private shakeTrauma = 0;
  private hitStopUntil = 0;
  private lastHitStopAt = 0;
  private lockTargetId: string | null = null;
  private isPaused = false;
  private isInventoryOpen = false;
  private pointerLocked = false;
  private worldInteracted = false;
  private mouseDragRotating = false;
  private rightMouseDownTime = 0;
  private rightMouseHeld = false;
  private blockStartedClientAt = 0;
  private leftMouseDownTime = 0;
  private leftMouseHeld = false;
  private chargeFxAt = 0;
  private jumpQueued = false;
  private jumpBufferedUntil = 0;
  private wasGrounded = true;
  // Smoothed movement intent (accel/decel shaping of the input vector;
  // the server still owns speed, collision and position).
  private smoothedMove = { x: 0, z: 0 };
  private desiredMove = { x: 0, z: 0 };
  private walkModifier = false;
  // Combat input buffering + client-side prediction (feedback only —
  // the server decides whether an action actually happens).
  private bufferedAction: { action: CombatActionType; expiresAt: number } | null = null;
  private predictedIframeUntil = 0;
  private backstepFacingUntil = 0;
  private dodgeFovUntil = 0;
  private particleWindowStart = 0;
  private particleWindowCount = 0;
  private lastTelegraphSoundAt = 0;
  private lastLockCycleAt = 0;
  public gameplaySettings: GameplaySettings = parseGameplaySettings(null, 1);
  private lastSettingsRaw: string | null | undefined = undefined;
  private lastFootstepAt = 0;
  private settingsPollAt = 0;

  // Mobile Touch Inputs
  private mobileMoveX = 0;
  private mobileMoveZ = 0;
  private mobileSprint = false;
  private mobileBlocking = false;
  public mobileModeActive = false;

  public graphicsProfile: ResolvedGraphicsProfile;
  public mouseSensitivity = 1.0;

  private animFrame = 0;
  private lastTime = performance.now();
  private inputSendAccum = 0;
  private pingInterval: number | null = null;
  private rafRunning = false;

  // Callbacks into UI layer
  public onSnapshot?: (snap: RoomSnapshot, labels: ProjectedLabel[], floats: FloatingDamageUI[], interactPrompt: string | null) => void;
  public onWorldEvent?: (ev: WorldEventPacket) => void;
  public onMenuToggle?: (kind: 'pause' | 'inventory') => void;
  public onPointerLockChange?: (locked: boolean) => void;

  constructor(container: HTMLElement, socket: Socket, localPlayerId: string) {
    this.container = container;
    this.socket = socket;
    this.localPlayerId = localPlayerId;

    const settings = loadUserSettings();
    this.mouseSensitivity = settings.mouseSensitivity;
    this.graphicsProfile = resolveGraphicsProfile(settings.quality);
    this.refreshGameplaySettings(true);

    this.renderer = new THREE.WebGLRenderer({
      antialias: this.graphicsProfile.antialias,
      powerPreference: 'high-performance'
    });
    this.renderer.shadowMap.enabled = this.graphicsProfile.shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.15;
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    this.renderer.domElement.style.display = 'block';
    container.innerHTML = '';
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#141722');
    this.scene.fog = new THREE.FogExp2('#141722', 0.008);

    this.camera = new THREE.PerspectiveCamera(60, container.clientWidth / container.clientHeight, 0.2, 360);
    this.world = buildFantasyWorld(this.scene, this.renderer, this.graphicsProfile);
    this.vfx = new VFXManager(this.scene);

    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(container.clientWidth, container.clientHeight),
      0.32,
      0.45,
      0.84
    );
    this.composer.addPass(this.bloomPass);
    this.composer.addPass(new OutputPass());

    this.applyGraphicsProfile(settings.quality, settings.mouseSensitivity);
    this.refreshGameplaySettings(true);
    this.bindEvents();
    this.bindNetwork();
    this.startLoop();
  }

  public applyGraphicsProfile(mode: GraphicsQualityMode, sensitivity?: number) {
    if (typeof sensitivity === 'number') {
      this.mouseSensitivity = sensitivity;
      this.gameplaySettings.mouseSensitivity = clampNum(sensitivity, 0.2, 3, 1);
    }
    this.graphicsProfile = resolveGraphicsProfile(mode);
    this.renderer.shadowMap.enabled = this.graphicsProfile.shadowsEnabled;
    this.world.dirLight.castShadow = this.graphicsProfile.shadowsEnabled;
    if (this.world.dirLight.shadow.mapSize.x !== this.graphicsProfile.shadowMapSize) {
      this.world.dirLight.shadow.mapSize.set(
        this.graphicsProfile.shadowMapSize,
        this.graphicsProfile.shadowMapSize
      );
      if (this.world.dirLight.shadow.map) {
        this.world.dirLight.shadow.map.dispose();
        this.world.dirLight.shadow.map = null;
      }
    }
    this.renderer.toneMappingExposure = this.graphicsProfile.toneMappingExposure;
    this.bloomPass.enabled = this.graphicsProfile.bloomEnabled;
    this.onResize();
  }

  /**
   * Re-read `eo-settings` from localStorage. Called on construction, on
   * the UI's `eo-settings-changed` event, on cross-tab storage events,
   * and polled (change-detected) from the render loop.
   */
  public refreshGameplaySettings(force = false) {
    let raw: string | null = null;
    try {
      raw = localStorage.getItem('eo-settings');
    } catch {
      raw = null;
    }
    if (!force && raw === this.lastSettingsRaw) return;
    this.lastSettingsRaw = raw;
    this.gameplaySettings = parseGameplaySettings(raw, this.mouseSensitivity);
    this.mouseSensitivity = this.gameplaySettings.mouseSensitivity;
    if (this.gameplaySettings.cameraDistance !== null) {
      this.camDistanceUser = this.gameplaySettings.cameraDistance;
    }
    if (!this.gameplaySettings.showDamageNumbers) {
      this.floatingTexts = this.floatingTexts.filter((f) => f.isHeal);
    }
  }

  private onSettingsEvent = () => this.refreshGameplaySettings(true);

  /** Adjust over-shoulder camera distance (mouse wheel / UI). */
  public setCameraDistance(distance: number) {
    this.camDistanceUser = clampNum(distance, 3.6, 10, this.camDistanceUser);
  }

  public getCameraDistance(): number {
    return this.camDistanceUser;
  }

  /** Current smoothed camera yaw (for camera-true compass). */
  public getCameraYaw(): number {
    return this.cameraYaw + Math.PI; // forward yaw, same convention as player yaw
  }

  /** Cycle lock-on to the next/previous target by bearing. */
  public cycleLockTarget(direction: 1 | -1 = 1) {
    const me = this.getLocalPlayer();
    if (!me || !this.latestSnapshot) return;
    const candidates = this.lockCandidates(me);
    if (candidates.length === 0) {
      this.lockTargetId = null;
      return;
    }
    if (!this.lockTargetId) {
      this.lockTargetId = candidates[0].id;
      return;
    }
    const current = candidates.find((c) => c.id === this.lockTargetId);
    const baseBearing = current ? current.bearing : Math.atan2(
      Math.sin(this.camYawTarget + Math.PI), Math.cos(this.camYawTarget + Math.PI)
    );
    const sorted = [...candidates].sort((a, b) => {
      const da = Math.atan2(Math.sin(a.bearing - baseBearing), Math.cos(a.bearing - baseBearing));
      const db = Math.atan2(Math.sin(b.bearing - baseBearing), Math.cos(b.bearing - baseBearing));
      return direction > 0 ? da - db : db - da;
    });
    const next = sorted.find((c) => c.id !== this.lockTargetId);
    if (next) {
      this.lockTargetId = next.id;
      this.announceLock(next.pos);
    }
  }

  private lockCandidates(me: PlayerState): Array<{ id: string; pos: { x: number; y: number; z: number }; dist: number; bearing: number; isBoss: boolean }> {
    const out: Array<{ id: string; pos: { x: number; y: number; z: number }; dist: number; bearing: number; isBoss: boolean }> = [];
    if (!this.latestSnapshot) return out;
    for (const b of this.latestSnapshot.bosses) {
      if (b.defeated || b.state === 'dormant' || b.state === 'dead') continue;
      const dist = Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z);
      if (dist > 32) continue;
      out.push({ id: b.id, pos: b.pos, dist, bearing: Math.atan2(b.pos.x - me.pos.x, b.pos.z - me.pos.z), isBoss: true });
    }
    for (const e of this.latestSnapshot.enemies) {
      if (e.state === 'dead' || e.invisibleTimer > 0) continue;
      const dist = Math.hypot(e.pos.x - me.pos.x, e.pos.z - me.pos.z);
      if (dist > 30) continue;
      out.push({ id: e.id, pos: e.pos, dist, bearing: Math.atan2(e.pos.x - me.pos.x, e.pos.z - me.pos.z), isBoss: false });
    }
    return out;
  }

  private announceLock(pos: { x: number; y: number; z: number }) {
    this.spawnCappedBurst({ x: pos.x, y: pos.y + 1.4, z: pos.z }, '#fbbf24', 6, 3.2);
  }

  /** Particle budget: scale counts by quality tier, cap bursts/second. */
  private spawnCappedBurst(pos: { x: number; y: number; z: number }, color: string, count: number, speed = 5.5) {
    const now = performance.now();
    if (now - this.particleWindowStart > 1000) {
      this.particleWindowStart = now;
      this.particleWindowCount = 0;
    }
    const budget = Math.max(40, Math.round(this.graphicsProfile.maxParticles * 0.35));
    if (this.particleWindowCount >= budget) return;
    const scaled = Math.max(2, Math.round(count * clampNum(this.graphicsProfile.maxParticles / 450, 0.35, 1, 1)));
    this.particleWindowCount += scaled;
    this.vfx.spawnBurst(pos, color, scaled, speed);
  }

  private addShake(amount: number) {
    const scale = this.gameplaySettings.reducedShake ? 0.22 : 1;
    this.shakeTrauma = Math.min(1, this.shakeTrauma + amount * scale);
  }

  private addHitStop(ms: number) {
    if (this.gameplaySettings.reducedShake) return;
    const now = performance.now();
    if (now - this.lastHitStopAt < 260) return;
    this.lastHitStopAt = now;
    this.hitStopUntil = now + ms;
  }

  public setMobileMove(x: number, z: number, sprint: boolean) {
    this.mobileMoveX = x;
    this.mobileMoveZ = z;
    this.mobileSprint = sprint;
  }

  public addMobileCameraDelta(dx: number, dy: number) {
    if (this.isPaused || this.isInventoryOpen) return;
    const sens = 0.0042 * this.gameplaySettings.touchSensitivity;
    const invert = this.gameplaySettings.invertY ? -1 : 1;
    this.camYawTarget -= dx * sens;
    this.camPitchTarget = Math.max(-0.18, Math.min(1.12, this.camPitchTarget + dy * sens * 0.85 * invert));
  }

  public setMobileBlocking(held: boolean) {
    if (this.mobileBlocking === held) return;
    this.mobileBlocking = held;
    if (held) this.blockStartedClientAt = performance.now();
    // Block/parry timing is frame-critical: send immediately rather
    // than waiting for the next 45ms input tick.
    this.sendInputNow();
  }

  public sendInteract() {
    // Near a puzzle node, E drives the puzzle; otherwise plain interact.
    const me = this.getLocalPlayer();
    const snap = this.latestSnapshot as (RoomSnapshot & {
      puzzles?: Array<{ id: string; solved?: boolean; nodes?: Array<{ id: string; pos: { x: number; z: number } }> }>;
    }) | null;
    if (me && snap?.puzzles) {
      let best: { puzzleId: string; nodeId: string; dist: number } | null = null;
      for (const puzzle of snap.puzzles) {
        if (puzzle.solved) continue;
        for (const node of puzzle.nodes ?? []) {
          const dist = Math.hypot(node.pos.x - me.pos.x, node.pos.z - me.pos.z);
          if (dist <= 6 && (!best || dist < best.dist)) {
            best = { puzzleId: puzzle.id, nodeId: node.id, dist };
          }
        }
      }
      if (best) {
        this.socket.emit('puzzle_interact', { puzzleId: best.puzzleId, nodeId: best.nodeId });
        return;
      }
    }
    this.socket.emit('interact');
  }

  /** R / mobile heal button: drink a flask (server validates charges). */
  public useFlask() {
    this.triggerCombatAction('use_flask' as CombatActionType);
  }

  /** G / mobile bond button. */
  public bondHeal() {
    const me = this.getLocalPlayer();
    if (me && (me.dead || me.downed)) return;
    this.socket.emit('bond_heal', {});
  }

  /** V: ping marker at the aim/ground point ahead (or on lock target). */
  public pingMarker(kind?: 'danger' | 'loot' | 'here' | 'boss') {
    const me = this.getLocalPlayer();
    if (!me) return;
    const lockPos = this.getLockTargetPos();
    let pos: { x: number; z: number };
    let resolved = kind;
    if (lockPos) {
      pos = { x: lockPos.x, z: lockPos.z };
      if (!resolved) {
        const isBoss = this.latestSnapshot?.bosses.some((b) => b.id === this.lockTargetId);
        resolved = isBoss ? 'boss' : 'danger';
      }
    } else {
      const yaw = this.camYawTarget + Math.PI;
      const dist = 8;
      pos = { x: me.pos.x + Math.sin(yaw) * dist, z: me.pos.z + Math.cos(yaw) * dist };
      resolved = resolved ?? 'here';
    }
    pos.x = Math.max(-178, Math.min(176, pos.x));
    pos.z = Math.max(-172, Math.min(82, pos.z));
    this.socket.emit('ping_marker', { kind: resolved, pos });
    soundEngine.playPing();
    this.vfx.spawnBeam(
      { x: pos.x, y: getTerrainHeight(pos.x, pos.z), z: pos.z },
      resolved === 'danger' ? '#ef4444' : resolved === 'loot' ? '#fbbf24' :
      resolved === 'boss' ? '#c084fc' : '#38bdf8'
    );
  }

  public jumpPublic() { this.queueJump(); }
  public heavyAttackPublic() {
    if (this.triggerCombatAction('heavy_attack')) soundEngine.playSwing(true);
  }

  public toggleLockOnPublic() {
    this.toggleLockOn();
  }

  private bindNetwork() {
    this.socket.on('room_snapshot', (snap: RoomSnapshot) => {
      this.latestSnapshot = snap;
      this.snapshotReceivedAt = performance.now();
      this.reconcileEntities(snap);
    });

    this.socket.on('world_event', (ev: WorldEventPacket) => {
      this.handleWorldEvent(ev);
      this.onWorldEvent?.(ev);
    });

    this.pingInterval = window.setInterval(() => {
      const sent = performance.now();
      this.socket.emit('ping_check', sent, () => {
        const rtt = Math.round(performance.now() - sent);
        this.socket.emit('report_ping', rtt);
      });
    }, 2500);
  }

  private handleWorldEvent(ev: WorldEventPacket) {
    const me = this.getLocalPlayer();
    const nearMe = (pos?: { x: number; z: number }, radius = 10) =>
      Boolean(me && pos && Math.hypot(pos.x - me.pos.x, pos.z - me.pos.z) < radius);

    if (ev.kind === 'damage_number' && ev.pos && typeof ev.value === 'number') {
      // Damage numbers are a display preference; heals stay visible so
      // sustain feedback is never lost. Values are server-decided.
      if (this.gameplaySettings.showDamageNumbers || ev.isHeal) {
        this.floatingTexts.push({
          id: ev.id,
          pos: new THREE.Vector3(ev.pos.x + (Math.random() - 0.5) * 0.5, ev.pos.y + 0.3, ev.pos.z),
          text: ev.isHeal ? `+${ev.value}` : ev.isCrit ? `${ev.value}!` : `${ev.value}`,
          life: ev.isCrit ? 1.15 : 0.95,
          maxLife: ev.isCrit ? 1.15 : 0.95,
          isCrit: Boolean(ev.isCrit),
          isHeal: Boolean(ev.isHeal),
          scale: ev.isCrit ? 1.4 : ev.isHeal ? 1.12 : ev.value >= 60 ? 1.18 : 1
        });
        if (this.floatingTexts.length > 26) {
          this.floatingTexts.splice(0, this.floatingTexts.length - 26);
        }
      }
      if (!ev.isHeal) {
        this.spawnCappedBurst(ev.pos, ev.isCrit ? '#e8c877' : '#e07b39', ev.isCrit ? 18 : 9);
        soundEngine.playHit(Boolean(ev.isCrit));
        if (nearMe(ev.pos, 9)) {
          if (ev.isCrit) {
            this.addShake(0.34);
            this.addHitStop(46);
          } else if (ev.value >= 60) {
            this.addShake(0.22);
          }
        }
      }
    } else if (ev.kind === 'parry_spark' && ev.pos) {
      this.spawnCappedBurst(ev.pos, '#fef08a', 18, 7.5);
      this.vfx.spawnShockwave(ev.pos, '#fbbf24', 3.2);
      soundEngine.playParry();
      if (nearMe(ev.pos, 7)) {
        this.addShake(0.16);
        this.addHitStop(34);
      }
    } else if (ev.kind === 'eternal_bond' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#c0392b', 6.5);
      this.spawnCappedBurst(ev.pos, '#f5d0fe', 26, 7);
      soundEngine.playEternalBond();
    } else if (ev.kind === 'shrine_lit' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#fbbf24', 5.0);
      soundEngine.playShrine();
    } else if (ev.kind === 'boss_intro') {
      soundEngine.playBossIntro();
      this.addShake(0.3);
    } else if (ev.kind === 'boss_victory' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#e8c877', 9.0);
      soundEngine.playBossVictory();
      this.addShake(0.28);
    } else if (ev.kind === 'trap_burst' && ev.pos) {
      this.spawnCappedBurst(ev.pos, '#ef4444', 16, 6);
      if (nearMe(ev.pos, 6)) this.addShake(0.24);
    } else if ((ev.kind as string) === 'bond_heal') {
      const positions = (this.latestSnapshot?.players ?? [])
        .filter((pl) => pl.connected && !pl.dead)
        .map((pl) => pl.pos);
      this.vfx.spawnBondHeal(positions.length ? positions : ev.pos ? [ev.pos] : []);
      soundEngine.playBondHeal();
    } else if ((ev.kind as string) === 'flask_used' && ev.pos) {
      this.vfx.spawnFlaskFx(ev.pos);
      soundEngine.playFlask();
    } else if ((ev.kind as string) === 'puzzle_progress' && ev.pos) {
      this.spawnCappedBurst(ev.pos, '#a78bfa', 14, 4);
      this.vfx.spawnShockwave(ev.pos, '#a78bfa', 3);
      soundEngine.playPuzzle(false);
    } else if ((ev.kind as string) === 'puzzle_solved' && ev.pos) {
      this.spawnCappedBurst(ev.pos, '#4ade80', 26, 6);
      this.vfx.spawnBeam(ev.pos, '#4ade80', 10);
      soundEngine.playPuzzle(true);
    } else if ((ev.kind as string) === 'boss_respawn' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#c084fc', 8);
      this.spawnCappedBurst(ev.pos, '#c084fc', 24, 6);
      soundEngine.playBossPhase();
      if (nearMe(ev.pos, 26)) this.addShake(0.25);
    } else if ((ev.kind as string) === 'story_beat') {
      if (ev.pos) this.vfx.spawnBeam(ev.pos, '#e8c877', 12);
      soundEngine.playShrine();
    } else if ((ev.kind as string) === 'shop_purchase' && ev.pos) {
      this.spawnCappedBurst(ev.pos, '#e8c877', 14, 3.6);
      soundEngine.playLoot('rare');
    } else if ((ev.kind as string) === 'marker' && ev.pos) {
      this.vfx.spawnBeam(ev.pos, '#38bdf8', 6.5);
      if (ev.targetId !== this.localPlayerId) soundEngine.playPing();
    } else if ((ev.kind as string) === 'quick_chat' && ev.pos) {
      this.spawnCappedBurst(ev.pos, '#e2e8f0', 6, 2.4);
    } else if ((ev.kind as string) === 'character_changed' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#e8c877', 3.5);
      soundEngine.playShrine();
    } else if ((ev.kind as string) === 'difficulty_changed') {
      soundEngine.playUiConfirm();
    }
  }

  /** Audio telegraph: a low whoosh as an enemy/boss commits to a swing. */
  private playTelegraphCue(isBoss: boolean) {
    const now = performance.now();
    if (now - this.lastTelegraphSoundAt < (isBoss ? 500 : 340)) return;
    this.lastTelegraphSoundAt = now;
    soundEngine.playSwing(true);
    if (isBoss) this.addShake(0.1);
  }

  private reconcileEntities(snap: RoomSnapshot) {
    // Players
    const pIds = new Set(snap.players.map((p) => p.id));
    for (const [id, entry] of this.playerRigs.entries()) {
      if (!pIds.has(id)) {
        this.scene.remove(entry.rig.root);
        this.playerRigs.delete(id);
      }
    }
    for (const p of snap.players) {
      const build = p.appearance.bodyBuild || 'balanced';
      const fhair = p.appearance.facialHair || 0;
      const ext = p.appearance as CharacterAppearance & { cloakColor?: string; outfitColor?: string; accessory?: number; emblemId?: string };
      const emblemId = ext.emblemId ?? (p as PlayerState & { emblemId?: string }).emblemId ?? '';
      const appKey = `${p.appearance.gender}_${p.appearance.classId}_${p.appearance.armorPreset}_${p.appearance.hairStyle}_${p.appearance.hairColor}_${p.appearance.skinTone}_${p.appearance.facePreset}_${p.appearance.eyeShape || 0}_${p.appearance.eyeColor || ''}_${fhair}_${build}_${ext.cloakColor || ''}_${ext.outfitColor || ''}_${ext.accessory || 0}_${p.equippedArmor}_${emblemId}`;
      let entry = this.playerRigs.get(p.id);
      if (!entry || entry.appearanceKey !== appKey) {
        if (entry) this.scene.remove(entry.rig.root);
        const app: CharacterAppearance = { ...p.appearance, armorPreset: p.equippedArmor };
        const rig = createCharacterRig(app);
        rig.root.position.set(p.pos.x, p.pos.y, p.pos.z);
        this.scene.add(rig.root);
        entry = {
          rig,
          targetPos: new THREE.Vector3(p.pos.x, p.pos.y, p.pos.z),
          targetYaw: p.yaw,
          appearanceKey: appKey,
          vel: new THREE.Vector3(),
          prevAnim: null
        };
        this.playerRigs.set(p.id, entry);
      }
      entry.rig.root.visible = p.connected;
      equipRigGear(entry.rig, p.equippedWeapon, p.equippedShield || 'none', p.equippedHelmet || 'none', emblemId || undefined);
      entry.targetPos.set(p.pos.x, p.pos.y, p.pos.z);
      entry.targetYaw = p.yaw;
      entry.rig.bondBubble.visible = p.eternalBondTimer > 0;
    }

    // Enemies (remove visuals the server no longer reports)
    const eIds = new Set(snap.enemies.map((e) => e.id));
    for (const [id, entry] of this.enemyVisuals.entries()) {
      if (!eIds.has(id)) {
        this.scene.remove(entry.vis.root);
        this.enemyVisuals.delete(id);
        this.prevEnemyState.delete(id);
      }
    }
    const meNow = this.getLocalPlayer();
    for (const e of snap.enemies) {
      const prevState = this.prevEnemyState.get(e.id);
      if (prevState !== e.state) {
        this.prevEnemyState.set(e.id, e.state);
        if (e.state === 'windup' && meNow && Math.hypot(e.pos.x - meNow.pos.x, e.pos.z - meNow.pos.z) < 16) {
          this.playTelegraphCue(false);
        }
      }
      let entry = this.enemyVisuals.get(e.id);
      if (!entry) {
        const vis = createEnemyVisual(e.type);
        vis.root.position.set(e.pos.x, e.pos.y, e.pos.z);
        this.scene.add(vis.root);
        entry = {
          vis,
          targetPos: new THREE.Vector3(e.pos.x, e.pos.y, e.pos.z),
          targetYaw: e.yaw
        };
        this.enemyVisuals.set(e.id, entry);
      }
      entry.targetPos.set(e.pos.x, e.pos.y, e.pos.z);
      entry.targetYaw = e.yaw;
    }

    // Bosses
    const bIds = new Set<string>(snap.bosses.map((b) => b.id));
    for (const [id, entry] of this.bossVisuals.entries()) {
      if (!bIds.has(id)) {
        this.scene.remove(entry.vis.root);
        this.bossVisuals.delete(id);
        this.prevBossState.delete(id);
      }
    }
    for (const b of snap.bosses) {
      const prevPhase = this.prevBossPhase.get(b.id);
      if (prevPhase !== undefined && b.phase > prevPhase && b.state !== 'dormant' && !b.defeated) {
        this.spawnCappedBurst({ x: b.pos.x, y: b.pos.y + 1.6, z: b.pos.z },
          '#fbbf24', 30, 7.5);
        this.vfx.spawnShockwave(b.pos, '#fbbf24', 7);
        soundEngine.playBossPhase();
        if (meNow && Math.hypot(b.pos.x - meNow.pos.x, b.pos.z - meNow.pos.z) < 30) {
          this.addShake(0.3);
        }
      }
      this.prevBossPhase.set(b.id, b.phase);
      const prevState = this.prevBossState.get(b.id);
      if (prevState !== b.state) {
        this.prevBossState.set(b.id, b.state);
        if (b.state === 'windup' && meNow && Math.hypot(b.pos.x - meNow.pos.x, b.pos.z - meNow.pos.z) < 30) {
          this.playTelegraphCue(true);
        }
      }
      let entry = this.bossVisuals.get(b.id);
      if (!entry) {
        const vis = createBossVisual(b.id);
        vis.root.position.set(b.pos.x, b.pos.y, b.pos.z);
        this.scene.add(vis.root);
        entry = {
          vis,
          targetPos: new THREE.Vector3(b.pos.x, b.pos.y, b.pos.z),
          targetYaw: b.yaw
        };
        this.bossVisuals.set(b.id, entry);
      }
      const respawning = (b.defeated || b.state === 'dead') &&
        (((b as BossStateLike).respawnTimer ?? 0) > 0);
      if (respawning) entry.targetPos.set(b.arenaCenter.x, b.arenaCenter.y, b.arenaCenter.z);
      else entry.targetPos.set(b.pos.x, b.pos.y, b.pos.z);
      entry.targetYaw = b.yaw;
    }
  }

  private onKeyDown = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    soundEngine.unlock();

    if (e.code === 'Escape') {
      e.preventDefault();
      this.onMenuToggle?.('pause');
      return;
    }
    // Tab/B/T are UI-owned in v3 (journal / shop / quick chat): the engine
    // must not bind them. preventDefault Tab only to stop focus traversal
    // when the UI has not claimed it.
    if (e.code === 'Tab') {
      e.preventDefault();
      return;
    }

    if (e.code === 'AltLeft' || e.code === 'AltRight') e.preventDefault();
    this.keys.add(e.code);
    if (this.isPaused || this.isInventoryOpen || e.repeat) return;

    if (e.code === 'Space') {
      e.preventDefault();
      if (this.triggerCombatAction('dodge')) soundEngine.playDodge();
    } else if (e.code === 'KeyV') {
      // v3 ping marker (Shift+V = loot). Jump moved to J.
      this.pingMarker(e.shiftKey ? 'loot' : undefined);
    } else if (e.code === 'KeyG') {
      // v3 bond heal. Heavy moved to H (RMB tap / Shift+LMB unchanged).
      this.bondHeal();
    } else if (e.code === 'KeyJ') {
      this.queueJump();
    } else if (e.code === 'KeyH') {
      this.heavyAttackPublic();
    } else if (e.code === 'KeyZ') {
      this.cycleLockTarget(-1);
    } else if (e.code === 'KeyX') {
      this.cycleLockTarget(1);
    } else if (e.code === 'KeyE') {
      this.sendInteract();
    } else if (e.code === 'KeyQ') {
      this.triggerCombatAction('special_ability');
      soundEngine.playCast();
    } else if (e.code === 'KeyR') {
      this.useFlask();
    } else if (e.code === 'KeyC') {
      this.triggerCombatAction('cycle_weapon');
    } else if (e.code === 'KeyY') {
      // Eternal Bond (was B; B is the UI shop/shrine menu in v3).
      this.triggerCombatAction('eternal_bond');
    } else if (e.code === 'KeyF') {
      this.toggleLockOn();
    } else if (e.code === 'Digit1') {
      this.sendEmote('wave');
    } else if (e.code === 'Digit2') {
      this.sendEmote('sit');
    } else if (e.code === 'Digit3') {
      this.sendEmote('point');
    } else if (e.code === 'Digit4') {
      this.sendEmote('bow' as EmoteType);
    } else if (e.code === 'Digit5') {
      this.sendEmote('cheer' as EmoteType);
    }
    // KeyT / KeyB / Tab intentionally unbound here (UI-owned).
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onMouseMove = (e: MouseEvent) => {
    if ((!this.pointerLocked && !this.mouseDragRotating) || this.isPaused || this.isInventoryOpen) return;
    const sens = this.gameplaySettings.mouseSensitivity;
    const invert = this.gameplaySettings.invertY ? -1 : 1;
    this.camYawTarget -= e.movementX * 0.0026 * sens;
    this.camPitchTarget = Math.max(-0.18, Math.min(1.12, this.camPitchTarget + e.movementY * 0.0022 * sens * invert));
  };

  private onWheel = (e: WheelEvent) => {
    if (this.isPaused || this.isInventoryOpen || this.mobileModeActive) return;
    if (this.lockTargetId) {
      // While locked, wheel flicks switch targets (Z/X also work).
      const now = performance.now();
      if (Math.abs(e.deltaY) > 4 && now - this.lastLockCycleAt > 200) {
        this.lastLockCycleAt = now;
        this.cycleLockTarget(e.deltaY > 0 ? 1 : -1);
      }
      return;
    }
    this.setCameraDistance(this.camDistanceUser + Math.sign(e.deltaY) * 0.55);
  };

  private queueJump() {
    const me = this.getLocalPlayer();
    const grounded = !me || me.pos.y <= getTerrainHeight(me.pos.x, me.pos.z) + 0.28;
    if (grounded) {
      this.jumpQueued = true;
      this.sendInputNow();
    } else {
      // Jump buffering: fire on landing if pressed just before touchdown.
      this.jumpBufferedUntil = performance.now() + 180;
    }
  }

  private onMouseDown = (e: MouseEvent) => {
    soundEngine.unlock();
    if (this.isPaused || this.isInventoryOpen) return;
    if (this.mobileModeActive) return;

    const canvas = this.renderer.domElement;
    if (e.target !== canvas) return;
    if (!this.worldInteracted) {
      this.worldInteracted = true;
      this.onPointerLockChange?.(true);
      this.requestLock();
      return;
    }

    if (!this.pointerLocked) {
      this.requestLock();
      if (e.button === 1 || e.button === 2) {
        this.mouseDragRotating = true;
      }
    }

    if (e.button === 0) {
      if (e.shiftKey) {
        if (this.triggerCombatAction('heavy_attack')) soundEngine.playSwing(true);
        return;
      }
      this.leftMouseHeld = true;
      this.leftMouseDownTime = performance.now();
      this.chargeFxAt = 0;
    } else if (e.button === 2) {
      this.rightMouseHeld = true;
      this.rightMouseDownTime = performance.now();
      this.blockStartedClientAt = performance.now();
      this.sendInputNow(); // parry window starts server-side ASAP
    } else if (e.button === 1) {
      e.preventDefault();
      this.toggleLockOn();
    }
  };

  private onMouseUp = (e: MouseEvent) => {
    this.mouseDragRotating = false;
    if (this.mobileModeActive) {
      this.leftMouseHeld = false;
      this.rightMouseHeld = false;
      return;
    }
    if (e.button === 0 && this.leftMouseHeld) {
      const elapsed = performance.now() - this.leftMouseDownTime;
      this.leftMouseHeld = false;
      if (!this.isPaused && !this.isInventoryOpen) {
        this.releaseLightOrCharged(elapsed);
      }
    } else if (e.button === 2 && this.rightMouseHeld) {
      const elapsed = performance.now() - this.rightMouseDownTime;
      this.rightMouseHeld = false;
      this.sendInputNow(); // drop guard immediately
      if (elapsed < 200 && !this.isPaused && !this.isInventoryOpen) {
        // Documented dual-use: RMB tap = heavy, hold = block/parry.
        if (this.triggerCombatAction('heavy_attack')) soundEngine.playSwing(true);
      }
    }
  };

  private releaseLightOrCharged(elapsedMs: number) {
    const charged = elapsedMs > 360;
    const action: CombatActionType = charged ? 'charged_attack' : 'light_attack';
    if (!this.triggerCombatAction(action)) return;
    const me = this.getLocalPlayer();
    if (me && WEAPONS[me.equippedWeapon].isRanged) {
      soundEngine.playCast();
    } else {
      soundEngine.playSwing(charged);
    }
  }

  private onContextMenu = (e: MouseEvent) => {
    e.preventDefault();
  };

  private onPointerLockChangeEvent = () => {
    this.pointerLocked = document.pointerLockElement === this.renderer.domElement;
    this.renderer.domElement.style.cursor = this.pointerLocked ? 'none' : 'default';
    this.onPointerLockChange?.(this.pointerLocked);
  };

  private onResize = () => {
    const cw = this.container.clientWidth;
    const ch = this.container.clientHeight;
    if (cw <= 0 || ch <= 0) return;

    const aspect = cw / ch;
    let targetW = Math.min(cw, this.graphicsProfile.maxWidth);
    let targetH = Math.min(ch, this.graphicsProfile.maxHeight);
    if (targetW / targetH > aspect) targetW = Math.round(targetH * aspect);
    else targetH = Math.round(targetW / aspect);

    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.graphicsProfile.maxDpr));
    this.renderer.setSize(targetW, targetH, false);
    this.composer.setSize(targetW, targetH);
    this.bloomPass.resolution.set(targetW, targetH);
  };

  private onWebGLContextLost = (e: Event) => {
    e.preventDefault();
    this.rafRunning = false;
  };

  private onWebGLContextRestored = () => {
    if (!this.rafRunning) this.startLoop();
  };

  private bindEvents() {
    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('mousemove', this.onMouseMove);
    window.addEventListener('mousedown', this.onMouseDown);
    window.addEventListener('mouseup', this.onMouseUp);
    window.addEventListener('contextmenu', this.onContextMenu);
    window.addEventListener('wheel', this.onWheel, { passive: true });
    window.addEventListener('eo-settings-changed', this.onSettingsEvent);
    window.addEventListener('storage', this.onSettingsEvent);
    window.addEventListener('resize', this.onResize);
    document.addEventListener('pointerlockchange', this.onPointerLockChangeEvent);
    this.renderer.domElement.addEventListener('webglcontextlost', this.onWebGLContextLost);
    this.renderer.domElement.addEventListener('webglcontextrestored', this.onWebGLContextRestored);
  }

  public setMenuState(paused: boolean, invOpen: boolean) {
    this.isPaused = paused;
    this.isInventoryOpen = invOpen;
    if (paused || invOpen) {
      if (document.pointerLockElement) document.exitPointerLock?.();
      this.keys.clear();
      this.rightMouseHeld = false;
      this.leftMouseHeld = false;
      this.bufferedAction = null;
      this.smoothedMove = { x: 0, z: 0 };
      this.desiredMove = { x: 0, z: 0 };
      this.sendInputNow();
    }
  }

  public requestLock() {
    try {
      const res = this.renderer.domElement.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (res && typeof res.catch === 'function') {
        res.catch(() => {});
      }
    } catch {
      // Ignore pointer lock rejection in restricted/embedded frames
    }
  }

  public sendEmote(emote: EmoteType) {
    this.socket.emit('emote', { emote });
  }

  /** Stamina cost used for client-side prediction/feedback only. */
  private predictedStaminaCost(action: CombatActionType): number {
    const me = this.getLocalPlayer();
    if (!me) return 0;
    const weapon = WEAPONS[me.equippedWeapon];
    switch (action) {
      case 'light_attack': return weapon.lightStamina;
      case 'heavy_attack': return weapon.heavyStamina;
      case 'charged_attack': return Math.round(weapon.heavyStamina * 1.25);
      case 'dodge': return 22; // v3 BALANCE dodge cost (was 16)
      default: return 0;
    }
  }

  private predictedStamina(): number {
    const me = this.getLocalPlayer();
    if (!me) return 0;
    // Snapshot is up to ~50ms + latency old; credit passive regen so
    // prediction does not falsely refuse actions the server accepts.
    const ageSec = Math.min(0.35, (performance.now() - this.snapshotReceivedAt) / 1000);
    // v3 BALANCE: regen 13/s (6/s blocking), was 26/8.
    return Math.min(me.maxStamina, me.stamina + (me.blocking ? 6 : 13) * ageSec);
  }

  /**
   * Send a combat action intent. The server remains authoritative for
   * whether it lands, its damage and its cost. Client-side we only:
   * buffer inputs pressed during swing recovery (combo chaining),
   * predict stamina for sound/FX gating, and give dodge an explicit
   * direction (including backstep) via a fresh movement packet.
   * Returns true when the action was sent or buffered.
   */
  public triggerCombatAction(actionIn: CombatActionType, fromBuffer = false): boolean {
    const me = this.getLocalPlayer();
    if (me && (me.dead || me.downed)) return false;
    // v3 aliases: potions are flasks now; bond heal has its own event.
    const action = (actionIn as string) === 'use_potion'
      ? ('use_flask' as CombatActionType) : actionIn;
    if ((action as string) === 'bond_heal') {
      this.bondHeal();
      return true;
    }
    const exhausted = Boolean((me as (PlayerState & { exhausted?: boolean }) | undefined)?.exhausted);
    if (exhausted && (action === 'dodge' || action === 'heavy_attack' || action === 'charged_attack')) {
      soundEngine.playExhausted();
      // Still emit: server is authoritative and may have recovered us.
    }

    const bufferable =
      action === 'light_attack' || action === 'heavy_attack' ||
      action === 'charged_attack' || action === 'dodge';
    if (!fromBuffer && bufferable && me && LOCKED_ANIM_STATES.includes(me.animState as string) && me.animTimer > 0.14) {
      // Pressed during a swing: chain it as the recovery window opens
      // (server accepts interrupts at animTimer <= 0.14).
      this.bufferedAction = { action, expiresAt: performance.now() + 420 };
      return true;
    }

    const cost = this.predictedStaminaCost(action);
    const staminaOk = !me || this.predictedStamina() >= cost;

    if (action === 'dodge') {
      // Directional dodge / backstep: the server dashes along the last
      // movement input, so send a fresh packet describing the intended
      // direction first (socket order guarantees it is stored first).
      const raw = this.desiredMove;
      const mag = Math.hypot(raw.x, raw.z);
      const blocking = this.rightMouseHeld || this.mobileBlocking;
      let moveX = 0;
      let moveZ = -1; // forward roll
      let backstep = false;
      if (mag > 0.22) {
        moveX = raw.x / mag;
        moveZ = raw.z / mag;
        backstep = Boolean(this.lockTargetId) && moveZ > 0.55 && Math.abs(moveX) < 0.6;
      } else if (this.lockTargetId || blocking) {
        moveZ = 1; // backstep: dash away while keeping facing (visual)
        backstep = true;
      }
      const savedJump = this.jumpQueued;
      const input = this.buildMoveInput();
      this.jumpQueued = savedJump;
      input.jump = false;
      input.moveX = moveX;
      input.moveZ = moveZ;
      input.sprint = false;
      input.blocking = false;
      this.socket.emit('player_input', input);
      this.inputSendAccum = 0;
      if (staminaOk) {
        // Predicted i-frame window (server grants 0.36s); shell FX only.
        this.predictedIframeUntil = performance.now() + 360;
        this.dodgeFovUntil = performance.now() + 320;
        if (backstep) this.backstepFacingUntil = performance.now() + 460;
        if (me) {
          this.spawnCappedBurst(
            { x: me.pos.x, y: me.pos.y + 0.25, z: me.pos.z },
            '#a5f3fc', 8, 3.4
          );
        }
      }
    }

    let aimYaw = me?.yaw ?? this.camYawTarget + Math.PI;
    if (this.lockTargetId && me) {
      const targetPos = this.getLockTargetPos();
      if (targetPos) {
        aimYaw = Math.atan2(targetPos.x - me.pos.x, targetPos.z - me.pos.z);
      }
    } else if (
      action === 'light_attack' || action === 'heavy_attack' ||
      action === 'charged_attack' || action === 'special_ability'
    ) {
      // Aim in camera look forward direction when attacking.
      aimYaw = this.camYawTarget + Math.PI;
    }
    this.socket.emit('combat_action', { action, aimYaw });
    return staminaOk;
  }

  /** Fire a buffered combo/dodge input when the recovery window opens. */
  private processBufferedAction() {
    if (!this.bufferedAction) return;
    const now = performance.now();
    if (now > this.bufferedAction.expiresAt) {
      this.bufferedAction = null;
      return;
    }
    const me = this.getLocalPlayer();
    if (!me) return;
    if (!LOCKED_ANIM_STATES.includes(me.animState as string) || me.animTimer <= 0.13) {
      const { action } = this.bufferedAction;
      this.bufferedAction = null;
      if (this.triggerCombatAction(action, true)) {
        if (action === 'dodge') soundEngine.playDodge();
        else if (WEAPONS[me.equippedWeapon].isRanged) soundEngine.playCast();
        else soundEngine.playSwing(action !== 'light_attack');
      }
    }
  }

  private toggleLockOn() {
    if (this.lockTargetId) {
      this.lockTargetId = null;
      return;
    }
    const me = this.getLocalPlayer();
    if (!me || !this.latestSnapshot) return;

    // Prefer what the player is looking at, then proximity; bosses get
    // a small priority so arena lock-on feels intentional.
    const camForward = this.camYawTarget + Math.PI;
    let best: { id: string; pos: { x: number; y: number; z: number }; score: number } | null = null;
    for (const c of this.lockCandidates(me)) {
      let dAng = c.bearing - camForward;
      while (dAng > Math.PI) dAng -= Math.PI * 2;
      while (dAng < -Math.PI) dAng += Math.PI * 2;
      const angleDeg = Math.abs(dAng) * (180 / Math.PI);
      if (angleDeg > 100 && c.dist > 7) continue; // behind us and far: ignore
      const score = c.dist + angleDeg * 0.16 - (c.isBoss ? 5 : 0);
      if (!best || score < best.score) best = { id: c.id, pos: c.pos, score };
    }
    this.lockTargetId = best?.id ?? null;
    if (best) this.announceLock(best.pos);
  }

  private getLockTargetPos(): { x: number; y: number; z: number } | null {
    if (!this.lockTargetId || !this.latestSnapshot) return null;
    const me = this.getLocalPlayer();
    const boss = this.latestSnapshot.bosses.find((b) => b.id === this.lockTargetId && !b.defeated && b.state !== 'dead');
    const enemy = boss
      ? undefined
      : this.latestSnapshot.enemies.find((e) => e.id === this.lockTargetId && e.state !== 'dead' && e.invisibleTimer <= 0);
    const pos = boss?.pos ?? enemy?.pos;
    if (!pos) {
      this.lockTargetId = null;
      return null;
    }
    if (me && Math.hypot(pos.x - me.pos.x, pos.z - me.pos.z) > 38) {
      this.lockTargetId = null;
      return null;
    }
    return pos;
  }

  public getLocalPlayer(): PlayerState | undefined {
    return this.latestSnapshot?.players.find((p) => p.id === this.localPlayerId);
  }

  /**
   * Raw desired movement intent from keys/thumbstick. Analog magnitude
   * is preserved (deadzone + rescale) so walk/jog/run intent reaches
   * the server in the input vector; Alt is a walk modifier.
   */
  private readDesiredMove(): { x: number; z: number } {
    let moveX = this.mobileMoveX;
    let moveZ = this.mobileMoveZ;
    if (!this.isPaused && !this.isInventoryOpen) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
    } else {
      moveX = 0;
      moveZ = 0;
    }
    const len = Math.hypot(moveX, moveZ);
    if (len > 1) {
      moveX /= len;
      moveZ /= len;
    } else if (len < 0.14) {
      moveX = 0;
      moveZ = 0;
    } else if (this.mobileModeActive) {
      // Rescale past the deadzone so gentle thumb pressure = walk intent.
      const scaled = (len - 0.14) / 0.86;
      moveX = (moveX / len) * scaled;
      moveZ = (moveZ / len) * scaled;
    }
    this.walkModifier =
      this.keys.has('AltLeft') || this.keys.has('AltRight');
    if (this.walkModifier) {
      moveX *= 0.42;
      moveZ *= 0.42;
    }
    return { x: moveX, z: moveZ };
  }

  /** Accel/decel shaping: intent ramps instead of snapping on/off. */
  private updateInputSmoothing(dt: number) {
    this.desiredMove = this.readDesiredMove();
    const cur = this.smoothedMove;
    const des = this.desiredMove;
    const curMag = Math.hypot(cur.x, cur.z);
    const desMag = Math.hypot(des.x, des.z);
    const rate = desMag > curMag ? 8.5 : 11;
    const k = 1 - Math.exp(-dt * rate);
    cur.x += (des.x - cur.x) * k;
    cur.z += (des.z - cur.z) * k;
    if (desMag === 0 && Math.hypot(cur.x, cur.z) < 0.02) {
      cur.x = 0;
      cur.z = 0;
    }
  }

  private buildMoveInput(): PlayerMoveInput {
    const jump = this.jumpQueued;
    this.jumpQueued = false;
    const mag = Math.hypot(this.smoothedMove.x, this.smoothedMove.z);
    const blocking = this.rightMouseHeld || this.mobileBlocking;
    const me = this.getLocalPlayer();
    const wantSprint =
      this.mobileSprint || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');
    return {
      moveX: this.smoothedMove.x,
      moveZ: this.smoothedMove.z,
      cameraYaw: this.camYawTarget,
      // Sprint only with real forward intent and predicted stamina;
      // the server re-checks stamina/blocking authoritatively.
      // v3 BALANCE speeds (server): walk 4.4, sprint 6.6; exhausted
      // players cannot sprint until stamina recovers past 30%.
      sprint: Boolean(
        wantSprint && !this.walkModifier && !blocking && mag > 0.55 &&
        (!me || (me.stamina > 3 &&
          !(me as PlayerState & { exhausted?: boolean }).exhausted))
      ),
      jump,
      blocking,
      lockTargetId: this.lockTargetId
    };
  }

  private sendInputNow() {
    this.socket.emit('player_input', this.buildMoveInput());
    this.inputSendAccum = 0;
  }

  private startLoop() {
    this.rafRunning = true;
    const step = (now: number) => {
      if (!this.rafRunning) return;
      const rawDt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      const timeSec = now / 1000;

      // Settings poll (change-detected; event listener is primary).
      if (now - this.settingsPollAt > 750) {
        this.settingsPollAt = now;
        this.refreshGameplaySettings();
      }

      this.updateInputSmoothing(rawDt);
      this.processBufferedAction();
      this.updateChargeState(now);
      this.updateJumpBuffer(now);

      this.inputSendAccum += rawDt;
      if (this.inputSendAccum >= 0.045) {
        this.inputSendAccum = 0;
        this.socket.emit('player_input', this.buildMoveInput());
      }

      // Hit-stop: brief visual time dilation on crits/parries. Input
      // and networking keep real time; only presentation slows.
      const visualDt = now < this.hitStopUntil ? rawDt * 0.14 : rawDt;
      this.updateVisuals(visualDt, timeSec);
      if (this.graphicsProfile.bloomEnabled) {
        this.composer.render();
      } else {
        this.renderer.render(this.scene, this.camera);
      }
      this.animFrame = requestAnimationFrame(step);
    };
    this.animFrame = requestAnimationFrame(step);
  }

  private updateChargeState(now: number) {
    if (!this.leftMouseHeld || this.isPaused || this.isInventoryOpen) return;
    const held = now - this.leftMouseDownTime;
    if (held > 360) {
      // Charging: gathering particles at the weapon, capped.
      if (now - this.chargeFxAt > 110) {
        this.chargeFxAt = now;
        const me = this.getLocalPlayer();
        if (me) {
          const col = WEAPONS[me.equippedWeapon].trailColor;
          this.spawnCappedBurst(
            {
              x: me.pos.x + Math.sin(me.yaw) * 0.9,
              y: me.pos.y + 1.25,
              z: me.pos.z + Math.cos(me.yaw) * 0.9
            },
            col, 4, 1.6
          );
        }
      }
      if (held > 1150) {
        // Full charge auto-releases so holding never stalls the fight.
        this.leftMouseHeld = false;
        this.releaseLightOrCharged(held);
      }
    }
  }

  private updateJumpBuffer(now: number) {
    const me = this.getLocalPlayer();
    if (!me) return;
    const grounded = me.pos.y <= getTerrainHeight(me.pos.x, me.pos.z) + 0.28;
    if (grounded && !this.wasGrounded) {
      // Landing dust + a whisper of camera dip on hard falls.
      if (me.velY < -4) {
        this.spawnCappedBurst({ x: me.pos.x, y: me.pos.y + 0.15, z: me.pos.z }, '#cbd5e1', 7, 2.6);
        if (me.velY < -9) this.addShake(0.14);
      }
      if (now < this.jumpBufferedUntil) {
        this.jumpBufferedUntil = 0;
        this.jumpQueued = true;
        this.sendInputNow();
      }
    }
    this.wasGrounded = grounded;
  }

  private updateVisuals(dt: number, timeSec: number) {
    const snap = this.latestSnapshot;
    const me = this.getLocalPlayer();
    const nowMs = performance.now();
    const lockPos = this.getLockTargetPos();

    // Smoothly interpolate players & animate rigs. Interpolation is
    // frame-rate independent; measured rig velocity drives clip rate
    // and lean so animation matches actual ground speed.
    if (snap) {
      for (const p of snap.players) {
        const entry = this.playerRigs.get(p.id);
        if (!entry) continue;
        const rigPos = entry.rig.root.position;
        const distToTarget = rigPos.distanceTo(entry.targetPos);
        if (distToTarget > 7) {
          rigPos.copy(entry.targetPos); // teleport/respawn: snap
          entry.vel.set(0, 0, 0);
        } else {
          const isMe = p.id === this.localPlayerId;
          const k = 1 - Math.exp(-dt * (isMe ? 15 : 11));
          const prevX = rigPos.x;
          const prevZ = rigPos.z;
          rigPos.lerp(entry.targetPos, k);
          if (dt > 0.001) {
            const vx = (rigPos.x - prevX) / dt;
            const vz = (rigPos.z - prevZ) / dt;
            const vk = Math.min(1, dt * 8);
            entry.vel.x += (vx - entry.vel.x) * vk;
            entry.vel.z += (vz - entry.vel.z) * vk;
          }
        }
        const groundSpeed = Math.hypot(entry.vel.x, entry.vel.z);

        // Facing: server yaw normally; local player keeps facing the
        // lock target / camera while strafing, blocking or backstepping
        // so movement reads as strafing instead of turning away.
        let desiredYaw = entry.targetYaw;
        const isMe = p.id === this.localPlayerId;
        if (isMe && lockPos && (groundSpeed > 0.4 || p.blocking || nowMs < this.backstepFacingUntil)) {
          desiredYaw = Math.atan2(lockPos.x - p.pos.x, lockPos.z - p.pos.z);
        } else if (isMe && p.blocking && groundSpeed > 0.4) {
          desiredYaw = this.camYawTarget + Math.PI;
        }
        let diff = desiredYaw - entry.rig.root.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        const maxTurn = (isMe ? 11 : 8.5) * dt;
        entry.rig.root.rotation.y += THREE.MathUtils.clamp(
          diff * (1 - Math.exp(-dt * 13)), -maxTurn, maxTurn
        );

        // Lean: acceleration + strafe + terrain slope underfoot.
        const facing = entry.rig.root.rotation.y;
        const fwdX = Math.sin(facing);
        const fwdZ = Math.cos(facing);
        const leftX = fwdZ;
        const leftZ = -fwdX;
        const sideSpeed = entry.vel.x * leftX + entry.vel.z * leftZ;
        let leanForward = 0;
        const terrainHere = getTerrainHeight(p.pos.x, p.pos.z);
        if (p.pos.y - terrainHere < 0.35 && groundSpeed > 0.5) {
          const ahead = getTerrainHeight(p.pos.x + fwdX * 0.9, p.pos.z + fwdZ * 0.9);
          const behind = getTerrainHeight(p.pos.x - fwdX * 0.9, p.pos.z - fwdZ * 0.9);
          leanForward += Math.atan2(ahead - behind, 1.8) * 0.55;
        }

        // Guard/parry-window flash + i-frame shell.
        let guardFlash = 0;
        if (p.animState === 'parry') guardFlash = 1;
        else if (p.blocking) {
          const windowSec = (SHIELDS[p.equippedShield] || SHIELDS.none).parryWindowSec;
          const heldSec = isMe && this.blockStartedClientAt
            ? (nowMs - this.blockStartedClientAt) / 1000
            : p.blockStartedAt
            ? (Date.now() - p.blockStartedAt) / 1000
            : 99;
          if (heldSec >= 0 && heldSec < windowSec) guardFlash = 1 - heldSec / windowSec;
          else guardFlash = 0.22; // steady guard read after the window
        }
        let iframeStrength = p.iFrames > 0 ? Math.min(1, p.iFrames / 0.36) : 0;
        if (isMe && nowMs < this.predictedIframeUntil) {
          iframeStrength = Math.max(iframeStrength, 0.85);
        }

        // Weapon-trail particles on swing start (any player).
        if (entry.prevAnim !== p.animState) {
          const swinging =
            p.animState === 'attack1' || p.animState === 'attack2' || p.animState === 'attack3' ||
            p.animState === 'heavy' || p.animState === 'charged' || p.animState === 'special';
          if (swinging) {
            this.spawnCappedBurst(
              {
                x: rigPos.x + Math.sin(p.yaw) * 1.25,
                y: rigPos.y + 1.25,
                z: rigPos.z + Math.cos(p.yaw) * 1.25
              },
              WEAPONS[p.equippedWeapon].trailColor,
              p.animState === 'attack1' ? 6 : 8,
              3.6
            );
          }
          if (p.animState === ('drink' as AnimState)) {
            this.vfx.spawnFlaskFx(rigPos);
            if (isMe) soundEngine.playFlask();
          } else if (p.animState === ('parry_success' as AnimState)) {
            this.spawnCappedBurst(
              { x: rigPos.x, y: rigPos.y + 1.2, z: rigPos.z }, '#fbbf24', 16, 6);
            this.vfx.spawnShockwave(rigPos, '#fbbf24', 2.6);
            soundEngine.playParry();
            if (isMe) this.addHitStop(40);
          } else if (p.animState === ('hurt' as AnimState) && isMe) {
            soundEngine.playPlayerHurt();
            this.addShake(0.18);
          } else if (p.animState === ('boss_phase' as AnimState)) {
            this.vfx.spawnShockwave(rigPos, '#e8c877', 4);
          }
          entry.prevAnim = p.animState;
        }

        const pv3 = p as PlayerState & {
          exhausted?: boolean;
          statusEffects?: Array<{ kind: 'burn' | 'frost' | 'poison'; remaining: number }>;
        };
        const statusKind = (pv3.statusEffects ?? [])
          .filter((e) => e.remaining > 0)
          .sort((a, b) => b.remaining - a.remaining)[0]?.kind ?? null;
        if (isMe) {
          const ex = Boolean(pv3.exhausted);
          if (ex && !this.wasExhausted) soundEngine.playExhausted();
          this.wasExhausted = ex;
        }
        updateHumanoidAnimation(entry.rig, p.animState, dt, p.animTimer, {
          exhausted: Boolean(pv3.exhausted),
          statusKind,
          speed: groundSpeed,
          leanForward,
          leanSide: THREE.MathUtils.clamp(sideSpeed * 0.02, -0.16, 0.16),
          guardFlash,
          iframeStrength
        });
      }

      for (const e of snap.enemies) {
        const entry = this.enemyVisuals.get(e.id);
        if (!entry) continue;
        const pos = entry.vis.root.position;
        if (pos.distanceTo(entry.targetPos) > 8) pos.copy(entry.targetPos);
        else {
          const k = 1 - Math.exp(-dt * 11);
          pos.x += (entry.targetPos.x - pos.x) * k;
          pos.z += (entry.targetPos.z - pos.z) * k;
        }
        animateEnemyVisual(entry.vis, e, dt, timeSec, this.camera.position, this.graphicsProfile.enemyDrawDistance);
      }

      for (const b of snap.bosses) {
        const entry = this.bossVisuals.get(b.id);
        if (!entry) continue;
        const pos = entry.vis.root.position;
        if (pos.distanceTo(entry.targetPos) > 9) pos.copy(entry.targetPos);
        else {
          const k = 1 - Math.exp(-dt * 10);
          pos.x += (entry.targetPos.x - pos.x) * k;
          pos.z += (entry.targetPos.z - pos.z) * k;
        }
        animateBossVisual(entry.vis, b, timeSec, dt);
      }

      const region = me ? getRegionAt(me.pos.x, me.pos.z) : 'forgotten_kingdom';
      const snapV3 = snap as RoomSnapshot & {
        puzzles?: Array<{ id: string; solved?: boolean; nodes?: Array<{ id: string; label?: string; pos: { x: number; y: number; z: number }; active?: boolean }> }>;
        markers?: Array<{ id: string; kind?: string; pos: { x: number; y: number; z: number } }>;
        story?: { objectiveId?: string; objectiveText?: string; objectiveHint?: string;
                  objectivePos?: { x: number; y: number; z: number } };
      };
      this.world.update(
        timeSec,
        dt,
        region,
        snap.environment,
        snap.shrines,
        snap.chests,
        snap.collectibles,
        snap.coopDoors,
        snap.traps,
        this.scene,
        {
          puzzles: snapV3.puzzles ?? [],
          markers: snapV3.markers ?? [],
          story: snapV3.story
            ? { ...snapV3.story, objectivePos: snapV3.story.objectivePos ?? this.deriveObjectivePos(snap) ?? undefined }
            : undefined
        }
      );
      this.vfx.syncProjectiles(snap.projectiles);
      this.vfx.updateBondTether(snap.players, timeSec);
      // Procedural audio: region ambience + exploration/combat crossfade.
      soundEngine.setRegionAmbience(region);
      const bossActive = snap.bosses.some((b) => b.hp > 0 && b.hp < b.maxHp);
      const aggroNear = me
        ? snap.enemies.some(
            (e) => e.hp > 0 && Math.hypot(e.pos.x - me.pos.x, e.pos.z - me.pos.z) < 16 && e.state !== 'patrol' && e.state !== 'idle' && e.state !== 'dead'
          )
        : false;
      soundEngine.setCombatIntensity(bossActive ? 1 : aggroNear ? 0.65 : 0);
      if (me && (me.animState === 'run' || me.animState === 'sprint' || me.animState === 'walk')) {
        const stepInterval = me.animState === 'sprint' ? 0.34 : me.animState === 'run' ? 0.44 : 0.56;
        if (timeSec - this.lastFootstepAt >= stepInterval) {
          this.lastFootstepAt = timeSec;
          soundEngine.playFootstep(region === 'sunken_ruins' ? 'stone' : 'grass', me.animState === 'sprint');
        }
      }
    }

    this.vfx.update(dt);
    this.vfx.updateLockReticle(lockPos, timeSec);

    if (me) {
      this.updateCamera(dt, timeSec, me, snap, lockPos);
    }

    // Update floating damage texts & project UI overlays
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const f = this.floatingTexts[i];
      f.life -= dt;
      f.pos.y += dt * (f.isCrit ? 1.45 : 1.15);
      if (f.life <= 0) this.floatingTexts.splice(i, 1);
    }

    if (snap && this.onSnapshot) {
      const labels = this.projectPlayerLabels(snap.players);
      const floats = this.projectFloatingTexts();
      const prompt = this.computeInteractPrompt(snap, me);
      this.onSnapshot(snap, labels, floats, prompt);
    }
  }

  /**
   * Over-shoulder camera: smoothed yaw/pitch, shoulder offset that
   * tightens when locked/blocking/charging, distance that breathes
   * with sprint/boss context, ray-marched collision pull-in against
   * terrain + world obstacles, FOV kick, and trauma-based shake.
   */
  private updateCamera(
    dt: number,
    timeSec: number,
    me: PlayerState,
    snap: RoomSnapshot | null,
    lockPos: { x: number; y: number; z: number } | null
  ) {
    const rigEntry = this.playerRigs.get(me.id);
    const focusTarget = rigEntry
      ? rigEntry.rig.root.position.clone().add(new THREE.Vector3(0, 1.55, 0))
      : new THREE.Vector3(me.pos.x, me.pos.y + 1.55, me.pos.z);
    if (this.camFocus.distanceTo(focusTarget) > 8) this.camFocus.copy(focusTarget);
    else this.camFocus.lerp(focusTarget, 1 - Math.exp(-dt * 14));
    const focus = this.camFocus;

    // Lock-on yaw assist: ease the target yaw behind the player->target
    // line, stronger when the angle is large.
    if (lockPos) {
      const dx = lockPos.x - focus.x;
      const dz = lockPos.z - focus.z;
      const desiredYaw = Math.atan2(-dx, -dz);
      let dYaw = desiredYaw - this.camYawTarget;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      this.camYawTarget += dYaw * (1 - Math.exp(-dt * 3.4));
      // Pitch gently toward the target's height (tall bosses included).
      const dist = Math.max(2, Math.hypot(dx, dz));
      const desiredPitch = THREE.MathUtils.clamp(
        0.3 + Math.atan2(lockPos.y + 1.2 - focus.y, dist) * 0.55, -0.05, 0.85
      );
      this.camPitchTarget += (desiredPitch - this.camPitchTarget) * (1 - Math.exp(-dt * 1.0));
    }

    const camK = 1 - Math.exp(-dt * 20);
    let yawDiff = this.camYawTarget - this.cameraYaw;
    while (yawDiff > Math.PI) yawDiff -= Math.PI * 2;
    while (yawDiff < -Math.PI) yawDiff += Math.PI * 2;
    this.cameraYaw += yawDiff * camK;
    this.cameraPitch += (this.camPitchTarget - this.cameraPitch) * camK;

    const isBossNearby = snap?.bosses.some(
      (b) => !b.defeated && b.state !== 'dormant' && Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z) < b.arenaRadius + 4
    );
    const sprinting = me.animState === 'sprint';
    const charging = this.leftMouseHeld && performance.now() - this.leftMouseDownTime > 360;
    let desiredDist = this.camDistanceUser;
    if (isBossNearby) desiredDist = Math.max(desiredDist, 7.6);
    if (lockPos) desiredDist += 0.7;
    if (sprinting) desiredDist += 0.55;
    if (me.blocking) desiredDist -= 0.55;
    if (charging) desiredDist -= 0.4;
    desiredDist = clampNum(desiredDist, 3.4, 10.5, 5.8);
    this.camDistance += (desiredDist - this.camDistance) * (1 - Math.exp(-dt * 3.2));

    const shoulderTarget = lockPos || me.blocking || charging ? 0.72 : sprinting ? 0.3 : 0.45;
    this.camShoulder += (shoulderTarget - this.camShoulder) * (1 - Math.exp(-dt * 5));

    const sinYaw = Math.sin(this.cameraYaw);
    const cosYaw = Math.cos(this.cameraYaw);
    // Camera right vector (character appears left of centre).
    const right = new THREE.Vector3(cosYaw, 0, -sinYaw);
    const shoulderOffset = right.clone().multiplyScalar(this.camShoulder);
    const anchor = focus.clone().add(shoulderOffset);

    const dir = new THREE.Vector3(
      sinYaw * Math.cos(this.cameraPitch),
      Math.sin(this.cameraPitch),
      cosYaw * Math.cos(this.cameraPitch)
    );
    const desiredCam = anchor.clone().addScaledVector(dir, this.camDistance);
    desiredCam.y += 0.35;

    // Collision pull-in: march from anchor to desired position; stop
    // before terrain or a world obstacle blocks the segment.
    let allowed = 1;
    const steps = 12;
    for (let i = 2; i <= steps; i++) {
      const t = i / steps;
      const px = anchor.x + (desiredCam.x - anchor.x) * t;
      const py = anchor.y + (desiredCam.y - anchor.y) * t;
      const pz = anchor.z + (desiredCam.z - anchor.z) * t;
      if (py < getTerrainHeight(px, pz) + 0.55) {
        allowed = Math.max(0.16, t - 1 / steps);
        break;
      }
      const check = { x: px, y: py, z: pz };
      resolveWorldCollisions(check, 0.42, []);
      if (Math.hypot(check.x - px, check.z - pz) > 0.04) {
        allowed = Math.max(0.16, t - 1 / steps);
        break;
      }
    }
    const finalCam = anchor.clone().lerp(desiredCam, allowed);
    const floorY = getTerrainHeight(finalCam.x, finalCam.z) + 0.55;
    if (finalCam.y < floorY) finalCam.y = floorY;

    // Pull in fast, release slowly: no popping when leaving a wall.
    const currentDist = this.cameraPos.distanceTo(anchor);
    const finalDist = finalCam.distanceTo(anchor);
    const posRate = finalDist < currentDist - 0.05 ? 17 : 7.5;
    if (this.cameraPos.distanceTo(finalCam) > 9) this.cameraPos.copy(finalCam);
    else this.cameraPos.lerp(finalCam, 1 - Math.exp(-dt * posRate));

    // Trauma shake (reducedShake scales it down in addShake).
    this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 1.7);
    const shakeAmp = this.shakeTrauma * this.shakeTrauma * 0.34;
    const shakeOffset = new THREE.Vector3(
      Math.sin(timeSec * 61) * shakeAmp,
      Math.sin(timeSec * 53 + 1.7) * shakeAmp * 0.8,
      Math.cos(timeSec * 47 + 0.6) * shakeAmp
    );
    this.camera.position.copy(this.cameraPos).add(shakeOffset);

    const lookTarget = focus.clone().addScaledVector(right, this.camShoulder * 0.55);
    if (lockPos) {
      lookTarget.lerp(new THREE.Vector3(lockPos.x, lockPos.y + 1.6, lockPos.z), 0.34);
    }
    lookTarget.y += 0.12;
    if (this.camLook.distanceTo(lookTarget) > 9) this.camLook.copy(lookTarget);
    else this.camLook.lerp(lookTarget, 1 - Math.exp(-dt * (lockPos ? 11 : 16)));
    this.camera.lookAt(this.camLook.clone().add(shakeOffset.clone().multiplyScalar(0.5)));

    // FOV: sprint/dodge widen, charge/lock tighten.
    let fovTarget = 60;
    if (sprinting) fovTarget = 64.5;
    else if (performance.now() < this.dodgeFovUntil) fovTarget = 63;
    else if (charging) fovTarget = 56.5;
    else if (lockPos) fovTarget = 58.5;
    this.camFov += (fovTarget - this.camFov) * (1 - Math.exp(-dt * 6));
    if (Math.abs(this.camera.fov - this.camFov) > 0.02) {
      this.camera.fov = this.camFov;
      this.camera.updateProjectionMatrix();
    }

    // Keep shadow target centered on player while preserving sun/moon orbital angle
    this.world.dirLight.target.position.copy(focus);
  }

  private projectPlayerLabels(players: PlayerState[]): ProjectedLabel[] {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return players.map((p) => {
      const entry = this.playerRigs.get(p.id);
      const worldPos = entry
        ? entry.rig.root.position.clone().add(new THREE.Vector3(0, 2.12, 0))
        : new THREE.Vector3(p.pos.x, p.pos.y + 2.12, p.pos.z);
      const proj = worldPos.project(this.camera);
      const visible = p.connected && proj.z < 1 && proj.z > -1;
      return {
        id: p.id,
        name: p.appearance.name,
        slot: p.slot,
        x: (proj.x * 0.5 + 0.5) * w,
        y: (-proj.y * 0.5 + 0.5) * h,
        hpRatio: Math.max(0, p.hp / p.maxHp),
        downed: p.downed,
        connected: p.connected,
        visible,
        isMe: p.id === this.localPlayerId
      };
    });
  }

  private projectFloatingTexts(): FloatingDamageUI[] {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return this.floatingTexts
      .map((f): FloatingDamageUI | null => {
        const proj = f.pos.clone().project(this.camera);
        if (proj.z >= 1) return null;
        return {
          id: f.id,
          text: f.text,
          x: (proj.x * 0.5 + 0.5) * w,
          y: (-proj.y * 0.5 + 0.5) * h,
          opacity: Math.max(0, f.life / f.maxLife),
          isCrit: f.isCrit,
          isHeal: f.isHeal,
          scale: f.scale
        };
      })
      .filter((x): x is FloatingDamageUI => x !== null);
  }

  /** Objective beam position derived from objectiveId when the server
   *  sends no explicit objectivePos (contract StoryState has hint text). */
  private deriveObjectivePos(snap: RoomSnapshot): { x: number; y: number; z: number } | null {
    const story = (snap as RoomSnapshot & { story?: { objectiveId?: string } }).story;
    const id = (story?.objectiveId || '').toLowerCase();
    if (!id) return null;
    const bossAt = (bossId: string) => {
      const b = snap.bosses.find((x) => (x.id as string) === bossId);
      return b ? { x: b.arenaCenter.x, y: b.arenaCenter.y, z: b.arenaCenter.z } : null;
    };
    for (const bossId of ['ashen_warden', 'hollow_beast', 'queen_of_shadows',
                          'fallen_king', 'thornmother', 'drowned_choirmaster']) {
      if (id.includes(bossId) || id.includes(bossId.split('_')[0])) {
        const pos = bossAt(bossId);
        if (pos) return pos;
      }
    }
    if (id.includes('puzzle') || id.includes('rune') || id.includes('brazier')) {
      const puzzles = (snap as RoomSnapshot & {
        puzzles?: Array<{ solved?: boolean; nodes?: Array<{ pos: { x: number; y: number; z: number } }> }>;
      }).puzzles ?? [];
      const open = puzzles.find((pz) => !pz.solved && (pz.nodes?.length ?? 0) > 0);
      if (open?.nodes?.[0]) return open.nodes[0].pos;
    }
    if (id.includes('shrine') || id.includes('kindle') || id.includes('light')) {
      const unlit = snap.shrines.find((sh) => !sh.lit) ?? snap.shrines[0];
      if (unlit) return unlit.pos;
    }
    if (id.includes('rematch') || id.includes('mastery')) {
      const defeated = snap.bosses.find((b) => b.defeated);
      if (defeated) return defeated.arenaCenter;
    }
    return null;
  }

  private computeInteractPrompt(snap: RoomSnapshot, me?: PlayerState): string | null {
    if (!me || me.dead || me.downed) return null;
    const dist = (a: { x: number; z: number }, b: { x: number; z: number }) =>
      Math.hypot(a.x - b.x, a.z - b.z);

    const downedPartner = snap.players.find(
      (o) => o.id !== me.id && o.downed && dist(me.pos, o.pos) < 3.4
    );
    if (downedPartner) {
      return `[E] Revive ${downedPartner.appearance.name} (${Math.round(downedPartner.reviveProgress * 100)}%)`;
    }

    const puzzles = (snap as RoomSnapshot & {
      puzzles?: Array<{ name?: string; solved?: boolean; progress?: number;
        nodes?: Array<{ label?: string; pos: { x: number; z: number }; active?: boolean }> }>;
    }).puzzles ?? [];
    for (const puzzle of puzzles) {
      if (puzzle.solved) continue;
      for (const node of puzzle.nodes ?? []) {
        if (dist(me.pos, node.pos) <= 6) {
          return `[E] ${node.label || 'Activate'} — ${puzzle.name || 'Puzzle'}` +
            (typeof puzzle.progress === 'number' ? ` (${puzzle.progress})` : '');
        }
      }
    }

    for (const s of snap.shrines) {
      if (dist(me.pos, s.pos) < 4.0) {
        return s.lit
          ? `[E] Rest at ${s.name} · [B] Shop / Travel`
          : `[E] Kindle ${s.name}`;
      }
    }

    for (const c of snap.chests) {
      if (!c.opened && dist(me.pos, c.pos) < 3.5) {
        return `[E] Open Treasure Chest`;
      }
    }

    for (const col of snap.collectibles) {
      if (!col.collected && dist(me.pos, col.pos) < 3.4) {
        return `[E] Collect ${col.label}`;
      }
    }

    const connectedCount = snap.players.filter((p) => p.connected).length;
    for (const d of snap.coopDoors) {
      if (!d.open && dist(me.pos, d.pos) < 6.5) {
        if (connectedCount <= 1) {
          return `[E] Channel Solo Resonance to Open ${d.name}`;
        }
        return `${d.name} — Both players must stand on the Twin Rune Seals together`;
      }
    }

    return null;
  }

  public dispose() {
    this.rafRunning = false;
    this.socket.off('room_snapshot');
    this.socket.off('world_event');
    cancelAnimationFrame(this.animFrame);
    if (this.pingInterval) clearInterval(this.pingInterval);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('wheel', this.onWheel);
    window.removeEventListener('eo-settings-changed', this.onSettingsEvent);
    window.removeEventListener('storage', this.onSettingsEvent);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeEvent);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onWebGLContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onWebGLContextRestored);
    this.composer.dispose();
    this.renderer.dispose();
  }
}

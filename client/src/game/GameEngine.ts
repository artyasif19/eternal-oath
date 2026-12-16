import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { Socket } from 'socket.io-client';
import {
  CharacterAppearance,
  CombatActionType,
  EmoteType,
  PlayerMoveInput,
  PlayerState,
  RoomSnapshot,
  WorldEventPacket
} from '../../../shared/types';
import { getRegionAt, getTerrainHeight, resolveWorldCollisions } from '../../../shared/worldLayout';
import { WEAPONS } from '../../../shared/gameData';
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
}

interface FloatingWorldText {
  id: string;
  pos: THREE.Vector3;
  text: string;
  life: number;
  maxLife: number;
  isCrit: boolean;
  isHeal: boolean;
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

  private playerRigs = new Map<string, { rig: HumanoidRig; targetPos: THREE.Vector3; targetYaw: number; appearanceKey: string }>();
  private enemyVisuals = new Map<string, { vis: CreatureVisual; targetPos: THREE.Vector3; targetYaw: number }>();
  private bossVisuals = new Map<string, { vis: CreatureVisual; targetPos: THREE.Vector3; targetYaw: number }>();

  public latestSnapshot: RoomSnapshot | null = null;
  private floatingTexts: FloatingWorldText[] = [];

  // Input & Camera state
  private keys = new Set<string>();
  private cameraYaw = 0;
  private cameraPitch = 0.34;
  private cameraPos = new THREE.Vector3(0, 5.5, 22);
  private lockTargetId: string | null = null;
  private isPaused = false;
  private isInventoryOpen = false;
  private pointerLocked = false;
  private worldInteracted = false;
  private mouseDragRotating = false;
  private rightMouseDownTime = 0;
  private rightMouseHeld = false;
  private leftMouseDownTime = 0;
  private leftMouseHeld = false;
  private jumpQueued = false;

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
    this.bindEvents();
    this.bindNetwork();
    this.startLoop();
  }

  public applyGraphicsProfile(mode: GraphicsQualityMode, sensitivity?: number) {
    if (typeof sensitivity === 'number') {
      this.mouseSensitivity = sensitivity;
    }
    this.graphicsProfile = resolveGraphicsProfile(mode);
    this.renderer.shadowMap.enabled = this.graphicsProfile.shadowsEnabled;
    this.world.dirLight.castShadow = this.graphicsProfile.shadowsEnabled;
    this.bloomPass.enabled = this.graphicsProfile.bloomEnabled;
    this.onResize();
  }

  public setMobileMove(x: number, z: number, sprint: boolean) {
    this.mobileMoveX = x;
    this.mobileMoveZ = z;
    this.mobileSprint = sprint;
  }

  public addMobileCameraDelta(dx: number, dy: number) {
    if (this.isPaused || this.isInventoryOpen) return;
    const sens = 0.0042 * this.mouseSensitivity;
    this.cameraYaw -= dx * sens;
    this.cameraPitch = Math.max(0.08, Math.min(1.05, this.cameraPitch + dy * sens * 0.85));
  }

  public setMobileBlocking(held: boolean) {
    this.mobileBlocking = held;
  }

  public sendInteract() {
    this.socket.emit('interact');
  }

  public toggleLockOnPublic() {
    this.toggleLockOn();
  }

  private bindNetwork() {
    this.socket.on('room_snapshot', (snap: RoomSnapshot) => {
      this.latestSnapshot = snap;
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
    if (ev.kind === 'damage_number' && ev.pos && typeof ev.value === 'number') {
      this.floatingTexts.push({
        id: ev.id,
        pos: new THREE.Vector3(ev.pos.x + (Math.random() - 0.5) * 0.5, ev.pos.y + 0.3, ev.pos.z),
        text: ev.isHeal ? `+${ev.value}` : ev.isCrit ? `${ev.value}!` : `${ev.value}`,
        life: 0.95,
        maxLife: 0.95,
        isCrit: Boolean(ev.isCrit),
        isHeal: Boolean(ev.isHeal)
      });
      if (!ev.isHeal) {
        this.vfx.spawnBurst(ev.pos, ev.isCrit ? '#fde047' : '#fb923c', ev.isCrit ? 18 : 9);
        soundEngine.playHit(Boolean(ev.isCrit));
      }
    } else if (ev.kind === 'parry_spark' && ev.pos) {
      this.vfx.spawnBurst(ev.pos, '#fef08a', 18, 7.5);
      this.vfx.spawnShockwave(ev.pos, '#fbbf24', 3.2);
      soundEngine.playParry();
    } else if (ev.kind === 'eternal_bond' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#e879f9', 6.5);
      this.vfx.spawnBurst(ev.pos, '#f5d0fe', 26, 7);
      soundEngine.playEternalBond();
    } else if (ev.kind === 'shrine_lit' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#fbbf24', 5.0);
      soundEngine.playShrine();
    } else if (ev.kind === 'boss_intro') {
      soundEngine.playBossIntro();
    } else if (ev.kind === 'boss_victory' && ev.pos) {
      this.vfx.spawnShockwave(ev.pos, '#fde047', 9.0);
      soundEngine.playBossVictory();
    } else if (ev.kind === 'trap_burst' && ev.pos) {
      this.vfx.spawnBurst(ev.pos, '#ef4444', 16, 6);
    }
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
      const appKey = `${p.appearance.gender}_${p.appearance.armorPreset}_${p.appearance.hairStyle}_${p.appearance.hairColor}_${p.appearance.skinTone}_${p.appearance.facePreset}_${p.appearance.eyeColor || ''}_${fhair}_${build}_${p.equippedArmor}`;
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
          appearanceKey: appKey
        };
        this.playerRigs.set(p.id, entry);
      }
      entry.rig.root.visible = p.connected;
      equipRigGear(entry.rig, p.equippedWeapon, p.equippedShield || 'none', p.equippedHelmet || 'none');
      entry.targetPos.set(p.pos.x, p.pos.y, p.pos.z);
      entry.targetYaw = p.yaw;
      entry.rig.bondBubble.visible = p.eternalBondTimer > 0;
    }

    // Enemies
    for (const e of snap.enemies) {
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
    for (const b of snap.bosses) {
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
      entry.targetPos.set(b.pos.x, b.pos.y, b.pos.z);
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
    if (e.code === 'Tab') {
      e.preventDefault();
      this.onMenuToggle?.('inventory');
      return;
    }

    this.keys.add(e.code);
    if (this.isPaused || this.isInventoryOpen) return;

    if (e.code === 'Space') {
      e.preventDefault();
      this.triggerCombatAction('dodge');
      soundEngine.playDodge();
    } else if (e.code === 'KeyV') {
      this.jumpQueued = true;
    } else if (e.code === 'KeyE') {
      this.socket.emit('interact');
    } else if (e.code === 'KeyQ') {
      this.triggerCombatAction('special_ability');
      soundEngine.playCast();
    } else if (e.code === 'KeyR' || e.code === 'KeyH') {
      this.triggerCombatAction('use_potion');
    } else if (e.code === 'KeyC') {
      this.triggerCombatAction('cycle_weapon');
    } else if (e.code === 'KeyB') {
      this.triggerCombatAction('eternal_bond');
    } else if (e.code === 'KeyF' || e.code === 'KeyT') {
      this.toggleLockOn();
    } else if (e.code === 'Digit1') {
      this.sendEmote('wave');
    } else if (e.code === 'Digit2') {
      this.sendEmote('sit');
    } else if (e.code === 'Digit3') {
      this.sendEmote('point');
    }
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  private onMouseMove = (e: MouseEvent) => {
    if ((!this.pointerLocked && !this.mouseDragRotating) || this.isPaused || this.isInventoryOpen) return;
    const sens = this.mouseSensitivity;
    this.cameraYaw -= e.movementX * 0.0026 * sens;
    this.cameraPitch = Math.max(0.08, Math.min(1.05, this.cameraPitch + e.movementY * 0.0022 * sens));
  };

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
      this.leftMouseHeld = true;
      this.leftMouseDownTime = performance.now();
    } else if (e.button === 2) {
      this.rightMouseHeld = true;
      this.rightMouseDownTime = performance.now();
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
        const action: CombatActionType = elapsed > 360 ? 'charged_attack' : 'light_attack';
        this.triggerCombatAction(action);
        const me = this.getLocalPlayer();
        if (me && WEAPONS[me.equippedWeapon].isRanged) {
          soundEngine.playCast();
        } else {
          soundEngine.playSwing(elapsed > 360);
        }
      }
    } else if (e.button === 2) {
      const elapsed = performance.now() - this.rightMouseDownTime;
      this.rightMouseHeld = false;
      if (elapsed < 200 && !this.isPaused && !this.isInventoryOpen) {
        this.triggerCombatAction('heavy_attack');
        soundEngine.playSwing(true);
      }
    }
  };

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

  public triggerCombatAction(action: CombatActionType) {
    const me = this.getLocalPlayer();
    let aimYaw = me?.yaw ?? this.cameraYaw + Math.PI;
    if (this.lockTargetId && me) {
      const targetPos = this.getLockTargetPos();
      if (targetPos) {
        aimYaw = Math.atan2(targetPos.x - me.pos.x, targetPos.z - me.pos.z);
      }
    } else if (action === 'light_attack' || action === 'heavy_attack' || action === 'special_ability') {
      // Aim in camera look forward direction when attacking
      aimYaw = this.cameraYaw + Math.PI;
    }
    this.socket.emit('combat_action', { action, aimYaw });
  }

  private toggleLockOn() {
    if (this.lockTargetId) {
      this.lockTargetId = null;
      return;
    }
    const me = this.getLocalPlayer();
    if (!me || !this.latestSnapshot) return;

    let bestId: string | null = null;
    let bestDist = 26;

    for (const b of this.latestSnapshot.bosses) {
      if (b.defeated || b.state === 'dormant' || b.state === 'dead') continue;
      const d = Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z);
      if (d < bestDist) {
        bestDist = d;
        bestId = b.id;
      }
    }
    if (!bestId) {
      for (const e of this.latestSnapshot.enemies) {
        if (e.state === 'dead') continue;
        const d = Math.hypot(e.pos.x - me.pos.x, e.pos.z - me.pos.z);
        if (d < bestDist) {
          bestDist = d;
          bestId = e.id;
        }
      }
    }
    this.lockTargetId = bestId;
  }

  private getLockTargetPos(): { x: number; y: number; z: number } | null {
    if (!this.lockTargetId || !this.latestSnapshot) return null;
    const boss = this.latestSnapshot.bosses.find((b) => b.id === this.lockTargetId && !b.defeated && b.state !== 'dead');
    if (boss) return boss.pos;
    const enemy = this.latestSnapshot.enemies.find((e) => e.id === this.lockTargetId && e.state !== 'dead');
    if (enemy) return enemy.pos;
    this.lockTargetId = null;
    return null;
  }

  public getLocalPlayer(): PlayerState | undefined {
    return this.latestSnapshot?.players.find((p) => p.id === this.localPlayerId);
  }

  private buildMoveInput(): PlayerMoveInput {
    let moveX = this.mobileMoveX;
    let moveZ = this.mobileMoveZ;
    if (!this.isPaused && !this.isInventoryOpen) {
      if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) moveZ -= 1;
      if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) moveZ += 1;
      if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) moveX -= 1;
      if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) moveX += 1;
    }
    const len = Math.hypot(moveX, moveZ);
    if (len > 1) {
      moveX /= len;
      moveZ /= len;
    }
    const jump = this.jumpQueued;
    this.jumpQueued = false;

    return {
      moveX,
      moveZ,
      cameraYaw: this.cameraYaw,
      sprint: this.mobileSprint || this.keys.has('ShiftLeft') || this.keys.has('ShiftRight'),
      jump,
      blocking: this.rightMouseHeld || this.mobileBlocking,
      lockTargetId: this.lockTargetId
    };
  }

  private startLoop() {
    this.rafRunning = true;
    const step = (now: number) => {
      if (!this.rafRunning) return;
      const dt = Math.min(0.05, (now - this.lastTime) / 1000);
      this.lastTime = now;
      const timeSec = now / 1000;

      this.inputSendAccum += dt;
      if (this.inputSendAccum >= 0.045) {
        this.inputSendAccum = 0;
        this.socket.emit('player_input', this.buildMoveInput());
      }

      this.updateVisuals(dt, timeSec);
      if (this.graphicsProfile.bloomEnabled) {
        this.composer.render();
      } else {
        this.renderer.render(this.scene, this.camera);
      }
      this.animFrame = requestAnimationFrame(step);
    };
    this.animFrame = requestAnimationFrame(step);
  }

  private updateVisuals(dt: number, timeSec: number) {
    const snap = this.latestSnapshot;
    const me = this.getLocalPlayer();

    // Smoothly interpolate players & animate rigs
    if (snap) {
      for (const p of snap.players) {
        const entry = this.playerRigs.get(p.id);
        if (!entry) continue;
        entry.rig.root.position.lerp(entry.targetPos, 0.25);
        // Smooth yaw slerp
        let diff = entry.targetYaw - entry.rig.root.rotation.y;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        entry.rig.root.rotation.y += diff * 0.25;
        updateHumanoidAnimation(entry.rig, p.animState, dt, p.animTimer);
      }

      for (const e of snap.enemies) {
        const entry = this.enemyVisuals.get(e.id);
        if (!entry) continue;
        entry.vis.root.position.lerp(entry.targetPos, 0.24);
        animateEnemyVisual(entry.vis, e, dt, timeSec, this.camera.position, this.graphicsProfile.enemyDrawDistance);
      }

      for (const b of snap.bosses) {
        const entry = this.bossVisuals.get(b.id);
        if (!entry) continue;
        entry.vis.root.position.lerp(entry.targetPos, 0.22);
        animateBossVisual(entry.vis, b, timeSec, dt);
      }

      const region = me ? getRegionAt(me.pos.x, me.pos.z) : 'forgotten_kingdom';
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
        this.scene
      );
      this.vfx.syncProjectiles(snap.projectiles);
      this.vfx.updateBondTether(snap.players, timeSec);
    }

    this.vfx.update(dt);

    // Camera follow & collision
    const lockPos = this.getLockTargetPos();
    this.vfx.updateLockReticle(lockPos, timeSec);

    if (me) {
      const rigEntry = this.playerRigs.get(me.id);
      const focus = rigEntry
        ? rigEntry.rig.root.position.clone().add(new THREE.Vector3(0, 1.5, 0))
        : new THREE.Vector3(me.pos.x, me.pos.y + 1.5, me.pos.z);

      if (lockPos) {
        const dx = lockPos.x - focus.x;
        const dz = lockPos.z - focus.z;
        const desiredYaw = Math.atan2(-dx, -dz);
        let dYaw = desiredYaw - this.cameraYaw;
        while (dYaw > Math.PI) dYaw -= Math.PI * 2;
        while (dYaw < -Math.PI) dYaw += Math.PI * 2;
        this.cameraYaw += dYaw * 0.1;
      }

      const isBossNearby = snap?.bosses.some(
        (b) => !b.defeated && b.state !== 'dormant' && Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z) < b.arenaRadius + 4
      );
      const camDist = isBossNearby ? 7.8 : 5.8;
      const desiredCam = new THREE.Vector3(
        focus.x + Math.sin(this.cameraYaw) * Math.cos(this.cameraPitch) * camDist,
        focus.y + Math.sin(this.cameraPitch) * camDist + 0.5,
        focus.z + Math.cos(this.cameraYaw) * Math.cos(this.cameraPitch) * camDist
      );

      // Camera collision against terrain & obstacles
      const terrainFloor = getTerrainHeight(desiredCam.x, desiredCam.z) + 0.75;
      if (desiredCam.y < terrainFloor) desiredCam.y = terrainFloor;
      const camCheck = { x: desiredCam.x, y: desiredCam.y, z: desiredCam.z };
      resolveWorldCollisions(camCheck, 0.45, []);
      desiredCam.x = camCheck.x;
      desiredCam.z = camCheck.z;

      this.cameraPos.lerp(desiredCam, 0.18);
      this.camera.position.copy(this.cameraPos);

      if (lockPos) {
        const midLook = focus.clone().lerp(new THREE.Vector3(lockPos.x, lockPos.y + 1.6, lockPos.z), 0.35);
        this.camera.lookAt(midLook);
      } else {
        this.camera.lookAt(focus);
      }

      // Keep shadow target centered on player while preserving sun/moon orbital angle
      this.world.dirLight.target.position.copy(focus);
    }

    // Update floating damage texts & project UI overlays
    for (let i = this.floatingTexts.length - 1; i >= 0; i--) {
      const f = this.floatingTexts[i];
      f.life -= dt;
      f.pos.y += dt * 1.15;
      if (f.life <= 0) this.floatingTexts.splice(i, 1);
    }

    if (snap && this.onSnapshot) {
      const labels = this.projectPlayerLabels(snap.players);
      const floats = this.projectFloatingTexts();
      const prompt = this.computeInteractPrompt(snap, me);
      this.onSnapshot(snap, labels, floats, prompt);
    }
  }

  private projectPlayerLabels(players: PlayerState[]): ProjectedLabel[] {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    return players.map((p) => {
      const entry = this.playerRigs.get(p.id);
      const worldPos = entry
        ? entry.rig.root.position.clone().add(new THREE.Vector3(0, 2.35, 0))
        : new THREE.Vector3(p.pos.x, p.pos.y + 2.35, p.pos.z);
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
      .map((f) => {
        const proj = f.pos.clone().project(this.camera);
        if (proj.z >= 1) return null;
        return {
          id: f.id,
          text: f.text,
          x: (proj.x * 0.5 + 0.5) * w,
          y: (-proj.y * 0.5 + 0.5) * h,
          opacity: Math.max(0, f.life / f.maxLife),
          isCrit: f.isCrit,
          isHeal: f.isHeal
        };
      })
      .filter((x): x is FloatingDamageUI => x !== null);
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

    for (const s of snap.shrines) {
      if (dist(me.pos, s.pos) < 4.0) {
        return s.lit ? `[E] Rest at ${s.name}` : `[E] Kindle ${s.name}`;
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
    cancelAnimationFrame(this.animFrame);
    if (this.pingInterval) clearInterval(this.pingInterval);
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('mousemove', this.onMouseMove);
    window.removeEventListener('mousedown', this.onMouseDown);
    window.removeEventListener('mouseup', this.onMouseUp);
    window.removeEventListener('contextmenu', this.onContextMenu);
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('pointerlockchange', this.onPointerLockChangeEvent);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.onWebGLContextLost);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.onWebGLContextRestored);
    this.composer.dispose();
    this.renderer.dispose();
  }
}

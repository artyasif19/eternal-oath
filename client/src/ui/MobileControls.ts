import { GameEngine } from '../game/GameEngine';
import { soundEngine } from '../audio/soundEngine';
import { EO_SETTINGS_EVENT, EoSettings, loadEoSettings } from './CharacterCreator';

/**
 * Gameplay v3 touch actions that live in the HUD (socket emits / panels).
 * Heal = combat_action 'use_flask', bond = 'bond_heal' socket event,
 * ping cycles danger/loot/here, quick-chat + shrine open HUD panels.
 */
export interface MobileV3Actions {
  onHeal?: () => void;
  onBondHeal?: () => void;
  onPing?: () => void;
  onQuickChat?: () => void;
  onShrine?: () => void;
}

export class MobileControlsUI {
  private root: HTMLElement;
  private engine: GameEngine;
  private actions: MobileV3Actions;
  private joyPointerId: number | null = null;
  private camPointerId: number | null = null;
  private camLastX = 0;
  private camLastY = 0;
  private sprintActive = false;
  private joyX = 0;
  private joyY = 0;
  private touchSensitivity = loadEoSettings().touchSensitivity;
  private onSettingsChanged = (e: Event) => {
    this.touchSensitivity = (e as CustomEvent<EoSettings>).detail.touchSensitivity;
  };

  constructor(hudRoot: HTMLElement, engine: GameEngine, actions: MobileV3Actions = {}) {
    this.engine = engine;
    this.actions = actions;
    this.root = document.createElement('div');
    this.root.className = 'mobile-controls-layer';
    hudRoot.appendChild(this.root);
    this.render();
    this.bindEvents();
    window.addEventListener(EO_SETTINGS_EVENT, this.onSettingsChanged);
    this.root.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  public dispose() {
    window.removeEventListener(EO_SETTINGS_EVENT, this.onSettingsChanged);
    this.engine.setMobileMove(0, 0, false);
    this.engine.setMobileBlocking(false);
    this.root.remove();
  }

  public setVisible(visible: boolean) {
    this.root.style.display = visible ? 'block' : 'none';
  }

  private render() {
    this.root.innerHTML = `
      <!-- Right-Side Camera Drag Zone -->
      <div id="mob-cam-zone" class="mob-cam-zone"></div>

      <!-- Left Virtual Thumbstick & Sprint -->
      <div class="mob-left-cluster">
        <button id="mob-sprint" class="mob-pill-btn" aria-label="Toggle sprint" aria-pressed="false">SPRINT</button>
        <div id="mob-joy-base" class="mob-joy-base">
          <div id="mob-joy-knob" class="mob-joy-knob"></div>
        </div>
      </div>

      <!-- Right Action Buttons -->
      <div class="mob-right-cluster">
        <div class="mob-utility-row mob-utility-row-v3">
          <button id="mob-jump" class="mob-mini-btn" aria-label="Jump">JUMP</button>
          <button id="mob-ping" class="mob-mini-btn" aria-label="Ping marker for partner">PING</button>
          <button id="mob-quick" class="mob-mini-btn" aria-label="Quick chat keywords">CHAT</button>
          <button id="mob-shrine" class="mob-mini-btn" style="border-color:var(--gold);color:var(--gold-bright);" aria-label="Shrine menu and shop">SHRINE</button>
        </div>
        <div class="mob-utility-row">
          <button id="mob-lock" class="mob-mini-btn" aria-label="Lock on target">LOCK</button>
          <button id="mob-interact" class="mob-mini-btn" style="border-color:var(--gold);color:var(--gold-bright);" aria-label="Interact">USE</button>
          <button id="mob-heal" class="mob-mini-btn" style="border-color:#ef4444;" aria-label="Drink flask">FLASK</button>
          <button id="mob-swap" class="mob-mini-btn" aria-label="Switch weapon">SWAP</button>
          <button id="mob-inv" class="mob-mini-btn" aria-label="Open equipment">GEAR</button>
          <button id="mob-pause" class="mob-mini-btn" aria-label="Pause menu">MENU</button>
        </div>

        <div class="mob-combat-pad">
          <button id="mob-bond" class="mob-action-btn mob-sm" style="border-color:var(--bond-violet);" aria-label="Bond Heal">BOND</button>
          <button id="mob-special" class="mob-action-btn mob-sm" style="border-color:#60a5fa;" aria-label="Special ability">SPEC</button>
          <button id="mob-block" class="mob-action-btn mob-sm" aria-label="Block (hold)">BLOCK</button>
          <button id="mob-dodge" class="mob-action-btn mob-md" aria-label="Dodge">DODGE</button>
          <button id="mob-heavy" class="mob-action-btn mob-md" style="border-color:#fb923c;" aria-label="Heavy attack">HEAVY</button>
          <button id="mob-attack" class="mob-action-btn mob-lg" aria-label="Attack (hold for charged)">
            <svg viewBox="0 0 24 24" width="32" height="32" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M14.5 17.5L3 6V3h3l11.5 11.5"/>
              <path d="M13 19l6-6"/>
              <path d="M16 16l4 4"/>
              <path d="M19 21l2-2"/>
            </svg>
          </button>
        </div>
      </div>
    `;
  }

  private bindEvents() {
    const joyBase = this.root.querySelector<HTMLElement>('#mob-joy-base')!;
    const joyKnob = this.root.querySelector<HTMLElement>('#mob-joy-knob')!;
    const camZone = this.root.querySelector<HTMLElement>('#mob-cam-zone')!;

    const updateJoy = (clientX: number, clientY: number) => {
      const rect = joyBase.getBoundingClientRect();
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const maxR = rect.width * 0.42;
      let dx = clientX - cx;
      let dy = clientY - cy;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      joyKnob.style.transform = `translate(${dx}px, ${dy}px)`;
      const nx = dx / maxR;
      const ny = dy / maxR;
      const dead = Math.hypot(nx, ny) < 0.14;
      this.joyX = dead ? 0 : nx;
      this.joyY = dead ? 0 : ny;
      this.engine.setMobileMove(this.joyX, this.joyY, this.sprintActive);
    };

    joyBase.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      soundEngine.unlock();
      this.joyPointerId = e.pointerId;
      joyBase.setPointerCapture(e.pointerId);
      updateJoy(e.clientX, e.clientY);
    });

    joyBase.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.joyPointerId) return;
      updateJoy(e.clientX, e.clientY);
    });

    const resetJoy = (e: PointerEvent) => {
      if (e.pointerId !== this.joyPointerId) return;
      this.joyPointerId = null;
      this.joyX = 0;
      this.joyY = 0;
      joyKnob.style.transform = 'translate(0px, 0px)';
      this.engine.setMobileMove(0, 0, this.sprintActive);
    };
    joyBase.addEventListener('pointerup', resetJoy);
    joyBase.addEventListener('pointercancel', resetJoy);

    // Camera Drag Area (Multitouch independent)
    camZone.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      soundEngine.unlock();
      if (this.camPointerId === null) {
        this.camPointerId = e.pointerId;
        this.camLastX = e.clientX;
        this.camLastY = e.clientY;
        camZone.setPointerCapture(e.pointerId);
      }
    });
    camZone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.camPointerId) return;
      const dx = e.clientX - this.camLastX;
      const dy = e.clientY - this.camLastY;
      this.camLastX = e.clientX;
      this.camLastY = e.clientY;
      this.engine.addMobileCameraDelta(dx * this.touchSensitivity, dy * this.touchSensitivity);
    });
    const resetCam = (e: PointerEvent) => {
      if (e.pointerId === this.camPointerId) this.camPointerId = null;
    };
    camZone.addEventListener('pointerup', resetCam);
    camZone.addEventListener('pointercancel', resetCam);

    // Sprint Toggle
    const sprintBtn = this.root.querySelector<HTMLElement>('#mob-sprint')!;
    sprintBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.sprintActive = !this.sprintActive;
      sprintBtn.classList.toggle('active', this.sprintActive);
      sprintBtn.setAttribute('aria-pressed', String(this.sprintActive));
      this.engine.setMobileMove(this.joyX, this.joyY, this.sprintActive);
    });

    // Combat & Utility Buttons
    const bindTap = (sel: string, fn: () => void) => {
      const btn = this.root.querySelector<HTMLElement>(sel);
      if (!btn) return;
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        e.stopPropagation();
        soundEngine.unlock();
        btn.classList.add('active');
        fn();
      });
      const clear = () => btn.classList.remove('active');
      btn.addEventListener('pointerup', clear);
      btn.addEventListener('pointercancel', clear);
    };

    const attackBtn = this.root.querySelector<HTMLElement>('#mob-attack')!;
    let attackDownAt = 0;
    attackBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      soundEngine.unlock();
      attackDownAt = performance.now();
      attackBtn.classList.add('active');
    });
    const releaseAttack = () => {
      if (!attackDownAt) return;
      const held = performance.now() - attackDownAt;
      attackDownAt = 0;
      attackBtn.classList.remove('active');
      const charged = held > 360;
      this.engine.triggerCombatAction(charged ? 'charged_attack' : 'light_attack');
      soundEngine.playSwing(charged);
    };
    attackBtn.addEventListener('pointerup', releaseAttack);
    attackBtn.addEventListener('pointercancel', () => {
      attackDownAt = 0;
      attackBtn.classList.remove('active');
    });
    bindTap('#mob-heavy', () => {
      this.engine.triggerCombatAction('heavy_attack');
      soundEngine.playSwing(true);
    });
    bindTap('#mob-dodge', () => {
      this.engine.triggerCombatAction('dodge');
      soundEngine.playDodge();
    });
    bindTap('#mob-special', () => {
      this.engine.triggerCombatAction('special_ability');
      soundEngine.playCast();
    });
    bindTap('#mob-bond', () => {
      // v3 Bond Heal (shared meter); falls back to the legacy Eternal Bond
      // combat action if the HUD did not wire the socket emit.
      if (this.actions.onBondHeal) this.actions.onBondHeal();
      else this.engine.triggerCombatAction('eternal_bond');
    });
    bindTap('#mob-heal', () => {
      // v3 flask (combat_action 'use_flask' via HUD); legacy potion fallback.
      if (this.actions.onHeal) this.actions.onHeal();
      else this.engine.triggerCombatAction('use_potion');
    });
    bindTap('#mob-jump', () => {
      const eng = this.engine as unknown as { jumpPublic?: () => void };
      eng.jumpPublic?.();
    });
    bindTap('#mob-ping', () => this.actions.onPing?.());
    bindTap('#mob-quick', () => this.actions.onQuickChat?.());
    bindTap('#mob-shrine', () => this.actions.onShrine?.());
    bindTap('#mob-interact', () => {
      this.engine.sendInteract();
    });
    bindTap('#mob-lock', () => {
      this.engine.toggleLockOnPublic();
    });
    bindTap('#mob-swap', () => {
      this.engine.triggerCombatAction('cycle_weapon');
    });
    bindTap('#mob-inv', () => {
      this.engine.onMenuToggle?.('inventory');
    });
    bindTap('#mob-pause', () => {
      this.engine.onMenuToggle?.('pause');
    });

    const blockBtn = this.root.querySelector<HTMLElement>('#mob-block')!;
    blockBtn.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.engine.setMobileBlocking(true);
      blockBtn.classList.add('active');
    });
    const endBlock = () => {
      this.engine.setMobileBlocking(false);
      blockBtn.classList.remove('active');
    };
    blockBtn.addEventListener('pointerup', endBlock);
    blockBtn.addEventListener('pointercancel', endBlock);
    blockBtn.addEventListener('pointerleave', endBlock);
  }
}

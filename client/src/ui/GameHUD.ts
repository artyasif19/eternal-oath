import { Socket } from 'socket.io-client';
import { apiUrl } from '../serverConfig';
import {
  ARMORS,
  BOOTS,
  CLASSES,
  GLOVES,
  HELMETS,
  RARITY_COLORS,
  SHIELDS,
  WEAPONS
} from '../../../shared/gameData';
import { getRegionAt, getRegionDisplayName } from '../../../shared/worldLayout';
import {
  ArmorId,
  BootsId,
  GlovesId,
  HelmetId,
  PlayerState,
  PlayerStats,
  RoomSnapshot,
  ShieldId,
  WeaponId,
  WorldEventPacket
} from '../../../shared/types';
import { FloatingDamageUI, GameEngine, ProjectedLabel } from '../game/GameEngine';
import { detectDeviceCapabilities } from '../game/graphicsSettings';
import {
  ACCESSORIES,
  FACE_PRESETS,
  HAIR_STYLES
} from '../../../shared/gameData';
import {
  DIFFICULTIES_UI,
  DifficultyId,
  EMBLEMS_UI,
  EO_SETTINGS_EVENT,
  EoSettings,
  ExtendedAppearance,
  QUICK_CHAT_KEYWORDS_UI,
  SHOP_ITEMS_UI,
  STORY_INTRO,
  applyEoSettingsToDocument,
  bindSettingsPanel,
  controlsHTML,
  difficultyDef,
  emblemDef,
  emblemSwatchHTML,
  loadEoSettings,
  saveDifficulty,
  settingsPanelHTML,
  shopUnlockNote
} from './CharacterCreator';
import { MobileControlsUI } from './MobileControls';

/* Gameplay v3 snapshot extensions (contract: all optional, default them). */
type ExtPlayer = PlayerState & {
  flasks?: number;
  maxFlasks?: number;
  exhausted?: boolean;
  emblemId?: string;
  statusEffects?: Array<{ kind: 'burn' | 'frost' | 'poison'; remaining: number }>;
  characterChangeCooldown?: number;
  drinkTimer?: number;
  appearance: PlayerState['appearance'] & { emblemId?: string };
};
type ExtBoss = RoomSnapshot['bosses'][number] & {
  respawnTimer?: number;
  rematchLevel?: number;
  enraged?: boolean;
  firstKillDone?: boolean;
};
interface StoryStateUi {
  chapter: number;
  chapterTitle: string;
  objectiveId: string;
  objectiveText: string;
  objectiveHint?: string;
  completed: string[];
  journal: Array<{ id: string; title: string; text: string }>;
}
type ExtSnapshot = RoomSnapshot & {
  difficulty?: DifficultyId;
  bondHeal?: { charge: number; maxCharge: number; cooldown: number; ready: boolean };
  story?: StoryStateUi;
  puzzles?: Array<{ id: string; name: string; hint: string; solved: boolean; progress: number }>;
  markers?: Array<{ id: string; playerId: string; kind: string }>;
};

type HudPanel = 'none' | 'shrine' | 'shop' | 'journal' | 'quick' | 'character' | 'controls';

const STATUS_ICONS: Record<string, { icon: string; label: string; color: string }> = {
  burn: { icon: '♨', label: 'Burning', color: '#fb923c' },
  frost: { icon: '❄', label: 'Frostbitten', color: '#93c5fd' },
  poison: { icon: '☠', label: 'Poisoned', color: '#4ade80' }
};

const SLASH_QUICK: Record<string, string> = {
  '/helpme': 'Help!',
  '/boss': 'Boss here!',
  '/heal': 'Heal please',
  '/wait': 'Wait',
  '/go': 'Go!',
  '/puzzle': 'Puzzle here',
  '/loot': 'Loot here',
  '/gg': 'Well fought',
  '/thanks': 'Thank you',
  '/sorry': 'Sorry'
};

function fmtTimer(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export class GameHUD {
  private hudRoot: HTMLElement;
  private socket: Socket;
  private engine: GameEngine;
  private roomCode: string;
  private localPlayerId: string;
  private onLeaveGame: () => void;

  private isPaused = false;
  private isInventoryOpen = false;
  private isInviteOpen = false;
  private pointerLocked = false;
  private invTab: 'weapons' | 'shields' | 'armor' | 'stats' | 'world' = 'weapons';
  private mobileUI: MobileControlsUI | null = null;
  private forceMobileMode: 'auto' | 'on' | 'off' = 'auto';

  private publicUrl: string | null = null;
  private lanUrls: string[] = [];
  private tunnelStatus: string = 'starting';
  private netPollTimer: number | null = null;

  private settings: EoSettings = loadEoSettings();
  private onSettingsChanged = (e: Event) => {
    this.settings = (e as CustomEvent<EoSettings>).detail;
    applyEoSettingsToDocument(this.settings);
  };
  private onWindowResize = () => this.updateMobileVisibility();
  private onFirstTouch = (e: PointerEvent) => {
    // Hybrid / emulated-touch devices that report a desktop UA and a fine
    // primary pointer still get touch controls once a real finger lands.
    if (e.pointerType === 'touch' && this.forceMobileMode === 'auto' && !this.isMobileActive()) {
      this.forceMobileMode = 'on';
      this.updateMobileVisibility();
    }
  };
  private lastPartyHtml = '';
  private lastLabelsHtml = '';
  private bannerTimeout: number | null = null;
  private activeBanner: { title: string; message: string } | null = null;
  private lastSnapshot: ExtSnapshot | null = null;

  /* Gameplay v3 UI state */
  private panel: HudPanel = 'none';
  private chatOpen = false;
  private pingKindIndex = 0;
  private charDraft: ExtendedAppearance | null = null;
  private charOriginalClass: string | null = null;
  private lastPanelSignature = '';
  private toastTimers: number[] = [];

  constructor(
    hudRoot: HTMLElement,
    socket: Socket,
    engine: GameEngine,
    roomCode: string,
    localPlayerId: string,
    onLeaveGame: () => void
  ) {
    this.hudRoot = hudRoot;
    this.socket = socket;
    this.engine = engine;
    this.roomCode = roomCode;
    this.localPlayerId = localPlayerId;
    this.onLeaveGame = onLeaveGame;

    applyEoSettingsToDocument(this.settings);
    window.addEventListener(EO_SETTINGS_EVENT, this.onSettingsChanged);
    this.buildStaticShell();
    this.mobileUI = new MobileControlsUI(this.hudRoot, this.engine, {
      onHeal: () => this.useFlask(),
      onBondHeal: () => this.useBondHeal(),
      onPing: () => this.sendPing(),
      onQuickChat: () => this.openPanel('quick'),
      onShrine: () => this.openPanel('shrine')
    });
    window.addEventListener('keydown', this.onKeyDownCapture, true);
    window.addEventListener('eo-ping', this.onExternalPing);
    this.updateMobileVisibility();
    this.tryLockLandscape();
    this.fetchNetworkInfo();
    window.addEventListener('resize', this.onWindowResize);
    window.addEventListener('orientationchange', this.onWindowResize);
    window.addEventListener('pointerdown', this.onFirstTouch, true);

    this.engine.onSnapshot = (snap, labels, floats, prompt) => {
      this.lastSnapshot = snap;
      this.updateHUD(snap, labels, floats, prompt);
    };

    this.socket.on('server_error', (err: { code?: string; message?: string }) => {
      // Toast, not the big banner: shop/shrine validation errors must be
      // readable without hiding the panel the player is using.
      if (err?.message) this.showToast(err.message, 'error');
    });
    this.socket.on(
      'chat_message',
      (msg: { name?: string; text?: string; message?: string; playerId?: string }) => {
        // Server sends { message }; older payloads used { text }.
        const text = msg?.message ?? msg?.text;
        if (text) this.addChatLine(msg.name || 'Bound Soul', text, msg.playerId === this.localPlayerId);
      }
    );
    this.engine.onWorldEvent = (ev) => {
      this.handleEvent(ev);
    };

    this.engine.onMenuToggle = (kind) => {
      if (kind === 'pause') {
        if (this.panel !== 'none') {
          this.panel = 'none';
        } else if (this.isInviteOpen) {
          this.isInviteOpen = false;
        } else if (this.isInventoryOpen) {
          this.isInventoryOpen = false;
        } else {
          this.isPaused = !this.isPaused;
        }
      } else if (kind === 'inventory') {
        if (!this.isPaused && !this.isInviteOpen) {
          this.panel = 'none';
          this.isInventoryOpen = !this.isInventoryOpen;
        }
      }
      this.syncMenuState();
    };

    this.engine.onPointerLockChange = (locked) => {
      this.pointerLocked = locked;
      const hint = this.hudRoot.querySelector<HTMLElement>('#pointer-hint');
      const reticle = this.hudRoot.querySelector<HTMLElement>('#center-reticle');
      const isMobile = this.isMobileActive();
      if (hint) {
        hint.style.display = locked || isMobile || this.anyModalOpen() ? 'none' : 'block';
      }
      if (reticle) {
        reticle.style.display = !isMobile && !this.anyModalOpen() ? 'block' : 'none';
      }
    };
  }

  private isMobileActive(): boolean {
    if (this.forceMobileMode === 'on') return true;
    if (this.forceMobileMode === 'off') return false;
    if (detectDeviceCapabilities().isMobile) return true;
    // detectDeviceCapabilities() only returns isMobile for iOS/Android UAs:
    // its touch+small-screen branch is computed then discarded, so headless
    // Playwright (hasTouch/isMobile, desktop UA) and touch laptops/tablets
    // never got touch controls. Re-check touch capability here (the fix
    // must stay in ui/*): a coarse pointer or touch points on a
    // phone/tablet-sized viewport counts as a touch device.
    const coarse =
      typeof window.matchMedia === 'function' &&
      (window.matchMedia('(pointer: coarse)').matches ||
        window.matchMedia('(any-pointer: coarse)').matches);
    const touchPoints = navigator.maxTouchPoints > 0 || 'ontouchstart' in window;
    const smallViewport = window.innerWidth <= 1280 || window.innerHeight <= 600;
    return (coarse || touchPoints) && smallViewport;
  }

  private anyModalOpen(): boolean {
    return this.isPaused || this.isInventoryOpen || this.isInviteOpen || this.panel !== 'none';
  }

  /** Single place that pushes modal state into the engine + mobile layer. */
  private syncMenuState() {
    this.engine.setMenuState(
      this.isPaused || this.isInviteOpen || this.panel !== 'none',
      this.isInventoryOpen
    );
    this.updateMobileVisibility();
    this.renderModals();
  }

  private updateMobileVisibility() {
    const mobActive = this.isMobileActive();
    const showMob = mobActive && !this.anyModalOpen();
    this.engine.mobileModeActive = mobActive;
    this.mobileUI?.setVisible(showMob);
    this.hudRoot.classList.toggle('mobile-hud-on', mobActive);
    const rotateEl = this.hudRoot.querySelector<HTMLElement>('#rotate-overlay');
    if (rotateEl) {
      // Portrait is playable with the touch layer now; the old full-screen
      // rotate guard hid the controls entirely. CSS renders this as a
      // small non-blocking hint pill instead.
      const isPortrait = window.innerHeight > window.innerWidth;
      rotateEl.classList.toggle('force-rotate', mobActive && isPortrait && !this.anyModalOpen());
    }
    const reticle = this.hudRoot.querySelector<HTMLElement>('#center-reticle');
    if (reticle) {
      reticle.style.display = !mobActive && !this.anyModalOpen() ? 'block' : 'none';
    }
    const hint = this.hudRoot.querySelector<HTMLElement>('#pointer-hint');
    if (hint && mobActive) hint.style.display = 'none';
  }

  private async tryLockLandscape() {
    if (!this.isMobileActive()) return;
    try {
      const orient = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
      if (orient && typeof orient.lock === 'function') {
        await orient.lock('landscape');
      }
    } catch {
      // iOS Safari falls back cleanly to the CSS portrait rotate-device overlay
    }
  }

  private async fetchNetworkInfo() {
    const load = async () => {
      try {
        const res = await fetch(apiUrl('/api/network-info'));
        if (!res.ok) return;
        const data = (await res.json()) as {
          publicUrl: string | null;
          tunnelStatus: string;
          lanUrls: string[];
        };
        this.publicUrl = data.publicUrl;
        this.tunnelStatus = data.tunnelStatus;
        this.lanUrls = data.lanUrls || [];
        if (this.isInviteOpen) this.renderModals();
        if (this.publicUrl || this.tunnelStatus === 'unavailable' || this.tunnelStatus === 'disabled') {
          if (this.netPollTimer) {
            clearInterval(this.netPollTimer);
            this.netPollTimer = null;
          }
        }
      } catch {
        // ignore
      }
    };
    await load();
    if (!this.publicUrl && this.tunnelStatus === 'starting') {
      this.netPollTimer = window.setInterval(load, 2000);
    }
  }

  private getBestInviteUrl(): string {
    const origin = window.location.origin;
    if (!origin.includes('localhost') && !origin.includes('127.0.0.1')) {
      return `${origin}/?room=${this.roomCode}`;
    }
    if (this.publicUrl) return `${this.publicUrl}/?room=${this.roomCode}`;
    if (this.lanUrls.length > 0) return `${this.lanUrls[0]}/?room=${this.roomCode}`;
    return `${origin}/?room=${this.roomCode}`;
  }

  private async copyTextSafely(text: string): Promise<boolean> {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // fall through to textarea fallback
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }

  private buildStaticShell() {
    this.hudRoot.innerHTML = `
      <div id="world-labels-layer"></div>
      <div id="floating-dmg-layer"></div>
      <div id="low-hp-vignette" class="low-hp-vignette" aria-hidden="true"></div>
      <div id="center-reticle" class="center-reticle"></div>

      <!-- Compass: character heading + partner / boss / shrine bearings -->
      <div id="compass" class="compass" aria-hidden="true">
        <div class="compass-window">
          <div id="compass-strip" class="compass-strip"></div>
          <div id="compass-shrine" class="compass-marker marker-shrine" title="Nearest unlit shrine">S</div>
          <div id="compass-boss" class="compass-marker marker-boss" title="Next Curse Bearer">B</div>
          <div id="compass-partner" class="compass-marker marker-partner" title="Bound partner">P</div>
          <div class="compass-needle"></div>
        </div>
      </div>

      <!-- Portrait Mobile Guard -->
      <div id="rotate-overlay" class="rotate-overlay">
        <div class="serif" style="font-size:1.5rem;letter-spacing:0.14em;">ROTATE DEVICE TO LANDSCAPE</div>
        <div style="color:var(--text-dim);font-size:0.9rem;max-width:300px;">
          ETERNAL OATH requires horizontal landscape view for dual-stick combat and co-op exploration.
        </div>
      </div>

      <!-- Top Left: Room, Connection, Region, Weather & Quest -->
      <div class="hud-top-left">
        <div class="room-pill hud-interactive">
          <span id="conn-dot" class="conn-dot"></span>
          <span>Realm: <strong style="color:var(--gold-bright);letter-spacing:0.1em;">${this.roomCode}</strong></span>
          <span id="ping-label" style="color:var(--text-dim);">-- ms</span>
          <button id="difficulty-badge" class="difficulty-badge diff-normal" title="Realm difficulty — host can change it in the pause menu">Normal</button>
          <button id="btn-copy-invite" class="secondary-btn" style="padding:3px 9px;font-size:0.74rem;border-color:var(--gold);">Copy Invite Link</button>
          <button id="btn-open-inv" class="secondary-btn hud-menu-btn">Gear</button>
          <button id="btn-open-pause" class="secondary-btn hud-menu-btn">Menu</button>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div id="region-banner" class="region-pill">The Forgotten Kingdom</div>
          <span id="weather-pill" style="font-size:0.74rem;color:#cbd5e1;background:rgba(10,12,19,0.7);padding:2px 8px;border-radius:4px;border:1px solid rgba(255,255,255,0.12);">Morning • Sunny</span>
        </div>
        <div id="quest-card" class="quest-card">
          <div id="quest-chapter" class="quest-chapter">Oath of Two Souls</div>
          <div id="quest-text" style="color:var(--text-main);">Cross the bridge &amp; vanquish the Curse Bearers</div>
          <div id="quest-hint" class="quest-hint"></div>
          <div id="quest-sub" class="quest-sub"></div>
          <div class="quest-actions hud-interactive">
            <button id="btn-journal" class="secondary-btn hud-menu-btn" title="Story journal [Tab]">Journal [Tab]</button>
            <button id="btn-shrine" class="secondary-btn hud-menu-btn" title="Shrine menu & shop [B]">Shrine [B]</button>
          </div>
        </div>
      </div>

      <!-- Top Center: Boss Health Bar -->
      <div id="boss-bar-wrap" class="boss-bar-wrap" style="display:none;">
        <div id="boss-name" class="boss-title"></div>
        <div id="boss-sub" class="boss-sub"></div>
        <div id="boss-phase-pips" class="boss-phase-pips" aria-hidden="true"><span></span><span></span><span></span></div>
        <div class="bar-track" style="height:14px;">
          <div id="boss-hp-fill" class="bar-fill bar-hp" style="width:100%;"></div>
        </div>
        <div class="bar-track" style="height:5px;margin-top:4px;">
          <div id="boss-stagger-fill" class="bar-fill" style="width:0%;background:#fbbf24;"></div>
        </div>
        <div id="boss-respawn" class="boss-respawn" style="display:none;"></div>
      </div>

      <!-- Toasts (server errors, purchases, markers) + chat feed -->
      <div id="toast-stack" class="toast-stack" aria-live="polite"></div>
      <div id="chat-feed" class="chat-feed" aria-live="polite"></div>
      <div id="chat-input-row" class="chat-input-row hud-interactive" style="display:none;">
        <input id="chat-input" class="text-input" maxlength="140" autocomplete="off"
          placeholder="Message your partner…  (/help for keywords, Esc to close)" aria-label="Chat message" />
        <button id="chat-send" class="secondary-btn">Send</button>
      </div>

      <!-- Top Right: Partner Co-op Status & Distance -->
      <div id="party-card" class="hud-top-right">
        <div class="serif" style="color:var(--gold);font-size:0.78rem;letter-spacing:0.08em;margin-bottom:6px;">BOUND PARTNER</div>
        <div id="party-body" style="color:var(--text-dim);">Waiting for second soul...</div>
      </div>

      <!-- Center Banner Toast -->
      <div id="banner-toast" class="banner-toast" style="display:none;">
        <div id="banner-title" class="serif" style="color:var(--gold-bright);font-size:1.35rem;letter-spacing:0.14em;"></div>
        <div id="banner-msg" style="color:var(--text-main);font-size:0.88rem;margin-top:5px;"></div>
      </div>

      <!-- Interact Prompt -->
      <div id="interact-prompt" class="interact-prompt hud-interactive" style="display:none;"></div>

      <!-- Pointer Lock Hint -->
      <div id="pointer-hint" class="pointer-hint">Click the world for camera &amp; combat • [B] Shrine • [Tab] Journal • [I] Gear • [T] Quick Chat • [Esc] Pause</div>

      <!-- Bottom Left: Player Vital Bars -->
      <div class="hud-bottom-left">
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span id="me-name-lvl" class="serif" style="color:var(--gold-bright);font-size:0.9rem;"></span>
          <span id="me-hp-num" class="hp-num"></span>
          <span id="me-xp" style="font-size:0.74rem;color:var(--text-dim);"></span>
        </div>
        <div class="bar-track">
          <div id="me-hp-fill" class="bar-fill bar-hp" style="width:100%;"></div>
        </div>
        <div id="me-shield-track" class="bar-track" style="height:6px;display:none;">
          <div id="me-shield-fill" class="bar-fill bar-shield" style="width:0%;"></div>
        </div>
        <div class="bar-track" style="height:9px;">
          <div id="me-stam-fill" class="bar-fill bar-stam" style="width:100%;"></div>
        </div>
        <div class="bar-track" style="height:8px;">
          <div id="me-mana-fill" class="bar-fill bar-mana" style="width:100%;"></div>
        </div>
        <div id="me-status-row" class="status-row" style="display:none;"></div>
        <div class="flask-bond-row">
          <button type="button" id="flask-pips" class="flask-pips hud-interactive" title="Drink flask [R] — refill at shrines" aria-label="Drink flask"></button>
          <div class="bond-meter" title="Bond Heal meter [G] — fills as you wound bosses together">
            <div class="bond-meter-head"><span>BOND HEAL [G]</span><span id="bond-meter-label">0%</span></div>
            <div class="bar-track bond-track"><div id="bond-meter-fill" class="bar-fill bar-bond" style="width:0%;"></div></div>
          </div>
        </div>
        <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--text-dim);">
          <span id="me-weapon-label"></span>
          <span id="me-shards-label" style="color:#fbbf24;"></span>
        </div>
      </div>

      <!-- Bottom Right: Flask, Bond Heal, Special & co-op tools -->
      <div class="hud-bottom-right">
        <div class="ability-row hud-interactive">
          <button type="button" id="slot-potion" class="slot-chip ready" title="Drink flask [R]"><b>[R]</b> Flask<br/><span id="potion-count">5/5</span></button>
          <button type="button" id="slot-bondheal" class="slot-chip" title="Bond Heal [G] — heals both souls when ready" style="border-color:var(--bond-violet);"><b>[G]</b> Bond Heal<br/><span id="bondheal-cd">0%</span></button>
          <button type="button" id="slot-special" class="slot-chip ready" data-ability="special_ability" title="Special ability [Q]"><b>[Q]</b> Special<br/><span id="special-cd">Ready</span></button>
          <button type="button" id="slot-bond" class="slot-chip" data-ability="eternal_bond" title="Eternal Bond [Y] — stand near your partner" style="border-color:var(--bond-violet);"><b>[Y]</b> Eternal Bond<br/><span id="bond-cd">Stand Near</span></button>
        </div>
        <div class="ability-row hud-interactive">
          <button type="button" id="slot-shrine" class="slot-chip slot-chip-sm" title="Shrine menu & shop [B]"><b>[B]</b> Shrine</button>
          <button type="button" id="slot-quick" class="slot-chip slot-chip-sm" title="Quick chat [T]"><b>[T]</b> Quick Chat</button>
          <button type="button" id="slot-ping" class="slot-chip slot-chip-sm" title="Ping marker [V]"><b>[V]</b> Ping</button>
          <button type="button" id="slot-journal" class="slot-chip slot-chip-sm" title="Story journal [Tab]"><b>[Tab]</b> Journal</button>
          <button type="button" id="slot-chat" class="slot-chip slot-chip-sm" title="Chat [Enter]"><b>[Enter]</b> Chat</button>
        </div>
        <div style="font-size:0.72rem;color:var(--text-dim);background:var(--panel-bg);padding:4px 10px;border-radius:5px;border:1px solid rgba(255,255,255,0.1);">
          <b>[F]</b> Lock-On • <b>[C]</b> Weapon • <b>[Space]</b> Dodge • <b>[J]</b> Jump • <b>[H]</b> Heavy • <b>[Y]</b> Bond • <b>[1-5]</b> Emotes • <b>[I]</b> Gear
        </div>
      </div>

      <!-- Modal Layer -->
      <div id="modal-layer" class="hud-interactive" style="display:none;"></div>
    `;

    this.hudRoot.querySelector('#interact-prompt')?.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.engine.sendInteract();
    });

    this.hudRoot.querySelector('#btn-copy-invite')?.addEventListener('click', async () => {
      await this.fetchNetworkInfo();
      const url = this.getBestInviteUrl();
      await this.copyTextSafely(url);
      this.isInviteOpen = true;
      this.engine.setMenuState(true, this.isInventoryOpen);
      this.renderModals();
    });

    const strip = this.hudRoot.querySelector<HTMLElement>('#compass-strip');
    if (strip) {
      const cardinals: Record<number, string> = {
        0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW'
      };
      let html = '';
      for (let deg = -180; deg <= 540; deg += 15) {
        const norm = ((deg % 360) + 360) % 360;
        const label = cardinals[norm] || '·';
        html += `<span class="compass-tick ${cardinals[norm] ? 'cardinal' : ''}">${label}</span>`;
      }
      strip.innerHTML = html;
    }

    this.hudRoot.querySelector('#btn-open-inv')?.addEventListener('click', () => {
      this.engine.onMenuToggle?.('inventory');
    });
    this.hudRoot.querySelector('#btn-open-pause')?.addEventListener('click', () => {
      this.engine.onMenuToggle?.('pause');
    });
    this.hudRoot.querySelectorAll<HTMLElement>('[data-ability]').forEach((el) => {
      el.addEventListener('click', () => {
        const action = el.dataset.ability as 'special_ability' | 'eternal_bond';
        this.engine.triggerCombatAction(action);
      });
    });
    const on = (sel: string, fn: () => void) =>
      this.hudRoot.querySelector(sel)?.addEventListener('click', fn);
    on('#slot-potion', () => this.useFlask());
    on('#flask-pips', () => this.useFlask());
    on('#slot-bondheal', () => this.useBondHeal());
    on('#slot-shrine', () => this.openPanel('shrine'));
    on('#btn-shrine', () => this.openPanel('shrine'));
    on('#slot-quick', () => this.openPanel('quick'));
    on('#slot-ping', () => this.sendPing());
    on('#slot-journal', () => this.openPanel('journal'));
    on('#btn-journal', () => this.openPanel('journal'));
    on('#slot-chat', () => this.setChatOpen(true));
    on('#difficulty-badge', () => {
      if (!this.isPaused) this.engine.onMenuToggle?.('pause');
    });
    on('#chat-send', () => this.submitChat());
  }

  /* ---------------- Gameplay v3 actions ---------------- */

  private useFlask() {
    // Contract: combat_action 'use_flask' (server keeps use_potion alias).
    this.socket.emit('combat_action', { action: 'use_flask', aimYaw: 0 });
  }

  private useBondHeal() {
    this.socket.emit('bond_heal', {});
  }

  private sendPing() {
    const me = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId);
    const kinds = ['here', 'danger', 'loot'] as const;
    const kind = kinds[this.pingKindIndex % kinds.length];
    this.pingKindIndex += 1;
    if (me) {
      this.socket.emit('ping_marker', { kind, pos: { x: me.pos.x, z: me.pos.z } });
    }
    window.dispatchEvent(new CustomEvent('eo-ping-local', { detail: { kind } }));
    this.showToast(`Ping: ${kind === 'here' ? 'Here' : kind === 'danger' ? 'Danger!' : 'Loot here'}`, 'info');
  }

  private onExternalPing = () => {
    // Engine may dispatch 'eo-ping' for the V key; emit the marker for it.
    this.sendPing();
  };

  private openPanel(panel: HudPanel) {
    this.panel = this.panel === panel ? 'none' : panel;
    if (this.panel !== 'none') {
      this.isPaused = false;
      this.isInventoryOpen = false;
      this.isInviteOpen = false;
      if (this.panel === 'character') this.initCharDraft();
    }
    this.lastPanelSignature = '';
    this.syncMenuState();
  }

  private closePanel(refocusGame = true) {
    this.panel = 'none';
    this.syncMenuState();
    if (refocusGame && !this.isMobileActive()) this.engine.requestLock();
  }

  private showToast(message: string, kind: 'info' | 'error' | 'success' = 'info') {
    const stack = this.hudRoot.querySelector<HTMLElement>('#toast-stack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = `toast toast-${kind}`;
    el.textContent = message;
    stack.appendChild(el);
    while (stack.children.length > 4) stack.firstElementChild?.remove();
    const timer = window.setTimeout(() => el.remove(), 4600);
    this.toastTimers.push(timer);
  }

  private addChatLine(name: string, text: string, isMe = false) {
    const feed = this.hudRoot.querySelector<HTMLElement>('#chat-feed');
    if (!feed) return;
    const el = document.createElement('div');
    el.className = `chat-line${isMe ? ' chat-me' : ''}`;
    const who = document.createElement('strong');
    who.textContent = `${name}: `;
    el.appendChild(who);
    el.appendChild(document.createTextNode(text));
    feed.appendChild(el);
    while (feed.children.length > 6) feed.firstElementChild?.remove();
    const timer = window.setTimeout(() => el.remove(), 9000);
    this.toastTimers.push(timer);
  }

  private setChatOpen(open: boolean) {
    this.chatOpen = open;
    const row = this.hudRoot.querySelector<HTMLElement>('#chat-input-row');
    if (row) row.style.display = open ? 'flex' : 'none';
    if (open) {
      if (document.pointerLockElement) document.exitPointerLock?.();
      this.hudRoot.querySelector<HTMLInputElement>('#chat-input')?.focus();
    } else if (!this.anyModalOpen() && !this.isMobileActive()) {
      this.engine.requestLock();
    }
  }

  private submitChat() {
    const input = this.hudRoot.querySelector<HTMLInputElement>('#chat-input');
    const raw = (input?.value || '').trim();
    if (input) input.value = '';
    this.setChatOpen(false);
    if (!raw) return;
    const slash = raw.toLowerCase().split(/\s+/)[0];
    if (slash === '/help') {
      this.showToast(
        'Keywords: /heal /boss /wait /go /loot /puzzle /gg /thanks /sorry — or press T',
        'info'
      );
      return;
    }
    const keyword = SLASH_QUICK[slash];
    if (keyword && raw.split(/\s+/).length === 1) {
      this.socket.emit('quick_chat', { keyword });
      return;
    }
    this.socket.emit('chat_message', { message: raw.slice(0, 140) });
  }

  /**
   * Capture-phase keys for the v3 UI layer. Claiming G/T/B/Tab/R here (and
   * stopping propagation) is what remaps them away from the legacy engine
   * binds (G heavy, T lock-on, B eternal bond, Tab inventory, R potion);
   * heavy/lock/bond/inventory keep alternates (RMB tap, F, chip, I).
   * V (jump/ping) is left to the engine per the contract split.
   */
  private onKeyDownCapture = (e: KeyboardEvent) => {
    const target = e.target as HTMLElement | null;
    const typing =
      target instanceof HTMLInputElement ||
      target instanceof HTMLTextAreaElement ||
      target instanceof HTMLSelectElement ||
      Boolean(target?.isContentEditable);
    if (typing) {
      if (target?.id === 'chat-input') {
        if (e.code === 'Enter') {
          e.preventDefault();
          this.submitChat();
        } else if (e.code === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.setChatOpen(false);
        }
      }
      return;
    }

    if (this.panel === 'quick' && /^Digit[0-9]$/.test(e.code)) {
      const idx = e.code === 'Digit0' ? 9 : Number(e.code.slice(5)) - 1;
      const keyword = QUICK_CHAT_KEYWORDS_UI[idx];
      if (keyword) {
        e.preventDefault();
        e.stopPropagation();
        this.socket.emit('quick_chat', { keyword });
        this.closePanel();
      }
      return;
    }

    switch (e.code) {
      case 'Tab':
        e.preventDefault();
        e.stopPropagation();
        if (!e.repeat) this.openPanel('journal');
        break;
      case 'KeyB':
        if (!e.repeat && !this.isPaused && !this.isInventoryOpen) {
          e.preventDefault();
          e.stopPropagation();
          this.openPanel('shrine');
        }
        break;
      case 'KeyT':
        if (!e.repeat && !this.isPaused && !this.isInventoryOpen) {
          e.preventDefault();
          e.stopPropagation();
          this.openPanel('quick');
        }
        break;
      case 'KeyG':
        if (!e.repeat && !this.anyModalOpen()) {
          e.preventDefault();
          e.stopPropagation();
          this.useBondHeal();
        }
        break;
      case 'KeyR':
        if (!e.repeat && !this.anyModalOpen()) {
          e.preventDefault();
          e.stopPropagation();
          this.useFlask();
        }
        break;
      case 'KeyI':
        if (!e.repeat && !this.isPaused) {
          e.preventDefault();
          e.stopPropagation();
          this.engine.onMenuToggle?.('inventory');
        }
        break;
      case 'Enter':
        if (!e.repeat && !this.anyModalOpen()) {
          e.preventDefault();
          e.stopPropagation();
          this.setChatOpen(true);
        }
        break;
      case 'Escape':
        if (this.chatOpen) {
          e.preventDefault();
          e.stopPropagation();
          this.setChatOpen(false);
        } else if (this.panel !== 'none') {
          e.preventDefault();
          e.stopPropagation();
          this.closePanel();
        }
        break;
      default:
        break;
    }
  };

  private updateCompass(me: PlayerState, partner: PlayerState | undefined, snap: RoomSnapshot) {
    const strip = this.hudRoot.querySelector<HTMLElement>('#compass-strip');
    if (!strip) return;
    const camYaw = this.engine.getCameraYaw();
    const heading =
      ((Math.atan2(Math.sin(camYaw), -Math.cos(camYaw)) * 180) / Math.PI + 360) % 360;
    // Strip items are 44px per 15 degrees, generated from -180deg; the strip
    // is anchored at left:50% so the current heading sits under the needle.
    const pxPerDeg = 44 / 15;
    strip.style.transform = `translateX(${(-(heading + 180) * pxPerDeg - 22).toFixed(1)}px)`;

    const place = (id: string, tx: number | null, tz: number | null) => {
      const el = this.hudRoot.querySelector<HTMLElement>(id);
      if (!el) return;
      if (tx === null || tz === null) {
        el.style.display = 'none';
        return;
      }
      const bearing = (Math.atan2(tx - me.pos.x, -(tz - me.pos.z)) * 180) / Math.PI;
      let offset = bearing - heading;
      while (offset > 180) offset -= 360;
      while (offset < -180) offset += 360;
      const clamped = Math.max(-62, Math.min(62, offset));
      el.style.display = 'flex';
      el.style.left = `calc(50% + ${(clamped * pxPerDeg).toFixed(1)}px)`;
      el.classList.toggle('edge', Math.abs(offset) > 62);
    };

    place('#compass-partner', partner ? partner.pos.x : null, partner ? partner.pos.z : null);
    const nextBoss = snap.bosses.find((b) => !b.defeated);
    place('#compass-boss', nextBoss ? nextBoss.pos.x : null, nextBoss ? nextBoss.pos.z : null);
    const unlit = snap.shrines
      .filter((sh) => !sh.lit)
      .sort(
        (a, b) =>
          Math.hypot(a.pos.x - me.pos.x, a.pos.z - me.pos.z) -
          Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z)
      )[0];
    place('#compass-shrine', unlit ? unlit.pos.x : null, unlit ? unlit.pos.z : null);
  }

  private handleEvent(ev: WorldEventPacket) {
    const kind = ev.kind as string;
    // v3 events that concern both souls (no target filter).
    if (kind === 'difficulty_changed') {
      this.showToast(ev.message || 'Realm difficulty changed', 'info');
      return;
    }
    if (kind === 'marker') {
      if (ev.targetId !== this.localPlayerId) {
        this.showToast(ev.message || 'Your partner marked a spot', 'info');
      }
      return;
    }
    if (kind === 'quick_chat') return; // arrives via chat_message too; avoid doubles
    if (ev.targetId && ev.targetId !== this.localPlayerId) return;
    if (kind === 'shop_purchase') {
      this.showToast(ev.message || ev.title || 'Purchase complete', 'success');
      this.lastPanelSignature = '';
      if (this.panel === 'shop' || this.panel === 'shrine') this.renderModals();
      return;
    }
    if (kind === 'bond_heal' || kind === 'flask_used' || kind === 'character_changed') {
      if (ev.message) this.showToast(ev.message, 'success');
      return;
    }
    if (ev.title || ev.message) {
      if (
        kind === 'boss_intro' ||
        kind === 'boss_victory' ||
        kind === 'shrine_lit' ||
        kind === 'eternal_bond' ||
        kind === 'loot_found' ||
        kind === 'lore_discovered' ||
        kind === 'door_opened' ||
        kind === 'toast' ||
        kind === 'puzzle_solved' ||
        kind === 'puzzle_progress' ||
        kind === 'boss_respawn' ||
        kind === 'story_beat'
      ) {
        const accent = ev.rarity ? RARITY_COLORS[ev.rarity] : undefined;
        this.showBanner(ev.title || 'ETERNAL OATH', ev.message || '', accent);
      }
    }
  }

  private showBanner(title: string, message: string, titleColor?: string) {
    this.activeBanner = { title, message };
    const el = this.hudRoot.querySelector<HTMLElement>('#banner-toast');
    const tEl = this.hudRoot.querySelector<HTMLElement>('#banner-title');
    const mEl = this.hudRoot.querySelector<HTMLElement>('#banner-msg');
    if (el && tEl && mEl) {
      tEl.textContent = title;
      tEl.style.color = titleColor || 'var(--gold-bright)';
      mEl.textContent = message;
      el.style.display = 'block';
    }
    if (this.bannerTimeout) clearTimeout(this.bannerTimeout);
    this.bannerTimeout = window.setTimeout(() => {
      this.activeBanner = null;
      if (el) el.style.display = 'none';
    }, 4500);
  }

  private updateHUD(
    snapIn: RoomSnapshot,
    labels: ProjectedLabel[],
    floats: FloatingDamageUI[],
    prompt: string | null
  ) {
    const snap = snapIn as ExtSnapshot;
    const me = snap.players.find((p) => p.id === this.localPlayerId) as ExtPlayer | undefined;
    const partner = snap.players.find((p) => p.id !== this.localPlayerId) as
      | ExtPlayer
      | undefined;

    // Connection dot & ping
    const dot = this.hudRoot.querySelector('#conn-dot');
    const pingEl = this.hudRoot.querySelector('#ping-label');
    if (dot) dot.className = this.socket.connected ? 'conn-dot' : 'conn-dot offline';
    if (pingEl && me) pingEl.textContent = `${me.pingMs} ms`;

    // Weather, Time & Quest Tracker
    if (snap.environment) {
      const wp = this.hudRoot.querySelector('#weather-pill');
      const phaseLabel = snap.environment.phase[0].toUpperCase() + snap.environment.phase.slice(1);
      const weatherLabel = snap.environment.weather.replace('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
      if (wp) wp.textContent = `${phaseLabel} • ${weatherLabel}`;
    }
    const defeatedCount = snap.bosses.filter((b) => b.defeated).length;
    const nextBoss = snap.bosses.find((b) => !b.defeated);
    // Difficulty badge (defaults to Normal on pre-v3 snapshots).
    const diffBadge = this.hudRoot.querySelector<HTMLElement>('#difficulty-badge');
    if (diffBadge) {
      const def = difficultyDef(snap.difficulty ?? 'normal');
      diffBadge.textContent = def.name;
      diffBadge.className = `difficulty-badge diff-${def.id}`;
    }
    // Objective tracker: story state when present, legacy quest otherwise.
    const story = snap.story;
    const qChapter = this.hudRoot.querySelector('#quest-chapter');
    if (qChapter) {
      qChapter.textContent = story
        ? `Chapter ${story.chapter} — ${story.chapterTitle}`
        : 'Oath of Two Souls';
    }
    const qt = this.hudRoot.querySelector('#quest-text');
    if (qt) {
      qt.textContent = story
        ? story.objectiveText
        : nextBoss
          ? `Defeat ${nextBoss.name} (${defeatedCount}/${snap.bosses.length} Curse Bearers)`
          : 'All Curse Bearers Vanquished — Peace Restored!';
    }
    const qHint = this.hudRoot.querySelector<HTMLElement>('#quest-hint');
    if (qHint) {
      const hint = story?.objectiveHint || '';
      qHint.textContent = hint;
      qHint.style.display = hint ? 'block' : 'none';
    }
    const qSub = this.hudRoot.querySelector('#quest-sub');
    if (qSub && me) {
      const lit = snap.shrines.filter((sh) => sh.lit).length;
      const dist = nextBoss
        ? `${Math.round(Math.hypot(nextBoss.pos.x - me.pos.x, nextBoss.pos.z - me.pos.z))}m to ${nextBoss.name} · `
        : '';
      qSub.textContent = `${dist}Shrines kindled ${lit}/${snap.shrines.length}`;
    }
    if (me) this.updateCompass(me, partner, snap);

    if (me) {
      const reg = getRegionAt(me.pos.x, me.pos.z);
      const regEl = this.hudRoot.querySelector('#region-banner');
      if (regEl) regEl.textContent = getRegionDisplayName(reg);

      const nameLvl = this.hudRoot.querySelector('#me-name-lvl');
      if (nameLvl) {
        const sp = me.skillPoints > 0 ? (this.isMobileActive() ? ` • +${me.skillPoints} SP` : ` • +${me.skillPoints} SP [I]`) : '';
        nameLvl.textContent = `${me.appearance.name} • Lv.${me.level}${sp}`;
      }
      const xpEl = this.hudRoot.querySelector('#me-xp');
      if (xpEl) xpEl.innerHTML = `<span id="hud-gold">${me.gold || 0}</span> Gold • XP ${me.xp}/${me.xpToNext}`;

      this.setBar('#me-hp-fill', (me.hp / me.maxHp) * 100);
      this.setBar('#me-stam-fill', (me.stamina / me.maxStamina) * 100);
      this.setBar('#me-mana-fill', (me.mana / me.maxMana) * 100);
      const hpNum = this.hudRoot.querySelector('#me-hp-num');
      if (hpNum) hpNum.textContent = `${Math.ceil(me.hp)} / ${me.maxHp}`;
      const hpRatio = me.hp / me.maxHp;
      this.hudRoot.classList.toggle('low-hp', hpRatio < 0.3 && !me.downed && !me.dead);
      const stamFill = this.hudRoot.querySelector('#me-stam-fill');
      const exhausted = me.exhausted ?? me.stamina <= 0.5;
      stamFill?.classList.toggle('bar-low', me.stamina / me.maxStamina < 0.22);
      stamFill?.classList.toggle('bar-exhausted', exhausted);
      this.hudRoot.classList.toggle('exhausted', exhausted);

      // Status effect icons (burn / frost / poison) with seconds left.
      const statusRow = this.hudRoot.querySelector<HTMLElement>('#me-status-row');
      if (statusRow) {
        const effects = me.statusEffects ?? [];
        if (effects.length) {
          statusRow.style.display = 'flex';
          statusRow.innerHTML = effects
            .map((fx) => {
              const def = STATUS_ICONS[fx.kind] || STATUS_ICONS.burn;
              return `<span class="status-chip" style="border-color:${def.color};color:${def.color}" title="${def.label}">${def.icon} ${def.label} ${Math.ceil(fx.remaining)}s</span>`;
            })
            .join('');
        } else {
          statusRow.style.display = 'none';
          statusRow.innerHTML = '';
        }
      }

      // Flask pips + Bond Heal meter (fall back to potion fields pre-v3).
      const flasks = me.flasks ?? me.potions ?? 0;
      const maxFlasks = me.maxFlasks ?? me.maxPotions ?? 0;
      const pipsEl = this.hudRoot.querySelector<HTMLElement>('#flask-pips');
      if (pipsEl) {
        const pips = Array.from({ length: Math.max(0, maxFlasks) }, (_, i) =>
          `<span class="flask-pip ${i < flasks ? 'full' : 'empty'}"></span>`
        ).join('');
        pipsEl.innerHTML = `<span class="flask-label">FLASK [R]</span><span class="flask-pip-row">${pips}</span><span class="flask-count">${flasks}/${maxFlasks}</span>`;
        pipsEl.classList.toggle('flask-empty', flasks <= 0);
      }
      const bond = snap.bondHeal ?? { charge: 0, maxCharge: 100, cooldown: 0, ready: false };
      const bondPct = Math.max(0, Math.min(100, (bond.charge / Math.max(1, bond.maxCharge)) * 100));
      this.setBar('#bond-meter-fill', bondPct);
      const bondLabel = this.hudRoot.querySelector('#bond-meter-label');
      if (bondLabel) {
        bondLabel.textContent =
          bond.cooldown > 0
            ? `${Math.ceil(bond.cooldown)}s`
            : bond.ready
              ? 'READY [G]'
              : `${Math.floor(bondPct)}%`;
      }
      const bondMeter = this.hudRoot.querySelector('.bond-meter');
      bondMeter?.classList.toggle('bond-ready', bond.ready && bond.cooldown <= 0);
      const bondHealChip = this.hudRoot.querySelector('#slot-bondheal');
      const bondHealCd = this.hudRoot.querySelector('#bondheal-cd');
      if (bondHealChip && bondHealCd) {
        bondHealCd.textContent =
          bond.cooldown > 0 ? `${Math.ceil(bond.cooldown)}s` : bond.ready ? 'READY!' : `${Math.floor(bondPct)}%`;
        bondHealChip.classList.toggle('ready', bond.ready && bond.cooldown <= 0);
        bondHealChip.classList.toggle('bond-ready-pulse', bond.ready && bond.cooldown <= 0);
      }

      const shieldTrack = this.hudRoot.querySelector<HTMLElement>('#me-shield-track');
      if (shieldTrack) {
        shieldTrack.style.display = me.shieldHp > 0 ? 'block' : 'none';
        this.setBar('#me-shield-fill', Math.min(100, (me.shieldHp / 150) * 100));
      }

      const wep = WEAPONS[me.equippedWeapon];
      const upg = me.weaponUpgrades[me.equippedWeapon] || 0;
      const wepEl = this.hudRoot.querySelector('#me-weapon-label');
      if (wepEl) {
        const shieldName = me.equippedShield && me.equippedShield !== 'none'
          ? ` · ${SHIELDS[me.equippedShield].name}`
          : '';
        wepEl.textContent = `${wep.name}${upg > 0 ? ` +${upg}` : ''}${shieldName}`;
      }

      const shardEl = this.hudRoot.querySelector('#me-shards-label');
      if (shardEl) shardEl.textContent = `Shards: ${me.emberShards}`;

      const potEl = this.hudRoot.querySelector('#potion-count');
      if (potEl) potEl.textContent = `${me.flasks ?? me.potions}/${me.maxFlasks ?? me.maxPotions}`;
      const flaskChip = this.hudRoot.querySelector('#slot-potion');
      flaskChip?.classList.toggle('ready', (me.flasks ?? me.potions) > 0);

      const specEl = this.hudRoot.querySelector('#special-cd');
      const specChip = this.hudRoot.querySelector('#slot-special');
      if (specEl && specChip) {
        if (me.specialCooldown > 0) {
          specEl.textContent = `${Math.ceil(me.specialCooldown)}s`;
          specChip.classList.remove('ready');
        } else {
          specEl.textContent = CLASSES[me.appearance.classId].specialName.split(' ')[0];
          specChip.classList.add('ready');
        }
      }

      const bondEl = this.hudRoot.querySelector('#bond-cd');
      const bondChip = this.hudRoot.querySelector('#slot-bond');
      if (bondEl && bondChip) {
        if (me.eternalBondTimer > 0) {
          bondEl.textContent = `Active ${Math.ceil(me.eternalBondTimer)}s`;
          bondChip.classList.add('ready');
        } else if (me.eternalBondCooldown > 0) {
          bondEl.textContent = `${Math.ceil(me.eternalBondCooldown)}s`;
          bondChip.classList.remove('ready');
        } else if (partner && partner.connected && Math.hypot(me.pos.x - partner.pos.x, me.pos.z - partner.pos.z) <= 8.5) {
          bondEl.textContent = 'READY!';
          bondChip.classList.add('ready');
        } else {
          bondEl.textContent = 'Get Near';
          bondChip.classList.remove('ready');
        }
      }
    }

    // Party Co-op Status & Distance
    const partyBody = this.hudRoot.querySelector<HTMLElement>('#party-body');
    if (partyBody) {
      let partyHtml: string;
      if (!partner) {
        partyHtml = `<div style="color:var(--text-dim);line-height:1.4;">Share your invite link so your partner can enter this world with you.</div>`;
      } else {
        const dist = me ? Math.round(Math.hypot(partner.pos.x - me.pos.x, partner.pos.z - me.pos.z)) : 0;
        const hpPct = Math.max(0, Math.round((partner.hp / partner.maxHp) * 100));
        const statusText = !partner.connected
          ? '<span style="color:#f87171;">Disconnected</span>'
          : partner.downed
          ? `<span style="color:#fbbf24;font-weight:700;">DOWNED! Revive (${Math.ceil(partner.bleedoutTimer)}s)</span>`
          : `${dist}m away`;
        const stamPct = Math.max(0, Math.round((partner.stamina / partner.maxStamina) * 100));
        const manaPct = Math.max(0, Math.round((partner.mana / partner.maxMana) * 100));
        const pFlasks = partner.flasks ?? partner.potions ?? 0;
        const pMaxFlasks = partner.maxFlasks ?? partner.maxPotions ?? 0;
        const pEmblem = emblemDef(partner.emblemId ?? partner.appearance.emblemId);
        const bondReady = snap.bondHeal?.ready && (snap.bondHeal?.cooldown ?? 0) <= 0;
        const pStatus = (partner.statusEffects ?? [])
          .map((fx) => STATUS_ICONS[fx.kind]?.icon || '')
          .join(' ');
        partyHtml = `
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <strong style="color:#f5d0fe;">${emblemSwatchHTML(pEmblem.id)} ${this.escape(partner.appearance.name)}</strong>
            <span style="font-size:0.75rem;color:var(--text-dim);">Lv.${partner.level} ${CLASSES[partner.appearance.classId].name}</span>
          </div>
          <div class="bar-track" style="height:8px;margin-bottom:3px;">
            <div class="bar-fill bar-hp" style="width:${hpPct}%;"></div>
          </div>
          <div class="party-mini-bars">
            <div class="bar-track"><div class="bar-fill bar-stam" style="width:${stamPct}%;"></div></div>
            <div class="bar-track"><div class="bar-fill bar-mana" style="width:${manaPct}%;"></div></div>
          </div>
          <div style="display:flex;justify-content:space-between;font-size:0.75rem;margin-top:4px;">
            <span>${statusText}</span>
            <span>${Math.ceil(partner.hp)}/${partner.maxHp} HP</span>
          </div>
          <div class="party-v3-row">
            <span title="Partner flasks">⚗ ${pFlasks}/${pMaxFlasks}</span>
            <span class="${bondReady ? 'bond-ready-text' : ''}">${bondReady ? '✦ Bond Heal READY [G]' : '✦ Bond charging'}</span>
            ${pStatus ? `<span>${pStatus}</span>` : ''}
          </div>
        `;
      }
      if (partyHtml !== this.lastPartyHtml) {
        this.lastPartyHtml = partyHtml;
        partyBody.innerHTML = partyHtml;
      }
    }

    // Active Boss Bar (+ defeated boss respawn / rematch timer)
    const bosses = snap.bosses as ExtBoss[];
    const activeBoss = bosses.find((b) => !b.defeated && b.state !== 'dormant' && b.state !== 'dead');
    const returningBoss = !activeBoss
      ? bosses
          .filter((b) => b.defeated && (b.respawnTimer ?? 0) > 0)
          .sort((a, b) => (a.respawnTimer ?? 0) - (b.respawnTimer ?? 0))[0]
      : undefined;
    const bossWrap = this.hudRoot.querySelector<HTMLElement>('#boss-bar-wrap');
    if (bossWrap) {
      const shown = activeBoss || returningBoss;
      if (shown) {
        bossWrap.style.display = 'block';
        bossWrap.classList.toggle('boss-defeated', Boolean(returningBoss));
        const bName = this.hudRoot.querySelector('#boss-name');
        const bSub = this.hudRoot.querySelector('#boss-sub');
        const respawnEl = this.hudRoot.querySelector<HTMLElement>('#boss-respawn');
        const rematch = shown.rematchLevel ?? 0;
        if (activeBoss) {
          if (bName) {
            bName.textContent = `${activeBoss.name}${rematch > 0 ? ` — Rematch Lv.${rematch}` : ''} (Phase ${activeBoss.phase})`;
          }
          if (bSub) {
            bSub.textContent = activeBoss.enraged
              ? `${activeBoss.title} · ENRAGED`
              : activeBoss.title;
          }
          if (respawnEl) respawnEl.style.display = 'none';
        } else if (returningBoss) {
          if (bName) bName.textContent = `${returningBoss.name} — Vanquished`;
          if (bSub) bSub.textContent = returningBoss.title;
          if (respawnEl) {
            respawnEl.style.display = 'block';
            respawnEl.textContent = `Returns in ${fmtTimer(returningBoss.respawnTimer ?? 0)} as Rematch Lv.${rematch + 1} · instant rematch at a shrine [B]`;
          }
        }
        const pips = this.hudRoot.querySelectorAll('#boss-phase-pips span');
        pips.forEach((pip, i) =>
          pip.classList.toggle('filled', returningBoss ? true : i < shown.phase)
        );
        this.setBar('#boss-hp-fill', returningBoss ? 0 : (shown.hp / shown.maxHp) * 100);
        this.setBar('#boss-stagger-fill', returningBoss ? 0 : (shown.stagger / shown.maxStagger) * 100);
      } else {
        bossWrap.style.display = 'none';
      }
    }

    // Keep open shop/shrine/journal panels fresh (gold, timers, story)
    // without clobbering the character form the player is typing in.
    if (this.panel === 'shop' || this.panel === 'shrine' || this.panel === 'journal') {
      const sig = [
        this.panel,
        me?.gold ?? 0,
        me?.flasks ?? me?.potions ?? 0,
        me?.maxFlasks ?? me?.maxPotions ?? 0,
        snap.story?.objectiveId ?? '',
        snap.story?.journal.length ?? 0,
        bosses.map((b) => `${b.id}:${b.defeated ? 1 : 0}:${Math.ceil(b.respawnTimer ?? 0)}`).join(','),
        snap.shrines.map((s) => (s.lit ? 1 : 0)).join('')
      ].join('|');
      if (sig !== this.lastPanelSignature) {
        this.lastPanelSignature = sig;
        this.renderModals();
      }
    }

    // Interact prompt
    const promptEl = this.hudRoot.querySelector<HTMLElement>('#interact-prompt');
    if (promptEl) {
      if (prompt) {
        promptEl.style.display = 'block';
        promptEl.textContent = this.isMobileActive() ? prompt.replace(/^\[E\]\s*/i, 'Tap to ') : prompt;
      } else {
        promptEl.style.display = 'none';
      }
    }

    // Overhead player nameplates
    const labelsLayer = this.hudRoot.querySelector<HTMLElement>('#world-labels-layer');
    if (labelsLayer) {
      const labelsHtml = labels
        .filter((l) => l.visible && (!l.isMe || l.downed))
        .map(
          (l) => `
          <div class="world-label" style="left:${l.x.toFixed(1)}px;top:${l.y.toFixed(1)}px;">
            <div class="world-label-name" style="color:${l.isMe ? '#fde68a' : '#f5d0fe'};">
              ${this.escape(l.name)}${l.downed ? ' [REVIVE!]' : ''}
            </div>
            <div class="world-label-hp">
              <div style="width:${Math.round(l.hpRatio * 100)}%;height:100%;background:${l.isMe ? '#ef4444' : '#e879f9'};"></div>
            </div>
          </div>
        `
        )
        .join('');
      if (labelsHtml !== this.lastLabelsHtml) {
        this.lastLabelsHtml = labelsHtml;
        labelsLayer.innerHTML = labelsHtml;
      }
    }

    // Floating Damage Numbers (respect the player's setting)
    const dmgLayer = this.hudRoot.querySelector<HTMLElement>('#floating-dmg-layer');
    if (dmgLayer && !this.settings.showDamageNumbers) {
      if (dmgLayer.innerHTML) dmgLayer.innerHTML = '';
    } else if (dmgLayer) {
      dmgLayer.innerHTML = floats
        .map(
          (f) => `
          <div class="floating-dmg" style="left:${f.x.toFixed(1)}px;top:${f.y.toFixed(1)}px;opacity:${f.opacity.toFixed(2)};color:${
            f.isHeal ? '#4ade80' : f.isCrit ? '#fde047' : '#fb923c'
          };font-size:${f.isCrit ? '1.25rem' : '0.98rem'};">
            ${f.text}
          </div>
        `
        )
        .join('');
    }
  }

  private renderModals() {
    const layer = this.hudRoot.querySelector<HTMLElement>('#modal-layer');
    if (!layer) return;

    if (!this.anyModalOpen()) {
      layer.style.display = 'none';
      layer.innerHTML = '';
      return;
    }

    layer.style.display = 'flex';
    const me = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId) as
      | ExtPlayer
      | undefined;

    if (this.panel !== 'none') {
      this.renderPanel(layer, me);
      return;
    }

    if (this.isInviteOpen) {
      const publicInvite = this.publicUrl ? `${this.publicUrl}/?room=${this.roomCode}` : null;
      const originInvite = !window.location.origin.includes('localhost') && !window.location.origin.includes('127.0.0.1')
        ? `${window.location.origin}/?room=${this.roomCode}`
        : null;
      const internetInvite = originInvite || publicInvite;
      const lanInvite = this.lanUrls.length > 0 ? `${this.lanUrls[0]}/?room=${this.roomCode}` : null;

      layer.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-window" style="width:min(540px,92vw);">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <h2 class="serif" style="margin:0;color:var(--gold-bright);letter-spacing:0.1em;">SHARE CO-OP INVITATION</h2>
              <button id="invite-close" class="secondary-btn">Close [Esc]</button>
            </div>
            <p style="margin:0;font-size:0.84rem;color:var(--text-dim);line-height:1.45;">
              Send the <b style="color:#fff;">Internet Link</b> below to your partner so she can join from any device or browser.
            </p>
            <div>
              <span class="field-label">Internet Invite Link (Works Anywhere)</span>
              ${
                internetInvite
                  ? `<div style="display:flex;gap:8px;">
                      <input id="input-internet-link" class="text-input selectable" readonly value="${this.escape(internetInvite)}" />
                      <button id="btn-copy-internet" class="primary-btn" style="width:auto;white-space:nowrap;padding:8px 16px;">Copy</button>
                    </div>`
                  : `<div class="class-box" style="color:#fde68a;">
                      ${
                        this.tunnelStatus === 'starting'
                          ? 'Starting secure public tunnel (please wait 2–3 seconds)...'
                          : 'Public tunnel unavailable — use Same-Wi-Fi link below or run cloudflared/ngrok on port 3001.'
                      }
                    </div>`
              }
            </div>
            ${
              lanInvite
                ? `<div>
                    <span class="field-label">Same-Wi-Fi Link (Local Network)</span>
                    <div style="display:flex;gap:8px;">
                      <input id="input-lan-link" class="text-input selectable" readonly value="${this.escape(lanInvite)}" />
                      <button id="btn-copy-lan" class="secondary-btn" style="white-space:nowrap;">Copy</button>
                    </div>
                  </div>`
                : ''
            }
            <div class="class-box" style="display:flex;justify-content:space-between;align-items:center;">
              <span>Room Code (if joining manually):</span>
              <strong class="selectable serif" style="color:var(--gold-bright);font-size:1.15rem;letter-spacing:0.18em;">${this.roomCode}</strong>
            </div>
            <div id="invite-copy-status" style="min-height:18px;font-size:0.8rem;color:#4ade80;"></div>
          </div>
        </div>
      `;

      layer.querySelector('#invite-close')?.addEventListener('click', () => {
        this.isInviteOpen = false;
        this.syncMenuState();
        this.engine.requestLock();
      });
      layer.querySelector('#btn-copy-internet')?.addEventListener('click', async () => {
        if (!internetInvite) return;
        const ok = await this.copyTextSafely(internetInvite);
        const st = layer.querySelector('#invite-copy-status');
        if (st) st.textContent = ok ? 'Internet invite link copied to clipboard!' : 'Select and copy the link above (Ctrl+C).';
      });
      layer.querySelector('#btn-copy-lan')?.addEventListener('click', async () => {
        if (!lanInvite) return;
        const ok = await this.copyTextSafely(lanInvite);
        const st = layer.querySelector('#invite-copy-status');
        if (st) st.textContent = ok ? 'Same-Wi-Fi link copied to clipboard!' : 'Select and copy the link above (Ctrl+C).';
      });
      layer.querySelector<HTMLInputElement>('#input-internet-link')?.addEventListener('click', (e) => {
        (e.target as HTMLInputElement).select();
      });
      layer.querySelector<HTMLInputElement>('#input-lan-link')?.addEventListener('click', (e) => {
        (e.target as HTMLInputElement).select();
      });
      return;
    }

    if (this.isPaused) {
      this.settings = loadEoSettings();
      layer.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-window pause-window">
            <h2 class="serif pause-title">ETERNAL OATH — PAUSED</h2>
            <div class="pause-realm">
              Realm Code: <strong>${this.roomCode}</strong>
            </div>

            ${settingsPanelHTML(this.settings)}

            <div class="setting-row">
              <div>
                <div class="setting-name">Mobile Touch HUD</div>
                <div class="setting-hint">Auto follows your device.</div>
              </div>
              <div class="btn-row setting-inline-btns">
                <button class="choice-btn ${this.forceMobileMode === 'auto' ? 'active' : ''}" data-mobile-mode="auto">Auto</button>
                <button class="choice-btn ${this.forceMobileMode === 'on' ? 'active' : ''}" data-mobile-mode="on">Always On</button>
                <button class="choice-btn ${this.forceMobileMode === 'off' ? 'active' : ''}" data-mobile-mode="off">Off</button>
              </div>
            </div>

            ${this.pauseDifficultyHTML(me)}

            <div class="btn-row pause-link-row">
              <button id="pause-controls" class="secondary-btn">Controls</button>
              <button id="pause-journal" class="secondary-btn">Journal [Tab]</button>
              <button id="pause-shrine" class="secondary-btn">Shrine &amp; Shop [B]</button>
              <button id="pause-quick" class="secondary-btn">Quick Chat [T]</button>
            </div>

            <button id="pause-resume" class="primary-btn">Resume Adventure</button>
            <button id="pause-copy" class="secondary-btn">Copy Co-Op Invite Link</button>
            <button id="pause-leave" class="secondary-btn danger-btn">Return to Main Menu</button>
          </div>
        </div>
      `;

      // Same eo-settings record as the main menu; graphics + sensitivity
      // apply to the live engine immediately.
      let appliedQuality = this.settings.quality;
      let appliedSensitivity = this.settings.mouseSensitivity;
      bindSettingsPanel(layer, (next) => {
        this.settings = next;
        if (next.quality !== appliedQuality || next.mouseSensitivity !== appliedSensitivity) {
          appliedQuality = next.quality;
          appliedSensitivity = next.mouseSensitivity;
          this.engine.applyGraphicsProfile(next.quality, next.mouseSensitivity);
        }
      });

      layer.querySelectorAll<HTMLElement>('[data-mobile-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.forceMobileMode = btn.dataset.mobileMode as 'auto' | 'on' | 'off';
          this.updateMobileVisibility();
          this.renderModals();
        });
      });

      layer.querySelectorAll<HTMLElement>('[data-set-difficulty]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const difficulty = btn.dataset.setDifficulty as DifficultyId;
          saveDifficulty(difficulty);
          this.socket.emit('set_difficulty', { difficulty });
          this.showToast(`Difficulty → ${difficultyDef(difficulty).name} (host setting)`, 'info');
        });
      });
      const pauseGo = (sel: string, panel: HudPanel) =>
        layer.querySelector(sel)?.addEventListener('click', () => {
          this.isPaused = false;
          this.openPanel(panel);
        });
      pauseGo('#pause-controls', 'controls');
      pauseGo('#pause-journal', 'journal');
      pauseGo('#pause-shrine', 'shrine');
      pauseGo('#pause-quick', 'quick');

      layer.querySelector('#pause-resume')?.addEventListener('click', () => {
        this.isPaused = false;
        this.engine.setMenuState(false, false);
        this.updateMobileVisibility();
        this.renderModals();
        this.engine.requestLock();
      });
      layer.querySelector('#pause-copy')?.addEventListener('click', async () => {
        await this.fetchNetworkInfo();
        const url = this.getBestInviteUrl();
        await this.copyTextSafely(url);
        this.isPaused = false;
        this.isInviteOpen = true;
        this.renderModals();
      });
      layer.querySelector('#pause-leave')?.addEventListener('click', () => {
        this.onLeaveGame();
      });
      return;
    }

    if (this.isInventoryOpen && me) {
      layer.innerHTML = `
        <div class="modal-backdrop">
          <div class="modal-window">
            <div style="display:flex;justify-content:space-between;align-items:center;">
              <div>
                <h2 class="serif" style="margin:0;color:var(--gold-bright);">EQUIPMENT &amp; ASCENSION</h2>
                <div style="font-size:0.8rem;color:var(--text-dim);">
                  Level ${me.level} • Skill Points: <b style="color:var(--gold-bright)">${me.skillPoints}</b> • Ember Shards: <b style="color:#fb923c">${me.emberShards}</b> • Gold: <b style="color:#facc15">${me.gold || 0}</b>
                </div>
              </div>
              <button id="inv-close" class="secondary-btn">Close [I]</button>
            </div>

            <div class="loadout-strip">
              <span><b>Weapon</b> ${WEAPONS[me.equippedWeapon].name}${(me.weaponUpgrades[me.equippedWeapon] || 0) > 0 ? ` +${me.weaponUpgrades[me.equippedWeapon]}` : ''}</span>
              <span><b>Shield</b> ${SHIELDS[me.equippedShield || 'none'].name}</span>
              <span><b>Armour</b> ${ARMORS[me.equippedArmor].name}</span>
              <span><b>Helm</b> ${HELMETS[me.equippedHelmet || 'none'].name}</span>
              <span class="loadout-def"><b>Total DEF</b> ${
                ARMORS[me.equippedArmor].defense +
                HELMETS[me.equippedHelmet || 'none'].defense +
                GLOVES[me.equippedGloves || 'leather_gloves'].defense +
                BOOTS[me.equippedBoots || 'traveler_boots'].defense
              }</span>
            </div>

            <div class="btn-row" style="flex-wrap:wrap;">
              <button class="choice-btn ${this.invTab === 'weapons' ? 'active' : ''}" data-invtab="weapons">Weapons &amp; Forge</button>
              <button class="choice-btn ${this.invTab === 'shields' ? 'active' : ''}" data-invtab="shields">Shields</button>
              <button class="choice-btn ${this.invTab === 'armor' ? 'active' : ''}" data-invtab="armor">Armor &amp; Gear</button>
              <button class="choice-btn ${this.invTab === 'stats' ? 'active' : ''}" data-invtab="stats">Attributes (${me.skillPoints})</button>
              <button class="choice-btn ${this.invTab === 'world' ? 'active' : ''}" data-invtab="world">Bosses &amp; Shrines</button>
            </div>

            <div id="inv-body">${this.renderInvBody(me)}</div>
          </div>
        </div>
      `;

      layer.querySelector('#inv-close')?.addEventListener('click', () => {
        this.isInventoryOpen = false;
        this.engine.setMenuState(false, false);
        this.updateMobileVisibility();
        this.renderModals();
        this.engine.requestLock();
      });
      layer.querySelectorAll<HTMLElement>('[data-invtab]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.invTab = btn.dataset.invtab as typeof this.invTab;
          this.renderModals();
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-equip-weapon]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('equip_item', { kind: 'weapon', itemId: btn.dataset.equipWeapon });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-upgrade-weapon]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('upgrade_weapon', { weaponId: btn.dataset.upgradeWeapon });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-equip-shield]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('equip_item', { kind: 'shield', itemId: btn.dataset.equipShield });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-equip-helmet]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('equip_item', { kind: 'helmet', itemId: btn.dataset.equipHelmet });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-equip-armor]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('equip_item', { kind: 'armor', itemId: btn.dataset.equipArmor });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-equip-gloves]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('equip_item', { kind: 'gloves', itemId: btn.dataset.equipGloves });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-equip-boots]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('equip_item', { kind: 'boots', itemId: btn.dataset.equipBoots });
          setTimeout(() => this.renderModals(), 120);
        });
      });
      layer.querySelectorAll<HTMLElement>('[data-alloc-stat]').forEach((btn) => {
        btn.addEventListener('click', () => {
          this.socket.emit('allocate_stat', { stat: btn.dataset.allocStat });
          setTimeout(() => this.renderModals(), 120);
        });
      });
    }
  }

  /* ---------------- Gameplay v3 panels ---------------- */

  private pauseDifficultyHTML(me: ExtPlayer | undefined): string {
    const current = this.lastSnapshot?.difficulty ?? 'normal';
    const isHost = !me || me.slot === 0;
    return `
      <div class="difficulty-picker">
        <div class="field-head">
          <span class="field-label">Realm Difficulty</span>
          <span class="field-selected">${difficultyDef(current).name} · ${difficultyDef(current).flasks} flasks</span>
        </div>
        <div class="btn-row difficulty-row" role="radiogroup" aria-label="Realm difficulty">
          ${DIFFICULTIES_UI.map(
            (d) => `<button type="button" class="choice-btn difficulty-btn diff-${d.id} ${d.id === current ? 'active' : ''}"
              data-set-difficulty="${d.id}" ${isHost ? '' : 'disabled'}>${d.name}</button>`
          ).join('')}
        </div>
        <p class="field-note">${difficultyDef(current).desc}
        ${isHost ? 'As host you can change this (not during a boss fight).' : 'Only the host (first soul) can change difficulty.'}</p>
      </div>`;
  }

  private panelShell(title: string, sub: string, body: string, wide = false): string {
    return `
      <div class="modal-backdrop" data-panel-backdrop>
        <div class="modal-window v3-panel ${wide ? 'v3-panel-wide' : ''}" role="dialog" aria-modal="true" aria-label="${title}">
          <div class="v3-panel-head">
            <div>
              <h2 class="serif v3-panel-title">${title}</h2>
              <div class="v3-panel-sub">${sub}</div>
            </div>
            <button type="button" class="secondary-btn" data-panel-close>Close [Esc]</button>
          </div>
          ${body}
        </div>
      </div>`;
  }

  private nearestShrine(me: ExtPlayer | undefined) {
    const shrines = this.lastSnapshot?.shrines ?? [];
    if (!me || !shrines.length) return { shrine: undefined, dist: Infinity };
    const sorted = [...shrines].sort(
      (a, b) =>
        Math.hypot(a.pos.x - me.pos.x, a.pos.z - me.pos.z) -
        Math.hypot(b.pos.x - me.pos.x, b.pos.z - me.pos.z)
    );
    const shrine = sorted[0];
    return { shrine, dist: Math.hypot(shrine.pos.x - me.pos.x, shrine.pos.z - me.pos.z) };
  }

  private renderPanel(layer: HTMLElement, me: ExtPlayer | undefined) {
    const snap = this.lastSnapshot;
    const gold = me?.gold ?? 0;
    let html = '';

    if (this.panel === 'controls') {
      html = this.panelShell('Controls', 'Keyboard, mouse & touch — every button explained', controlsHTML(), true);
    } else if (this.panel === 'quick') {
      html = this.panelShell(
        'Quick Chat',
        'Tap a keyword (or press 1–0). Your partner sees it instantly.',
        `<div class="quick-grid">
           ${QUICK_CHAT_KEYWORDS_UI.map(
             (k, i) =>
               `<button type="button" class="quick-btn" data-quick="${this.escape(k)}"><span class="quick-key">${(i + 1) % 10}</span>${this.escape(k)}</button>`
           ).join('')}
         </div>
         <p class="field-note">Free chat: press Enter and type — slash keywords work too
         (/heal, /boss, /wait, /go, /loot, /puzzle, /gg, /thanks, /sorry, /help).</p>
         <button type="button" class="secondary-btn" data-panel-chat>Open Chat [Enter]</button>`
      );
    } else if (this.panel === 'journal') {
      const story = snap?.story;
      const entries = story?.journal?.length
        ? story.journal
        : [{ id: 'intro', title: STORY_INTRO.title, text: STORY_INTRO.paragraphs.join(' ') }];
      html = this.panelShell(
        'Story Journal',
        story
          ? `Chapter ${story.chapter} — ${this.escape(story.chapterTitle)}`
          : STORY_INTRO.title,
        `<div class="journal-objective">
           <div class="field-label">Current Objective</div>
           <div class="journal-objective-text">${this.escape(story?.objectiveText || STORY_INTRO.firstObjective)}</div>
           ${story?.objectiveHint ? `<div class="quest-hint">${this.escape(story.objectiveHint)}</div>` : ''}
           ${
             story?.completed?.length
               ? `<div class="field-note">Completed: ${story.completed.map((c) => this.escape(c)).join(' · ')}</div>`
               : ''
           }
         </div>
         <div class="journal-entries">
           ${entries
             .map(
               (e) => `<article class="journal-entry">
                 <h3 class="serif">${this.escape(e.title)}</h3>
                 <p>${this.escape(e.text)}</p>
               </article>`
             )
             .join('')}
         </div>`,
        true
      );
    } else if (this.panel === 'shrine') {
      const { shrine, dist } = this.nearestShrine(me);
      const near = Boolean(shrine?.lit) && dist <= 8;
      const bosses = (snap?.bosses ?? []) as ExtBoss[];
      html = this.panelShell(
        'Shrine of the Oath',
        shrine
          ? `${this.escape(shrine.name)} · ${Math.round(dist)}m away · ${shrine.lit ? 'Kindled' : 'Unlit'} · ${gold} gold`
          : `${gold} gold`,
        `${near ? '' : `<div class="v3-warn">Rest, shop, travel and rematches need a <b>lit shrine within 8m</b>. The realm will refuse otherwise — watch for its message.</div>`}
         <div class="btn-row v3-action-row">
           <button type="button" class="primary-btn" data-shrine-rest>Rest — refill flasks & heal</button>
           <button type="button" class="secondary-btn" data-panel-go="shop">Shop</button>
           <button type="button" class="secondary-btn" data-panel-go="character">Change Character</button>
           <button type="button" class="secondary-btn" data-panel-go="journal">Journal</button>
         </div>
         <h3 class="serif v3-section">Fast Travel — 25 gold to a kindled shrine</h3>
         <div class="v3-list">
           ${(snap?.shrines ?? [])
             .map((s) => {
               const d = me ? Math.round(Math.hypot(s.pos.x - me.pos.x, s.pos.z - me.pos.z)) : 0;
               const here = shrine?.id === s.id && d <= 8;
               return `<div class="v3-row">
                 <span><b>${this.escape(s.name)}</b> <span class="dim-text">${s.lit ? `kindled · ${d}m` : 'unlit'}</span></span>
                 <button type="button" class="secondary-btn" data-shrine-travel="${s.id}" ${!s.lit || here || gold < 25 ? 'disabled' : ''}>
                   ${here ? 'You are here' : s.lit ? 'Travel · 25g' : 'Unlit'}</button>
               </div>`;
             })
             .join('')}
         </div>
         <h3 class="serif v3-section">Boss Rematches — face them again, stronger</h3>
         <div class="v3-list">
           ${bosses
             .map((b) => {
               const level = b.rematchLevel ?? 0;
               const cost = 150 + 100 * level;
               const timer = b.respawnTimer ?? 0;
               return `<div class="v3-row">
                 <span><b>${this.escape(b.name)}</b> <span class="dim-text">${
                   b.defeated
                     ? `vanquished${level ? ` · rematch Lv.${level}` : ''}${timer > 0 ? ` · returns in ${fmtTimer(timer)}` : ''}`
                     : 'not yet defeated'
                 }</span></span>
                 <button type="button" class="secondary-btn" data-boss-rematch="${b.id}" ${!b.defeated || gold < cost ? 'disabled' : ''}>
                   Rematch Lv.${level + 1} · ${cost}g</button>
               </div>`;
             })
             .join('') || '<p class="field-note">No bosses known yet.</p>'}
         </div>`,
        true
      );
    } else if (this.panel === 'shop') {
      const { shrine, dist } = this.nearestShrine(me);
      const near = Boolean(shrine?.lit) && dist <= 8;
      const flasks = me?.flasks ?? me?.potions ?? 0;
      const maxFlasks = me?.maxFlasks ?? me?.maxPotions ?? 0;
      html = this.panelShell(
        'Shrine Shop',
        `${gold} gold · ⚗ ${flasks}/${maxFlasks} flasks${shrine ? ` · ${this.escape(shrine.name)} ${Math.round(dist)}m` : ''}`,
        `${near ? '' : `<div class="v3-warn">You are not beside a lit shrine — purchases will be refused by the realm until you are within 8m.</div>`}
         <div class="inv-grid shop-grid">
           ${SHOP_ITEMS_UI.map((item) => {
             const ownedWeapon =
               item.kind === 'weapon' && Boolean(me?.unlockedWeapons.includes(item.refId as WeaponId));
             const ownedHelm =
               item.kind === 'helmet' && Boolean(me?.unlockedHelmets?.includes(item.refId as HelmetId));
             const equippedEmblem =
               item.kind === 'emblem' &&
               (me?.emblemId ?? me?.appearance.emblemId) === item.refId;
             const maxed = item.kind === 'flask_upgrade' && maxFlasks >= 8;
             const full = item.kind === 'consumable' && flasks >= maxFlasks;
             const owned = ownedWeapon || ownedHelm;
             const afford = gold >= item.price;
             const emblem = item.kind === 'emblem' && item.refId ? emblemDef(item.refId) : null;
             return `<div class="inv-item shop-item ${owned || equippedEmblem ? 'equipped' : ''}">
               <div class="shop-item-head">
                 <strong>${emblem ? emblemSwatchHTML(emblem.id) : ''} ${this.escape(item.name)}</strong>
                 <span class="shop-price ${afford ? '' : 'shop-price-poor'}">${item.price}g</span>
               </div>
               <span class="dim-text shop-desc">${this.escape(item.desc)}</span>
               <div class="btn-row">
                 ${
                   item.kind === 'character_change'
                     ? `<button type="button" class="secondary-btn" data-panel-go="character">Open — appearance free, class 300g</button>`
                     : `<button type="button" class="secondary-btn" data-shop-buy="${item.id}"
                          ${owned || maxed || full || !afford ? 'disabled' : ''}>
                          ${owned ? 'Owned' : maxed ? 'Max flasks (8)' : full ? 'Flasks full' : afford ? `Buy · ${item.price}g` : `Need ${item.price}g`}</button>`
                 }
                 ${
                   emblem
                     ? `<button type="button" class="secondary-btn" data-set-emblem="${emblem.id}" ${equippedEmblem ? 'disabled' : ''}>
                          ${equippedEmblem ? 'Equipped' : 'Equip sigil'}</button>`
                     : ''
                 }
               </div>
             </div>`;
           }).join('')}
         </div>
         <p class="field-note">Sketchfab relics (Emberfang, Oathrune, Morning Star, Miracle Blade,
         Crusader Helm) unlock permanently here. Gold comes from bosses, chests and chapters —
         harder difficulties pay more.</p>`,
        true
      );
    } else if (this.panel === 'character') {
      html = this.panelShell(
        'Change Character',
        `At a lit shrine · appearance free · class change 300 gold${me?.characterChangeCooldown ? ` · cooldown ${Math.ceil(me.characterChangeCooldown)}s` : ''} · ${gold} gold`,
        this.characterFormHTML(me),
        true
      );
    }

    layer.innerHTML = html;
    this.bindPanel(layer, me);
  }

  private initCharDraft() {
    const me = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId) as
      | ExtPlayer
      | undefined;
    if (!me) {
      this.charDraft = null;
      return;
    }
    this.charOriginalClass = me.appearance.classId;
    this.charDraft = {
      ...me.appearance,
      emblemId: me.emblemId ?? me.appearance.emblemId ?? 'oath'
    } as ExtendedAppearance;
  }

  private characterFormHTML(me: ExtPlayer | undefined): string {
    if (!this.charDraft) this.initCharDraft();
    const d = this.charDraft;
    if (!d || !me) return '<p class="field-note">Waiting for your soul to arrive…</p>';
    const classChanged = d.classId !== this.charOriginalClass;
    const colorField = (field: string, label: string, value: string | undefined, fallback: string) => `
      <label class="char-field"><span>${label}</span>
        <input type="color" data-char-color="${field}" value="${this.escape(value || fallback)}" /></label>`;
    return `
      <div class="char-form">
        <label class="char-field char-field-wide"><span>Name</span>
          <input id="char-change-name" class="text-input" maxlength="20" autocomplete="off"
            value="${this.escape(d.name)}" /></label>
        <div class="char-field"><span>Hero</span>
          <div class="btn-row">
            ${(['male', 'female'] as const)
              .map(
                (g) => `<button type="button" class="choice-btn ${d.gender === g ? 'active' : ''}" data-char-gender="${g}">${g === 'male' ? 'Male' : 'Female'}</button>`
              )
              .join('')}
          </div>
        </div>
        <div class="char-field char-field-wide"><span>Class ${classChanged ? '— changing costs 300 gold' : ''}</span>
          <div class="btn-row">
            ${(Object.keys(CLASSES) as Array<keyof typeof CLASSES>)
              .map(
                (cid) => `<button type="button" class="choice-btn ${d.classId === cid ? 'active' : ''}" data-char-class="${cid}">${CLASSES[cid].name}</button>`
              )
              .join('')}
          </div>
          <p class="field-note">${CLASSES[d.classId].name} — ${CLASSES[d.classId].title}. ${CLASSES[d.classId].description}</p>
        </div>
        <div class="char-field char-field-wide"><span>Emblem Sigil</span>
          <div class="emblem-grid">
            ${EMBLEMS_UI.map(
              (e) => `<button type="button" class="emblem-btn ${d.emblemId === e.id ? 'active' : ''}" data-char-emblem="${e.id}">
                ${emblemSwatchHTML(e.id, 'emblem-swatch-lg')}<span>${e.name}</span></button>`
            ).join('')}
          </div>
          <button type="button" class="secondary-btn" data-set-emblem="${d.emblemId || 'oath'}">Equip this sigil now</button>
        </div>
        <label class="char-field"><span>Hairstyle</span>
          <select class="text-input" data-char-select="hairStyle">
            ${HAIR_STYLES.map((label, i) => `<option value="${i}" ${d.hairStyle === i ? 'selected' : ''}>${label}</option>`).join('')}
          </select></label>
        <label class="char-field"><span>Face</span>
          <select class="text-input" data-char-select="facePreset">
            ${FACE_PRESETS.map((label, i) => `<option value="${i}" ${d.facePreset === i ? 'selected' : ''}>${label}</option>`).join('')}
          </select></label>
        <label class="char-field"><span>Armour</span>
          <select class="text-input" data-char-select="armorPreset">
            ${(Object.keys(ARMORS) as ArmorId[]).map((aid) => `<option value="${aid}" ${d.armorPreset === aid ? 'selected' : ''}>${ARMORS[aid].name}</option>`).join('')}
          </select></label>
        <label class="char-field"><span>Accessory</span>
          <select class="text-input" data-char-select="accessory">
            ${ACCESSORIES.map((label, i) => `<option value="${i}" ${(d.accessory || 0) === i ? 'selected' : ''}>${label}</option>`).join('')}
          </select></label>
        ${colorField('hairColor', 'Hair colour', d.hairColor, '#141419')}
        ${colorField('skinTone', 'Skin tone', d.skinTone, '#e2b698')}
        ${colorField('eyeColor', 'Eye colour', d.eyeColor, '#5b3a22')}
        ${colorField('cloakColor', 'Cloak colour', d.cloakColor, '#3a2c12')}
        ${colorField('outfitColor', 'Outfit colour', d.outfitColor, '#232936')}
      </div>
      <p class="field-note">Appearance changes are free at a shrine and sync to your partner.
      ${classChanged ? `<b>Class change: 300 gold</b> (60s cooldown).` : 'Keeping your class costs nothing.'}
      Starting-weapon previews in the creator include shrine-shop relics${shopUnlockNote('miracle_blade')}</p>
      <div class="btn-row v3-action-row">
        <button type="button" class="primary-btn" data-char-apply ${classChanged && (me.gold ?? 0) < 300 ? 'disabled' : ''}>
          Apply ${classChanged ? '· 300 gold' : '· Free'}</button>
        <button type="button" class="secondary-btn" data-panel-go="shrine">Back to Shrine</button>
      </div>`;
  }

  private bindPanel(layer: HTMLElement, me: ExtPlayer | undefined) {
    layer.querySelector('[data-panel-close]')?.addEventListener('click', () => this.closePanel());
    layer.querySelector('[data-panel-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.closePanel();
    });
    layer.querySelectorAll<HTMLElement>('[data-panel-go]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.panel = btn.dataset.panelGo as HudPanel;
        if (this.panel === 'character') this.initCharDraft();
        this.lastPanelSignature = '';
        this.syncMenuState();
      })
    );
    layer.querySelector('[data-panel-chat]')?.addEventListener('click', () => {
      this.closePanel(false);
      this.setChatOpen(true);
    });
    layer.querySelectorAll<HTMLElement>('[data-quick]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.socket.emit('quick_chat', { keyword: btn.dataset.quick });
        this.closePanel();
      })
    );
    layer.querySelector('[data-shrine-rest]')?.addEventListener('click', () => {
      this.socket.emit('shrine_rest', {});
      this.showToast('Resting at the shrine…', 'info');
    });
    layer.querySelectorAll<HTMLElement>('[data-shrine-travel]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.socket.emit('shrine_travel', { shrineId: btn.dataset.shrineTravel });
        this.closePanel();
      })
    );
    layer.querySelectorAll<HTMLElement>('[data-boss-rematch]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.socket.emit('boss_rematch', { bossId: btn.dataset.bossRematch });
        this.closePanel();
      })
    );
    layer.querySelectorAll<HTMLElement>('[data-shop-buy]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.socket.emit('shop_buy', { itemId: btn.dataset.shopBuy });
        this.lastPanelSignature = '';
      })
    );
    layer.querySelectorAll<HTMLElement>('[data-set-emblem]').forEach((btn) =>
      btn.addEventListener('click', () => {
        this.socket.emit('set_emblem', { emblemId: btn.dataset.setEmblem });
        this.showToast(`Sigil → ${emblemDef(btn.dataset.setEmblem).name}`, 'info');
        this.lastPanelSignature = '';
      })
    );

    /* Character-change form */
    const rerender = () => this.renderModals();
    layer.querySelector<HTMLInputElement>('#char-change-name')?.addEventListener('input', (e) => {
      if (this.charDraft) this.charDraft.name = (e.target as HTMLInputElement).value;
    });
    layer.querySelectorAll<HTMLElement>('[data-char-gender]').forEach((btn) =>
      btn.addEventListener('click', () => {
        if (this.charDraft) this.charDraft.gender = btn.dataset.charGender as 'male' | 'female';
        rerender();
      })
    );
    layer.querySelectorAll<HTMLElement>('[data-char-class]').forEach((btn) =>
      btn.addEventListener('click', () => {
        if (this.charDraft) {
          const cid = btn.dataset.charClass as keyof typeof CLASSES;
          this.charDraft.classId = cid;
          this.charDraft.armorPreset = CLASSES[cid].startingArmor;
          this.charDraft.startingWeapon = CLASSES[cid].startingWeapon;
          this.charDraft.startingShield = CLASSES[cid].startingShield;
        }
        rerender();
      })
    );
    layer.querySelectorAll<HTMLElement>('[data-char-emblem]').forEach((btn) =>
      btn.addEventListener('click', () => {
        if (this.charDraft) this.charDraft.emblemId = btn.dataset.charEmblem;
        rerender();
      })
    );
    layer.querySelectorAll<HTMLSelectElement>('[data-char-select]').forEach((sel) =>
      sel.addEventListener('change', () => {
        if (!this.charDraft) return;
        const field = sel.dataset.charSelect as string;
        const numeric = ['hairStyle', 'facePreset', 'accessory'].includes(field);
        (this.charDraft as unknown as Record<string, unknown>)[field] = numeric
          ? Number(sel.value)
          : sel.value;
      })
    );
    layer.querySelectorAll<HTMLInputElement>('[data-char-color]').forEach((input) =>
      input.addEventListener('input', () => {
        if (!this.charDraft) return;
        (this.charDraft as unknown as Record<string, unknown>)[input.dataset.charColor as string] =
          input.value;
      })
    );
    layer.querySelector('[data-char-apply]')?.addEventListener('click', () => {
      if (!this.charDraft) return;
      const appearance = {
        ...this.charDraft,
        name: (this.charDraft.name || '').trim() || me?.appearance.name || 'Ashen Wanderer'
      };
      this.socket.emit('change_character', { appearance, classId: appearance.classId });
      if (appearance.emblemId) {
        this.socket.emit('set_emblem', { emblemId: appearance.emblemId });
      }
      this.showToast('The shrine reshapes your soul…', 'info');
      this.closePanel();
    });
  }

  private renderInvBody(me: PlayerState): string {
    if (this.invTab === 'weapons') {
      return `
        <div class="inv-grid">
          ${(Object.keys(WEAPONS) as WeaponId[])
            .map((wid) => {
              const w = WEAPONS[wid];
              const unlocked = me.unlockedWeapons.includes(wid);
              const equipped = me.equippedWeapon === wid;
              const plus = me.weaponUpgrades[wid] || 0;
              const upgCost = plus + 1;
              const rColor = RARITY_COLORS[w.rarity] || '#d1d5db';
              return `
                <div class="inv-item ${equipped ? 'equipped' : ''}" style="opacity:${unlocked ? 1 : 0.45};border-color:${unlocked ? rColor : 'var(--border)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <strong style="color:${rColor};">${w.name}${plus > 0 ? ` +${plus}` : ''}</strong>
                    <span style="font-size:0.65rem;text-transform:uppercase;color:${rColor};border:1px solid ${rColor};padding:1px 5px;border-radius:4px;">${w.rarity}</span>
                  </div>
                  <span style="color:var(--text-dim);font-size:0.76rem;">${w.description}</span>
                  <div>DMG: <b>${w.baseDamage + plus * 8}</b> • Reach: <b>${w.range.toFixed(1)}m</b> • <b>${w.scalingStat.toUpperCase()}</b></div>
                  ${
                    unlocked
                      ? `<div class="btn-row" style="margin-top:4px;">
                          <button class="secondary-btn" data-equip-weapon="${wid}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>
                          <button class="secondary-btn" data-upgrade-weapon="${wid}" ${me.emberShards < upgCost || plus >= 5 ? 'disabled' : ''}>
                            ${plus >= 5 ? 'Max +5' : `Forge (${upgCost} Shard)`}
                          </button>
                        </div>`
                      : '<span style="color:#9ca3af;">Locked — Explore chests &amp; bosses</span>'
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    if (this.invTab === 'shields') {
      const unlockedList = me.unlockedShields || ['none'];
      return `
        <div class="inv-grid">
          ${(Object.keys(SHIELDS) as ShieldId[])
            .map((sid) => {
              const s = SHIELDS[sid];
              const unlocked = sid === 'none' || unlockedList.includes(sid);
              const equipped = (me.equippedShield || 'none') === sid;
              const rColor = RARITY_COLORS[s.rarity] || '#d1d5db';
              return `
                <div class="inv-item ${equipped ? 'equipped' : ''}" style="opacity:${unlocked ? 1 : 0.45};border-color:${unlocked ? rColor : 'var(--border)'};">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
                    <strong style="color:${rColor};">${s.name}</strong>
                    <span style="font-size:0.65rem;text-transform:uppercase;color:${rColor};border:1px solid ${rColor};padding:1px 5px;border-radius:4px;">${s.rarity}</span>
                  </div>
                  <span style="color:var(--text-dim);font-size:0.76rem;">${s.description}</span>
                  <div>Block: <b>${Math.round(s.blockMitigation * 100)}%</b> • Parry: <b>${Math.round(s.parryWindowSec * 1000)}ms</b></div>
                  ${
                    unlocked
                      ? `<button class="secondary-btn" data-equip-shield="${sid}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>`
                      : '<span style="color:#9ca3af;">Locked — Found in crates &amp; chests</span>'
                  }
                </div>
              `;
            })
            .join('')}
        </div>
      `;
    }

    if (this.invTab === 'armor') {
      const helmetsHtml = (Object.keys(HELMETS) as HelmetId[])
        .map((hid) => {
          const h = HELMETS[hid];
          const unlocked = hid === 'none' || (me.unlockedHelmets || ['none']).includes(hid);
          const equipped = (me.equippedHelmet || 'none') === hid;
          const rColor = RARITY_COLORS[h.rarity] || '#d1d5db';
          return `
            <div class="inv-item ${equipped ? 'equipped' : ''}" style="opacity:${unlocked ? 1 : 0.45};border-color:${unlocked ? rColor : 'var(--border)'};">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="color:${rColor};">[Helm] ${h.name}</strong>
                <span style="font-size:0.65rem;text-transform:uppercase;color:${rColor};">${h.rarity}</span>
              </div>
              <div>Defense: <b>+${h.defense}</b></div>
              ${
                unlocked
                  ? `<button class="secondary-btn" data-equip-helmet="${hid}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>`
                  : '<span style="color:#9ca3af;">Locked — Found in chests</span>'
              }
            </div>
          `;
        })
        .join('');

      const armorsHtml = (Object.keys(ARMORS) as ArmorId[])
        .map((aid) => {
          const a = ARMORS[aid];
          const unlocked = me.unlockedArmors.includes(aid);
          const equipped = me.equippedArmor === aid;
          return `
            <div class="inv-item ${equipped ? 'equipped' : ''}" style="opacity:${unlocked ? 1 : 0.45};">
              <strong style="color:var(--gold-bright);">[Chest] ${a.name}</strong>
              <span style="color:var(--text-dim);font-size:0.76rem;">${a.description}</span>
              <div>Defense: <b>${a.defense}</b> • Poise: <b>${a.poiseBonus}</b></div>
              ${
                unlocked
                  ? `<button class="secondary-btn" data-equip-armor="${aid}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>`
                  : '<span style="color:#9ca3af;">Locked — Found in world</span>'
              }
            </div>
          `;
        })
        .join('');

      const glovesHtml = (Object.keys(GLOVES) as GlovesId[])
        .map((gid) => {
          const g = GLOVES[gid];
          const unlocked = (me.unlockedGloves || ['leather_gloves']).includes(gid);
          const equipped = (me.equippedGloves || 'leather_gloves') === gid;
          const rColor = RARITY_COLORS[g.rarity] || '#d1d5db';
          return `
            <div class="inv-item ${equipped ? 'equipped' : ''}" style="opacity:${unlocked ? 1 : 0.45};border-color:${unlocked ? rColor : 'var(--border)'};">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="color:${rColor};">[Gloves] ${g.name}</strong>
                <span style="font-size:0.65rem;text-transform:uppercase;color:${rColor};">${g.rarity}</span>
              </div>
              <div>Defense: <b>+${g.defense}</b></div>
              ${
                unlocked
                  ? `<button class="secondary-btn" data-equip-gloves="${gid}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>`
                  : '<span style="color:#9ca3af;">Locked — Found in chests</span>'
              }
            </div>
          `;
        })
        .join('');

      const bootsHtml = (Object.keys(BOOTS) as BootsId[])
        .map((bid) => {
          const b = BOOTS[bid];
          const unlocked = (me.unlockedBoots || ['traveler_boots']).includes(bid);
          const equipped = (me.equippedBoots || 'traveler_boots') === bid;
          const rColor = RARITY_COLORS[b.rarity] || '#d1d5db';
          return `
            <div class="inv-item ${equipped ? 'equipped' : ''}" style="opacity:${unlocked ? 1 : 0.45};border-color:${unlocked ? rColor : 'var(--border)'};">
              <div style="display:flex;justify-content:space-between;align-items:center;">
                <strong style="color:${rColor};">[Boots] ${b.name}</strong>
                <span style="font-size:0.65rem;text-transform:uppercase;color:${rColor};">${b.rarity}</span>
              </div>
              <div>Defense: <b>+${b.defense}</b></div>
              ${
                unlocked
                  ? `<button class="secondary-btn" data-equip-boots="${bid}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>`
                  : '<span style="color:#9ca3af;">Locked — Found in chests</span>'
              }
            </div>
          `;
        })
        .join('');

      return `<div class="inv-grid">${helmetsHtml}${armorsHtml}${glovesHtml}${bootsHtml}</div>`;
    }

    if (this.invTab === 'stats') {
      const rows: Array<{ key: keyof PlayerStats; label: string; desc: string }> = [
        { key: 'vigor', label: 'Vigor', desc: 'Increases Maximum Health (+14 HP per point)' },
        { key: 'strength', label: 'Strength', desc: 'Increases Longsword, Greatsword & Halberd damage' },
        { key: 'dexterity', label: 'Dexterity', desc: 'Increases Twin Daggers, Moonlit Blade & Stamina' },
        { key: 'intelligence', label: 'Intelligence', desc: 'Increases Magic Staff damage & Maximum Mana' }
      ];
      return `
        <div style="display:flex;flex-direction:column;gap:10px;">
          ${rows
            .map(
              (r) => `
            <div class="inv-item" style="flex-direction:row;justify-content:space-between;align-items:center;">
              <div>
                <strong style="color:var(--gold-bright);">${r.label}: ${me.stats[r.key]}</strong>
                <div style="color:var(--text-dim);font-size:0.76rem;">${r.desc}</div>
              </div>
              <button class="secondary-btn" data-alloc-stat="${r.key}" ${me.skillPoints <= 0 ? 'disabled' : ''}>+1 ${r.label}</button>
            </div>
          `
            )
            .join('')}
        </div>
      `;
    }

    const bosses = this.lastSnapshot?.bosses || [];
    const shrines = this.lastSnapshot?.shrines || [];
    return `
      <div class="inv-grid">
        ${bosses
          .map(
            (b) => `
          <div class="inv-item ${b.defeated ? 'equipped' : ''}">
            <strong style="color:var(--gold-bright);">${b.name}</strong>
            <span style="color:var(--text-dim);font-size:0.76rem;">${b.title}</span>
            <span style="color:${b.defeated ? '#4ade80' : '#fca5a5'};font-weight:600;">
              ${b.defeated ? 'VANQUISHED' : 'Undefeated'}
            </span>
            ${
              b.defeated
                ? `<span class="dim-text">Rematch Lv.${((b as ExtBoss).rematchLevel ?? 0) + 1} at a shrine [B]${
                    ((b as ExtBoss).respawnTimer ?? 0) > 0
                      ? ` · returns in ${fmtTimer((b as ExtBoss).respawnTimer ?? 0)}`
                      : ''
                  }</span>`
                : ''
            }
          </div>
        `
          )
          .join('')}
        ${shrines
          .map(
            (s) => `
          <div class="inv-item">
            <strong style="color:#fde68a;">${s.name}</strong>
            <span style="color:${s.lit ? '#4ade80' : '#9ca3af'};">${s.lit ? 'Kindled (Active Checkpoint)' : 'Unlit'}</span>
          </div>
        `
          )
          .join('')}
      </div>
    `;
  }

  public dispose() {
    window.removeEventListener(EO_SETTINGS_EVENT, this.onSettingsChanged);
    window.removeEventListener('resize', this.onWindowResize);
    window.removeEventListener('orientationchange', this.onWindowResize);
    window.removeEventListener('pointerdown', this.onFirstTouch, true);
    window.removeEventListener('keydown', this.onKeyDownCapture, true);
    window.removeEventListener('eo-ping', this.onExternalPing);
    if (this.netPollTimer) clearInterval(this.netPollTimer);
    if (this.bannerTimeout) clearTimeout(this.bannerTimeout);
    this.toastTimers.forEach((t) => clearTimeout(t));
    this.toastTimers = [];
    this.socket.off('server_error');
    this.socket.off('chat_message');
    this.mobileUI?.dispose();
    this.hudRoot.classList.remove('low-hp');
  }

  private setBar(selector: string, pct: number) {
    const el = this.hudRoot.querySelector<HTMLElement>(selector);
    if (el) el.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  private escape(str: string): string {
    return str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
}

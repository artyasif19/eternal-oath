import { Socket } from 'socket.io-client';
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
  EO_SETTINGS_EVENT,
  EoSettings,
  applyEoSettingsToDocument,
  bindSettingsPanel,
  loadEoSettings,
  settingsPanelHTML
} from './CharacterCreator';
import { MobileControlsUI } from './MobileControls';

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
  private lastPartyHtml = '';
  private lastLabelsHtml = '';
  private bannerTimeout: number | null = null;
  private activeBanner: { title: string; message: string } | null = null;
  private lastSnapshot: RoomSnapshot | null = null;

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
    this.mobileUI = new MobileControlsUI(this.hudRoot, this.engine);
    this.updateMobileVisibility();
    this.tryLockLandscape();
    this.fetchNetworkInfo();
    window.addEventListener('resize', this.onWindowResize);

    this.engine.onSnapshot = (snap, labels, floats, prompt) => {
      this.lastSnapshot = snap;
      this.updateHUD(snap, labels, floats, prompt);
    };

    this.socket.on('server_error', (err: { code?: string; message?: string }) => {
      if (err?.message) this.showBanner('THE OATH FALTERS', err.message, '#e07b39');
    });
    this.socket.on('chat_message', (msg: { name?: string; text?: string }) => {
      if (msg?.text) this.showBanner(msg.name || 'Bound Soul', msg.text);
    });
    this.engine.onWorldEvent = (ev) => {
      this.handleEvent(ev);
    };

    this.engine.onMenuToggle = (kind) => {
      if (kind === 'pause') {
        if (this.isInviteOpen) {
          this.isInviteOpen = false;
        } else if (this.isInventoryOpen) {
          this.isInventoryOpen = false;
        } else {
          this.isPaused = !this.isPaused;
        }
      } else if (kind === 'inventory') {
        if (!this.isPaused && !this.isInviteOpen) {
          this.isInventoryOpen = !this.isInventoryOpen;
        }
      }
      this.engine.setMenuState(this.isPaused || this.isInviteOpen, this.isInventoryOpen);
      this.updateMobileVisibility();
      this.renderModals();
    };

    this.engine.onPointerLockChange = (locked) => {
      this.pointerLocked = locked;
      const hint = this.hudRoot.querySelector<HTMLElement>('#pointer-hint');
      const reticle = this.hudRoot.querySelector<HTMLElement>('#center-reticle');
      const isMobile = this.isMobileActive();
      if (hint) {
        hint.style.display = locked || isMobile || this.isPaused || this.isInventoryOpen || this.isInviteOpen ? 'none' : 'block';
      }
      if (reticle) {
        reticle.style.display = !isMobile && !this.isPaused && !this.isInventoryOpen && !this.isInviteOpen ? 'block' : 'none';
      }
    };
  }

  private isMobileActive(): boolean {
    if (this.forceMobileMode === 'on') return true;
    if (this.forceMobileMode === 'off') return false;
    return detectDeviceCapabilities().isMobile;
  }

  private updateMobileVisibility() {
    const mobActive = this.isMobileActive();
    const showMob = mobActive && !this.isPaused && !this.isInventoryOpen && !this.isInviteOpen;
    this.engine.mobileModeActive = mobActive;
    this.mobileUI?.setVisible(showMob);
    this.hudRoot.classList.toggle('mobile-hud-on', mobActive);
    const rotateEl = this.hudRoot.querySelector<HTMLElement>('#rotate-overlay');
    if (rotateEl) {
      const isPortrait = window.innerHeight > window.innerWidth;
      rotateEl.classList.toggle('force-rotate', mobActive && isPortrait);
    }
    const reticle = this.hudRoot.querySelector<HTMLElement>('#center-reticle');
    if (reticle) {
      reticle.style.display = !mobActive && !this.isPaused && !this.isInventoryOpen && !this.isInviteOpen ? 'block' : 'none';
    }
    const hint = this.hudRoot.querySelector<HTMLElement>('#pointer-hint');
    if (hint && mobActive) hint.style.display = 'none';
  }

  private async tryLockLandscape() {
    if (!detectDeviceCapabilities().isMobile) return;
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
        const res = await fetch('/api/network-info');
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
    if (this.publicUrl) return `${this.publicUrl}/?room=${this.roomCode}`;
    const origin = window.location.origin;
    if (!origin.includes('localhost') && !origin.includes('127.0.0.1')) {
      return `${origin}/?room=${this.roomCode}`;
    }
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
          <button id="btn-copy-invite" class="secondary-btn" style="padding:3px 9px;font-size:0.74rem;border-color:var(--gold);">Copy Invite Link</button>
          <button id="btn-open-inv" class="secondary-btn hud-menu-btn">Gear</button>
          <button id="btn-open-pause" class="secondary-btn hud-menu-btn">Menu</button>
        </div>
        <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
          <div id="region-banner" class="region-pill">The Forgotten Kingdom</div>
          <span id="weather-pill" style="font-size:0.74rem;color:#cbd5e1;background:rgba(10,12,19,0.7);padding:2px 8px;border-radius:4px;border:1px solid rgba(255,255,255,0.12);">Morning • Sunny</span>
        </div>
        <div id="quest-card" class="quest-card">
          <div style="color:var(--gold-bright);font-weight:600;">Oath of Two Souls</div>
          <div id="quest-text" style="color:var(--text-dim);">Cross the bridge &amp; vanquish the 4 Curse Bearers (0/4)</div>
          <div id="quest-sub" class="quest-sub"></div>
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
      <div id="pointer-hint" class="pointer-hint">Click anywhere on the world to control camera &amp; combat • [Tab] Gear • [Esc] Pause</div>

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
        <div style="display:flex;justify-content:space-between;font-size:0.74rem;color:var(--text-dim);">
          <span id="me-weapon-label"></span>
          <span id="me-shards-label" style="color:#fbbf24;"></span>
        </div>
      </div>

      <!-- Bottom Right: Abilities, Potions, Eternal Bond & Emotes -->
      <div class="hud-bottom-right">
        <div class="ability-row hud-interactive">
          <button type="button" id="slot-potion" class="slot-chip ready" data-ability="use_potion" title="Use potion [R]"><b>[R]</b> Potion<br/><span id="potion-count">4/4</span></button>
          <button type="button" id="slot-special" class="slot-chip ready" data-ability="special_ability" title="Special ability [Q]"><b>[Q]</b> Special<br/><span id="special-cd">Ready</span></button>
          <button type="button" id="slot-bond" class="slot-chip" data-ability="eternal_bond" title="Eternal Bond [B]" style="border-color:var(--bond-violet);"><b>[B]</b> Eternal Bond<br/><span id="bond-cd">Stand Near</span></button>
        </div>
        <div style="font-size:0.72rem;color:var(--text-dim);background:var(--panel-bg);padding:4px 10px;border-radius:5px;border:1px solid rgba(255,255,255,0.1);">
          <b>[F]</b> Lock-On • <b>[C]</b> Switch Weapon • <b>[1-3]</b> Emotes • <b>[Tab]</b> Inventory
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
        const action = el.dataset.ability as 'use_potion' | 'special_ability' | 'eternal_bond';
        this.engine.triggerCombatAction(action);
      });
    });
  }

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
    if (ev.targetId && ev.targetId !== this.localPlayerId) return;
    if (ev.title || ev.message) {
      if (
        ev.kind === 'boss_intro' ||
        ev.kind === 'boss_victory' ||
        ev.kind === 'shrine_lit' ||
        ev.kind === 'eternal_bond' ||
        ev.kind === 'loot_found' ||
        ev.kind === 'lore_discovered' ||
        ev.kind === 'door_opened' ||
        ev.kind === 'toast'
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
    snap: RoomSnapshot,
    labels: ProjectedLabel[],
    floats: FloatingDamageUI[],
    prompt: string | null
  ) {
    const me = snap.players.find((p) => p.id === this.localPlayerId);
    const partner = snap.players.find((p) => p.id !== this.localPlayerId);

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
    const qt = this.hudRoot.querySelector('#quest-text');
    if (qt) {
      qt.textContent = nextBoss
        ? `Defeat ${nextBoss.name} (${defeatedCount}/${snap.bosses.length} Curse Bearers)`
        : 'All 4 Curse Bearers Vanquished — Peace Restored!';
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
        const sp = me.skillPoints > 0 ? (this.isMobileActive() ? ` • +${me.skillPoints} SP` : ` • +${me.skillPoints} SP [Tab]`) : '';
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
      stamFill?.classList.toggle('bar-low', me.stamina / me.maxStamina < 0.22);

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
      if (potEl) potEl.textContent = `${me.potions}/${me.maxPotions}`;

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
        partyHtml = `
          <div style="display:flex;justify-content:space-between;margin-bottom:4px;">
            <strong style="color:#f5d0fe;">${this.escape(partner.appearance.name)}</strong>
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
            <span>${partner.hp}/${partner.maxHp} HP</span>
          </div>
        `;
      }
      if (partyHtml !== this.lastPartyHtml) {
        this.lastPartyHtml = partyHtml;
        partyBody.innerHTML = partyHtml;
      }
    }

    // Active Boss Bar
    const activeBoss = snap.bosses.find((b) => !b.defeated && b.state !== 'dormant' && b.state !== 'dead');
    const bossWrap = this.hudRoot.querySelector<HTMLElement>('#boss-bar-wrap');
    if (bossWrap) {
      if (activeBoss) {
        bossWrap.style.display = 'block';
        const bName = this.hudRoot.querySelector('#boss-name');
        const bSub = this.hudRoot.querySelector('#boss-sub');
        if (bName) bName.textContent = `${activeBoss.name} (Phase ${activeBoss.phase})`;
        if (bSub) bSub.textContent = activeBoss.title;
        const pips = this.hudRoot.querySelectorAll('#boss-phase-pips span');
        pips.forEach((pip, i) => pip.classList.toggle('filled', i < activeBoss.phase));
        this.setBar('#boss-hp-fill', (activeBoss.hp / activeBoss.maxHp) * 100);
        this.setBar('#boss-stagger-fill', (activeBoss.stagger / activeBoss.maxStagger) * 100);
      } else {
        bossWrap.style.display = 'none';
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

    if (!this.isPaused && !this.isInventoryOpen && !this.isInviteOpen) {
      layer.style.display = 'none';
      layer.innerHTML = '';
      return;
    }

    layer.style.display = 'flex';
    const me = this.lastSnapshot?.players.find((p) => p.id === this.localPlayerId);

    if (this.isInviteOpen) {
      const publicInvite = this.publicUrl ? `${this.publicUrl}/?room=${this.roomCode}` : null;
      const originInvite = !window.location.origin.includes('localhost') && !window.location.origin.includes('127.0.0.1')
        ? `${window.location.origin}/?room=${this.roomCode}`
        : null;
      const internetInvite = publicInvite || originInvite;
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
        this.engine.setMenuState(this.isPaused, this.isInventoryOpen);
        this.updateMobileVisibility();
        this.renderModals();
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
              <button id="inv-close" class="secondary-btn">Close [Tab]</button>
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
    if (this.netPollTimer) clearInterval(this.netPollTimer);
    if (this.bannerTimeout) clearTimeout(this.bannerTimeout);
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

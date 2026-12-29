import * as THREE from 'three';
import * as gameDataModule from '../../../shared/gameData';
import {
  ACCESSORIES,
  ARMORS,
  CLASSES,
  CLOAK_COLORS,
  EYE_SHAPES,
  FACE_PRESETS,
  FACIAL_HAIR_STYLES,
  HAIR_STYLES,
  OUTFIT_COLORS,
  SHIELDS,
  WEAPONS
} from '../../../shared/gameData';
import {
  ArmorId,
  BodyBuild,
  CharacterAppearance,
  ClassId,
  Gender,
  ShieldId,
  WeaponId
} from '../../../shared/types';
import { createCharacterRig, equipRigGear, HumanoidRig, updateHumanoidAnimation } from '../game/characterMesh';
import { GraphicsQualityMode, loadUserSettings, saveUserSettings } from '../game/graphicsSettings';
import { soundEngine } from '../audio/soundEngine';
import { apiUrl } from '../serverConfig';

/**
 * Character appearance as extended by the premium-v2 coordination contract.
 * `cloakColor` / `outfitColor` / `accessory` are optional fields being added
 * to shared/types.ts by a parallel workstream; the local intersection keeps
 * this file type-safe before and after that change lands. The whole object
 * (including these fields) is what is saved locally and sent to the server,
 * so appearance keeps syncing to the co-op partner via PlayerState.
 */
export type ExtendedAppearance = CharacterAppearance & {
  cloakColor?: string;
  outfitColor?: string;
  accessory?: number;
  /** Gameplay v3 sigil id ('oath'|'knight'|'warrior'|'mage'|'assassin'|'dragon'). */
  emblemId?: string;
};

const STORAGE_KEY = 'eternal_oath_character_v2';
const WELCOME_SEEN_KEY = 'eo-welcome-seen';

/* ------------------------------------------------------------------ */
/* Shared settings (`eo-settings`)                                     */
/*                                                                     */
/* Keys (all persisted in localStorage under `eo-settings`):           */
/*   quality            'auto'|'ultra'|'high'|'medium'|'low'          */
/*   mouseSensitivity   0.4..2.2  (camera / mouse)                     */
/*   touchSensitivity   0.5..2.0  (mobile camera drag)                 */
/*   musicVolume        0..1                                           */
/*   sfxVolume          0..1                                           */
/*   muted              boolean (master mute)                          */
/*   showDamageNumbers  boolean                                        */
/*   reducedShake       boolean (accessibility; engine camera shake)   */
/*   hudTextSize        'standard'|'large'|'xl' (accessibility)        */
/*   invertY            boolean                                        */
/*   cameraDistance     3.6..10                                        */
/*                                                                     */
/* quality / mouseSensitivity / muted are mirrored into the legacy     */
/* `eternal_oath_settings_v1` record that graphicsSettings + the       */
/* engine already read. Music/SFX apply live via                       */
/* soundEngine.setVolumes; GameEngine reads showDamageNumbers,         */
/* reducedShake, invertY, cameraDistance and sensitivities from this   */
/* record; the HUD applies damage numbers + text size itself.          */
/* ------------------------------------------------------------------ */

export const EO_SETTINGS_KEY = 'eo-settings';
export const EO_SETTINGS_EVENT = 'eo-settings-changed';

export type HudTextSize = 'standard' | 'large' | 'xl';

export interface EoSettings {
  quality: GraphicsQualityMode;
  mouseSensitivity: number;
  touchSensitivity: number;
  musicVolume: number;
  sfxVolume: number;
  muted: boolean;
  showDamageNumbers: boolean;
  reducedShake: boolean;
  hudTextSize: HudTextSize;
  invertY: boolean;
  cameraDistance: number; // 3.6..10
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function loadEoSettings(): EoSettings {
  const legacy = loadUserSettings();
  const base: EoSettings = {
    quality: legacy.quality,
    mouseSensitivity: legacy.mouseSensitivity,
    touchSensitivity: 1,
    musicVolume: 0.65,
    sfxVolume: 0.9,
    muted: legacy.muted,
    showDamageNumbers: true,
    reducedShake: false,
    hudTextSize: 'standard',
    invertY: false,
    cameraDistance: 5.8
  };
  try {
    const raw = localStorage.getItem(EO_SETTINGS_KEY);
    if (raw) {
      const p = JSON.parse(raw) as Partial<EoSettings>;
      if (p.quality) base.quality = p.quality;
      if (typeof p.mouseSensitivity === 'number') base.mouseSensitivity = clamp(p.mouseSensitivity, 0.4, 2.2);
      if (typeof p.touchSensitivity === 'number') base.touchSensitivity = clamp(p.touchSensitivity, 0.5, 2);
      if (typeof p.musicVolume === 'number') base.musicVolume = clamp(p.musicVolume, 0, 1);
      if (typeof p.sfxVolume === 'number') base.sfxVolume = clamp(p.sfxVolume, 0, 1);
      if (typeof p.muted === 'boolean') base.muted = p.muted;
      if (typeof p.showDamageNumbers === 'boolean') base.showDamageNumbers = p.showDamageNumbers;
      if (typeof p.reducedShake === 'boolean') base.reducedShake = p.reducedShake;
      if (p.hudTextSize === 'large' || p.hudTextSize === 'xl' || p.hudTextSize === 'standard') {
        base.hudTextSize = p.hudTextSize;
      }
      if (typeof p.invertY === 'boolean') base.invertY = p.invertY;
      if (typeof p.cameraDistance === 'number') base.cameraDistance = clamp(p.cameraDistance, 3.6, 10);
    }
  } catch {
    // ignore corrupt settings
  }
  return base;
}

export function saveEoSettings(s: EoSettings) {
  try {
    localStorage.setItem(EO_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // ignore
  }
  // Mirror the fields the existing engine/audio path already reads.
  saveUserSettings({ quality: s.quality, mouseSensitivity: s.mouseSensitivity, muted: s.muted });
  // soundEngine now exposes per-bus volumes; apply live (it also persists
  // musicVolume/sfxVolume/masterVolume back into eo-settings).
  soundEngine.setVolumes({ music: s.musicVolume, sfx: s.sfxVolume });
  soundEngine.setMuted(s.muted || (s.musicVolume <= 0 && s.sfxVolume <= 0));
  applyEoSettingsToDocument(s);
  window.dispatchEvent(new CustomEvent<EoSettings>(EO_SETTINGS_EVENT, { detail: s }));
}

/** Accessibility classes other UI (HUD) keys off. */
export function applyEoSettingsToDocument(s: EoSettings) {
  const root = document.documentElement;
  root.classList.toggle('eo-hud-large', s.hudTextSize === 'large');
  root.classList.toggle('eo-hud-xl', s.hudTextSize === 'xl');
  root.classList.toggle('eo-reduced-shake', s.reducedShake);
}

export async function toggleFullscreen(): Promise<boolean> {
  try {
    if (document.fullscreenElement) {
      await document.exitFullscreen();
      return false;
    }
    await document.documentElement.requestFullscreen();
    return true;
  } catch {
    return Boolean(document.fullscreenElement);
  }
}

/**
 * Settings panel markup + binding, shared by the main menu and the in-game
 * pause menu so both edit the same `eo-settings` record. Every control
 * persists immediately; `onChange` lets the host apply live hooks (engine
 * graphics profile, HUD classes, ...).
 */
export function settingsPanelHTML(s: EoSettings): string {
  const qualities: GraphicsQualityMode[] = ['auto', 'ultra', 'high', 'medium', 'low'];
  const toggle = (
    key: 'muted' | 'showDamageNumbers' | 'reducedShake' | 'invertY',
    label: string,
    hint: string
  ) => `
    <div class="setting-row">
      <div><div class="setting-name">${label}</div><div class="setting-hint">${hint}</div></div>
      <button type="button" class="toggle-btn ${s[key] ? 'on' : ''}" role="switch" aria-checked="${s[key]}"
        data-setting-toggle="${key}" aria-label="${label}">${s[key] ? 'On' : 'Off'}</button>
    </div>`;
  const slider = (
    key: 'mouseSensitivity' | 'touchSensitivity' | 'musicVolume' | 'sfxVolume' | 'cameraDistance',
    label: string,
    min: number,
    max: number,
    step: number,
    display: string
  ) => `
    <div class="setting-row">
      <div><div class="setting-name">${label}</div></div>
      <div class="setting-slider">
        <input type="range" min="${min}" max="${max}" step="${step}" value="${s[key]}"
          data-setting-slider="${key}" aria-label="${label}" />
        <span class="setting-value" data-setting-value="${key}">${display}</span>
      </div>
    </div>`;
  return `
  <div class="eo-settings">
    <div class="setting-group">
      <span class="field-label">Graphics Quality</span>
      <div class="btn-row">
        ${qualities
          .map(
            (q) =>
              `<button type="button" class="choice-btn ${s.quality === q ? 'active' : ''}" data-setting-quality="${q}">${q.toUpperCase()}</button>`
          )
          .join('')}
      </div>
    </div>
    ${slider('mouseSensitivity', 'Camera / Mouse Sensitivity', 0.4, 2.2, 0.1, `${s.mouseSensitivity.toFixed(1)}x`)}
    ${slider('touchSensitivity', 'Touch Camera Sensitivity', 0.5, 2, 0.1, `${s.touchSensitivity.toFixed(1)}x`)}
    ${slider('cameraDistance', 'Camera Distance', 3.6, 10, 0.2, `${s.cameraDistance.toFixed(1)}m`)}
    ${toggle('invertY', 'Invert Camera Y', 'Flip vertical camera movement.')}
    <div class="setting-group">
      <span class="field-label">Audio</span>
      ${slider('musicVolume', 'Music Volume', 0, 1, 0.05, `${Math.round(s.musicVolume * 100)}%`)}
      ${slider('sfxVolume', 'Sound Effects Volume', 0, 1, 0.05, `${Math.round(s.sfxVolume * 100)}%`)}
      ${toggle('muted', 'Mute All Audio', 'Applies immediately.')}
    </div>
    <div class="setting-group">
      <span class="field-label">Gameplay &amp; Accessibility</span>
      ${toggle('showDamageNumbers', 'Damage Numbers', 'Floating combat numbers in the HUD.')}
      ${toggle('reducedShake', 'Reduced Camera Shake', 'Calmer camera during heavy impacts.')}
      <div class="setting-row">
        <div><div class="setting-name">HUD Text Size</div><div class="setting-hint">Larger vitals, prompts and menus.</div></div>
        <div class="btn-row setting-inline-btns">
          ${(['standard', 'large', 'xl'] as HudTextSize[])
            .map(
              (t) =>
                `<button type="button" class="choice-btn ${s.hudTextSize === t ? 'active' : ''}" data-setting-hudtext="${t}">${
                  t === 'standard' ? 'Standard' : t === 'large' ? 'Large' : 'Extra Large'
                }</button>`
            )
            .join('')}
        </div>
      </div>
      ${
        document.fullscreenEnabled
          ? `<div class="setting-row">
              <div><div class="setting-name">Fullscreen</div><div class="setting-hint">Immersive display on desktop and Android.</div></div>
              <button type="button" class="secondary-btn" data-setting-fullscreen>${
                document.fullscreenElement ? 'Exit Fullscreen' : 'Enter Fullscreen'
              }</button>
            </div>`
          : ''
      }
    </div>
    <p class="setting-footnote">Settings are saved on this device and apply to your next realm as well.</p>
  </div>`;
}

export function bindSettingsPanel(container: HTMLElement, onChange?: (s: EoSettings) => void) {
  const update = (patch: Partial<EoSettings>) => {
    const next = { ...loadEoSettings(), ...patch };
    saveEoSettings(next);
    onChange?.(next);
    return next;
  };
  container.querySelectorAll<HTMLElement>('[data-setting-quality]').forEach((el) => {
    el.addEventListener('click', () => {
      update({ quality: el.dataset.settingQuality as GraphicsQualityMode });
      container
        .querySelectorAll('[data-setting-quality]')
        .forEach((b) => b.classList.toggle('active', b === el));
    });
  });
  container.querySelectorAll<HTMLInputElement>('[data-setting-slider]').forEach((el) => {
    el.addEventListener('input', () => {
      const key = el.dataset.settingSlider as
        | 'mouseSensitivity'
        | 'touchSensitivity'
        | 'musicVolume'
        | 'sfxVolume'
        | 'cameraDistance';
      const val = parseFloat(el.value);
      update({ [key]: val } as Partial<EoSettings>);
      const label = container.querySelector(`[data-setting-value="${key}"]`);
      if (label) {
        label.textContent =
          key === 'musicVolume' || key === 'sfxVolume'
            ? `${Math.round(val * 100)}%`
            : key === 'cameraDistance'
              ? `${val.toFixed(1)}m`
              : `${val.toFixed(1)}x`;
      }
    });
  });
  container.querySelectorAll<HTMLElement>('[data-setting-toggle]').forEach((el) => {
    el.addEventListener('click', () => {
      const key = el.dataset.settingToggle as
        | 'muted'
        | 'showDamageNumbers'
        | 'reducedShake'
        | 'invertY';
      const next = update({ [key]: !loadEoSettings()[key] } as Partial<EoSettings>);
      el.classList.toggle('on', next[key]);
      el.setAttribute('aria-checked', String(next[key]));
      el.textContent = next[key] ? 'On' : 'Off';
    });
  });
  container.querySelectorAll<HTMLElement>('[data-setting-hudtext]').forEach((el) => {
    el.addEventListener('click', () => {
      update({ hudTextSize: el.dataset.settingHudtext as HudTextSize });
      container
        .querySelectorAll('[data-setting-hudtext]')
        .forEach((b) => b.classList.toggle('active', b === el));
    });
  });
  container.querySelector<HTMLElement>('[data-setting-fullscreen]')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget as HTMLElement;
    const isFs = await toggleFullscreen();
    btn.textContent = isFs ? 'Exit Fullscreen' : 'Enter Fullscreen';
  });
}

/* ------------------------------------------------------------------ */
/* Gameplay v3 shared UI data (docs/GAMEPLAY_V3_CONTRACT.md)           */
/*                                                                     */
/* The server workstream owns the canonical DIFFICULTIES / SHOP_ITEMS / */
/* QUICK_CHAT_KEYWORDS / EMBLEMS in shared/gameData.ts. They may not    */
/* exist yet while workstreams run in parallel, so read them at runtime */
/* when present and fall back to exact contract mirrors otherwise.     */
/* ------------------------------------------------------------------ */

export type DifficultyId = 'easy' | 'normal' | 'hard' | 'nightmare';

export interface DifficultyUiDef {
  id: DifficultyId;
  name: string;
  desc: string;
  flasks: number;
  rewardMult: number;
}

const DIFFICULTY_MIRROR: DifficultyUiDef[] = [
  {
    id: 'easy',
    name: 'Easy',
    desc: 'A gentler oath. Enemies hit softer, bosses are kinder, and you carry 6 flasks. Rewards ×0.8.',
    flasks: 6,
    rewardMult: 0.8
  },
  {
    id: 'normal',
    name: 'Normal',
    desc: 'The intended journey for two souls. Balanced enemies and bosses, 5 flasks, full rewards.',
    flasks: 5,
    rewardMult: 1
  },
  {
    id: 'hard',
    name: 'Hard',
    desc: 'The curse bites back: tougher, faster enemies and bosses, only 4 flasks. Rewards ×1.5.',
    flasks: 4,
    rewardMult: 1.5
  },
  {
    id: 'nightmare',
    name: 'Nightmare',
    desc: 'For oath-bound veterans. Brutal bosses, 3 flasks, no mercy. Rewards ×2.2 — glory or ash.',
    flasks: 3,
    rewardMult: 2.2
  }
];

function sharedExport<T>(name: string): T | undefined {
  return (gameDataModule as unknown as Record<string, unknown>)[name] as T | undefined;
}

export const DIFFICULTIES_UI: DifficultyUiDef[] = (() => {
  const shared = sharedExport<Record<string, Record<string, unknown>>>('DIFFICULTIES');
  if (!shared) return DIFFICULTY_MIRROR;
  return DIFFICULTY_MIRROR.map((mirror) => {
    const s = shared[mirror.id];
    if (!s) return mirror;
    return {
      id: mirror.id,
      name: typeof s.name === 'string' ? s.name : mirror.name,
      desc: typeof s.desc === 'string' ? s.desc : mirror.desc,
      flasks: typeof s.flasks === 'number' ? s.flasks : mirror.flasks,
      rewardMult: typeof s.rewardMult === 'number' ? s.rewardMult : mirror.rewardMult
    };
  });
})();

export function difficultyDef(id: string | undefined | null): DifficultyUiDef {
  return DIFFICULTIES_UI.find((d) => d.id === id) || DIFFICULTIES_UI[1];
}

const DIFFICULTY_KEY = 'eo-difficulty';

export function loadDifficulty(): DifficultyId {
  try {
    const raw = localStorage.getItem(DIFFICULTY_KEY);
    if (raw === 'easy' || raw === 'normal' || raw === 'hard' || raw === 'nightmare') return raw;
  } catch {
    // ignore
  }
  return 'normal';
}

export function saveDifficulty(id: DifficultyId) {
  try {
    localStorage.setItem(DIFFICULTY_KEY, id);
  } catch {
    // ignore
  }
}

/** Difficulty picker markup; bind with bindDifficultyPicker(). */
export function difficultyPickerHTML(selected: DifficultyId, compact = false): string {
  const def = difficultyDef(selected);
  return `
    <div class="difficulty-picker ${compact ? 'difficulty-compact' : ''}">
      <div class="field-head">
        <span class="field-label">Difficulty</span>
        <span class="field-selected" data-difficulty-name>${def.name} · ${def.flasks} flasks</span>
      </div>
      <div class="btn-row difficulty-row" role="radiogroup" aria-label="Difficulty">
        ${DIFFICULTIES_UI.map(
          (d) => `<button type="button" role="radio" aria-checked="${d.id === selected}"
            class="choice-btn difficulty-btn diff-${d.id} ${d.id === selected ? 'active' : ''}"
            data-difficulty="${d.id}">${d.name}</button>`
        ).join('')}
      </div>
      <p class="field-note difficulty-desc" data-difficulty-desc>${def.desc}</p>
    </div>`;
}

export function bindDifficultyPicker(
  scope: ParentNode,
  onChange?: (id: DifficultyId) => void
): void {
  scope.querySelectorAll<HTMLElement>('[data-difficulty]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.difficulty as DifficultyId;
      saveDifficulty(id);
      const def = difficultyDef(id);
      scope.querySelectorAll<HTMLElement>('[data-difficulty]').forEach((b) => {
        const active = b.dataset.difficulty === id;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', String(active));
      });
      scope.querySelectorAll('[data-difficulty-name]').forEach((el) => {
        el.textContent = `${def.name} · ${def.flasks} flasks`;
      });
      scope.querySelectorAll('[data-difficulty-desc]').forEach((el) => {
        el.textContent = def.desc;
      });
      onChange?.(id);
    });
  });
}

export interface EmblemUiDef {
  id: string;
  name: string;
  symbol: string;
  color: string;
  bg: string;
}

const EMBLEM_MIRROR: EmblemUiDef[] = [
  { id: 'oath', name: 'Oath Diamond', symbol: '◆', color: '#f0d488', bg: '#3a2c12' },
  { id: 'knight', name: 'Knight Shield', symbol: '♜', color: '#c3cad4', bg: '#232936' },
  { id: 'warrior', name: 'Warrior Flame', symbol: '♞', color: '#fb923c', bg: '#3a2113' },
  { id: 'mage', name: 'Mage Star', symbol: '✦', color: '#93c5fd', bg: '#1c2a4a' },
  { id: 'assassin', name: 'Assassin Veil', symbol: '☾', color: '#c084fc', bg: '#2c1e3e' },
  { id: 'dragon', name: 'Dragon Sigil', symbol: '♛', color: '#f87171', bg: '#3e1a1a' }
];

export const EMBLEMS_UI: EmblemUiDef[] = (() => {
  const shared = sharedExport<Array<Record<string, unknown>>>('EMBLEMS');
  if (!Array.isArray(shared) || shared.length === 0) return EMBLEM_MIRROR;
  const byId = new Map(EMBLEM_MIRROR.map((e) => [e.id, e]));
  const out: EmblemUiDef[] = [];
  for (const s of shared) {
    const id = typeof s.id === 'string' ? s.id : '';
    if (!id) continue;
    const mirror = byId.get(id);
    const colors = Array.isArray(s.colors) ? (s.colors as unknown[]) : [];
    out.push({
      id,
      name: typeof s.name === 'string' ? s.name : mirror?.name || id,
      symbol: typeof s.symbol === 'string' ? s.symbol : mirror?.symbol || '◆',
      color:
        typeof s.primaryColor === 'string'
          ? s.primaryColor
          : typeof s.color === 'string'
            ? s.color
          : typeof colors[0] === 'string'
            ? (colors[0] as string)
            : mirror?.color || '#f0d488',
      bg:
        typeof s.secondaryColor === 'string'
          ? s.secondaryColor
          : typeof s.bg === 'string'
            ? s.bg
          : typeof colors[1] === 'string'
            ? (colors[1] as string)
            : mirror?.bg || '#232936'
    });
  }
  return out.length ? out : EMBLEM_MIRROR;
})();

export function emblemDef(id: string | undefined | null): EmblemUiDef {
  return EMBLEMS_UI.find((e) => e.id === id) || EMBLEMS_UI[0];
}

export function emblemSwatchHTML(id: string | undefined | null, sizeClass = ''): string {
  const e = emblemDef(id);
  return `<span class="emblem-swatch ${sizeClass}" style="background:${e.bg};color:${e.color};border-color:${e.color}" aria-hidden="true">${e.symbol}</span>`;
}

export const QUICK_CHAT_KEYWORDS_UI: string[] = (() => {
  const shared = sharedExport<string[]>('QUICK_CHAT_KEYWORDS');
  if (Array.isArray(shared) && shared.length && shared.every((k) => typeof k === 'string')) {
    return shared;
  }
  return [
    'Help!',
    'Boss here!',
    'Heal please',
    'Wait',
    'Go!',
    'Puzzle here',
    'Loot here',
    'Well fought',
    'Thank you',
    'Sorry'
  ];
})();

export interface ShopItemUiDef {
  id: string;
  name: string;
  desc: string;
  price: number;
  kind: string;
  refId?: string;
}

/** Contract mirror of SHOP_ITEMS (same ids/prices) until shared data lands. */
const SHOP_MIRROR: ShopItemUiDef[] = [
  { id: 'buy_emberfang_dagger', name: 'Emberfang Dagger', desc: 'Blackened fang blade with a smouldering crimson core. Fast, vicious, silent — can set foes burning.', price: 600, kind: 'weapon', refId: 'emberfang_dagger' },
  { id: 'buy_morning_star', name: 'Morning Star', desc: 'Spiked iron ball on a heavy chain. Slow to swing, ruinous on impact.', price: 1000, kind: 'weapon', refId: 'morning_star' },
  { id: 'buy_oathrune_sword', name: 'Oathrune Sword', desc: 'Ornate dark blade etched with glowing oath-runes that flare on every swing.', price: 1200, kind: 'weapon', refId: 'oathrune_sword' },
  { id: 'buy_miracle_blade', name: 'Miracle Blade', desc: 'A slender relic blade of impossible craftsmanship, said to remember every oath.', price: 3000, kind: 'weapon', refId: 'miracle_blade' },
  { id: 'buy_crusader_helm', name: 'Crusader Great Helm', desc: 'A great helm of the old crusade. Heavy, holy, unyielding (+12 DEF).', price: 900, kind: 'helmet', refId: 'crusader_helm' },
  { id: 'buy_flask_upgrade', name: 'Flask Upgrade', desc: 'Permanently +1 max flask charge (repeatable, up to 8). Refills at shrines.', price: 800, kind: 'flask_upgrade' },
  { id: 'buy_ember_tonic', name: 'Ember Tonic', desc: 'Restore 1 flask charge right now (capped at your max).', price: 120, kind: 'consumable' },
  { id: 'buy_emblem_knight', name: 'Emblem: Knight Shield', desc: 'Unlock the Knight sigil for your shield and blade.', price: 250, kind: 'emblem', refId: 'knight' },
  { id: 'buy_emblem_warrior', name: 'Emblem: Warrior Flame', desc: 'Unlock the Warrior sigil for your shield and blade.', price: 250, kind: 'emblem', refId: 'warrior' },
  { id: 'buy_emblem_mage', name: 'Emblem: Mage Star', desc: 'Unlock the Mage sigil for your shield and blade.', price: 250, kind: 'emblem', refId: 'mage' },
  { id: 'buy_emblem_assassin', name: 'Emblem: Assassin Veil', desc: 'Unlock the Assassin sigil for your shield and blade.', price: 250, kind: 'emblem', refId: 'assassin' },
  { id: 'buy_emblem_dragon', name: 'Emblem: Dragon Sigil', desc: 'Unlock the Dragon sigil for your shield and blade.', price: 250, kind: 'emblem', refId: 'dragon' },
  { id: 'buy_respec', name: 'Respec Attributes', desc: 'Refund all allocated attribute points at the shrine.', price: 400, kind: 'respec' },
  { id: 'buy_character_change', name: 'Change Character', desc: 'Reshape appearance free at a shrine; changing class costs 300 gold.', price: 300, kind: 'character_change' }
];

export const SHOP_ITEMS_UI: ShopItemUiDef[] = (() => {
  const shared = sharedExport<Array<Record<string, unknown>>>('SHOP_ITEMS');
  if (!Array.isArray(shared) || shared.length === 0) return SHOP_MIRROR;
  const out: ShopItemUiDef[] = [];
  for (const s of shared) {
    if (typeof s.id !== 'string' || typeof s.price !== 'number') continue;
    out.push({
      id: s.id,
      name: typeof s.name === 'string' ? s.name : s.id,
      desc: typeof s.desc === 'string' ? s.desc : '',
      price: s.price,
      kind: typeof s.kind === 'string' ? s.kind : 'consumable',
      refId: typeof s.refId === 'string' ? s.refId : undefined
    });
  }
  return out.length ? out : SHOP_MIRROR;
})();

/** Shop unlock price for a Sketchfab starting weapon, if it is sold. */
export function shopUnlockNote(weaponId: string): string {
  const item = SHOP_ITEMS_UI.find((i) => i.kind === 'weapon' && (i.refId === weaponId || i.id === weaponId));
  return item
    ? ` Preview shown — unlock permanently at a shrine shop for ${item.price} gold.`
    : '';
}

export const STORY_INTRO = {
  chapter: 1,
  title: 'Chapter 1 — The Ashen Awakening',
  paragraphs: [
    'Two souls wake beneath a broken sky, bound by an oath neither remembers swearing. The Forgotten Kingdom lies in cinders, its shrines cold, its king fallen — and the curse that shattered the realm now hunts whatever still breathes.',
    'Kindle the shrines to hold back the dark. Face the Curse Bearers who guard the old roads: the Ashen Warden at the Cinder Gate, the Hollow Beast of the Whispering Forest, the Queen of Shadows in the Sunken Ruins — and at last Malakor, the Fallen King, who broke the world to keep it.',
    'You cannot do this alone. Heal together, fall together, rise together. Two souls, one destiny — keep the oath, or join the ash.'
  ],
  firstObjective: 'First objective: kindle a shrine, then face the Ashen Warden.'
};

/**
 * Full controls reference (menu overlay + in-game pause). Documents the
 * REAL engine binds (verified in GameEngine.ts) plus the v3 keys the UI
 * layer claims: R flask, G bond heal, T quick chat, B shrine/shop,
 * Tab journal, Enter chat, V ping marker.
 */
export function controlsHTML(): string {
  const row = (keys: string, action: string) =>
    `<div class="control-row"><span class="control-keys">${keys}</span><span>${action}</span></div>`;
  return `
  <div class="controls-grid">
    <div>
      <h3 class="serif controls-head">Keyboard &amp; Mouse</h3>
      ${row('W A S D / Arrows', 'Move')}
      ${row('Mouse', 'Camera (click the world to lock the pointer; drag also works)')}
      ${row('Left Mouse', 'Light attack — hold for a charged attack')}
      ${row('Shift + Left Mouse / H', 'Heavy attack')}
      ${row('Right Mouse (hold)', 'Block / parry (tap = heavy attack)')}
      ${row('Shift', 'Sprint')}
      ${row('Alt', 'Walk slowly')}
      ${row('Space', 'Dodge roll')}
      ${row('J', 'Jump')}
      ${row('V', 'Ping marker for your partner (Shift+V = loot ping)')}
      ${row('F / Middle Mouse', 'Lock on / release target (Z / X or wheel cycles targets)')}
      ${row('Mouse Wheel', 'Camera distance')}
      ${row('E', 'Interact / revive partner / puzzle stones')}
      ${row('Q', 'Class special ability')}
      ${row('R', 'Drink flask (limited heal — refill at shrines)')}
      ${row('G', 'Bond Heal — shared heal when the bond meter is ready')}
      ${row('C', 'Switch weapon')}
      ${row('B', 'Shrine menu &amp; shop (near a lit shrine)')}
      ${row('T', 'Quick-chat keywords')}
      ${row('Enter', 'Chat (try /help, /heal, /boss, /wait, /go)')}
      ${row('Tab', 'Story journal')}
      ${row('I', 'Gear &amp; attributes')}
      ${row('Y', 'Eternal Bond (stand near your partner)')}
      ${row('1 – 5', 'Emotes: wave / sit / point / bow / cheer')}
      ${row('Esc', 'Pause menu (difficulty, settings, controls)')}
    </div>
    <div>
      <h3 class="serif controls-head">Touch (Phone &amp; Tablet)</h3>
      ${row('Left thumbstick', 'Move (SPRINT toggle above it)')}
      ${row('Drag right side', 'Camera')}
      ${row('Sword button', 'Attack — hold for charged')}
      ${row('HEAVY / DODGE / BLOCK', 'Heavy attack / dodge roll / hold to block &amp; parry')}
      ${row('JUMP', 'Jump')}
      ${row('SPEC', 'Class special ability')}
      ${row('FLASK', 'Drink flask (limited heal)')}
      ${row('BOND', 'Bond Heal when the meter is ready')}
      ${row('USE', 'Interact / revive / puzzle stones')}
      ${row('LOCK / SWAP', 'Lock on / switch weapon')}
      ${row('PING', 'Drop a marker for your partner (danger / loot / here)')}
      ${row('CHAT', 'Quick-chat keywords')}
      ${row('SHRINE', 'Shrine menu &amp; shop (near a lit shrine)')}
      ${row('GEAR / MENU', 'Equipment &amp; journal / pause menu')}
      <p class="field-note">Landscape is recommended on phones. Buttons respect your
      screen safe areas; panels scroll if they do not fit.</p>
    </div>
  </div>`;
}

/* ------------------------------------------------------------------ */
/* Appearance palettes (expanded; hex values are what gets stored)     */
/* ------------------------------------------------------------------ */

export const HAIR_STYLE_LABELS = HAIR_STYLES;

export const HAIR_COLOR_OPTIONS = [
  { name: 'Black', hex: '#141419' },
  { name: 'Dark Brown', hex: '#2b1c12' },
  { name: 'Chocolate', hex: '#4a2c1a' },
  { name: 'Chestnut', hex: '#5c3322' },
  { name: 'Ash Brown', hex: '#6b5a4a' },
  { name: 'Blonde', hex: '#e2c98d' },
  { name: 'Platinum', hex: '#ece5d3' },
  { name: 'Silver', hex: '#c3cad4' },
  { name: 'White', hex: '#f4f4f6' },
  { name: 'Auburn', hex: '#7a3b22' },
  { name: 'Red', hex: '#a83226' },
  { name: 'Burgundy', hex: '#5e1f2e' },
  { name: 'Dark Blue', hex: '#1f2c5c' },
  { name: 'Silver-Blue', hex: '#9db8d9' }
];

export const SKIN_TONE_OPTIONS = [
  { name: 'Porcelain · Cool', hex: '#f1d2be' },
  { name: 'Ivory · Neutral', hex: '#ecd0b4' },
  { name: 'Warm Ivory · Warm', hex: '#e2b698' },
  { name: 'Sand · Warm', hex: '#d6a67e' },
  { name: 'Honey · Warm', hex: '#c88f68' },
  { name: 'Amber · Neutral', hex: '#b07a52' },
  { name: 'Bronze · Warm', hex: '#946244' },
  { name: 'Chestnut · Neutral', hex: '#7a4e33' },
  { name: 'Deep Umber · Warm', hex: '#5c3b28' },
  { name: 'Ebony · Cool', hex: '#3f2a20' }
];

export const EYE_COLOR_OPTIONS = [
  { name: 'Brown', hex: '#5b3a22' },
  { name: 'Dark Brown', hex: '#2e1c10' },
  { name: 'Blue', hex: '#3b82c4' },
  { name: 'Green', hex: '#2f9e6e' },
  { name: 'Grey', hex: '#8b95a3' },
  { name: 'Amber', hex: '#d97706' },
  { name: 'Violet · Fantasy', hex: '#a855f7' },
  { name: 'Crimson · Fantasy', hex: '#dc2626' },
  { name: 'Gold · Fantasy', hex: '#f5c542' },
  { name: 'Cyan · Fantasy', hex: '#22d3ee' }
];

export const CLOAK_COLOR_OPTIONS = CLOAK_COLORS;

export const OUTFIT_COLOR_OPTIONS = OUTFIT_COLORS;

export function defaultAppearance(): ExtendedAppearance {
  return {
    gender: 'male',
    name: 'Kaelen',
    hairStyle: 0,
    hairColor: HAIR_COLOR_OPTIONS[0].hex,
    skinTone: SKIN_TONE_OPTIONS[2].hex,
    facePreset: 0,
    eyeShape: 0,
    eyeColor: EYE_COLOR_OPTIONS[0].hex,
    facialHair: 0,
    bodyBuild: 'balanced',
    armorPreset: 'oathkeeper',
    classId: 'knight',
    startingWeapon: 'longsword',
    startingShield: 'knight_shield',
    accessory: 0,
    emblemId: 'oath'
  };
}

export function loadSavedAppearance(): ExtendedAppearance {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('eternal_oath_character_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as ExtendedAppearance;
      const cls = CLASSES[parsed.classId || 'knight'] || CLASSES.knight;
      return {
        ...defaultAppearance(),
        startingWeapon: cls.startingWeapon,
        startingShield: cls.startingShield,
        ...parsed,
        hairStyle: clamp(Math.round(parsed.hairStyle || 0), 0, HAIR_STYLE_LABELS.length - 1),
        emblemId: EMBLEMS_UI.some((e) => e.id === parsed.emblemId) ? parsed.emblemId : 'oath'
      };
    }
  } catch {
    // ignore
  }
  return defaultAppearance();
}

export function saveAppearance(app: ExtendedAppearance) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(app));
  } catch {
    // ignore
  }
}

const PREVIEW_WEAPONS: WeaponId[] = [
  'longsword',
  'katana',
  'greatsword',
  'spear',
  'twin_daggers',
  'war_axe',
  'magic_staff',
  'emberfang_dagger',
  'oathrune_sword',
  'morning_star',
  'miracle_blade'
];

const PREVIEW_SHIELDS: ShieldId[] = [
  'none',
  'wooden_shield',
  'iron_shield',
  'knight_shield',
  'tower_shield'
];

export interface ContinueInfo {
  roomCode: string;
  name: string;
  savedAt: number;
}

export interface CreatorOptions {
  /** Rejoin the saved realm (only wired when a save exists). */
  onContinue?: (app: ExtendedAppearance) => Promise<boolean | void>;
  continueInfo?: ContinueInfo | null;
  initialView?: 'menu' | 'creator';
}

type View = 'menu' | 'creator';
type Overlay = 'multiplayer' | 'settings' | 'credits' | 'welcome' | 'controls' | 'story' | null;

export class CharacterCreatorUI {
  private root: HTMLElement;
  private appearance: ExtendedAppearance;
  private initialRoomCode: string;
  private onCreateRoom: (app: ExtendedAppearance) => Promise<boolean | void>;
  private onJoinRoom: (code: string, app: ExtendedAppearance) => Promise<boolean | void>;
  private opts: CreatorOptions;

  private view: View;
  private overlay: Overlay = null;
  private activeTab: 'identity' | 'face' | 'gear' = 'identity';
  private statusMsg = '';
  private busy = false;
  private alive = true;
  private resetArmed = false;
  private resetTimer = 0;

  private previewRenderer: THREE.WebGLRenderer | null = null;
  private previewScene: THREE.Scene | null = null;
  private previewCamera: THREE.PerspectiveCamera | null = null;
  private previewRig: HumanoidRig | null = null;
  private previewEmbers: THREE.Points | null = null;
  private rafId = 0;
  private previewResizeHandler: (() => void) | null = null;
  private previewYaw = 0;
  private previewPitch = 0;
  private previewZoom = 3.85;
  private userRotated = false;

  constructor(
    root: HTMLElement,
    initialRoomCode: string,
    onCreateRoom: (app: ExtendedAppearance) => Promise<boolean | void>,
    onJoinRoom: (code: string, app: ExtendedAppearance) => Promise<boolean | void>,
    opts: CreatorOptions = {}
  ) {
    this.root = root;
    this.appearance = loadSavedAppearance();
    this.initialRoomCode = initialRoomCode;
    this.onCreateRoom = onCreateRoom;
    this.onJoinRoom = onJoinRoom;
    this.opts = opts;
    this.view = opts.initialView || 'menu';
    applyEoSettingsToDocument(loadEoSettings());
    try {
      if (!localStorage.getItem(WELCOME_SEEN_KEY)) this.overlay = 'welcome';
    } catch {
      // ignore
    }
    this.render();
    this.pollPublicLink();
  }

  public setStatus(msg: string) {
    this.statusMsg = msg;
    this.root.querySelectorAll('.creator-status').forEach((el) => (el.textContent = msg));
    if (/fail|could not|no realm|already has|please enter/i.test(msg)) this.setBusy(false);
  }

  public dispose() {
    this.alive = false;
    this.disposePreview();
  }

  /* ------------------------------ render ------------------------------ */

  private render() {
    this.disposePreview();
    this.root.innerHTML = this.view === 'menu' ? this.menuHTML() : this.creatorHTML();
    this.bindEvents();
    this.initPreview3D();
    this.syncSelectionUI();
    if (this.overlay) this.renderOverlay();
  }

  private stageHTML(extraClass = ''): string {
    return `
      <section class="preview-stage ${extraClass}" aria-label="Character preview">
        <div id="preview-canvas-wrap" class="preview-canvas-wrap" title="Drag to rotate"></div>
        <div class="preview-hint" aria-hidden="true">
          <span>Drag to rotate</span><span class="hint-sep">·</span><span>Scroll or pinch to zoom</span>
        </div>
        <div class="preview-view-btns">
          <button type="button" class="view-btn" data-view-zoom="in" aria-label="Zoom in">+</button>
          <button type="button" class="view-btn" data-view-zoom="out" aria-label="Zoom out">−</button>
          <button type="button" class="view-btn view-btn-wide" data-view-reset>Reset view</button>
        </div>
        <div class="preview-footer">
          <div class="serif preview-name" data-char-name>${this.escapeHtml(this.appearance.name || 'Unnamed Soul')}</div>
          <div class="preview-sub" data-preview-sub></div>
        </div>
      </section>`;
  }

  private menuHTML(): string {
    const cls = CLASSES[this.appearance.classId];
    const ci = this.opts.continueInfo;
    const canContinue = Boolean(ci && this.opts.onContinue);
    const savedDate = ci
      ? new Date(ci.savedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
      : '';
    const item = (
      action: string,
      label: string,
      sub: string,
      clsName = ''
    ) => `
      <button type="button" class="menu-item ${clsName}" data-menu-action="${action}" data-busy-disable>
        <span class="menu-item-label">${label}</span>
        <span class="menu-item-sub">${sub}</span>
      </button>`;
    return `
    <div class="menu-screen">
      <section class="menu-panel">
        <div class="menu-eyebrow">A co-op dark fantasy for two souls</div>
        <h1 class="menu-title">ETERNAL<br/>OATH</h1>
        <div class="menu-subtitle">TWO SOULS, ONE DESTINY</div>
        <div class="gold-divider" aria-hidden="true"><span></span></div>
        ${
          this.initialRoomCode
            ? `<div class="invite-banner">
                 <div>You were invited to realm <strong>${this.escapeHtml(this.initialRoomCode)}</strong></div>
                 <button type="button" class="primary-btn" data-menu-action="join-invite" data-busy-disable>Join Invited Realm</button>
               </div>`
            : ''
        }
        <nav class="menu-nav" aria-label="Main menu">
          ${
            canContinue
              ? item(
                  'continue',
                  'Continue',
                  `${this.escapeHtml(ci!.name)} · Realm ${this.escapeHtml(ci!.roomCode)} · saved ${savedDate}`,
                  'menu-item-primary'
                )
              : ''
          }
          ${item('new', 'New Adventure', 'Forge a private co-op realm and begin')}
          ${item('character', 'Character', `${this.escapeHtml(this.appearance.name || 'Unnamed Soul')} · ${cls.name} — shape your hero`)}
          ${item('multiplayer', 'Multiplayer', 'Create a realm or join your partner by code')}
          ${item('controls', 'Controls', 'Keyboard, mouse & touch — every button explained')}
          ${item('settings', 'Settings', 'Graphics, audio, camera and accessibility')}
          ${item('credits', 'Credits', 'The maker and the world')}
        </nav>
        ${difficultyPickerHTML(loadDifficulty(), true)}
        <button type="button" class="story-intro-card" data-menu-action="story">
          <span class="story-intro-eyebrow">${STORY_INTRO.title}</span>
          <span class="story-intro-text">Two souls wake beneath a broken sky, bound by an oath
          neither remembers swearing. Kindle the shrines, face the Curse Bearers, and keep
          each other alive. <b>Read the story →</b></span>
        </button>
        <div class="creator-status" role="status">${this.escapeHtml(this.statusMsg)}</div>
        <div class="menu-foot">
          <button type="button" class="text-link" data-menu-action="welcome">Creator's welcome note</button>
          <span class="menu-foot-hint">Best with a partner · PC &amp; mobile</span>
        </div>
      </section>
      ${this.stageHTML('menu-stage')}
      <div id="overlay-root"></div>
    </div>`;
  }

  private swatches(
    field: string,
    options: Array<{ name: string; hex: string }>,
    allowDefault = false
  ): string {
    const def = allowDefault
      ? `<button type="button" class="swatch swatch-default" data-field="${field}" data-value=""
           title="Armor default" aria-label="Armor default colour">×</button>`
      : '';
    return `<div class="swatch-row">${def}${options
      .map(
        (c) =>
          `<button type="button" class="swatch" style="background:${c.hex}" title="${c.name}"
             aria-label="${c.name}" data-field="${field}" data-value="${c.hex}"></button>`
      )
      .join('')}</div>`;
  }

  private choiceRow(
    field: string,
    options: Array<{ value: string; label: string }>,
    extraClass = ''
  ): string {
    return `<div class="btn-row ${extraClass}">${options
      .map(
        (o) =>
          `<button type="button" class="choice-btn" data-field="${field}" data-value="${o.value}">${o.label}</button>`
      )
      .join('')}</div>`;
  }

  private fieldBlock(label: string, selectedLabelField: string | null, inner: string): string {
    return `
      <div class="field-block">
        <div class="field-head">
          <span class="field-label">${label}</span>
          ${selectedLabelField ? `<span class="field-selected" data-selected-label="${selectedLabelField}"></span>` : ''}
        </div>
        ${inner}
      </div>`;
  }

  private creatorHTML(): string {
    const cls = CLASSES[this.appearance.classId];
    return `
    <div class="creator-screen">
      <section class="panel-card creator-panel" aria-label="Character customisation">
        <div class="creator-head">
          <div>
            <div class="menu-eyebrow">Character Studio</div>
            <h2 class="serif creator-title">Forge Your Soul</h2>
          </div>
          <button type="button" class="secondary-btn" data-action="back-menu">← Menu</button>
        </div>

        <div class="btn-row tab-row" role="tablist" aria-label="Customisation sections">
          ${(
            [
              ['identity', 'Identity'],
              ['face', 'Face & Hair'],
              ['gear', 'Gear & Colours']
            ] as const
          )
            .map(
              ([id, label]) =>
                `<button type="button" role="tab" class="choice-btn tab-btn ${this.activeTab === id ? 'active' : ''}" data-ctab="${id}">${label}</button>`
            )
            .join('')}
        </div>

        <div data-tabpanel="identity" ${this.activeTab !== 'identity' ? 'hidden' : ''}>
          ${this.fieldBlock(
            'Character Name',
            null,
            `<input id="char-name" class="text-input" maxlength="20" autocomplete="off"
               value="${this.escapeHtml(this.appearance.name)}" placeholder="Enter Soul Name..." />`
          )}
          ${this.fieldBlock(
            'Hero',
            null,
            `<div class="gender-row">
               <button type="button" class="gender-card" data-field="gender" data-value="male">
                 <span class="gender-name serif">Male</span>
                 <span class="gender-sub">King &amp; adventurer models</span>
               </button>
               <button type="button" class="gender-card" data-field="gender" data-value="female">
                 <span class="gender-name serif">Female</span>
                 <span class="gender-sub">Soldier, witch &amp; wanderer models</span>
               </button>
             </div>`
          )}
          ${this.fieldBlock(
            'Body Proportions',
            null,
            this.choiceRow(
              'bodyBuild',
              (['slender', 'balanced', 'broad'] as BodyBuild[]).map((b) => ({
                value: b,
                label: b[0].toUpperCase() + b.slice(1)
              }))
            )
          )}
          ${this.fieldBlock(
            'Origin Class',
            null,
            `${this.choiceRow(
              'classId',
              (Object.keys(CLASSES) as ClassId[]).map((id) => ({ value: id, label: CLASSES[id].name }))
            )}
             <div class="class-box" data-class-box></div>
             <p class="field-note">Changing class resets starting weapon, shield and armour.</p>`
          )}
          ${this.fieldBlock(
            'Emblem Sigil',
            'emblemId',
            `<div class="emblem-grid">
               ${EMBLEMS_UI.map(
                 (e) => `<button type="button" class="emblem-btn" data-field="emblemId" data-value="${e.id}"
                    aria-label="Emblem ${e.name}">
                    ${emblemSwatchHTML(e.id, 'emblem-swatch-lg')}
                    <span>${e.name}</span>
                  </button>`
               ).join('')}
             </div>
             <p class="field-note">Your sigil is painted on your shield and blade, and shown to
             your partner. More emblems unlock at shrine shops (250 gold); change anytime in-game.</p>`
          )}
        </div>

        <div data-tabpanel="face" ${this.activeTab !== 'face' ? 'hidden' : ''}>
          ${this.fieldBlock(
            'Face Preset',
            'facePreset',
            this.choiceRow(
              'facePreset',
              FACE_PRESETS.map((label, i) => ({ value: String(i), label }))
            )
          )}
          ${this.fieldBlock(
            'Eye Shape',
            'eyeShape',
            this.choiceRow(
              'eyeShape',
              EYE_SHAPES.map((label, i) => ({ value: String(i), label }))
            )
          )}
          ${this.fieldBlock('Eye Colour', 'eyeColor', this.swatches('eyeColor', EYE_COLOR_OPTIONS))}
          ${this.fieldBlock('Skin Tone', 'skinTone', this.swatches('skinTone', SKIN_TONE_OPTIONS))}
          ${this.fieldBlock(
            'Hairstyle',
            'hairStyle',
            this.choiceRow(
              'hairStyle',
              HAIR_STYLE_LABELS.map((label, i) => ({ value: String(i), label })),
              'hair-grid'
            )
          )}
          ${this.fieldBlock('Hair Colour', 'hairColor', this.swatches('hairColor', HAIR_COLOR_OPTIONS))}
          <div id="facial-hair-section">
            ${this.fieldBlock(
              'Facial Hair',
              'facialHair',
              this.choiceRow(
                'facialHair',
                FACIAL_HAIR_STYLES.map((label, i) => ({ value: String(i), label }))
              )
            )}
          </div>
        </div>

        <div data-tabpanel="gear" ${this.activeTab !== 'gear' ? 'hidden' : ''}>
          ${this.fieldBlock(
            'Starting Weapon',
            'startingWeapon',
            `${this.choiceRow(
              'startingWeapon',
              PREVIEW_WEAPONS.map((wid) => ({
                value: wid,
                label: WEAPONS[wid].name.split(' ').slice(-1)[0]
              }))
            )}<p class="field-note" data-weapon-desc></p>
             <p class="field-note">Emberfang, Oathrune, Morning Star and Miracle Blade are
             shrine-shop unlocks (600–3000 gold) — preview them here, earn them in the realm.</p>`
          )}
          ${this.fieldBlock(
            'Starting Shield',
            'startingShield',
            this.choiceRow(
              'startingShield',
              PREVIEW_SHIELDS.map((sid) => ({
                value: sid,
                label: sid === 'none' ? 'None' : SHIELDS[sid].name.split(' ')[0]
              }))
            )
          )}
          ${this.fieldBlock(
            'Armour & Outfit',
            'armorPreset',
            `${this.choiceRow(
              'armorPreset',
              (Object.keys(ARMORS) as ArmorId[]).map((id) => ({
                value: id,
                label: ARMORS[id].name.split(' ')[0]
              }))
            )}<p class="field-note" data-armor-desc></p>`
          )}
          ${this.fieldBlock(
            'Accessory',
            'accessory',
            this.choiceRow(
              'accessory',
              ACCESSORIES.map((label, i) => ({ value: String(i), label })),
              'hair-grid'
            )
          )}
          ${this.fieldBlock('Outfit Colour', 'outfitColor', this.swatches('outfitColor', OUTFIT_COLOR_OPTIONS, true))}
          ${this.fieldBlock('Cloak Colour', 'cloakColor', this.swatches('cloakColor', CLOAK_COLOR_OPTIONS, true))}
          <p class="field-note">“×” keeps the armour's own colours. Colours sync to your partner.</p>
        </div>
      </section>

      ${this.stageHTML('creator-stage')}

      <aside class="panel-card creator-summary" aria-label="Character summary">
        <div>
          <div class="menu-eyebrow">Your Oath</div>
          <h2 class="serif creator-title" data-char-name>${this.escapeHtml(this.appearance.name || 'Unnamed Soul')}</h2>
          <div class="summary-sub" data-summary-sub>${this.appearance.gender === 'male' ? 'Male' : 'Female'} ${cls.name} · ${cls.title}</div>
        </div>
        <dl class="summary-list" data-summary></dl>
        <div class="creator-status" role="status">${this.escapeHtml(this.statusMsg)}</div>
        ${
          this.initialRoomCode
            ? `<button type="button" class="primary-btn" data-action="join-invite" data-busy-disable>Join Invited Realm ${this.escapeHtml(this.initialRoomCode)}</button>`
            : ''
        }
        <button type="button" class="primary-btn" data-action="begin" data-busy-disable>Begin Adventure</button>
        <button type="button" class="secondary-btn" data-action="multiplayer">Multiplayer — Create or Join</button>
        <div class="btn-row">
          <button type="button" class="secondary-btn danger-btn" data-action="reset">Reset Appearance</button>
          <button type="button" class="secondary-btn" data-action="back-menu">Save &amp; Menu</button>
        </div>
        <p class="field-note">
          Appearance saves automatically on this device and syncs to your
          partner. Heroes use stylised low-poly models with procedural hair,
          cloak and accessory attachments, so every option shows live.
        </p>
      </aside>
      <div id="overlay-root"></div>
    </div>`;
  }

  /* ------------------------------ overlays ------------------------------ */

  private renderOverlay() {
    const host = this.root.querySelector<HTMLElement>('#overlay-root');
    if (!host) return;
    if (!this.overlay) {
      host.innerHTML = '';
      return;
    }
    const shell = (title: string, body: string) => `
      <div class="overlay-backdrop" data-overlay-backdrop>
        <div class="overlay-window" role="dialog" aria-modal="true" aria-label="${title}">
          <div class="overlay-head">
            <h2 class="serif overlay-title">${title}</h2>
            <button type="button" class="welcome-close-x" data-overlay-close aria-label="Close">&times;</button>
          </div>
          ${body}
        </div>
      </div>`;

    if (this.overlay === 'welcome') {
      host.innerHTML = shell(
        'Welcome to ETERNAL OATH',
        `<p>Hi everyone! I'm Asif, the creator of this little passion project. ETERNAL OATH is a
           co-op dark fantasy RPG that I'm developing, and I'm excited to share it with you!</p>
         <p>I'd love for you to try it out and share your thoughts. Your feedback, suggestions, and
            ideas would really help me improve the game.</p>
         <p>Thank you for stopping by, and welcome to the world of ETERNAL OATH! ⚔️</p>
         <div class="welcome-link-row">
           🔗 <a href="${this.escapeHtml(window.location.origin)}/" target="_blank" rel="noopener noreferrer">${this.escapeHtml(window.location.origin)}/</a>
         </div>
         <button type="button" class="primary-btn" data-overlay-close>Enter</button>`
      );
    } else if (this.overlay === 'settings') {
      host.innerHTML = shell('Settings', settingsPanelHTML(loadEoSettings()));
      bindSettingsPanel(host);
    } else if (this.overlay === 'credits') {
      host.innerHTML = shell(
        'Credits',
        `<div class="credits-body">
           <p><strong class="serif gold-text">ETERNAL OATH — Two Souls, One Destiny</strong></p>
           <p>Created by <strong>Asif</strong> — design, world and code. A passion project built for
              two players to explore, fight and fall together across PC and mobile.</p>
           <p>Built with Three.js and Socket.IO. Heroes, creatures and props use stylised CC0
              low-poly models, recoloured and dressed per character.</p>
           <p>Additional models via Sketchfab, licensed CC BY 4.0:
              Emberfang Dagger &amp; Oathrune Sword by <strong>Agata Wilczek</strong>;
              Morning Star by <strong>Moon Cube Studios</strong>;
              Miracle Blade by <strong>Art_workshop</strong>;
              Crusader Great Helm by <strong>badbanshee</strong>;
              tombstones by <strong>Wah Marco</strong>;
              modelled hairstyles by <strong>miccall</strong>.
              Full attributions and source links are in ASSET_MANIFEST.md.</p>
           <div class="class-box">
             <strong class="gold-text">Controls</strong><br/>
             <b>WASD</b> Move · <b>Mouse</b> Camera · <b>Shift</b> Sprint · <b>Space</b> Dodge · <b>J</b> Jump · <b>V</b> Ping<br/>
             <b>Left Click</b> Light / hold Charged · <b>Right Click</b> Block, parry &amp; Heavy<br/>
             <b>F</b> Lock-On · <b>Q</b> Special · <b>R</b> Flask · <b>G</b> Bond Heal · <b>H</b> Heavy · <b>Y</b> Eternal Bond<br/>
             <b>E</b> Interact · <b>B</b> Shrine &amp; Shop · <b>T</b> Quick Chat · <b>Tab</b> Journal · <b>Esc</b> Pause<br/>
             Full keyboard, mouse &amp; touch list: <b>Controls</b> on the main menu.
           </div>
           <button type="button" class="secondary-btn" data-credits-welcome>Creator's Welcome Note</button>
         </div>`
      );
      host.querySelector('[data-credits-welcome]')?.addEventListener('click', () => {
        this.overlay = 'welcome';
        this.renderOverlay();
      });
    } else if (this.overlay === 'controls') {
      host.innerHTML = shell('Controls', controlsHTML());
    } else if (this.overlay === 'story') {
      host.innerHTML = shell(
        STORY_INTRO.title,
        `<div class="story-body">
           ${STORY_INTRO.paragraphs.map((p) => `<p>${p}</p>`).join('')}
           <div class="class-box"><strong class="gold-text">${STORY_INTRO.firstObjective}</strong><br/>
           Your objective tracker and story journal (Tab) will guide both souls chapter by chapter.</div>
           <button type="button" class="primary-btn" data-overlay-close>Begin the Oath</button>
         </div>`
      );
    } else if (this.overlay === 'multiplayer') {
      host.innerHTML = shell(
        'Multiplayer',
        `<p class="overlay-lede">Awaken in a private 2-player world across PC, Android or iPhone.
           Create a realm and share the invitation link, or join your partner by room code.
           Your character and progress are bound to the realm.</p>
         ${
           this.initialRoomCode
             ? `<div class="class-box invite-detected">
                  <div class="gold-text"><strong>Invitation Link Detected</strong></div>
                  <div>You were invited to join realm <strong>${this.escapeHtml(this.initialRoomCode)}</strong>.</div>
                  <button type="button" class="primary-btn" data-action="join-invite" data-busy-disable>Join Realm ${this.escapeHtml(this.initialRoomCode)}</button>
                </div>`
             : ''
         }
         ${difficultyPickerHTML(loadDifficulty(), true)}
         <p class="field-note">Difficulty is set by whoever creates the realm; the host can
         change it later from the pause menu. Joining a partner keeps their realm's difficulty.</p>
         <button type="button" class="primary-btn" data-action="begin" data-busy-disable>Create Private Co-Op Room</button>
         <div class="join-row">
           <div class="join-field">
             <span class="field-label">Or Join Partner by Room Code</span>
             <input id="join-code-input" class="text-input join-input" maxlength="8" autocomplete="off"
               placeholder="e.g. A7K9P2" value="${this.escapeHtml(this.initialRoomCode)}" />
           </div>
           <button type="button" class="secondary-btn join-btn" data-action="join-code" data-busy-disable>Join Realm</button>
         </div>
         <div id="lobby-public-info" class="lobby-public-info"></div>
         <div class="creator-status" role="status">${this.escapeHtml(this.statusMsg)}</div>`
      );
      this.bindActionButtons(host);
      bindDifficultyPicker(host);
      this.pollPublicLinkOnce();
    }

    host.querySelectorAll('[data-overlay-close]').forEach((el) =>
      el.addEventListener('click', () => this.closeOverlay())
    );
    host.querySelector('[data-overlay-backdrop]')?.addEventListener('click', (e) => {
      if (e.target === e.currentTarget) this.closeOverlay();
    });
    host.querySelector<HTMLElement>('[data-overlay-close]')?.focus({ preventScroll: true });
  }

  private closeOverlay() {
    if (this.overlay === 'welcome') {
      try {
        localStorage.setItem(WELCOME_SEEN_KEY, '1');
      } catch {
        // ignore
      }
    }
    this.overlay = null;
    this.renderOverlay();
  }

  private openOverlay(o: Overlay) {
    this.overlay = o;
    this.renderOverlay();
  }

  /* ------------------------------ events ------------------------------ */

  private setBusy(b: boolean) {
    this.busy = b;
    this.root.querySelectorAll<HTMLButtonElement>('[data-busy-disable]').forEach((el) => {
      el.disabled = b;
      el.classList.toggle('is-busy', b);
    });
  }

  private cleanName() {
    this.appearance.name = (this.appearance.name || '').trim() || 'Ashen Wanderer';
    saveAppearance(this.appearance);
  }

  private async startCreate() {
    if (this.busy) return;
    this.cleanName();
    this.setBusy(true);
    this.setStatus('Forging private realm...');
    const ok = await this.onCreateRoom(this.appearance);
    if (ok === false) this.setBusy(false);
  }

  private async startJoin(code: string) {
    if (this.busy) return;
    const clean = code.trim().toUpperCase();
    if (!clean) {
      this.setStatus('Please enter a Room Code.');
      return;
    }
    this.cleanName();
    this.setBusy(true);
    this.setStatus(`Connecting to realm ${clean}...`);
    const ok = await this.onJoinRoom(clean, this.appearance);
    if (ok === false) this.setBusy(false);
  }

  private async startContinue() {
    if (this.busy || !this.opts.onContinue) return;
    this.cleanName();
    this.setBusy(true);
    this.setStatus('Returning to your realm...');
    const ok = await this.opts.onContinue(this.appearance);
    if (ok === false) this.setBusy(false);
  }

  private bindActionButtons(scope: ParentNode) {
    scope.querySelectorAll<HTMLElement>('[data-action]').forEach((el) => {
      el.addEventListener('click', () => {
        const action = el.dataset.action;
        if (action === 'begin') void this.startCreate();
        else if (action === 'join-invite') void this.startJoin(this.initialRoomCode);
        else if (action === 'join-code') {
          const input = this.root.querySelector<HTMLInputElement>('#join-code-input');
          void this.startJoin(input?.value || '');
        } else if (action === 'multiplayer') this.openOverlay('multiplayer');
        else if (action === 'back-menu') {
          this.overlay = null;
          this.view = 'menu';
          this.render();
        } else if (action === 'reset') this.handleReset(el);
      });
    });
  }

  private handleReset(btn: HTMLElement) {
    if (!this.resetArmed) {
      this.resetArmed = true;
      btn.textContent = 'Confirm Reset?';
      btn.classList.add('armed');
      window.clearTimeout(this.resetTimer);
      this.resetTimer = window.setTimeout(() => {
        this.resetArmed = false;
        btn.textContent = 'Reset Appearance';
        btn.classList.remove('armed');
      }, 3500);
      return;
    }
    window.clearTimeout(this.resetTimer);
    this.resetArmed = false;
    const name = this.appearance.name;
    this.appearance = { ...defaultAppearance(), name };
    saveAppearance(this.appearance);
    this.render();
    this.setStatus('Appearance reset. Your name was kept.');
  }

  private bindEvents() {
    this.root.querySelectorAll<HTMLElement>('[data-menu-action]').forEach((el) => {
      el.addEventListener('click', () => {
        const action = el.dataset.menuAction;
        if (action === 'continue') void this.startContinue();
        else if (action === 'new') void this.startCreate();
        else if (action === 'join-invite') void this.startJoin(this.initialRoomCode);
        else if (action === 'character') {
          this.view = 'creator';
          this.render();
        } else if (action === 'multiplayer') this.openOverlay('multiplayer');
        else if (action === 'settings') this.openOverlay('settings');
        else if (action === 'credits') this.openOverlay('credits');
        else if (action === 'controls') this.openOverlay('controls');
        else if (action === 'story') this.openOverlay('story');
        else if (action === 'welcome') this.openOverlay('welcome');
      });
    });

    this.bindActionButtons(this.root);
    bindDifficultyPicker(this.root);

    this.root.querySelectorAll<HTMLElement>('[data-ctab]').forEach((el) => {
      el.addEventListener('click', () => {
        this.activeTab = el.dataset.ctab as typeof this.activeTab;
        this.root.querySelectorAll<HTMLElement>('[data-ctab]').forEach((b) =>
          b.classList.toggle('active', b === el)
        );
        this.root.querySelectorAll<HTMLElement>('[data-tabpanel]').forEach((p) => {
          p.hidden = p.dataset.tabpanel !== this.activeTab;
        });
      });
    });

    const nameInput = this.root.querySelector<HTMLInputElement>('#char-name');
    nameInput?.addEventListener('input', () => {
      this.appearance.name = nameInput.value;
      saveAppearance(this.appearance);
      this.root.querySelectorAll('[data-char-name]').forEach((el) => {
        el.textContent = this.appearance.name || 'Unnamed Soul';
      });
    });

    // Every selectable option carries data-field/data-value; one handler
    // applies, persists, re-syncs active states and rebuilds the preview rig
    // in place (no full re-render, so the studio never flickers).
    this.root.querySelectorAll<HTMLElement>('[data-field]').forEach((el) => {
      el.addEventListener('click', () => {
        const field = el.dataset.field as keyof ExtendedAppearance;
        const raw = el.dataset.value ?? '';
        const numeric = ['hairStyle', 'facePreset', 'eyeShape', 'facialHair', 'accessory'].includes(field);
        const value = numeric ? Number(raw) : raw;
        const patch: Partial<ExtendedAppearance> = {};
        if (field === 'classId') {
          const cid = raw as ClassId;
          patch.classId = cid;
          patch.armorPreset = CLASSES[cid].startingArmor;
          patch.startingWeapon = CLASSES[cid].startingWeapon;
          patch.startingShield = CLASSES[cid].startingShield;
        } else if ((field === 'cloakColor' || field === 'outfitColor') && raw === '') {
          patch[field] = undefined;
        } else {
          (patch as Record<string, unknown>)[field] = value;
        }
        this.applyAppearance(patch);
      });
    });

    this.root.querySelectorAll<HTMLElement>('[data-view-zoom]').forEach((el) => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.previewZoom = clamp(
          this.previewZoom * (el.dataset.viewZoom === 'in' ? 0.82 : 1.22),
          2.1,
          5.4
        );
      });
    });
    this.root.querySelector('[data-view-reset]')?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.previewYaw = 0;
      this.previewPitch = 0;
      this.previewZoom = 3.85;
      this.userRotated = false;
    });

    this.root.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && this.overlay) this.closeOverlay();
    };
  }

  private applyAppearance(patch: Partial<ExtendedAppearance>) {
    Object.assign(this.appearance, patch);
    saveAppearance(this.appearance);
    this.syncSelectionUI();
    this.refreshPreviewRig();
  }

  private selectedLabel(field: string): string {
    const a = this.appearance;
    switch (field) {
      case 'hairStyle':
        return HAIR_STYLE_LABELS[a.hairStyle] || '';
      case 'hairColor':
        return HAIR_COLOR_OPTIONS.find((c) => c.hex === a.hairColor)?.name || 'Custom';
      case 'skinTone':
        return SKIN_TONE_OPTIONS.find((c) => c.hex === a.skinTone)?.name || 'Custom';
      case 'eyeColor':
        return EYE_COLOR_OPTIONS.find((c) => c.hex === a.eyeColor)?.name || 'Custom';
      case 'facePreset':
        return FACE_PRESETS[a.facePreset] || '';
      case 'eyeShape':
        return EYE_SHAPES[a.eyeShape || 0] || '';
      case 'facialHair':
        return FACIAL_HAIR_STYLES[a.facialHair || 0] || '';
      case 'accessory':
        return ACCESSORIES[a.accessory || 0] || '';
      case 'emblemId':
        return emblemDef(a.emblemId).name;
      case 'startingWeapon':
        return WEAPONS[a.startingWeapon || CLASSES[a.classId].startingWeapon].name;
      case 'startingShield':
        return SHIELDS[a.startingShield || CLASSES[a.classId].startingShield].name;
      case 'armorPreset':
        return ARMORS[a.armorPreset].name;
      case 'cloakColor':
        return a.cloakColor
          ? CLOAK_COLOR_OPTIONS.find((c) => c.hex === a.cloakColor)?.name || 'Custom'
          : 'Armor default';
      case 'outfitColor':
        return a.outfitColor
          ? OUTFIT_COLOR_OPTIONS.find((c) => c.hex === a.outfitColor)?.name || 'Custom'
          : 'Armor default';
      default:
        return '';
    }
  }

  private syncSelectionUI() {
    const a = this.appearance as unknown as Record<string, unknown>;
    this.root.querySelectorAll<HTMLElement>('[data-field]').forEach((el) => {
      const field = el.dataset.field || '';
      const current = a[field];
      const isActive = String(current ?? '') === (el.dataset.value ?? '');
      el.classList.toggle('active', isActive);
      el.setAttribute('aria-pressed', String(isActive));
    });
    this.root.querySelectorAll<HTMLElement>('[data-selected-label]').forEach((el) => {
      el.textContent = this.selectedLabel(el.dataset.selectedLabel || '');
    });

    const facial = this.root.querySelector<HTMLElement>('#facial-hair-section');
    if (facial) facial.style.display = this.appearance.gender === 'male' ? '' : 'none';

    const cls = CLASSES[this.appearance.classId];
    const classBox = this.root.querySelector<HTMLElement>('[data-class-box]');
    if (classBox) {
      classBox.innerHTML = `
        <strong class="gold-text">${cls.name} — ${cls.title}</strong><br/>
        <span class="dim-text">${cls.description}</span>
        <div class="class-stats">
          Special [Q]: <b>${cls.specialName}</b> — ${cls.specialDesc}<br/>
          VIG ${cls.baseStats.vigor} · STR ${cls.baseStats.strength} · DEX ${cls.baseStats.dexterity} · INT ${cls.baseStats.intelligence}
        </div>`;
    }
    const wep = WEAPONS[this.appearance.startingWeapon || cls.startingWeapon];
    const wepDesc = this.root.querySelector<HTMLElement>('[data-weapon-desc]');
    if (wepDesc) wepDesc.textContent = `${wep.name} — ${wep.description}${shopUnlockNote(wep.id)}`;
    const armor = ARMORS[this.appearance.armorPreset];
    const armorDesc = this.root.querySelector<HTMLElement>('[data-armor-desc]');
    if (armorDesc) armorDesc.textContent = `${armor.name} (DEF ${armor.defense}) — ${armor.description}`;

    const sub = this.root.querySelector<HTMLElement>('[data-preview-sub]');
    if (sub) {
      sub.textContent = `${emblemDef(this.appearance.emblemId).symbol} ${this.appearance.gender === 'male' ? 'Male' : 'Female'} ${cls.name} · ${wep.name} · ${armor.name}`;
    }
    const summarySub = this.root.querySelector<HTMLElement>('[data-summary-sub]');
    if (summarySub) {
      summarySub.textContent = `${this.appearance.gender === 'male' ? 'Male' : 'Female'} ${cls.name} · ${cls.title}`;
    }
    const summary = this.root.querySelector<HTMLElement>('[data-summary]');
    if (summary) {
      const diff = difficultyDef(loadDifficulty());
      const rows: Array<[string, string]> = [
        ['Class', `${cls.name} — ${cls.title}`],
        ['Emblem', `${emblemDef(this.appearance.emblemId).symbol} ${emblemDef(this.appearance.emblemId).name}`],
        ['Difficulty', `${diff.name} · ${diff.flasks} flasks (set on the main menu)`],
        ['Special', cls.specialName],
        ['Weapon', wep.name],
        ['Shield', this.selectedLabel('startingShield')],
        ['Armour', armor.name],
        ['Hair', `${this.selectedLabel('hairStyle')} · ${this.selectedLabel('hairColor')}`],
        ['Eyes', `${this.selectedLabel('eyeShape')} · ${this.selectedLabel('eyeColor')}`],
        ['Outfit / Cloak', `${this.selectedLabel('outfitColor')} / ${this.selectedLabel('cloakColor')}`],
        ['Accessory', this.selectedLabel('accessory')]
      ];
      summary.innerHTML = rows
        .map(([k, v]) => `<div class="summary-row"><dt>${k}</dt><dd>${this.escapeHtml(v)}</dd></div>`)
        .join('');
    }
  }

  /* ------------------------------ network info ------------------------------ */

  private async pollPublicLinkOnce(): Promise<boolean> {
    try {
      const res = await fetch(apiUrl('/api/network-info'));
      if (!res.ok) return false;
      const data = (await res.json()) as { publicUrl: string | null; tunnelStatus: string };
      const el = this.root.querySelector<HTMLElement>('#lobby-public-info');
      if (el) {
        if (data.publicUrl) {
          el.innerHTML = `<span class="ok-text">Public Internet Co-Op Ready:</span> <span class="selectable gold-text">${this.escapeHtml(data.publicUrl)}</span>`;
          return true;
        }
        if (data.tunnelStatus === 'starting') {
          el.textContent = 'Preparing public co-op internet tunnel...';
        }
      }
      return data.tunnelStatus !== 'starting';
    } catch {
      return false;
    }
  }

  private pollPublicLink() {
    let attempts = 0;
    const tick = async () => {
      if (!this.alive || attempts > 40) return;
      // Only hit the network while the multiplayer panel is actually open.
      if (this.overlay !== 'multiplayer') {
        window.setTimeout(tick, 2400);
        return;
      }
      attempts += 1;
      const done = await this.pollPublicLinkOnce();
      if (!done && this.alive) window.setTimeout(tick, 2400);
    };
    void tick();
  }

  /* ------------------------------ 3D preview ------------------------------ */

  private tintPreviewRig(rig: HumanoidRig) {
    const { cloakColor, outfitColor } = this.appearance;
    if (!cloakColor && !outfitColor) return;
    // Mirror characterMesh's material-name mapping so the studio preview
    // matches what the mesh workstream renders in-world.
    rig.modelRoot.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      mats.forEach((m) => {
        const mat = m as THREE.MeshStandardMaterial;
        const n = (mat.name || '').toLowerCase();
        if (!mat.color) return;
        if (
          cloakColor &&
          (n.includes('cloak') || n.includes('cape') || n.includes('brown') ||
            n.includes('beige') || n.includes('black') || n.includes('grey') || n.includes('gray'))
        ) {
          mat.color.set(cloakColor);
        } else if (
          outfitColor &&
          (n.includes('armor') || n.includes('metal') || n.includes('blue') ||
            n.includes('green') || n.includes('purple'))
        ) {
          mat.color.set(outfitColor);
        }
      });
    });
  }

  private buildPreviewRig(): HumanoidRig {
    const cls = CLASSES[this.appearance.classId];
    const rig = createCharacterRig(this.appearance);
    equipRigGear(
      rig,
      this.appearance.startingWeapon || cls.startingWeapon,
      this.appearance.startingShield || cls.startingShield,
      'none'
    );
    this.tintPreviewRig(rig);
    rig.root.rotation.y = this.previewYaw;
    return rig;
  }

  private refreshPreviewRig() {
    if (!this.previewScene) return;
    if (this.previewRig) {
      this.previewScene.remove(this.previewRig.root);
      // Dispose per-rig materials and procedural geometry. Shared GLB
      // geometry/materials simply re-upload on next render in three.js.
      this.previewRig.root.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        mesh.geometry?.dispose();
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        mats.forEach((m) => m.dispose());
      });
    }
    this.previewRig = this.buildPreviewRig();
    this.previewScene.add(this.previewRig.root);
  }

  private initPreview3D() {
    const wrap = this.root.querySelector<HTMLElement>('#preview-canvas-wrap');
    if (!wrap) return;
    const w = Math.max(260, wrap.clientWidth);
    const h = Math.max(260, wrap.clientHeight);

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(w, h);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.22;
    wrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(42, w / h, 0.1, 40);
    camera.position.set(0, 1.3, this.previewZoom);
    camera.lookAt(0, 0.98, 0);

    const onResize = () => {
      if (!this.previewRenderer || !this.previewCamera || !wrap.isConnected) return;
      const nw = Math.max(220, wrap.clientWidth);
      const nh = Math.max(200, wrap.clientHeight);
      this.previewCamera.aspect = nw / nh;
      this.previewCamera.updateProjectionMatrix();
      this.previewRenderer.setSize(nw, nh);
    };
    this.previewResizeHandler = onResize;
    window.addEventListener('resize', onResize);

    // Cinematic studio lighting: warm key, antique-gold fill, crimson rim.
    scene.add(new THREE.HemisphereLight('#b9c2d9', '#2a2433', 1.3));
    // Cool front fill so legs/boots read against the dark pedestal (QA fix).
    const frontFill = new THREE.DirectionalLight('#cdd6ff', 0.55);
    frontFill.position.set(0, 1.1, 4);
    scene.add(frontFill);
    const key = new THREE.DirectionalLight('#ffd9a3', 2.1);
    key.position.set(2.6, 4.2, 3.2);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    const rim = new THREE.PointLight('#b91c2e', 14, 11);
    rim.position.set(-2.4, 2.3, -2.4);
    const fill = new THREE.PointLight('#d4af37', 7, 9);
    fill.position.set(2.2, 1.1, -1.6);
    scene.add(key, rim, fill);

    const pedestal = new THREE.Mesh(
      new THREE.CylinderGeometry(0.98, 1.22, 0.22, 40),
      new THREE.MeshStandardMaterial({ color: '#26272f', metalness: 0.6, roughness: 0.5 })
    );
    pedestal.position.y = -0.11;
    pedestal.receiveShadow = true;
    scene.add(pedestal);
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(1.02, 0.018, 10, 64),
      new THREE.MeshStandardMaterial({
        color: '#c9a44a',
        metalness: 0.95,
        roughness: 0.24,
        emissive: '#5c430f',
        emissiveIntensity: 0.55
      })
    );
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.012;
    scene.add(ring);

    // Drifting embers for atmosphere.
    const emberCount = 90;
    const positions = new Float32Array(emberCount * 3);
    for (let i = 0; i < emberCount; i++) {
      const r = 0.7 + Math.random() * 2.1;
      const a = Math.random() * Math.PI * 2;
      positions[i * 3] = Math.cos(a) * r;
      positions[i * 3 + 1] = Math.random() * 2.6;
      positions[i * 3 + 2] = Math.sin(a) * r;
    }
    const emberGeo = new THREE.BufferGeometry();
    emberGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const embers = new THREE.Points(
      emberGeo,
      new THREE.PointsMaterial({
        color: '#e8b34b',
        size: 0.022,
        transparent: true,
        opacity: 0.75,
        depthWrite: false
      })
    );
    scene.add(embers);
    this.previewEmbers = embers;

    this.previewRenderer = renderer;
    this.previewScene = scene;
    this.previewCamera = camera;
    this.previewRig = this.buildPreviewRig();
    scene.add(this.previewRig.root);

    this.bindPreviewGestures(wrap);

    let lastT = performance.now();
    const animate = (now: number) => {
      this.rafId = requestAnimationFrame(animate);
      const dt = Math.min(0.05, (now - lastT) / 1000);
      lastT = now;
      const t = now / 1000;
      if (this.previewRig) {
        const sway = this.userRotated ? 0 : Math.sin(t * 0.5) * 0.38;
        this.previewRig.root.rotation.y = this.previewYaw + sway;
        updateHumanoidAnimation(this.previewRig, 'idle', dt, 0);
      }
      if (this.previewEmbers) {
        this.previewEmbers.rotation.y = t * 0.045;
        this.previewEmbers.position.y = Math.sin(t * 0.35) * 0.05;
      }
      camera.position.set(0, 1.3 + this.previewPitch, this.previewZoom);
      camera.lookAt(0, 0.98 + this.previewPitch * 0.45, 0);
      renderer.render(scene, camera);
    };
    this.rafId = requestAnimationFrame(animate);
  }

  /** Drag to rotate, wheel / pinch to zoom — owned by the studio preview. */
  private bindPreviewGestures(wrap: HTMLElement) {
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchDist = 0;

    wrap.addEventListener('pointerdown', (e) => {
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      wrap.setPointerCapture(e.pointerId);
      wrap.classList.add('dragging');
      if (pointers.size === 2) {
        const [p1, p2] = [...pointers.values()];
        pinchDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      }
    });
    wrap.addEventListener('pointermove', (e) => {
      const prev = pointers.get(e.pointerId);
      if (!prev) return;
      const dx = e.clientX - prev.x;
      const dy = e.clientY - prev.y;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const [p1, p2] = [...pointers.values()];
        const dist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
        if (pinchDist > 0 && dist > 0) {
          this.previewZoom = clamp(this.previewZoom * (pinchDist / dist), 2.1, 5.4);
        }
        pinchDist = dist;
        this.userRotated = true;
      } else if (pointers.size === 1) {
        this.previewYaw += dx * 0.011;
        this.previewPitch = clamp(this.previewPitch + dy * 0.0035, -0.38, 0.62);
        if (Math.abs(dx) + Math.abs(dy) > 1) this.userRotated = true;
      }
    });
    const endPointer = (e: PointerEvent) => {
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchDist = 0;
      if (pointers.size === 0) wrap.classList.remove('dragging');
    };
    wrap.addEventListener('pointerup', endPointer);
    wrap.addEventListener('pointercancel', endPointer);
    wrap.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        this.previewZoom = clamp(this.previewZoom * Math.exp(e.deltaY * 0.0011), 2.1, 5.4);
      },
      { passive: false }
    );
    wrap.addEventListener('dblclick', () => {
      this.previewYaw = 0;
      this.previewPitch = 0;
      this.previewZoom = 3.85;
      this.userRotated = false;
    });
  }

  public disposePreview() {
    cancelAnimationFrame(this.rafId);
    if (this.previewResizeHandler) {
      window.removeEventListener('resize', this.previewResizeHandler);
      this.previewResizeHandler = null;
    }
    if (this.previewRenderer) {
      this.previewRenderer.dispose();
      this.previewRenderer.domElement.remove();
      this.previewRenderer = null;
    }
    this.previewScene = null;
    this.previewCamera = null;
    this.previewRig = null;
    this.previewEmbers = null;
  }

  private escapeHtml(str: string): string {
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

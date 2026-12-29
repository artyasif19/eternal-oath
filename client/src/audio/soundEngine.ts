import type { RegionId } from '../../../shared/types';

/**
 * Procedural WebAudio sound engine — every sound is synthesized in code.
 * No audio files, no hotlinking, nothing to license.
 *
 * Graph:  sfx ──┐
 *         music ┼─> master ─> destination   (ambience layers ride music)
 *
 * Volumes come from localStorage `eo-settings`
 * ({ musicVolume, sfxVolume, masterVolume? } each 0..1), read defensively
 * and re-checked periodically so a settings UI that only writes storage
 * still takes effect. setVolumes() applies + persists the same keys.
 *
 * Existing exported API (unlock/setMuted/muted/play*) is unchanged;
 * region ambience, combat intensity, footsteps and UI sounds are additive.
 */

export interface SoundVolumes {
  master: number;
  music: number;
  sfx: number;
}

type AmbienceRegion = RegionId | 'menu';

const SETTINGS_KEY = 'eo-settings';
const DEFAULT_VOLUMES: SoundVolumes = { master: 0.8, music: 0.65, sfx: 0.9 };

function clamp01(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v)
    ? Math.max(0, Math.min(1, v))
    : fallback;
}

function jitter(amount: number): number {
  return 1 + (Math.random() * 2 - 1) * amount;
}

// Am, F, C, E — a slow dark-fantasy exploration progression (root, chord tones).
const EXPLORATION_CHORDS: number[][] = [
  [110.0, 220.0, 261.63, 329.63], // Am
  [87.31, 174.61, 220.0, 261.63], // F
  [130.81, 196.0, 261.63, 329.63], // C
  [82.41, 164.81, 207.65, 246.94] // E
];
// Combat pulse roots (A minor drive).
const COMBAT_ROOTS = [55.0, 55.0, 65.41, 49.0];

class SoundEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private musicGain: GainNode | null = null;
  private sfxGain: GainNode | null = null;
  private ambientStarted = false;
  public muted = false;

  private volumes: SoundVolumes = { ...DEFAULT_VOLUMES };
  private lastSettingsRaw: string | null = null;
  private settingsPoll: number | null = null;

  // Ambience layers (persistent nodes, gain-crossfaded per region)
  private windGain: GainNode | null = null;
  private waterGain: GainNode | null = null;
  private droneGain: GainNode | null = null;
  private birdLevel = 0.4;
  private region: AmbienceRegion = 'forgotten_kingdom';

  // Music scheduler
  private musicTimer: number | null = null;
  private nextChordAt = 0;
  private chordIndex = 0;
  private nextPulseAt = 0;
  private pulseIndex = 0;
  private combatIntensity = 0; // 0 exploration .. 1 full combat
  private combatGain: GainNode | null = null;
  private exploreGain: GainNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;
  private footstepSide = 0;

  constructor() {
    this.refreshSettingsFromStorage();
  }

  // --- Settings / volumes --------------------------------------------------

  /** Re-read `eo-settings` defensively; safe when storage is unavailable. */
  public refreshSettingsFromStorage(): SoundVolumes {
    try {
      const raw = window.localStorage?.getItem(SETTINGS_KEY) ?? null;
      if (raw === this.lastSettingsRaw) return this.getVolumes();
      this.lastSettingsRaw = raw;
      if (!raw) return this.getVolumes();
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return this.getVolumes();
      const s = parsed as Record<string, unknown>;
      this.volumes = {
        master: clamp01(s.masterVolume, this.volumes.master),
        music: clamp01(s.musicVolume, this.volumes.music),
        sfx: clamp01(s.sfxVolume, this.volumes.sfx)
      };
      if (typeof s.muted === 'boolean') this.muted = s.muted;
      this.applyVolumes();
    } catch {
      /* private mode / corrupt JSON: keep current volumes */
    }
    return this.getVolumes();
  }

  public getVolumes(): SoundVolumes {
    return { ...this.volumes };
  }

  /** Apply (and persist into `eo-settings`, preserving other keys). */
  public setVolumes(partial: Partial<SoundVolumes>): SoundVolumes {
    this.volumes = {
      master: clamp01(partial.master, this.volumes.master),
      music: clamp01(partial.music, this.volumes.music),
      sfx: clamp01(partial.sfx, this.volumes.sfx)
    };
    this.applyVolumes();
    try {
      const raw = window.localStorage?.getItem(SETTINGS_KEY);
      let parsed: Record<string, unknown> = {};
      if (raw) {
        try {
          const v: unknown = JSON.parse(raw);
          if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
            parsed = v as Record<string, unknown>;
          }
        } catch {
          parsed = {};
        }
      }
      parsed.masterVolume = this.volumes.master;
      parsed.musicVolume = this.volumes.music;
      parsed.sfxVolume = this.volumes.sfx;
      const next = JSON.stringify(parsed);
      window.localStorage?.setItem(SETTINGS_KEY, next);
      this.lastSettingsRaw = next;
    } catch {
      /* storage unavailable: volumes still apply for this session */
    }
    return this.getVolumes();
  }

  private applyVolumes() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    // Master scaled so default levels match the original engine's loudness.
    this.masterGain?.gain.setTargetAtTime(
      this.muted ? 0 : this.volumes.master * 0.6,
      t,
      0.08
    );
    this.musicGain?.gain.setTargetAtTime(this.volumes.music, t, 0.08);
    this.sfxGain?.gain.setTargetAtTime(this.volumes.sfx, t, 0.08);
  }

  public setMuted(m: boolean) {
    this.muted = m;
    this.applyVolumes();
  }

  // --- Lifecycle -----------------------------------------------------------

  public unlock() {
    try {
      if (!this.ctx) {
        const AudioCtx =
          window.AudioContext ||
          (window as unknown as { webkitAudioContext: typeof AudioContext })
            .webkitAudioContext;
        if (!AudioCtx) return;
        this.ctx = new AudioCtx();
        this.masterGain = this.ctx.createGain();
        this.masterGain.connect(this.ctx.destination);
        this.musicGain = this.ctx.createGain();
        this.musicGain.connect(this.masterGain);
        this.sfxGain = this.ctx.createGain();
        this.sfxGain.connect(this.masterGain);
        this.exploreGain = this.ctx.createGain();
        this.exploreGain.gain.value = 1;
        this.exploreGain.connect(this.musicGain);
        this.combatGain = this.ctx.createGain();
        this.combatGain.gain.value = 0;
        this.combatGain.connect(this.musicGain);
        this.refreshSettingsFromStorage();
        this.applyVolumes();
      }
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      if (!this.ambientStarted) {
        this.ambientStarted = true;
        this.startAmbienceLayers();
        this.startMusicScheduler();
        this.setRegionAmbience(this.region);
        // Pick up settings written by a UI that only touches localStorage.
        this.settingsPoll = window.setInterval(
          () => this.refreshSettingsFromStorage(),
          2000
        );
      }
    } catch {
      /* audio unavailable: game stays silent, never crashes */
    }
  }

  private getNoiseBuffer(): AudioBuffer | null {
    if (!this.ctx) return null;
    if (this.noiseBuffer) return this.noiseBuffer;
    const len = this.ctx.sampleRate * 2;
    const buffer = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      // Slightly pink-ish noise: softer than white for wind/water/steps.
      const white = Math.random() * 2 - 1;
      last = last * 0.72 + white * 0.28;
      data[i] = last * 2.4;
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private loopedNoise(filterType: BiquadFilterType, freq: number, q: number) {
    if (!this.ctx || !this.musicGain) return null;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return null;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = this.ctx.createGain();
    gain.gain.value = 0;
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.musicGain);
    src.start();
    return { src, filter, gain };
  }

  private startAmbienceLayers() {
    if (!this.ctx || !this.musicGain) return;
    const now = this.ctx.currentTime;

    // Wind: band-passed noise with slow LFO on filter + gain.
    const wind = this.loopedNoise('bandpass', 420, 0.6);
    if (wind) {
      this.windGain = wind.gain;
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.07;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 160;
      lfo.connect(lfoGain);
      lfoGain.connect(wind.filter.frequency);
      lfo.start();
    }

    // Water: low-passed noise, slower swell.
    const water = this.loopedNoise('lowpass', 640, 0.4);
    if (water) {
      this.waterGain = water.gain;
      const lfo = this.ctx.createOscillator();
      lfo.frequency.value = 0.11;
      const lfoGain = this.ctx.createGain();
      lfoGain.gain.value = 180;
      lfo.connect(lfoGain);
      lfoGain.connect(water.filter.frequency);
      lfo.start();
    }

    // Ruins drone: detuned low sines through a dark filter (the original
    // engine's ambient bed, now one crossfaded layer among several).
    const droneFilter = this.ctx.createBiquadFilter();
    droneFilter.type = 'lowpass';
    droneFilter.frequency.setValueAtTime(190, now);
    this.droneGain = this.ctx.createGain();
    this.droneGain.gain.value = 0;
    droneFilter.connect(this.droneGain);
    this.droneGain.connect(this.musicGain);
    for (const [type, freq] of [
      ['sine', 55],
      ['triangle', 82.41],
      ['sine', 110.3]
    ] as [OscillatorType, number][]) {
      const osc = this.ctx.createOscillator();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      osc.connect(droneFilter);
      osc.start();
    }
  }

  /**
   * Crossfade ambience layers for a region. Safe to call every frame-ish
   * (only acts on change) and before unlock (applied once audio starts).
   */
  public setRegionAmbience(region: AmbienceRegion) {
    this.region = region;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const mix: Record<AmbienceRegion, { wind: number; water: number; drone: number; birds: number }> = {
      forgotten_kingdom: { wind: 0.05, water: 0.012, drone: 0.05, birds: 0.5 },
      whispering_forest: { wind: 0.035, water: 0.04, drone: 0.025, birds: 1 },
      sunken_ruins: { wind: 0.025, water: 0.075, drone: 0.11, birds: 0 },
      menu: { wind: 0.03, water: 0.01, drone: 0.07, birds: 0.15 }
    };
    const m = mix[region] ?? mix.forgotten_kingdom;
    this.windGain?.gain.setTargetAtTime(m.wind, t, 1.6);
    this.waterGain?.gain.setTargetAtTime(m.water, t, 1.6);
    this.droneGain?.gain.setTargetAtTime(m.drone, t, 1.6);
    this.birdLevel = m.birds;
  }

  /**
   * Exploration <-> combat music crossfade. Accepts 0..1 intensity or a
   * boolean. Combat adds a driving low pulse + drum under the pad.
   */
  public setCombatIntensity(intensity: number | boolean) {
    const target =
      typeof intensity === 'boolean' ? (intensity ? 1 : 0) : clamp01(intensity, 0);
    this.combatIntensity = target;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.combatGain?.gain.setTargetAtTime(target, t, 0.9);
    this.exploreGain?.gain.setTargetAtTime(1 - target * 0.45, t, 0.9);
  }

  public setCombatMode(on: boolean) {
    this.setCombatIntensity(on);
  }

  // --- Music scheduler -----------------------------------------------------

  private startMusicScheduler() {
    if (!this.ctx || this.musicTimer !== null) return;
    this.nextChordAt = this.ctx.currentTime + 0.1;
    this.nextPulseAt = this.ctx.currentTime + 0.1;
    this.musicTimer = window.setInterval(() => this.scheduleMusic(), 240);
  }

  private scheduleMusic() {
    if (!this.ctx || this.muted) {
      // Keep the schedule anchored so unmuting doesn't burst-schedule.
      if (this.ctx) {
        this.nextChordAt = Math.max(this.nextChordAt, this.ctx.currentTime + 0.1);
        this.nextPulseAt = Math.max(this.nextPulseAt, this.ctx.currentTime + 0.1);
      }
      return;
    }
    const ahead = this.ctx.currentTime + 0.7;

    // Exploration pad: one slow chord every ~5.2s.
    while (this.nextChordAt < ahead) {
      this.playPadChord(EXPLORATION_CHORDS[this.chordIndex % EXPLORATION_CHORDS.length], this.nextChordAt);
      this.chordIndex += 1;
      this.nextChordAt += 5.2;
    }

    // Combat pulse: eighth notes at ~112bpm, only audible via combatGain.
    while (this.nextPulseAt < ahead) {
      if (this.combatIntensity > 0.02) {
        const root = COMBAT_ROOTS[Math.floor(this.pulseIndex / 8) % COMBAT_ROOTS.length];
        const accent = this.pulseIndex % 4 === 0;
        this.playPulseNote(root * (this.pulseIndex % 8 === 6 ? 1.5 : 1), this.nextPulseAt, accent);
        if (this.pulseIndex % 8 === 0) this.playDrum(this.nextPulseAt, 0.5);
        if (this.pulseIndex % 8 === 4) this.playDrum(this.nextPulseAt, 0.32);
      }
      this.pulseIndex += 1;
      this.nextPulseAt += 60 / 112 / 2;
    }

    // Sparse birdsong where the region calls for it (not in combat).
    if (
      this.birdLevel > 0 &&
      this.combatIntensity < 0.4 &&
      Math.random() < 0.16 * this.birdLevel
    ) {
      this.playBirdChirp();
    }
    // Occasional distant bell in the ruins.
    if (this.region === 'sunken_ruins' && Math.random() < 0.012) {
      this.tone(392 * jitter(0.01), 391, 2.4, 'sine', 0.05, 'music');
      this.tone(587, 586, 1.8, 'sine', 0.025, 'music');
    }
  }

  private playPadChord(freqs: number[], at: number) {
    if (!this.ctx || !this.exploreGain) return;
    for (const freq of freqs) {
      for (const detune of [-4, 4]) {
        const osc = this.ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, at);
        osc.detune.setValueAtTime(detune, at);
        const filter = this.ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.setValueAtTime(720, at);
        const gain = this.ctx.createGain();
        gain.gain.setValueAtTime(0, at);
        gain.gain.linearRampToValueAtTime(0.028, at + 1.6);
        gain.gain.setValueAtTime(0.028, at + 3.8);
        gain.gain.linearRampToValueAtTime(0, at + 5.6);
        osc.connect(filter);
        filter.connect(gain);
        gain.connect(this.exploreGain);
        osc.start(at);
        osc.stop(at + 5.7);
      }
    }
  }

  private playPulseNote(freq: number, at: number, accent: boolean) {
    if (!this.ctx || !this.combatGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(freq * 2, at);
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(accent ? 520 : 380, at);
    filter.frequency.exponentialRampToValueAtTime(140, at + 0.22);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(accent ? 0.16 : 0.1, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.24);
    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.combatGain);
    osc.start(at);
    osc.stop(at + 0.26);
  }

  private playDrum(at: number, vol: number) {
    if (!this.ctx || !this.combatGain) return;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(96, at);
    osc.frequency.exponentialRampToValueAtTime(42, at + 0.28);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol * 0.5, at);
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.32);
    osc.connect(gain);
    gain.connect(this.combatGain);
    osc.start(at);
    osc.stop(at + 0.34);
  }

  private playBirdChirp() {
    if (!this.ctx || !this.musicGain || this.muted) return;
    const now = this.ctx.currentTime;
    const base = (2400 + Math.random() * 1400) * jitter(0.05);
    const chirps = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < chirps; i++) {
      const at = now + i * (0.11 + Math.random() * 0.05);
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(base, at);
      osc.frequency.exponentialRampToValueAtTime(base * (1.25 + Math.random() * 0.3), at + 0.05);
      osc.frequency.exponentialRampToValueAtTime(base * 0.9, at + 0.09);
      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0, at);
      gain.gain.linearRampToValueAtTime(0.022 * this.birdLevel, at + 0.02);
      gain.gain.linearRampToValueAtTime(0, at + 0.1);
      osc.connect(gain);
      gain.connect(this.musicGain);
      osc.start(at);
      osc.stop(at + 0.12);
    }
  }

  // --- SFX primitives ------------------------------------------------------

  private tone(
    freq: number,
    endFreq: number,
    dur: number,
    type: OscillatorType,
    vol: number,
    bus: 'sfx' | 'music' = 'sfx',
    delaySec = 0
  ) {
    const out = bus === 'music' ? this.musicGain : this.sfxGain;
    if (this.muted || !this.ctx || !out) return;
    const now = this.ctx.currentTime + delaySec;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(Math.max(20, freq), now);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, endFreq), now + dur);
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(gain);
    gain.connect(out);
    osc.start(now);
    osc.stop(now + dur + 0.02);
  }

  private noiseBurst(
    dur: number,
    filterType: BiquadFilterType,
    freq: number,
    endFreq: number,
    vol: number,
    q = 0.8
  ) {
    if (this.muted || !this.ctx || !this.sfxGain) return;
    const buffer = this.getNoiseBuffer();
    if (!buffer) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = buffer;
    src.playbackRate.value = jitter(0.15);
    const filter = this.ctx.createBiquadFilter();
    filter.type = filterType;
    filter.frequency.setValueAtTime(freq, now);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + dur);
    filter.Q.value = q;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(vol, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.sfxGain);
    src.start(now, Math.random() * 1.2);
    src.stop(now + dur + 0.02);
  }

  // --- Game SFX (original API, with variation) -----------------------------

  public playSwing(heavy = false) {
    const p = jitter(0.08);
    this.noiseBurst(heavy ? 0.3 : 0.18, 'bandpass', (heavy ? 900 : 1400) * p, 240, heavy ? 0.2 : 0.13, 1.4);
    this.tone((heavy ? 180 : 280) * p, heavy ? 55 : 95, heavy ? 0.28 : 0.16, 'sawtooth', heavy ? 0.1 : 0.06);
  }

  public playCast() {
    const p = jitter(0.04);
    this.tone(420 * p, 880 * p, 0.28, 'sine', 0.16);
    this.tone(630 * p, 1260 * p, 0.22, 'triangle', 0.09);
    this.noiseBurst(0.24, 'highpass', 2400, 4200, 0.03);
  }

  public playHit(crit = false) {
    const p = jitter(0.1);
    this.noiseBurst(crit ? 0.22 : 0.13, 'lowpass', crit ? 1600 : 1100, 180, crit ? 0.26 : 0.17);
    this.tone((crit ? 220 : 140) * p, 45, crit ? 0.35 : 0.18, 'square', crit ? 0.2 : 0.13);
    if (crit) {
      this.tone(520, 260, 0.4, 'triangle', 0.18);
      this.tone(1046, 880, 0.3, 'sine', 0.1);
    }
  }

  public playParry() {
    const p = jitter(0.03);
    this.tone(920 * p, 640, 0.22, 'triangle', 0.24);
    this.tone(1480 * p, 1100, 0.18, 'sine', 0.17);
    this.noiseBurst(0.09, 'highpass', 3600, 5200, 0.06);
  }

  public playDodge() {
    this.noiseBurst(0.2, 'bandpass', 700 * jitter(0.1), 220, 0.11, 1.1);
    this.tone(210, 85, 0.18, 'sine', 0.08);
  }

  public playFootstep(surface: 'grass' | 'stone' | 'water' | 'wood' = 'grass', running = false) {
    this.footstepSide = 1 - this.footstepSide;
    const sidePitch = this.footstepSide === 0 ? 0.94 : 1.06;
    const vol = running ? 0.11 : 0.075;
    switch (surface) {
      case 'stone':
        this.noiseBurst(0.09, 'bandpass', 480 * sidePitch * jitter(0.08), 160, vol, 1.6);
        this.tone(88 * sidePitch, 52, 0.08, 'sine', vol * 0.7);
        break;
      case 'water':
        this.noiseBurst(0.22, 'bandpass', 900 * sidePitch, 380, vol * 1.1, 0.7);
        break;
      case 'wood':
        this.tone(150 * sidePitch * jitter(0.05), 92, 0.1, 'triangle', vol);
        this.noiseBurst(0.06, 'bandpass', 1100, 500, vol * 0.5, 2);
        break;
      default: // grass / earth
        this.noiseBurst(0.11, 'lowpass', 520 * sidePitch * jitter(0.1), 140, vol);
    }
  }

  public playUiClick() {
    this.tone(660 * jitter(0.02), 540, 0.07, 'triangle', 0.1);
  }

  public playUiHover() {
    this.tone(880, 820, 0.045, 'sine', 0.035);
  }

  public playUiConfirm() {
    this.tone(523.25, 523.25, 0.14, 'triangle', 0.12);
    this.tone(783.99, 783.99, 0.2, 'triangle', 0.12, 'sfx', 0.07);
  }

  public playUiBack() {
    this.tone(440, 392, 0.12, 'triangle', 0.09);
  }

  public playLoot(rarity: 'common' | 'uncommon' | 'rare' | 'epic' | 'legendary' = 'common') {
    const base = { common: 523.25, uncommon: 587.33, rare: 659.25, epic: 783.99, legendary: 880 }[rarity];
    this.tone(base, base * 1.01, 0.32, 'sine', 0.14);
    this.tone(base * 1.5, base * 1.51, 0.42, 'sine', 0.11, 'sfx', 0.09);
    if (rarity === 'epic' || rarity === 'legendary') {
      this.tone(base * 2, base * 2.01, 0.55, 'triangle', 0.1, 'sfx', 0.18);
    }
  }

  public playPlayerHurt() {
    this.tone(196 * jitter(0.06), 98, 0.22, 'sawtooth', 0.14);
    this.noiseBurst(0.14, 'lowpass', 800, 160, 0.14);
  }

  public playShrine() {
    const notes = [293.66, 440, 587.33, 880];
    notes.forEach((n, i) => {
      this.tone(n, n * 1.01, 0.7, 'sine', 0.15, 'sfx', i * 0.085);
    });
  }

  public playEternalBond() {
    const notes = [329.63, 493.88, 659.25, 987.77];
    notes.forEach((n, i) => {
      this.tone(n, n * 1.02, 0.9, 'triangle', 0.16, 'sfx', i * 0.07);
    });
    this.noiseBurst(0.7, 'bandpass', 1200, 2600, 0.05, 2.2);
  }

  public playBossIntro() {
    this.setCombatIntensity(1);
    this.tone(73.42, 55, 1.4, 'sawtooth', 0.24);
    this.tone(110, 82.41, 1.4, 'triangle', 0.18);
    this.noiseBurst(1.1, 'lowpass', 420, 90, 0.16);
  }

  // --- v3 cues -------------------------------------------------------
  public playFlask() {
    this.noiseBurst(0.35, 'bandpass', 900, 1600, 0.06, 2);
    this.tone(523.25, 783.99, 0.4, 'sine', 0.1, 'sfx', 0.12);
  }
  public playBondHeal() {
    [392, 587.33, 783.99, 1174.66].forEach((n, i) =>
      this.tone(n, n * 1.01, 0.8, 'triangle', 0.14, 'sfx', i * 0.06));
    this.noiseBurst(0.6, 'bandpass', 1400, 2800, 0.045, 2.2);
  }
  public playPing() {
    this.tone(1046.5, 1046.5, 0.22, 'sine', 0.12);
    this.tone(1567.98, 1567.98, 0.3, 'sine', 0.08, 'sfx', 0.09);
  }
  public playPuzzle(solved = false) {
    const notes = solved ? [440, 554.37, 659.25, 880] : [440, 659.25];
    notes.forEach((n, i) => this.tone(n, n, 0.5, 'triangle', 0.12, 'sfx', i * 0.08));
  }
  public playBossPhase() {
    this.tone(98, 49, 0.9, 'sawtooth', 0.2);
    this.noiseBurst(0.7, 'lowpass', 900, 120, 0.16);
  }
  public playExhausted() {
    this.noiseBurst(0.3, 'bandpass', 500, 240, 0.07, 1.2);
  }

  public playBossVictory() {
    this.setCombatIntensity(0);
    const chord = [261.63, 329.63, 392.0, 523.25, 659.25];
    chord.forEach((n, i) => {
      this.tone(n, n, 1.3, 'triangle', 0.18, 'sfx', i * 0.11);
    });
  }
}

export const soundEngine = new SoundEngine();

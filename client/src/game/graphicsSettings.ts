export type GraphicsQualityMode = 'auto' | 'ultra' | 'high' | 'medium' | 'low';

export interface ResolvedGraphicsProfile {
  mode: Exclude<GraphicsQualityMode, 'auto'>;
  maxWidth: number;
  maxHeight: number;
  maxDpr: number;
  shadowsEnabled: boolean;
  shadowMapSize: number;
  bloomEnabled: boolean;
  antialias: boolean;
  maxParticles: number;
  vegetationDensity: number; // 0.45 .. 1.0
  enemyDrawDistance: number;
  isMobile: boolean;
  isIOS: boolean;
  // --- Additive premium-v2 fields (existing callers may ignore them) ---
  /** True when the user picked 'auto': runtime adaptive scaling is allowed. */
  adaptive: boolean;
  /** ACES exposure the world builder applies for this preset. */
  toneMappingExposure: number;
  /** HDRI environment reflection intensity for this preset. */
  envMapIntensity: number;
  /** Multiplier on region fog density (lower presets fog in sooner to hide pop-in). */
  fogDensityScale: number;
  /** Half-extent (world units) of the directional shadow camera around the player. */
  shadowCameraExtent: number;
  /** Texture anisotropy for terrain/road PBR maps. */
  anisotropy: number;
  /** Hard cap on dynamic point lights (shrines + hero candles) for this preset. */
  maxPointLights: number;
  /** Rain streak particle budget for this preset. */
  rainParticleCount: number;
  /** Instanced background-tree budget multiplier (hero trees use vegetationDensity). */
  backdropDensity: number;
}

export interface UserSettings {
  quality: GraphicsQualityMode;
  mouseSensitivity: number; // 0.4 .. 2.2
  muted: boolean;
}

const SETTINGS_KEY = 'eternal_oath_settings_v1';
const QUALITY_MODES: GraphicsQualityMode[] = ['auto', 'ultra', 'high', 'medium', 'low'];

export function detectDeviceCapabilities(): { isMobile: boolean; isIOS: boolean; isAndroid: boolean; tier: 'low' | 'medium' | 'high' } {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isMobile = isIOS || isAndroid || (navigator.maxTouchPoints > 1 && window.innerWidth < 1024);

  if (isIOS) {
    // iOS Safari exposes no deviceMemory and has strict WebGL memory limits;
    // stay conservative in auto mode (users can still force a higher preset).
    return { isMobile: true, isIOS: true, isAndroid: false, tier: 'low' };
  }
  if (isAndroid) {
    const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
    const cores = navigator.hardwareConcurrency ?? 4;
    const tier = mem >= 8 && cores >= 8 ? 'high' : mem >= 6 && cores >= 6 ? 'medium' : 'low';
    return { isMobile: true, isIOS: false, isAndroid: true, tier };
  }
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 8;
  return {
    // Touch + small screen (tablet/emulator/hybrid) counts as mobile;
    // previously this computed value was discarded and hardcoded false.
    isMobile,
    isIOS: false,
    isAndroid: false,
    tier: isMobile ? 'low' : mem >= 8 && cores >= 6 ? 'high' : 'medium'
  };
}

export function loadUserSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserSettings>;
      const quality =
        parsed.quality && QUALITY_MODES.includes(parsed.quality) ? parsed.quality : 'auto';
      const sensitivity =
        typeof parsed.mouseSensitivity === 'number' && Number.isFinite(parsed.mouseSensitivity)
          ? Math.max(0.4, Math.min(2.2, parsed.mouseSensitivity))
          : 1.0;
      return { quality, mouseSensitivity: sensitivity, muted: Boolean(parsed.muted) };
    }
  } catch {
    // ignore
  }
  return { quality: 'auto', mouseSensitivity: 1.0, muted: false };
}

export function saveUserSettings(s: UserSettings) {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // ignore
  }
}

export function resolveGraphicsProfile(mode: GraphicsQualityMode): ResolvedGraphicsProfile {
  const caps = detectDeviceCapabilities();
  const adaptive = mode === 'auto';
  const effective: Exclude<GraphicsQualityMode, 'auto'> = adaptive
    ? caps.isMobile
      ? caps.tier === 'high'
        ? 'high'
        : caps.tier === 'medium'
          ? 'medium'
          : 'low'
      : caps.tier === 'high'
        ? 'ultra'
        : 'high'
    : mode;

  const base = { adaptive, isMobile: caps.isMobile, isIOS: caps.isIOS };

  if (effective === 'ultra') {
    return {
      ...base,
      mode: 'ultra',
      maxWidth: 1920,
      maxHeight: 1080,
      maxDpr: caps.isMobile ? 1.25 : 1.5,
      shadowsEnabled: true,
      shadowMapSize: caps.isMobile ? 1024 : 2048,
      bloomEnabled: !caps.isIOS,
      antialias: true,
      maxParticles: 720,
      vegetationDensity: 1.0,
      enemyDrawDistance: 160,
      toneMappingExposure: 1.08,
      envMapIntensity: caps.isMobile ? 0.4 : 0.55,
      fogDensityScale: 0.92,
      shadowCameraExtent: caps.isMobile ? 58 : 78,
      anisotropy: caps.isMobile ? 4 : 8,
      maxPointLights: 9,
      rainParticleCount: caps.isMobile ? 320 : 640,
      backdropDensity: 1.0
    };
  }
  if (effective === 'high') {
    return {
      ...base,
      mode: 'high',
      maxWidth: 1920,
      maxHeight: 1080,
      maxDpr: caps.isMobile ? 1.15 : 1.25,
      shadowsEnabled: true,
      shadowMapSize: caps.isMobile ? 1024 : 1536,
      bloomEnabled: !caps.isIOS,
      antialias: true,
      maxParticles: 520,
      vegetationDensity: 0.85,
      enemyDrawDistance: 135,
      toneMappingExposure: 1.08,
      envMapIntensity: caps.isMobile ? 0.38 : 0.5,
      fogDensityScale: 1.0,
      shadowCameraExtent: caps.isMobile ? 52 : 68,
      anisotropy: 4,
      maxPointLights: 8,
      rainParticleCount: caps.isMobile ? 260 : 520,
      backdropDensity: 0.8
    };
  }
  if (effective === 'medium') {
    return {
      ...base,
      mode: 'medium',
      maxWidth: 1600,
      maxHeight: 900,
      maxDpr: caps.isMobile ? 1.0 : 1.15,
      shadowsEnabled: !caps.isIOS,
      shadowMapSize: 1024,
      bloomEnabled: !caps.isMobile,
      antialias: true,
      maxParticles: 320,
      vegetationDensity: 0.65,
      enemyDrawDistance: 105,
      toneMappingExposure: 1.05,
      envMapIntensity: 0.38,
      fogDensityScale: 1.08,
      shadowCameraExtent: 48,
      anisotropy: 2,
      maxPointLights: 6,
      rainParticleCount: caps.isMobile ? 200 : 380,
      backdropDensity: 0.55
    };
  }
  // Low (1280x720 desktop or optimized mobile/iOS): no shadow pass, no bloom,
  // fog closes in sooner so the shorter draw distances stay hidden.
  return {
    ...base,
    mode: 'low',
    maxWidth: 1280,
    maxHeight: 720,
    maxDpr: 1.0,
    shadowsEnabled: false,
    shadowMapSize: 512,
    bloomEnabled: false,
    antialias: !caps.isMobile,
    maxParticles: 170,
    vegetationDensity: 0.45,
    enemyDrawDistance: 80,
    toneMappingExposure: 1.14, // v3: Low spawn ground was muddy/dark
    envMapIntensity: 0.32,
    fogDensityScale: 1.06,
    shadowCameraExtent: 40,
    anisotropy: 1,
    maxPointLights: 5,
    rainParticleCount: 160,
    backdropDensity: 0.35
  };
}

/**
 * Runtime adaptive-quality controller for 'auto' mode.
 *
 * Feed it frame dt (seconds) once per frame; it returns a quality scale in
 * [0.4, 1] that callers map onto cheap-to-toggle costs (particle draw ranges,
 * rain count, shadow-map update cadence, cloud visibility). It deliberately
 * does NOT touch pixel ratio / render-target size: those need composer
 * cooperation and cause visible hitches when changed mid-frame.
 *
 * Hysteresis: downgrades require ~1.2s of sustained slow frames, upgrades
 * require ~4s of sustained headroom, and changes are rate-limited by a
 * cooldown, so the scale cannot oscillate.
 */
export class AdaptiveQualityController {
  private emaFrameMs = 16.7;
  private slowTime = 0;
  private fastTime = 0;
  private cooldown = 0;
  private scale = 1;
  private readonly enabled: boolean;

  constructor(enabled: boolean) {
    this.enabled = enabled;
  }

  public get currentScale(): number {
    return this.scale;
  }

  /** Returns the current quality scale (1 = full preset quality). */
  public sample(dtSeconds: number): number {
    if (!this.enabled || !(dtSeconds > 0)) return this.scale;
    // Ignore tab-switch / hitch spikes: a single 200ms frame is not a trend.
    const frameMs = Math.min(dtSeconds * 1000, 50);
    this.emaFrameMs += (frameMs - this.emaFrameMs) * 0.05;
    this.cooldown = Math.max(0, this.cooldown - dtSeconds);

    if (this.emaFrameMs > 21) {
      // Sustained below ~47fps: step down.
      this.slowTime += dtSeconds;
      this.fastTime = 0;
    } else if (this.emaFrameMs < 13.5) {
      // Sustained above ~74fps: there is headroom to step back up.
      this.fastTime += dtSeconds;
      this.slowTime = 0;
    } else {
      this.slowTime = 0;
      this.fastTime = 0;
    }

    if (this.cooldown <= 0 && this.slowTime > 1.2 && this.scale > 0.4) {
      this.scale = Math.max(0.4, this.scale - 0.15);
      this.slowTime = 0;
      this.cooldown = 2.5;
    } else if (this.cooldown <= 0 && this.fastTime > 4 && this.scale < 1) {
      this.scale = Math.min(1, this.scale + 0.15);
      this.fastTime = 0;
      this.cooldown = 4;
    }
    return this.scale;
  }
}

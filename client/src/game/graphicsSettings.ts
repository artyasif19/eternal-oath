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
}

export interface UserSettings {
  quality: GraphicsQualityMode;
  mouseSensitivity: number; // 0.4 .. 2.2
  muted: boolean;
}

const SETTINGS_KEY = 'eternal_oath_settings_v1';

export function detectDeviceCapabilities(): { isMobile: boolean; isIOS: boolean; isAndroid: boolean; tier: 'low' | 'medium' | 'high' } {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isAndroid = /Android/i.test(ua);
  const isMobile = isIOS || isAndroid || (navigator.maxTouchPoints > 1 && window.innerWidth < 1024);

  if (isIOS) {
    return { isMobile: true, isIOS: true, isAndroid: false, tier: 'low' };
  }
  if (isAndroid) {
    const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 4;
    const cores = navigator.hardwareConcurrency ?? 4;
    return { isMobile: true, isIOS: false, isAndroid: true, tier: mem >= 6 && cores >= 6 ? 'medium' : 'low' };
  }
  const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory ?? 8;
  const cores = navigator.hardwareConcurrency ?? 8;
  return {
    isMobile: false,
    isIOS: false,
    isAndroid: false,
    tier: mem >= 8 && cores >= 6 ? 'high' : 'medium'
  };
}

export function loadUserSettings(): UserSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<UserSettings>;
      return {
        quality: parsed.quality || 'auto',
        mouseSensitivity: typeof parsed.mouseSensitivity === 'number' ? parsed.mouseSensitivity : 1.0,
        muted: Boolean(parsed.muted)
      };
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
  const effective: Exclude<GraphicsQualityMode, 'auto'> =
    mode === 'auto'
      ? caps.isMobile
        ? caps.tier === 'medium'
          ? 'medium'
          : 'low'
        : caps.tier === 'high'
        ? 'ultra'
        : 'high'
      : mode;

  if (effective === 'ultra') {
    return {
      mode: 'ultra',
      maxWidth: 1920,
      maxHeight: 1080,
      maxDpr: caps.isMobile ? 1.25 : 1.5,
      shadowsEnabled: true,
      shadowMapSize: caps.isMobile ? 1024 : 2048,
      bloomEnabled: !caps.isIOS,
      antialias: true,
      maxParticles: 650,
      vegetationDensity: 1.0,
      enemyDrawDistance: 160,
      isMobile: caps.isMobile,
      isIOS: caps.isIOS
    };
  }
  if (effective === 'high') {
    return {
      mode: 'high',
      maxWidth: 1920,
      maxHeight: 1080,
      maxDpr: caps.isMobile ? 1.15 : 1.25,
      shadowsEnabled: true,
      shadowMapSize: 1024,
      bloomEnabled: !caps.isIOS,
      antialias: true,
      maxParticles: 450,
      vegetationDensity: 0.85,
      enemyDrawDistance: 135,
      isMobile: caps.isMobile,
      isIOS: caps.isIOS
    };
  }
  if (effective === 'medium') {
    return {
      mode: 'medium',
      maxWidth: 1600,
      maxHeight: 900,
      maxDpr: caps.isMobile ? 1.0 : 1.15,
      shadowsEnabled: !caps.isIOS,
      shadowMapSize: 1024,
      bloomEnabled: !caps.isMobile,
      antialias: true,
      maxParticles: 280,
      vegetationDensity: 0.65,
      enemyDrawDistance: 105,
      isMobile: caps.isMobile,
      isIOS: caps.isIOS
    };
  }
  // Low (1280x720 desktop or optimized mobile/iOS)
  return {
    mode: 'low',
    maxWidth: 1280,
    maxHeight: 720,
    maxDpr: 1.0,
    shadowsEnabled: false,
    shadowMapSize: 512,
    bloomEnabled: false,
    antialias: !caps.isMobile,
    maxParticles: 150,
    vegetationDensity: 0.45,
    enemyDrawDistance: 80,
    isMobile: caps.isMobile,
    isIOS: caps.isIOS
  };
}

import {
  ArmorId,
  BossId,
  ClassId,
  EnemyType,
  PlayerStats,
  WeaponId
} from './types.js';

export interface ClassDef {
  id: ClassId;
  name: string;
  title: string;
  description: string;
  startingWeapon: WeaponId;
  startingArmor: ArmorId;
  baseStats: PlayerStats;
  specialName: string;
  specialDesc: string;
  specialCooldown: number;
  specialManaCost: number;
}

export const CLASSES: Record<ClassId, ClassDef> = {
  knight: {
    id: 'knight',
    name: 'Knight',
    title: 'Vanguard of the Silver Oath',
    description: 'Balanced sword-and-shield defender with high poise, sturdy vitality, and heavy guard resilience.',
    startingWeapon: 'longsword',
    startingArmor: 'oathkeeper',
    baseStats: { vigor: 14, strength: 13, dexterity: 10, intelligence: 8 },
    specialName: 'Aegis Shockwave',
    specialDesc: 'Slam the oath-blade forward, dealing heavy stagger and granting brief guard poise.',
    specialCooldown: 9,
    specialManaCost: 22
  },
  warrior: {
    id: 'warrior',
    name: 'Warrior',
    title: 'Breaker of Cursed Crowns',
    description: 'Relentless greatsword champion excelling at sweeping arcs and shattering enemy posture.',
    startingWeapon: 'greatsword',
    startingArmor: 'ashen_plate',
    baseStats: { vigor: 15, strength: 16, dexterity: 9, intelligence: 6 },
    specialName: 'Earthshatter Cleave',
    specialDesc: 'Leap and slam your blade into the earth, unleashing a crimson shockwave.',
    specialCooldown: 10,
    specialManaCost: 24
  },
  mage: {
    id: 'mage',
    name: 'Mage',
    title: 'Starweaver of Sunken Lore',
    description: 'Arcane scholar channeling lunar bolts and devastating astral comets from afar.',
    startingWeapon: 'magic_staff',
    startingArmor: 'royal_vestments',
    baseStats: { vigor: 10, strength: 7, dexterity: 11, intelligence: 17 },
    specialName: 'Astral Comet',
    specialDesc: 'Conjure a piercing star-comet that detonates on impact in a wide arcane blast.',
    specialCooldown: 8,
    specialManaCost: 28
  },
  assassin: {
    id: 'assassin',
    name: 'Assassin',
    title: 'Blade of the Whispering Veil',
    description: 'Swift twin-dagger duelist with lethal critical strikes, agile dodges, and rapid combos.',
    startingWeapon: 'twin_daggers',
    startingArmor: 'shadow_silk',
    baseStats: { vigor: 11, strength: 9, dexterity: 17, intelligence: 9 },
    specialName: 'Phantom Flurry',
    specialDesc: 'Dash forward through shadows, unleashing twin lunar-imbued critical slashes.',
    specialCooldown: 7,
    specialManaCost: 20
  }
};

export interface WeaponDef {
  id: WeaponId;
  name: string;
  category: 'sword' | 'greatsword' | 'daggers' | 'staff' | 'halberd';
  description: string;
  baseDamage: number;
  heavyMultiplier: number;
  staggerDamage: number;
  range: number;
  arcRadians: number;
  lightStamina: number;
  heavyStamina: number;
  attackDuration: number;
  heavyDuration: number;
  scalingStat: keyof PlayerStats;
  trailColor: string;
  isRanged?: boolean;
}

export const WEAPONS: Record<WeaponId, WeaponDef> = {
  longsword: {
    id: 'longsword',
    name: 'Oathkeeper Longsword',
    category: 'sword',
    description: 'Tempered castle steel etched with silver vows. Reliable reach and crisp 3-hit combos.',
    baseDamage: 28,
    heavyMultiplier: 1.65,
    staggerDamage: 22,
    range: 3.1,
    arcRadians: 1.8,
    lightStamina: 14,
    heavyStamina: 26,
    attackDuration: 0.42,
    heavyDuration: 0.65,
    scalingStat: 'strength',
    trailColor: '#d9e7ff'
  },
  greatsword: {
    id: 'greatsword',
    name: 'Ashen Greatsword',
    category: 'greatsword',
    description: 'Massive iron slab forged for shattering shields and felling towering abominations.',
    baseDamage: 44,
    heavyMultiplier: 1.85,
    staggerDamage: 40,
    range: 3.8,
    arcRadians: 2.2,
    lightStamina: 22,
    heavyStamina: 36,
    attackDuration: 0.62,
    heavyDuration: 0.88,
    scalingStat: 'strength',
    trailColor: '#ff9452'
  },
  twin_daggers: {
    id: 'twin_daggers',
    name: 'Nightveil Twin Daggers',
    category: 'daggers',
    description: 'Paired curved obsidian blades enabling blindingly fast strikes and lethal criticals.',
    baseDamage: 22,
    heavyMultiplier: 1.75,
    staggerDamage: 16,
    range: 2.5,
    arcRadians: 1.6,
    lightStamina: 9,
    heavyStamina: 18,
    attackDuration: 0.28,
    heavyDuration: 0.48,
    scalingStat: 'dexterity',
    trailColor: '#a855f7'
  },
  magic_staff: {
    id: 'magic_staff',
    name: 'Starlight Catalyst',
    category: 'staff',
    description: 'Ancient crescent-crowned staff firing bolts of condensed starlight.',
    baseDamage: 26,
    heavyMultiplier: 1.9,
    staggerDamage: 20,
    range: 18,
    arcRadians: 0.9,
    lightStamina: 12,
    heavyStamina: 22,
    attackDuration: 0.45,
    heavyDuration: 0.72,
    scalingStat: 'intelligence',
    trailColor: '#60a5fa',
    isRanged: true
  },
  moonlit_blade: {
    id: 'moonlit_blade',
    name: 'Moonlit Oathblade',
    category: 'sword',
    description: 'Rare relic from the Whispering Forest. Sends a crescent beam with heavy attacks.',
    baseDamage: 38,
    heavyMultiplier: 1.9,
    staggerDamage: 30,
    range: 3.4,
    arcRadians: 2.0,
    lightStamina: 14,
    heavyStamina: 26,
    attackDuration: 0.4,
    heavyDuration: 0.62,
    scalingStat: 'dexterity',
    trailColor: '#67e8f9'
  },
  abyssal_halberd: {
    id: 'abyssal_halberd',
    name: 'Abyssal Halberd',
    category: 'halberd',
    description: 'Long-hafted polearm recovered from the Sunken Ruins with sweeping crowd control.',
    baseDamage: 48,
    heavyMultiplier: 1.85,
    staggerDamage: 42,
    range: 4.3,
    arcRadians: 2.3,
    lightStamina: 20,
    heavyStamina: 34,
    attackDuration: 0.56,
    heavyDuration: 0.82,
    scalingStat: 'strength',
    trailColor: '#c084fc'
  },
  sunfire_staff: {
    id: 'sunfire_staff',
    name: 'Cinderflame Rod',
    category: 'staff',
    description: 'Searing royal catalyst unearthed in the deep catacombs.',
    baseDamage: 39,
    heavyMultiplier: 2.0,
    staggerDamage: 28,
    range: 20,
    arcRadians: 1.0,
    lightStamina: 13,
    heavyStamina: 24,
    attackDuration: 0.42,
    heavyDuration: 0.7,
    scalingStat: 'intelligence',
    trailColor: '#fbbf24',
    isRanged: true
  }
};

export interface ArmorDef {
  id: ArmorId;
  name: string;
  description: string;
  defense: number;
  poiseBonus: number;
  primaryColor: string;
  trimColor: string;
  cloakColor: string;
  metalness: number;
}

export const ARMORS: Record<ArmorId, ArmorDef> = {
  oathkeeper: {
    id: 'oathkeeper',
    name: 'Oathkeeper Plate',
    description: 'Burnished silver-slate armor worn by sworn guardians of the realm.',
    defense: 18,
    poiseBonus: 15,
    primaryColor: '#525b6e',
    trimColor: '#d4af37',
    cloakColor: '#4c1d24',
    metalness: 0.8
  },
  wanderer: {
    id: 'wanderer',
    name: 'Hollowed Wanderer Garb',
    description: 'Weathered leather and chainmail built for long expeditions through cursed lands.',
    defense: 12,
    poiseBonus: 8,
    primaryColor: '#4a3b32',
    trimColor: '#8d7b68',
    cloakColor: '#273036',
    metalness: 0.35
  },
  royal_vestments: {
    id: 'royal_vestments',
    name: 'Astral Scholar Robes',
    description: 'Midnight velvet woven with silver star-thread that amplifies arcane focus.',
    defense: 10,
    poiseBonus: 6,
    primaryColor: '#1e2942',
    trimColor: '#93c5fd',
    cloakColor: '#17153b',
    metalness: 0.25
  },
  shadow_silk: {
    id: 'shadow_silk',
    name: 'Whispering Shroud',
    description: 'Supple raven-dyed lamellar favored by scouts of the Whispering Forest.',
    defense: 13,
    poiseBonus: 10,
    primaryColor: '#22242c',
    trimColor: '#a855f7',
    cloakColor: '#16161d',
    metalness: 0.45
  },
  ashen_plate: {
    id: 'ashen_plate',
    name: 'Ashen Warden Armor',
    description: 'Charred volcanic iron forged in memory of the fallen king’s elite guard.',
    defense: 24,
    poiseBonus: 22,
    primaryColor: '#2b292c',
    trimColor: '#f97316',
    cloakColor: '#2f1512',
    metalness: 0.85
  }
};

export const HAIR_STYLES = [
  'Noble Sweep',
  'Flowing Locks',
  'Twin Braids',
  'Ashen Bob',
  'Crowned Mane'
];

export const HAIR_COLORS = [
  { name: 'Raven Black', hex: '#18181f' },
  { name: 'Silver Ash', hex: '#cbd5e1' },
  { name: 'Chestnut Ember', hex: '#5c3322' },
  { name: 'Moonlit Blonde', hex: '#e2c98d' },
  { name: 'Crimson Dusk', hex: '#7f242c' },
  { name: 'Midnight Violet', hex: '#43386b' }
];

export const SKIN_TONES = [
  { name: 'Porcelain', hex: '#f1d2be' },
  { name: 'Warm Ivory', hex: '#e2b698' },
  { name: 'Sunlit Amber', hex: '#c88f68' },
  { name: 'Bronze Dusk', hex: '#946244' },
  { name: 'Deep Umber', hex: '#5c3b28' }
];

export const FACE_PRESETS = [
  'Serene Resolve',
  'Battle-Scarred',
  'Moon Rune',
  'Fierce Gaze'
];

export interface EnemyDef {
  type: EnemyType;
  name: string;
  maxHp: number;
  maxStagger: number;
  damage: number;
  speed: number;
  aggroRadius: number;
  attackRange: number;
  xpReward: number;
  attackKind: 'melee' | 'lunge' | 'ranged';
  scale: number;
  color: string;
  accentColor: string;
}

export const ENEMY_DEFS: Record<EnemyType, EnemyDef> = {
  corrupted_soldier: {
    type: 'corrupted_soldier',
    name: 'Corrupted Soldier',
    maxHp: 95,
    maxStagger: 45,
    damage: 16,
    speed: 4.1,
    aggroRadius: 15,
    attackRange: 2.3,
    xpReward: 45,
    attackKind: 'melee',
    scale: 1.0,
    color: '#4c4640',
    accentColor: '#d97706'
  },
  skeleton_warrior: {
    type: 'skeleton_warrior',
    name: 'Skeleton Warrior',
    maxHp: 75,
    maxStagger: 35,
    damage: 15,
    speed: 4.5,
    aggroRadius: 16,
    attackRange: 2.2,
    xpReward: 40,
    attackKind: 'melee',
    scale: 0.96,
    color: '#d6d3c9',
    accentColor: '#38bdf8'
  },
  cursed_knight: {
    type: 'cursed_knight',
    name: 'Cursed Knight',
    maxHp: 175,
    maxStagger: 75,
    damage: 25,
    speed: 3.8,
    aggroRadius: 17,
    attackRange: 2.8,
    xpReward: 95,
    attackKind: 'melee',
    scale: 1.18,
    color: '#2c303a',
    accentColor: '#ef4444'
  },
  shadow_wolf: {
    type: 'shadow_wolf',
    name: 'Shadow Wolf',
    maxHp: 88,
    maxStagger: 40,
    damage: 18,
    speed: 6.4,
    aggroRadius: 20,
    attackRange: 2.5,
    xpReward: 55,
    attackKind: 'lunge',
    scale: 0.95,
    color: '#1b1d26',
    accentColor: '#a855f7'
  },
  giant_spider: {
    type: 'giant_spider',
    name: 'Duskfang Spider',
    maxHp: 115,
    maxStagger: 50,
    damage: 20,
    speed: 5.0,
    aggroRadius: 18,
    attackRange: 9.0,
    xpReward: 70,
    attackKind: 'ranged',
    scale: 1.15,
    color: '#231f2e',
    accentColor: '#4ade80'
  },
  forest_monster: {
    type: 'forest_monster',
    name: 'Thornbound Stalker',
    maxHp: 190,
    maxStagger: 85,
    damage: 28,
    speed: 3.6,
    aggroRadius: 17,
    attackRange: 3.1,
    xpReward: 110,
    attackKind: 'melee',
    scale: 1.35,
    color: '#2d3b2b',
    accentColor: '#22d3ee'
  }
};

export interface BossDef {
  id: BossId;
  name: string;
  title: string;
  loreIntro: string;
  maxHp: number;
  maxStagger: number;
  damage: number;
  speed: number;
  xpReward: number;
  scale: number;
  primaryColor: string;
  accentColor: string;
  rewardWeapon?: WeaponId;
  rewardArmor?: ArmorId;
}

export const BOSS_DEFS: Record<BossId, BossDef> = {
  ashen_warden: {
    id: 'ashen_warden',
    name: 'The Ashen Warden',
    title: 'Sentinel of the Cinder Gate',
    loreIntro: 'A towering sentinel bound in molten iron rises from the ash, its blazing greatsword humming an ancient lament.',
    maxHp: 920,
    maxStagger: 160,
    damage: 34,
    speed: 4.3,
    xpReward: 450,
    scale: 1.95,
    primaryColor: '#2d2424',
    accentColor: '#fb923c',
    rewardArmor: 'ashen_plate'
  },
  hollow_beast: {
    id: 'hollow_beast',
    name: 'The Hollow Beast',
    title: 'Terror of the Whispering Grove',
    loreIntro: 'Antlered shadows peel apart as the forest itself snarls—an ancient apex predator warped by the curse.',
    maxHp: 1180,
    maxStagger: 180,
    damage: 38,
    speed: 5.6,
    xpReward: 620,
    scale: 2.1,
    primaryColor: '#1c2420',
    accentColor: '#2dd4bf',
    rewardWeapon: 'moonlit_blade'
  },
  queen_of_shadows: {
    id: 'queen_of_shadows',
    name: 'The Queen of Shadows',
    title: 'Sovereign of the Sunken Choir',
    loreIntro: 'Floating above shattered pillars, the veiled queen weaves constellations of dark sorcery against intruders.',
    maxHp: 1350,
    maxStagger: 150,
    damage: 36,
    speed: 4.2,
    xpReward: 780,
    scale: 1.85,
    primaryColor: '#201830',
    accentColor: '#c084fc',
    rewardWeapon: 'sunfire_staff'
  },
  fallen_king: {
    id: 'fallen_king',
    name: 'Malakor, The Fallen King',
    title: 'Architect of the Eternal Curse',
    loreIntro: 'At the heart of the Sunken Throne, the crown that broke the world ignites once more. Two souls must stand as one.',
    maxHp: 1950,
    maxStagger: 220,
    damage: 44,
    speed: 4.7,
    xpReward: 1500,
    scale: 2.35,
    primaryColor: '#181822',
    accentColor: '#f43f5e',
    rewardWeapon: 'abyssal_halberd'
  }
};

export function computeMaxHp(stats: PlayerStats, level: number): number {
  return 100 + (stats.vigor - 10) * 14 + (level - 1) * 8;
}

export function computeMaxStamina(stats: PlayerStats): number {
  return 95 + (stats.dexterity - 10) * 4 + (stats.vigor - 10) * 2;
}

export function computeMaxMana(stats: PlayerStats): number {
  return 55 + (stats.intelligence - 8) * 8;
}

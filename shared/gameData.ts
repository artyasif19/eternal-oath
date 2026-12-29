import {
  ArmorId,
  BootsId,
  BossId,
  ClassId,
  DifficultyId,
  EnemyType,
  GlovesId,
  HelmetId,
  LootRarity,
  PlayerStats,
  RegionId,
  ShieldId,
  WeaponId
} from './types.js';

export const RARITY_COLORS: Record<LootRarity, string> = {
  common: '#cbd5e1',
  uncommon: '#4ade80',
  rare: '#60a5fa',
  epic: '#c084fc',
  legendary: '#fbbf24'
};

export interface ClassDef {
  id: ClassId;
  name: string;
  title: string;
  description: string;
  startingWeapon: WeaponId;
  startingShield: ShieldId;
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
    startingShield: 'knight_shield',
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
    startingShield: 'none',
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
    startingShield: 'none',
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
    startingShield: 'none',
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
  category: 'sword' | 'katana' | 'greatsword' | 'spear' | 'daggers' | 'axe' | 'staff' | 'halberd';
  rarity: LootRarity;
  description: string;
  baseDamage: number;
  heavyMultiplier: number;
  chargedMultiplier: number;
  staggerDamage: number;
  knockback: number;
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
    rarity: 'common',
    description: 'Tempered castle steel etched with silver vows. Reliable reach and crisp 3-hit combos.',
    baseDamage: 28,
    heavyMultiplier: 1.65,
    chargedMultiplier: 2.25,
    staggerDamage: 22,
    knockback: 2.0,
    range: 3.1,
    arcRadians: 1.75,
    lightStamina: 14,
    heavyStamina: 26,
    attackDuration: 0.42,
    heavyDuration: 0.65,
    scalingStat: 'strength',
    trailColor: '#d9e7ff'
  },
  katana: {
    id: 'katana',
    name: 'Moonveil Katana',
    category: 'katana',
    rarity: 'rare',
    description: 'Curved eastern blade forged for razor-quick iaido slashes and bleed-like critical stagger.',
    baseDamage: 33,
    heavyMultiplier: 1.8,
    chargedMultiplier: 2.45,
    staggerDamage: 24,
    knockback: 1.8,
    range: 3.3,
    arcRadians: 1.95,
    lightStamina: 11,
    heavyStamina: 22,
    attackDuration: 0.34,
    heavyDuration: 0.54,
    scalingStat: 'dexterity',
    trailColor: '#7dd3fc'
  },
  greatsword: {
    id: 'greatsword',
    name: 'Ashen Greatsword',
    category: 'greatsword',
    rarity: 'uncommon',
    description: 'Massive iron slab forged for shattering shields and felling towering abominations.',
    baseDamage: 44,
    heavyMultiplier: 1.85,
    chargedMultiplier: 2.6,
    staggerDamage: 42,
    knockback: 4.2,
    range: 3.9,
    arcRadians: 2.15,
    lightStamina: 22,
    heavyStamina: 36,
    attackDuration: 0.62,
    heavyDuration: 0.88,
    scalingStat: 'strength',
    trailColor: '#ff9452'
  },
  spear: {
    id: 'spear',
    name: 'Vanguard Pike',
    category: 'spear',
    rarity: 'uncommon',
    description: 'Long-shafted cavalry spear granting superior thrust reach from behind a raised shield.',
    baseDamage: 32,
    heavyMultiplier: 1.75,
    chargedMultiplier: 2.35,
    staggerDamage: 26,
    knockback: 3.0,
    range: 4.5,
    arcRadians: 1.05,
    lightStamina: 14,
    heavyStamina: 25,
    attackDuration: 0.44,
    heavyDuration: 0.68,
    scalingStat: 'dexterity',
    trailColor: '#fde68a'
  },
  twin_daggers: {
    id: 'twin_daggers',
    name: 'Nightveil Twin Daggers',
    category: 'daggers',
    rarity: 'common',
    description: 'Paired curved obsidian blades enabling blindingly fast strikes and lethal criticals.',
    baseDamage: 23,
    heavyMultiplier: 1.75,
    chargedMultiplier: 2.3,
    staggerDamage: 16,
    knockback: 1.2,
    range: 2.5,
    arcRadians: 1.6,
    lightStamina: 9,
    heavyStamina: 18,
    attackDuration: 0.28,
    heavyDuration: 0.48,
    scalingStat: 'dexterity',
    trailColor: '#a855f7'
  },
  war_axe: {
    id: 'war_axe',
    name: 'Crimson War Axe',
    category: 'axe',
    rarity: 'rare',
    description: 'Double-bitted executioner axe capable of breaking orc and knight guards in two swings.',
    baseDamage: 41,
    heavyMultiplier: 1.9,
    chargedMultiplier: 2.55,
    staggerDamage: 45,
    knockback: 4.0,
    range: 3.4,
    arcRadians: 2.0,
    lightStamina: 19,
    heavyStamina: 33,
    attackDuration: 0.54,
    heavyDuration: 0.78,
    scalingStat: 'strength',
    trailColor: '#f87171'
  },
  magic_staff: {
    id: 'magic_staff',
    name: 'Starlight Catalyst',
    category: 'staff',
    rarity: 'common',
    description: 'Ancient crescent-crowned staff firing bolts of condensed starlight.',
    baseDamage: 27,
    heavyMultiplier: 1.9,
    chargedMultiplier: 2.5,
    staggerDamage: 20,
    knockback: 2.2,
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
    rarity: 'epic',
    description: 'Epic relic from the Whispering Forest. Sends a crescent beam with heavy & charged attacks.',
    baseDamage: 40,
    heavyMultiplier: 1.95,
    chargedMultiplier: 2.65,
    staggerDamage: 32,
    knockback: 3.2,
    range: 3.5,
    arcRadians: 2.0,
    lightStamina: 14,
    heavyStamina: 26,
    attackDuration: 0.39,
    heavyDuration: 0.6,
    scalingStat: 'dexterity',
    trailColor: '#67e8f9'
  },
  abyssal_halberd: {
    id: 'abyssal_halberd',
    name: 'Abyssal Halberd',
    category: 'halberd',
    rarity: 'legendary',
    description: 'Legendary polearm claimed from the Fallen King with sweeping crowd-shattering arcs.',
    baseDamage: 52,
    heavyMultiplier: 1.95,
    chargedMultiplier: 2.75,
    staggerDamage: 48,
    knockback: 4.8,
    range: 4.6,
    arcRadians: 2.35,
    lightStamina: 20,
    heavyStamina: 34,
    attackDuration: 0.54,
    heavyDuration: 0.8,
    scalingStat: 'strength',
    trailColor: '#c084fc'
  },
  sunfire_staff: {
    id: 'sunfire_staff',
    name: 'Cinderflame Rod',
    category: 'staff',
    rarity: 'epic',
    description: 'Searing royal catalyst unearthed in the deep catacombs.',
    baseDamage: 42,
    heavyMultiplier: 2.05,
    chargedMultiplier: 2.7,
    staggerDamage: 28,
    knockback: 2.6,
    range: 20,
    arcRadians: 1.0,
    lightStamina: 13,
    heavyStamina: 24,
    attackDuration: 0.42,
    heavyDuration: 0.7,
    scalingStat: 'intelligence',
    trailColor: '#fbbf24',
    isRanged: true
  },
  // --- Sketchfab prototype weapons (CC BY models, ASSET_MANIFEST.md) ---
  emberfang_dagger: {
    id: 'emberfang_dagger', name: 'Emberfang Dagger', category: 'daggers', rarity: 'rare',
    description: 'Blackened fang blade with a smouldering crimson core. Fast, vicious, silent.',
    baseDamage: 30, heavyMultiplier: 1.8, chargedMultiplier: 2.4, staggerDamage: 18,
    knockback: 1.4, range: 2.6, arcRadians: 1.7, lightStamina: 9, heavyStamina: 18,
    attackDuration: 0.27, heavyDuration: 0.46, scalingStat: 'dexterity', trailColor: '#ef4444'
  },
  oathrune_sword: {
    id: 'oathrune_sword', name: 'Oathrune Sword', category: 'sword', rarity: 'epic',
    description: 'Ornate dark blade etched with glowing oath-runes that flare on every swing.',
    baseDamage: 38, heavyMultiplier: 1.85, chargedMultiplier: 2.55, staggerDamage: 30,
    knockback: 3.0, range: 3.4, arcRadians: 1.95, lightStamina: 13, heavyStamina: 25,
    attackDuration: 0.4, heavyDuration: 0.62, scalingStat: 'strength', trailColor: '#38bdf8'
  },
  morning_star: {
    id: 'morning_star', name: 'Morning Star', category: 'axe', rarity: 'rare',
    description: 'Spiked iron ball on a heavy chain. Slow to swing, ruinous on impact.',
    baseDamage: 43, heavyMultiplier: 1.95, chargedMultiplier: 2.6, staggerDamage: 50,
    knockback: 4.6, range: 3.2, arcRadians: 2.1, lightStamina: 20, heavyStamina: 34,
    attackDuration: 0.58, heavyDuration: 0.85, scalingStat: 'strength', trailColor: '#f59e0b'
  },
  miracle_blade: {
    id: 'miracle_blade', name: 'Miracle Blade', category: 'sword', rarity: 'legendary',
    description: 'A slender relic blade of impossible craftsmanship, said to remember every oath.',
    baseDamage: 48, heavyMultiplier: 1.95, chargedMultiplier: 2.7, staggerDamage: 36,
    knockback: 3.4, range: 3.6, arcRadians: 2.0, lightStamina: 13, heavyStamina: 24,
    attackDuration: 0.38, heavyDuration: 0.58, scalingStat: 'dexterity', trailColor: '#e7c873'
  }
};

export interface ShieldDef {
  id: ShieldId;
  name: string;
  rarity: LootRarity;
  blockMitigation: number; // 0..1
  parryWindowSec: number;
  staminaDrain: number;
  description: string;
}

export const SHIELDS: Record<ShieldId, ShieldDef> = {
  none: {
    id: 'none',
    name: 'No Shield (Weapon Guard)',
    rarity: 'common',
    blockMitigation: 0.55,
    parryWindowSec: 0.22,
    staminaDrain: 18,
    description: 'Deflect attacks directly with your blade.'
  },
  wooden_shield: {
    id: 'wooden_shield',
    name: 'Oakwood Round Shield',
    rarity: 'common',
    blockMitigation: 0.72,
    parryWindowSec: 0.3,
    staminaDrain: 14,
    description: 'Light wooden buckler ideal for nimble parries.'
  },
  iron_shield: {
    id: 'iron_shield',
    name: 'Reinforced Iron Shield',
    rarity: 'uncommon',
    blockMitigation: 0.8,
    parryWindowSec: 0.28,
    staminaDrain: 12,
    description: 'Rivet-bound iron round shield tested in border skirmishes.'
  },
  knight_shield: {
    id: 'knight_shield',
    name: 'Oathkeeper Kite Shield',
    rarity: 'rare',
    blockMitigation: 0.86,
    parryWindowSec: 0.32,
    staminaDrain: 10,
    description: 'Silver-trimmed heater shield borne by knights of the realm.'
  },
  tower_shield: {
    id: 'tower_shield',
    name: 'Aegis Heavy Tower Shield',
    rarity: 'epic',
    blockMitigation: 0.94,
    parryWindowSec: 0.26,
    staminaDrain: 7,
    description: 'Colossal bastion shield capable of halting boss slams almost unscathed.'
  }
};

export interface ArmorDef {
  id: ArmorId;
  name: string;
  rarity: LootRarity;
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
    rarity: 'uncommon',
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
    rarity: 'common',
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
    rarity: 'uncommon',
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
    rarity: 'rare',
    description: 'Supple raven-dyed lamellar favored by scouts of the Whispering Forest.',
    defense: 14,
    poiseBonus: 10,
    primaryColor: '#22242c',
    trimColor: '#a855f7',
    cloakColor: '#16161d',
    metalness: 0.45
  },
  ashen_plate: {
    id: 'ashen_plate',
    name: 'Ashen Warden Armor',
    rarity: 'epic',
    description: 'Charred volcanic iron forged in memory of the fallen king’s elite guard.',
    defense: 25,
    poiseBonus: 22,
    primaryColor: '#2b292c',
    trimColor: '#f97316',
    cloakColor: '#2f1512',
    metalness: 0.85
  }
};

export const HELMETS: Record<HelmetId, { id: HelmetId; name: string; rarity: LootRarity; defense: number }> = {
  none: { id: 'none', name: 'No Helmet (Show Face & Hair)', rarity: 'common', defense: 0 },
  iron_helm: { id: 'iron_helm', name: 'Vanguard Iron Helm', rarity: 'uncommon', defense: 6 },
  knight_helm: { id: 'knight_helm', name: 'Plumed Knight Visor', rarity: 'rare', defense: 10 },
  royal_crown: { id: 'royal_crown', name: 'Crown of the Eternal Oath', rarity: 'legendary', defense: 14 },
  crusader_helm: { id: 'crusader_helm', name: 'Crusader Great Helm', rarity: 'epic', defense: 12 }
};

export const GLOVES: Record<GlovesId, { id: GlovesId; name: string; rarity: LootRarity; defense: number }> = {
  leather_gloves: { id: 'leather_gloves', name: 'Ranger Leather Gloves', rarity: 'common', defense: 2 },
  iron_gauntlets: { id: 'iron_gauntlets', name: 'Steel Plate Gauntlets', rarity: 'rare', defense: 5 },
  royal_cuffs: { id: 'royal_cuffs', name: 'Starwoven Cuffs', rarity: 'epic', defense: 4 }
};

export const BOOTS: Record<BootsId, { id: BootsId; name: string; rarity: LootRarity; defense: number }> = {
  traveler_boots: { id: 'traveler_boots', name: 'Weathered Traveler Boots', rarity: 'common', defense: 2 },
  steel_greaves: { id: 'steel_greaves', name: 'Oathkeeper Greaves', rarity: 'rare', defense: 6 },
  shadow_treads: { id: 'shadow_treads', name: 'Nightveil Treads', rarity: 'epic', defense: 5 }
};

// Indices 0..4 are the original styles (saved appearances keep their look);
// 5..11 expanded creator, 12..15 Sketchfab GLB styles. Server clamps 0..15.
export const HAIR_STYLES = [
  'Noble Sweep',
  'Flowing Locks',
  'Twin Braids',
  'Ashen Bob',
  'Crowned Mane',
  'Warrior Topknot',
  'Moonlit Ponytail',
  'Shaved Sides',
  'Wild Curls',
  'Braided Crown',
  'Ashen Undercut',
  'Veiled Waves',
  // 12..15: modelled Sketchfab styles (miccall, CC BY)
  'Silken Bob',
  'Hime Straight',
  'Bun & Waves',
  'Side-Swept Waves'
];

// CharacterAppearance.accessory index (0 = none). Server clamps 0..7.
export const ACCESSORIES = [
  'None',
  'Silver Circlet',
  'Oath Pendant',
  'Raven Feather',
  'Moon Earring',
  'Battle Scarf',
  'Rune Brooch',
  'Crimson Ribbon'
];

export const CLOAK_COLORS = [
  { name: 'Oath Crimson', hex: '#4c1d24' },
  { name: 'Midnight Veil', hex: '#17153b' },
  { name: 'Forest Shroud', hex: '#1e3327' },
  { name: 'Ashen Grey', hex: '#3a3f47' },
  { name: 'Royal Gold', hex: '#8a6d2f' },
  { name: 'Frost Silver', hex: '#9fb4c7' },
  { name: 'Ember Orange', hex: '#7c3a17' },
  { name: 'Violet Dusk', hex: '#3b2a5d' }
];

export const OUTFIT_COLORS = [
  { name: 'Slate Plate', hex: '#525b6e' },
  { name: 'Wanderer Leather', hex: '#4a3b32' },
  { name: 'Astral Velvet', hex: '#1e2942' },
  { name: 'Shadow Silk', hex: '#22242c' },
  { name: 'Ashen Iron', hex: '#2b292c' },
  { name: 'Moss Woven', hex: '#3d4a35' },
  { name: 'Crimson Cloth', hex: '#5d2430' },
  { name: 'Ivory Ceremonial', hex: '#cbbfa5' }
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

export const FACE_PRESETS = ['Serene Resolve', 'Battle-Scarred', 'Moon Rune', 'Fierce Gaze'];
export const EYE_SHAPES = ['Almond', 'Sharp', 'Noble'];
export const EYE_COLORS = [
  { name: 'Slate Blue', hex: '#38bdf8' },
  { name: 'Emerald', hex: '#34d399' },
  { name: 'Amber Gold', hex: '#fbbf24' },
  { name: 'Crimson', hex: '#f87171' },
  { name: 'Violet', hex: '#c084fc' },
  { name: 'Obsidian', hex: '#1e293b' }
];
export const FACIAL_HAIR_STYLES = ['Clean Shaven', 'Noble Beard', 'Goatee', 'Full Beard'];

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
  goldReward: number;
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
    goldReward: 15,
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
    goldReward: 12,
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
    goldReward: 35,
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
    goldReward: 18,
    attackKind: 'lunge',
    scale: 0.95,
    color: '#1b1d26',
    accentColor: '#a855f7'
  },
  giant_spider: {
    type: 'giant_spider',
    name: 'Giant Venom Spider',
    maxHp: 125,
    maxStagger: 50,
    damage: 21,
    speed: 5.4,
    aggroRadius: 18,
    attackRange: 9.5,
    xpReward: 75,
    goldReward: 24,
    attackKind: 'ranged',
    scale: 1.15,
    color: '#1f1b28',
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
    goldReward: 38,
    attackKind: 'melee',
    scale: 1.35,
    color: '#2d3b2b',
    accentColor: '#22d3ee'
  },
  orc: {
    type: 'orc',
    name: 'Ironhide Orc',
    maxHp: 210,
    maxStagger: 95,
    damage: 30,
    speed: 4.2,
    aggroRadius: 18,
    attackRange: 2.9,
    xpReward: 120,
    goldReward: 42,
    attackKind: 'lunge',
    scale: 1.25,
    color: '#3f593b',
    accentColor: '#f59e0b'
  },
  troll: {
    type: 'troll',
    name: 'Cragback Troll',
    maxHp: 320,
    maxStagger: 130,
    damage: 38,
    speed: 3.1,
    aggroRadius: 19,
    attackRange: 3.6,
    xpReward: 185,
    goldReward: 65,
    attackKind: 'melee',
    scale: 1.65,
    color: '#4c5246',
    accentColor: '#ef4444'
  },
  soul_wraith: {
    type: 'soul_wraith',
    name: 'Soul Wraith',
    maxHp: 145,
    maxStagger: 55,
    damage: 26,
    speed: 4.8,
    aggroRadius: 21,
    attackRange: 11.5,
    xpReward: 130,
    goldReward: 45,
    attackKind: 'ranged',
    scale: 1.08,
    color: '#1b2640',
    accentColor: '#38bdf8'
  },
  ghost: {
    type: 'ghost',
    name: 'Pale Spectral Ghost',
    maxHp: 115,
    maxStagger: 45,
    damage: 22,
    speed: 5.2,
    aggroRadius: 19,
    attackRange: 6.5,
    xpReward: 95,
    goldReward: 32,
    attackKind: 'melee',
    scale: 1.02,
    color: '#cbd5e1',
    accentColor: '#67e8f9'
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
  /** Base gold per connected player on first kill (scaled by difficulty). */
  goldReward?: number;
  /** Existing model family the client re-skins for this boss. */
  modelKind?: 'warden' | 'beast' | 'queen' | 'king' | 'stag_wolf' | 'wraith';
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
    rewardArmor: 'ashen_plate',
    goldReward: 250,
    modelKind: 'warden'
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
    rewardWeapon: 'moonlit_blade',
    goldReward: 350,
    modelKind: 'beast'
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
    rewardWeapon: 'sunfire_staff',
    goldReward: 450,
    modelKind: 'queen'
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
    rewardWeapon: 'abyssal_halberd',
    goldReward: 800,
    modelKind: 'king'
  },
  thornmother: {
    id: 'thornmother',
    name: 'The Thornmother',
    title: 'Root-Queen of the Whispering Forest',
    loreIntro: 'The grove floor splits as antlered roots haul a vast stag-wolf matriarch into the light, her hide crawling with venomous thorns.',
    maxHp: 1250,
    maxStagger: 175,
    damage: 37,
    speed: 5.2,
    xpReward: 700,
    scale: 2.2,
    primaryColor: '#24351f',
    accentColor: '#84cc16',
    goldReward: 400,
    modelKind: 'stag_wolf'
  },
  drowned_choirmaster: {
    id: 'drowned_choirmaster',
    name: 'The Drowned Choirmaster',
    title: 'Conductor of the Sunken Choir',
    loreIntro: 'A drowned wraith in sodden vestments raises a frost-rimed baton; the flooded ruins answer with a choir of the dead.',
    maxHp: 1420,
    maxStagger: 155,
    damage: 38,
    speed: 4.5,
    xpReward: 850,
    scale: 1.95,
    primaryColor: '#16283a',
    accentColor: '#67e8f9',
    goldReward: 500,
    modelKind: 'wraith'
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


// ---------------------------------------------------------------------------
// Gameplay v3: difficulty, balance, shop, story, emblems, quick chat
// ---------------------------------------------------------------------------

export interface DifficultyDef {
  id: DifficultyId;
  name: string;
  desc: string;
  enemyHp: number;
  enemyDamage: number;
  enemySpeed: number;
  /** Aggro-radius multiplier. */
  aggression: number;
  bossHp: number;
  bossDamage: number;
  rewardMult: number;
  goldMult: number;
  xpMult: number;
  flasks: number;
}

export const DIFFICULTIES: Record<DifficultyId, DifficultyDef> = {
  easy: {
    id: 'easy', name: 'Easy', desc: 'A gentler oath. Foes hit softer; rewards are modest.',
    enemyHp: 0.75, enemyDamage: 0.7, enemySpeed: 0.9, aggression: 0.9,
    bossHp: 0.8, bossDamage: 0.75, rewardMult: 0.8, goldMult: 0.8, xpMult: 0.9, flasks: 6
  },
  normal: {
    id: 'normal', name: 'Normal', desc: 'The oath as sworn. Balanced danger and reward.',
    enemyHp: 1, enemyDamage: 1, enemySpeed: 1, aggression: 1,
    bossHp: 1, bossDamage: 1, rewardMult: 1, goldMult: 1, xpMult: 1, flasks: 5
  },
  hard: {
    id: 'hard', name: 'Hard', desc: 'Cruel foes, richer spoils. Four flasks must suffice.',
    enemyHp: 1.35, enemyDamage: 1.3, enemySpeed: 1.08, aggression: 1.1,
    bossHp: 1.4, bossDamage: 1.35, rewardMult: 1.5, goldMult: 1.5, xpMult: 1.4, flasks: 4
  },
  nightmare: {
    id: 'nightmare', name: 'Nightmare', desc: 'The curse unbound. Three flasks against legend.',
    enemyHp: 1.8, enemyDamage: 1.65, enemySpeed: 1.15, aggression: 1.2,
    bossHp: 1.9, bossDamage: 1.7, rewardMult: 2.2, goldMult: 2.2, xpMult: 2, flasks: 3
  }
};

/**
 * Balance constants (v3). `before` values are the real pre-v3 numbers read
 * from server/gameRoom.ts (run 6.1, sprint 9.4, block 3.2, stamina regen
 * 26/s, dodge 16, sprint drain 14/s, potion heal 48% instant, damage x1).
 */
export const BALANCE = {
  playerWalkSpeed: 4.4, // before: run/jog 6.1 (analog-scaled)
  playerSprintSpeed: 6.6, // before: 9.4
  playerBlockSpeed: 2.6, // before: 3.2
  playerDamageScale: 0.78, // before: 1.0
  staminaRegenPerSec: 13, // before: 26
  staminaRegenBlockingPerSec: 6, // before: 8
  staminaRegenBondPerSec: 20, // before: 34 (Eternal Bond active)
  staminaRegenDelaySec: 0.9, // before: 0
  sprintStaminaDrainPerSec: 16, // before: 14
  dodgeStaminaCost: 22, // before: 16
  jumpStaminaCost: 10, // unchanged
  exhaustedRecoveryRatio: 0.3, // exhausted at 0 stamina until 30% recovered
  flaskHealRatio: 0.45, // before: potion 0.48 instant
  flaskDrinkSec: 1.1,
  flaskInterruptDamage: 15,
  maxFlaskCap: 8,
  bondHealRatio: 0.35,
  bondHealSoloRatio: 0.45,
  bondHealCooldownSec: 45,
  bossRespawnSec: 300,
  bossRematchBaseGold: 150,
  bossRematchPerLevelGold: 100,
  shrineTravelGold: 25,
  classChangeGold: 300,
  classChangeCooldownSec: 60
} as const;

export interface EmblemDef {
  id: string;
  name: string;
  symbol: string;
  primaryColor: string;
  secondaryColor: string;
  defaultForClass?: ClassId;
}

export const EMBLEMS: EmblemDef[] = [
  { id: 'oath', name: 'Eternal Oath', symbol: 'O', primaryColor: '#d4af37', secondaryColor: '#4c1d24' },
  { id: 'knight', name: 'Silver Knight', symbol: 'K', primaryColor: '#cbd5e1', secondaryColor: '#334155', defaultForClass: 'knight' },
  { id: 'warrior', name: 'Crimson Breaker', symbol: 'W', primaryColor: '#ef4444', secondaryColor: '#450a0a', defaultForClass: 'warrior' },
  { id: 'mage', name: 'Astral Star', symbol: 'M', primaryColor: '#60a5fa', secondaryColor: '#172554', defaultForClass: 'mage' },
  { id: 'assassin', name: 'Whispering Veil', symbol: 'A', primaryColor: '#a855f7', secondaryColor: '#1e1b2e', defaultForClass: 'assassin' },
  { id: 'dragon', name: 'Ember Dragon', symbol: 'D', primaryColor: '#f97316', secondaryColor: '#431407' }
];

export function defaultEmblemForClass(classId: ClassId): string {
  return EMBLEMS.find((e) => e.defaultForClass === classId)?.id ?? 'oath';
}

export type ShopItemKind =
  | 'flask_upgrade' | 'consumable' | 'weapon' | 'helmet' | 'emblem' | 'respec' | 'character_change';

export interface ShopItemDef {
  id: string;
  name: string;
  desc: string;
  price: number;
  kind: ShopItemKind;
  refId: string;
  repeatable?: boolean;
}

export const SHOP_ITEMS: ShopItemDef[] = [
  { id: 'emberfang_dagger', name: 'Emberfang Dagger', desc: 'Blackened fang blade; strikes can kindle burn.', price: 600, kind: 'weapon', refId: 'emberfang_dagger' },
  { id: 'oathrune_sword', name: 'Oathrune Sword', desc: 'Dark blade etched with glowing oath-runes.', price: 1200, kind: 'weapon', refId: 'oathrune_sword' },
  { id: 'morning_star', name: 'Morning Star', desc: 'Spiked iron ball; ruinous stagger.', price: 1000, kind: 'weapon', refId: 'morning_star' },
  { id: 'miracle_blade', name: 'Miracle Blade', desc: 'Legendary relic blade; strikes can kindle burn.', price: 3000, kind: 'weapon', refId: 'miracle_blade' },
  { id: 'crusader_helm', name: 'Crusader Great Helm', desc: 'Epic great helm of the old crusades.', price: 900, kind: 'helmet', refId: 'crusader_helm' },
  { id: 'flask_upgrade', name: 'Sacred Flask Upgrade', desc: '+1 max flask (cap 8) and refill.', price: 800, kind: 'flask_upgrade', refId: 'flask_upgrade', repeatable: true },
  { id: 'ember_tonic', name: 'Ember Tonic', desc: 'Restore 1 flask charge now (capped).', price: 120, kind: 'consumable', refId: 'ember_tonic', repeatable: true },
  ...EMBLEMS.filter((e) => e.id !== 'oath').map((e): ShopItemDef => ({
    id: `emblem_${e.id}`, name: `${e.name} Emblem`, desc: 'Sigil for shield and blade.', price: 250, kind: 'emblem', refId: e.id
  })),
  { id: 'respec', name: 'Rite of Reforging (Respec)', desc: 'Refund all allocated stat points.', price: 400, kind: 'respec', refId: 'respec', repeatable: true },
  { id: 'character_change', name: 'Rite of New Form', desc: 'Credit for one class change at a shrine.', price: 300, kind: 'character_change', refId: 'character_change', repeatable: true }
];

export const QUICK_CHAT_KEYWORDS = [
  'Help!', 'Boss here!', 'Heal please', 'Wait', 'Go!',
  'Puzzle here', 'Loot here', 'Well fought', 'Thank you', 'Sorry'
] as const;

export interface StoryChapterDef {
  chapter: number;
  title: string;
  objectiveId: string;
  objectiveText: string;
  objectiveHint: string;
  journalTitle: string;
  journalText: string;
  rewardGold: number;
  rewardXp: number;
  region: RegionId;
}

export const STORY_CHAPTERS: StoryChapterDef[] = [
  {
    chapter: 1, title: 'Kindle the Way', objectiveId: 'light_shrine',
    objectiveText: 'Light another Eternal Shrine',
    objectiveHint: 'Shrines rest, refill flasks, and anchor fast travel. Seek one beyond the Awakening shrine.',
    journalTitle: 'Two Souls Awaken',
    journalText: 'Bound by an oath older than the curse, two souls wake beneath a broken crown. The shrines remember the way.',
    rewardGold: 100, rewardXp: 80, region: 'forgotten_kingdom'
  },
  {
    chapter: 2, title: 'The Cinder Gate', objectiveId: 'defeat_ashen_warden',
    objectiveText: 'Defeat The Ashen Warden',
    objectiveHint: 'North, beyond the castle, the Warden guards the cinder gate. Watch the overhead slam.',
    journalTitle: 'Ashes of the Gate',
    journalText: 'The Warden was once the king\u2019s shield. What grief melts a guardian into a gate?',
    rewardGold: 200, rewardXp: 150, region: 'forgotten_kingdom'
  },
  {
    chapter: 3, title: 'Runes of the Fallen Court', objectiveId: 'solve_puzzle',
    objectiveText: 'Solve an ancient puzzle',
    objectiveHint: 'Rune stones in the castle courtyard, or braziers in the Sunken Ruins. The hint tells the order.',
    journalTitle: 'The Court\u2019s Riddle',
    journalText: 'The old court sealed its treasures behind memory, not locks. Only those who read the stones may pass.',
    rewardGold: 200, rewardXp: 150, region: 'forgotten_kingdom'
  },
  {
    chapter: 4, title: 'Terror of the Grove', objectiveId: 'defeat_hollow_beast',
    objectiveText: 'Defeat The Hollow Beast',
    objectiveHint: 'East, in the Whispering Forest beyond the twin-seal gate. Beware the shadow pounce.',
    journalTitle: 'The Forest Snarls',
    journalText: 'The Beast was the grove\u2019s heart before the curse hollowed it. The trees still whisper its name.',
    rewardGold: 300, rewardXp: 220, region: 'whispering_forest'
  },
  {
    chapter: 5, title: 'The Root-Queen', objectiveId: 'defeat_thornmother',
    objectiveText: 'Defeat The Thornmother',
    objectiveHint: 'South-east in the Whispering Forest. Her roots poison; keep moving when the ground trembles.',
    journalTitle: 'Mother of Thorns',
    journalText: 'Every thorn in the forest is her child. Cut the mother, and the grove may breathe again.',
    rewardGold: 350, rewardXp: 260, region: 'whispering_forest'
  },
  {
    chapter: 6, title: 'Sovereign of Shadows', objectiveId: 'defeat_queen_of_shadows',
    objectiveText: 'Defeat The Queen of Shadows',
    objectiveHint: 'West and below, in the Sunken Ruins. Her orbs chill to the bone; close the distance.',
    journalTitle: 'The Queen\u2019s Elegy',
    journalText: 'She sang the kingdom to sleep and never woke. Her choir still hums beneath the water.',
    rewardGold: 400, rewardXp: 300, region: 'sunken_ruins'
  },
  {
    chapter: 7, title: 'The Drowned Choir', objectiveId: 'defeat_drowned_choirmaster',
    objectiveText: 'Defeat The Drowned Choirmaster',
    objectiveHint: 'Deep in the southern Sunken Ruins. He blinks between verses and conducts frost.',
    journalTitle: 'Last Verse',
    journalText: 'The Choirmaster drowned mid-hymn, baton raised. Silence him, and the ruins may rest.',
    rewardGold: 450, rewardXp: 340, region: 'sunken_ruins'
  },
  {
    chapter: 8, title: 'The Fallen King', objectiveId: 'defeat_fallen_king',
    objectiveText: 'Defeat Malakor, The Fallen King',
    objectiveHint: 'Beyond the Oath-Sealed Sanctum Gate. Two souls must stand as one.',
    journalTitle: 'The Crown That Broke the World',
    journalText: 'Malakor forged the Eternal Curse in grief. Only united steel and starlight can break his throne.',
    rewardGold: 1000, rewardXp: 600, region: 'sunken_ruins'
  },
  {
    chapter: 9, title: 'Mastery of the Oath', objectiveId: 'rematch_mastery',
    objectiveText: 'Win a boss rematch (shrine rematch or respawned boss)',
    objectiveHint: 'Fallen bosses return after 300s, or pay at a shrine to rematch at once. Stronger each time.',
    journalTitle: 'The Oath Endures',
    journalText: 'The curse is broken, yet legends return to test the worthy. The oath, eternal, endures.',
    rewardGold: 600, rewardXp: 400, region: 'forgotten_kingdom'
  }
];

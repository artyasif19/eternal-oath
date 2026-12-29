import {
  BossId,
  BossState,
  ChestState,
  CollectibleState,
  CoopDoorState,
  EnemyState,
  EnemyType,
  PuzzleState,
  RegionId,
  ShrineState,
  TrapState,
  Vec3
} from './types.js';
import { BOSS_DEFS, ENEMY_DEFS } from './gameData.js';

export interface BoxObstacle {
  id: string;
  x: number;
  z: number;
  halfW: number;
  halfD: number;
  height: number;
  yBase?: number;
  kind: 'wall' | 'tower' | 'ruin_pillar' | 'house' | 'tree' | 'rock' | 'statue';
  region: RegionId;
}

export function getRegionAt(x: number, z: number): RegionId {
  if (x > 52) return 'whispering_forest';
  if (x < -50 && z < -30) return 'sunken_ruins';
  return 'forgotten_kingdom';
}

export function getRegionDisplayName(region: RegionId): string {
  switch (region) {
    case 'forgotten_kingdom':
      return 'The Forgotten Kingdom';
    case 'whispering_forest':
      return 'The Whispering Forest';
    case 'sunken_ruins':
      return 'The Sunken Ruins';
  }
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Shared deterministic terrain height used by both server physics and client rendering/camera.
 */
export function getTerrainHeight(x: number, z: number): number {
  // Stone Bridge deck over the castle moat/ravine (x in [-4.8, 4.8], z in [-48, -16])
  const onBridgeX = Math.abs(x) <= 4.8;
  const onBridgeZ = z >= -48 && z <= -16;
  if (onBridgeX && onBridgeZ) {
    // Gentle medieval arch peaking at z = -32
    const arch = Math.cos(((z + 32) / 16) * (Math.PI / 2)) * 1.15;
    return Math.max(0, arch);
  }

  // Ravine / river channel running east-west under the bridge around z = -32
  let h = 0;
  if (z > -46 && z < -18 && x > -52 && x < 54) {
    const distFromChannel = Math.abs(z + 32);
    if (distFromChannel < 13) {
      const dip = (1 - smoothstep(4, 13, distFromChannel)) * -4.2;
      h += dip;
    }
  }

  // Rolling hills in Whispering Forest (x > 52)
  if (x > 50) {
    const blend = smoothstep(50, 72, x);
    const undulation =
      Math.sin(x * 0.055) * Math.cos(z * 0.055) * 1.45 +
      Math.sin((x + z) * 0.03) * 0.8;
    // Flatten Boss 2 arena at (146, 42)
    const distB2 = Math.hypot(x - 146, z - 42);
    const distThorn = Math.hypot(x - 88, z - 64);
    const arenaFlat = Math.min(smoothstep(16, 28, distB2), smoothstep(13, 24, distThorn));
    h += blend * undulation * arenaFlat;
  }

  // Sunken Ruins underground descent (x < -42, z < -30)
  if (x < -40 && z < -25) {
    const descendX = smoothstep(-40, -68, x);
    const descendZ = smoothstep(-25, -45, z);
    h -= 6.0 * descendX * descendZ;
  }

  // Subtle organic ground variation in Forgotten Kingdom outside arenas & castle
  const distB1 = Math.hypot(x - 0, z - -122);
  const inCastle = Math.abs(x) < 30 && z < -48 && z > -100;
  const inSpawn = Math.hypot(x, z - 14) < 16;
  if (x >= -42 && x <= 52 && distB1 > 22 && !inCastle && !inSpawn) {
    const mask = smoothstep(18, 28, Math.abs(z + 32));
    h += mask * (Math.sin(x * 0.08) * Math.cos(z * 0.07) * 0.55);
  }

  return h;
}

export const WORLD_OBSTACLES: BoxObstacle[] = [
  // Destroyed Village houses, blacksmith, tavern & ruins (Forgotten Kingdom)
  { id: 'vil_h1', x: -24, z: 22, halfW: 3.4, halfD: 3.0, height: 4.5, kind: 'house', region: 'forgotten_kingdom' },
  { id: 'vil_h2', x: -32, z: 10, halfW: 3.2, halfD: 3.5, height: 4.2, kind: 'house', region: 'forgotten_kingdom' },
  { id: 'vil_h3', x: -16, z: 2, halfW: 2.8, halfD: 2.6, height: 3.6, kind: 'house', region: 'forgotten_kingdom' },
  { id: 'vil_h4', x: 24, z: 18, halfW: 3.0, halfD: 3.0, height: 4.0, kind: 'house', region: 'forgotten_kingdom' },
  { id: 'vil_smith', x: -17, z: 28, halfW: 3.2, halfD: 2.8, height: 4.0, kind: 'house', region: 'forgotten_kingdom' },
  { id: 'vil_tavern', x: 20, z: 4, halfW: 3.8, halfD: 3.8, height: 5.2, kind: 'house', region: 'forgotten_kingdom' },
  { id: 'vil_hall', x: -38, z: 24, halfW: 4.0, halfD: 3.8, height: 5.8, kind: 'house', region: 'forgotten_kingdom' },

  // Castle Outer Walls (leaving gap for bridge at x = -5..5 and east/west passages)
  { id: 'cast_w1', x: -18, z: -50, halfW: 11.5, halfD: 1.6, height: 8.5, kind: 'wall', region: 'forgotten_kingdom' },
  { id: 'cast_w2', x: 18, z: -50, halfW: 11.5, halfD: 1.6, height: 8.5, kind: 'wall', region: 'forgotten_kingdom' },
  { id: 'cast_t1', x: -30, z: -50, halfW: 3.2, halfD: 3.2, height: 13, kind: 'tower', region: 'forgotten_kingdom' },
  { id: 'cast_t2', x: 30, z: -50, halfW: 3.2, halfD: 3.2, height: 13, kind: 'tower', region: 'forgotten_kingdom' },
  { id: 'cast_t3', x: -30, z: -92, halfW: 3.2, halfD: 3.2, height: 13, kind: 'tower', region: 'forgotten_kingdom' },
  { id: 'cast_t4', x: 30, z: -92, halfW: 3.2, halfD: 3.2, height: 13, kind: 'tower', region: 'forgotten_kingdom' },
  { id: 'cast_w3', x: -30, z: -76, halfW: 1.6, halfD: 12.5, height: 8.5, kind: 'wall', region: 'forgotten_kingdom' },
  { id: 'cast_w4', x: 30, z: -76, halfW: 1.6, halfD: 12.5, height: 8.5, kind: 'wall', region: 'forgotten_kingdom' },
  { id: 'cast_w5', x: -18, z: -96, halfW: 10.5, halfD: 1.6, height: 8.5, kind: 'wall', region: 'forgotten_kingdom' },
  { id: 'cast_w6', x: 18, z: -96, halfW: 10.5, halfD: 1.6, height: 8.5, kind: 'wall', region: 'forgotten_kingdom' },

  // Castle courtyard ruined pillars
  { id: 'cast_p1', x: -10, z: -66, halfW: 1.2, halfD: 1.2, height: 6.0, kind: 'ruin_pillar', region: 'forgotten_kingdom' },
  { id: 'cast_p2', x: 10, z: -66, halfW: 1.2, halfD: 1.2, height: 6.0, kind: 'ruin_pillar', region: 'forgotten_kingdom' },
  { id: 'cast_p3', x: -10, z: -82, halfW: 1.2, halfD: 1.2, height: 6.5, kind: 'ruin_pillar', region: 'forgotten_kingdom' },
  { id: 'cast_p4', x: 10, z: -82, halfW: 1.2, halfD: 1.2, height: 6.5, kind: 'ruin_pillar', region: 'forgotten_kingdom' },

  // Boss 1 Arena Pillars (Ashen Warden at 0, -122)
  { id: 'b1_p1', x: -14, z: -112, halfW: 1.4, halfD: 1.4, height: 7.5, kind: 'ruin_pillar', region: 'forgotten_kingdom' },
  { id: 'b1_p2', x: 14, z: -112, halfW: 1.4, halfD: 1.4, height: 7.5, kind: 'ruin_pillar', region: 'forgotten_kingdom' },
  { id: 'b1_p3', x: -14, z: -132, halfW: 1.4, halfD: 1.4, height: 7.5, kind: 'ruin_pillar', region: 'forgotten_kingdom' },
  { id: 'b1_p4', x: 14, z: -132, halfW: 1.4, halfD: 1.4, height: 7.5, kind: 'ruin_pillar', region: 'forgotten_kingdom' },

  // Whispering Forest Giant Ancient Trees & Monoliths
  { id: 'tree_1', x: 66, z: -6, halfW: 1.8, halfD: 1.8, height: 14, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_2', x: 74, z: 28, halfW: 2.0, halfD: 2.0, height: 15, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_3', x: 88, z: -14, halfW: 1.9, halfD: 1.9, height: 14, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_4', x: 96, z: 12, halfW: 2.1, halfD: 2.1, height: 16, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_5', x: 102, z: 48, halfW: 2.0, halfD: 2.0, height: 15, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_6', x: 120, z: 8, halfW: 2.2, halfD: 2.2, height: 16, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_7', x: 124, z: 62, halfW: 1.8, halfD: 1.8, height: 14, kind: 'tree', region: 'whispering_forest' },
  { id: 'tree_8', x: 164, z: 22, halfW: 2.2, halfD: 2.2, height: 16, kind: 'tree', region: 'whispering_forest' },

  // Forest Co-op Gate Flanking Walls at (110, 30)
  { id: 'fg_w1', x: 110, z: 16, halfW: 1.8, halfD: 9.0, height: 8, kind: 'rock', region: 'whispering_forest' },
  { id: 'fg_w2', x: 110, z: 44, halfW: 1.8, halfD: 9.0, height: 8, kind: 'rock', region: 'whispering_forest' },

  // Sunken Ruins Ancient Statues & Pillars (yBase = -6)
  { id: 'sr_p1', x: -84, z: -74, halfW: 1.5, halfD: 1.5, height: 8, yBase: -6, kind: 'statue', region: 'sunken_ruins' },
  { id: 'sr_p2', x: -84, z: -102, halfW: 1.5, halfD: 1.5, height: 8, yBase: -6, kind: 'statue', region: 'sunken_ruins' },
  { id: 'sr_p3', x: -114, z: -74, halfW: 1.5, halfD: 1.5, height: 8, yBase: -6, kind: 'statue', region: 'sunken_ruins' },
  { id: 'sr_p4', x: -114, z: -102, halfW: 1.5, halfD: 1.5, height: 8, yBase: -6, kind: 'statue', region: 'sunken_ruins' },

  // Sunken Throne Co-op Gate Flanking Walls at (-122, -110)
  { id: 'sr_w1', x: -135, z: -110, halfW: 8.5, halfD: 1.8, height: 9, yBase: -6, kind: 'wall', region: 'sunken_ruins' },
  { id: 'sr_w2', x: -109, z: -110, halfW: 8.5, halfD: 1.8, height: 9, yBase: -6, kind: 'wall', region: 'sunken_ruins' },

  // Fallen King Arena Pillars at (-150, -142)
  { id: 'fk_p1', x: -136, z: -130, halfW: 1.6, halfD: 1.6, height: 9, yBase: -6, kind: 'ruin_pillar', region: 'sunken_ruins' },
  { id: 'fk_p2', x: -164, z: -130, halfW: 1.6, halfD: 1.6, height: 9, yBase: -6, kind: 'ruin_pillar', region: 'sunken_ruins' },
  { id: 'fk_p3', x: -136, z: -154, halfW: 1.6, halfD: 1.6, height: 9, yBase: -6, kind: 'ruin_pillar', region: 'sunken_ruins' },
  { id: 'fk_p4', x: -164, z: -154, halfW: 1.6, halfD: 1.6, height: 9, yBase: -6, kind: 'ruin_pillar', region: 'sunken_ruins' }
];

export function resolveWorldCollisions(
  pos: Vec3,
  radius: number,
  closedDoors: CoopDoorState[]
): void {
  // World boundary clamp
  pos.x = Math.max(-178, Math.min(176, pos.x));
  pos.z = Math.max(-172, Math.min(82, pos.z));

  for (const obs of WORLD_OBSTACLES) {
    const minX = obs.x - obs.halfW - radius;
    const maxX = obs.x + obs.halfW + radius;
    const minZ = obs.z - obs.halfD - radius;
    const maxZ = obs.z + obs.halfD + radius;
    if (pos.x > minX && pos.x < maxX && pos.z > minZ && pos.z < maxZ) {
      const dxLeft = pos.x - minX;
      const dxRight = maxX - pos.x;
      const dzTop = pos.z - minZ;
      const dzBottom = maxZ - pos.z;
      const m = Math.min(dxLeft, dxRight, dzTop, dzBottom);
      if (m === dxLeft) pos.x = minX;
      else if (m === dxRight) pos.x = maxX;
      else if (m === dzTop) pos.z = minZ;
      else pos.z = maxZ;
    }
  }

  for (const door of closedDoors) {
    if (door.open) continue;
    const cos = Math.cos(-door.yaw);
    const sin = Math.sin(-door.yaw);
    const rx = pos.x - door.pos.x;
    const rz = pos.z - door.pos.z;
    const lx = rx * cos - rz * sin;
    const lz = rx * sin + rz * cos;
    const halfW = door.width / 2 + radius;
    const halfD = 1.1 + radius;
    if (Math.abs(lx) < halfW && Math.abs(lz) < halfD) {
      const pushZ = lz >= 0 ? halfD : -halfD;
      const invCos = Math.cos(door.yaw);
      const invSin = Math.sin(door.yaw);
      pos.x = door.pos.x + (lx * invCos - pushZ * invSin);
      pos.z = door.pos.z + (lx * invSin + pushZ * invCos);
    }
  }
}

export function createInitialShrines(): ShrineState[] {
  const list: Array<Omit<ShrineState, 'pos'> & { x: number; z: number }> = [
    { id: 'shrine_awakening', name: 'Shrine of Awakening', region: 'forgotten_kingdom', x: 0, z: 14, lit: true },
    { id: 'shrine_castle', name: 'Castle Courtyard Shrine', region: 'forgotten_kingdom', x: -18, z: -85, lit: false },
    { id: 'shrine_forest', name: 'Whispering Bough Shrine', region: 'whispering_forest', x: 76, z: 12, lit: false },
    { id: 'shrine_ruins', name: 'Sunken Threshold Shrine', region: 'sunken_ruins', x: -72, z: -66, lit: false },
    { id: 'shrine_throne', name: 'Sanctum Gate Shrine', region: 'sunken_ruins', x: -122, z: -118, lit: false }
  ];
  return list.map((s) => ({
    id: s.id,
    name: s.name,
    region: s.region,
    lit: s.lit,
    pos: { x: s.x, y: getTerrainHeight(s.x, s.z), z: s.z }
  }));
}

export function createInitialChests(): ChestState[] {
  const defs: Array<{
    id: string;
    kind: ChestState['kind'];
    rarity: ChestState['rarity'];
    region: RegionId;
    x: number;
    z: number;
    yaw: number;
    rewardType: ChestState['rewardType'];
    rewardId: string;
    rewardLabel: string;
    goldBonus: number;
  }> = [
    {
      id: 'crate_spawn_blade',
      kind: 'crate',
      rarity: 'uncommon',
      region: 'forgotten_kingdom',
      x: -11,
      z: 18,
      yaw: 0.4,
      rewardType: 'weapon',
      rewardId: 'spear',
      rewardLabel: 'Vanguard Pike',
      goldBonus: 25
    },
    {
      id: 'crate_village_shield',
      kind: 'crate',
      rarity: 'common',
      region: 'forgotten_kingdom',
      x: 13,
      z: 16,
      yaw: -0.5,
      rewardType: 'shield',
      rewardId: 'iron_shield',
      rewardLabel: 'Reinforced Iron Shield',
      goldBonus: 20
    },
    {
      id: 'chest_village',
      kind: 'chest',
      rarity: 'uncommon',
      region: 'forgotten_kingdom',
      x: -28,
      z: 16,
      yaw: 0.6,
      rewardType: 'armor',
      rewardId: 'wanderer',
      rewardLabel: 'Hollowed Wanderer Garb',
      goldBonus: 40
    },
    {
      id: 'crate_smith_axe',
      kind: 'crate',
      rarity: 'rare',
      region: 'forgotten_kingdom',
      x: -22,
      z: 28,
      yaw: 1.2,
      rewardType: 'weapon',
      rewardId: 'war_axe',
      rewardLabel: 'Crimson War Axe',
      goldBonus: 55
    },
    {
      id: 'chest_castle_katana',
      kind: 'chest',
      rarity: 'rare',
      region: 'forgotten_kingdom',
      x: -21,
      z: -62,
      yaw: 0.9,
      rewardType: 'weapon',
      rewardId: 'katana',
      rewardLabel: 'Moonveil Katana',
      goldBonus: 70
    },
    {
      id: 'chest_castle_helm',
      kind: 'chest',
      rarity: 'rare',
      region: 'forgotten_kingdom',
      x: 20,
      z: -84,
      yaw: -0.7,
      rewardType: 'helmet',
      rewardId: 'knight_helm',
      rewardLabel: 'Plumed Knight Visor',
      goldBonus: 65
    },
    {
      id: 'chest_graveyard',
      kind: 'chest',
      rarity: 'rare',
      region: 'forgotten_kingdom',
      x: 36,
      z: -62,
      yaw: -1.1,
      rewardType: 'potion_upgrade',
      rewardId: 'flask_plus',
      rewardLabel: 'Sacred Crimson Tear (+1 Max Potion)',
      goldBonus: 50
    },
    {
      id: 'chest_forest_glade',
      kind: 'chest',
      rarity: 'epic',
      region: 'whispering_forest',
      x: 92,
      z: -6,
      yaw: 0.2,
      rewardType: 'weapon',
      rewardId: 'moonlit_blade',
      rewardLabel: 'Moonlit Oathblade',
      goldBonus: 110
    },
    {
      id: 'crate_forest_shield',
      kind: 'crate',
      rarity: 'epic',
      region: 'whispering_forest',
      x: 84,
      z: 36,
      yaw: 0.5,
      rewardType: 'shield',
      rewardId: 'tower_shield',
      rewardLabel: 'Aegis Heavy Tower Shield',
      goldBonus: 95
    },
    {
      id: 'chest_forest_armor',
      kind: 'chest',
      rarity: 'rare',
      region: 'whispering_forest',
      x: 132,
      z: 66,
      yaw: -2.2,
      rewardType: 'armor',
      rewardId: 'shadow_silk',
      rewardLabel: 'Whispering Shroud',
      goldBonus: 90
    },
    {
      id: 'chest_ruins_staff',
      kind: 'chest',
      rarity: 'epic',
      region: 'sunken_ruins',
      x: -80,
      z: -98,
      yaw: 0.9,
      rewardType: 'weapon',
      rewardId: 'sunfire_staff',
      rewardLabel: 'Cinderflame Rod',
      goldBonus: 130
    },
    {
      id: 'chest_ruins_halberd',
      kind: 'chest',
      rarity: 'legendary',
      region: 'sunken_ruins',
      x: -115,
      z: -70,
      yaw: -0.7,
      rewardType: 'weapon',
      rewardId: 'abyssal_halberd',
      rewardLabel: 'Abyssal Halberd',
      goldBonus: 180
    },
    {
      id: 'chest_ruins_crown',
      kind: 'chest',
      rarity: 'legendary',
      region: 'sunken_ruins',
      x: -129,
      z: -124,
      yaw: 0.3,
      rewardType: 'helmet',
      rewardId: 'royal_crown',
      rewardLabel: 'Crown of the Eternal Oath',
      goldBonus: 250
    }
  ];

  return defs.map((c) => ({
    ...c,
    opened: false,
    pos: { x: c.x, y: getTerrainHeight(c.x, c.z), z: c.z }
  }));
}

export function createInitialCollectibles(): CollectibleState[] {
  const raw: Array<Omit<CollectibleState, 'pos' | 'collected'> & { x: number; z: number }> = [
    {
      id: 'col_lore_1',
      region: 'forgotten_kingdom',
      x: 6,
      z: -2,
      kind: 'lore_scroll',
      label: 'Torn Banner Oath',
      loreText: '"When two lost souls bind their vows beneath a broken crown, no shadow may sever their flame."'
    },
    { id: 'col_shard_1', region: 'forgotten_kingdom', x: -19, z: 8, kind: 'ember_shard', label: 'Ember Shard' },
    { id: 'col_shard_2', region: 'forgotten_kingdom', x: 22, z: -72, kind: 'ember_shard', label: 'Ember Shard' },
    {
      id: 'col_lore_2',
      region: 'whispering_forest',
      x: 84,
      z: 22,
      kind: 'lore_scroll',
      label: 'Druid’s Whisper',
      loreText: '"The Hollow Beast sleeps beyond the twin rune gate; step onto both seals together to part the stone."'
    },
    { id: 'col_bloom_1', region: 'whispering_forest', x: 105, z: -12, kind: 'soul_bloom', label: 'Luminous Soul Bloom' },
    { id: 'col_shard_3', region: 'whispering_forest', x: 128, z: 22, kind: 'ember_shard', label: 'Ember Shard' },
    {
      id: 'col_lore_3',
      region: 'sunken_ruins',
      x: -76,
      z: -74,
      kind: 'lore_scroll',
      label: 'Queen’s Elegy',
      loreText: '"Malakor forged the Eternal Curse in grief; only united steel and starlight can break his throne."'
    },
    { id: 'col_shard_4', region: 'sunken_ruins', x: -94, z: -104, kind: 'ember_shard', label: 'Ember Shard' },
    { id: 'col_bloom_2', region: 'sunken_ruins', x: -128, z: -114, kind: 'soul_bloom', label: 'Abyssal Soul Bloom' }
  ];

  return raw.map((r) => ({
    ...r,
    collected: false,
    pos: { x: r.x, y: getTerrainHeight(r.x, r.z) + 0.6, z: r.z }
  }));
}

export function createInitialCoopDoors(): CoopDoorState[] {
  const groveDoorZ = 30;
  const groveDoorX = 110;
  const throneDoorX = -122;
  const throneDoorZ = -110;
  return [
    {
      id: 'door_grove',
      name: 'Twin Seal of the Deep Grove',
      region: 'whispering_forest',
      pos: { x: groveDoorX, y: getTerrainHeight(groveDoorX, groveDoorZ), z: groveDoorZ },
      yaw: Math.PI / 2,
      width: 9,
      padA: { x: 104, y: getTerrainHeight(104, 26), z: 26 },
      padB: { x: 104, y: getTerrainHeight(104, 34), z: 34 },
      padAActive: false,
      padBActive: false,
      open: false
    },
    {
      id: 'door_throne',
      name: 'Oath-Sealed Sanctum Gate',
      region: 'sunken_ruins',
      pos: { x: throneDoorX, y: getTerrainHeight(throneDoorX, throneDoorZ), z: throneDoorZ },
      yaw: 0,
      width: 10,
      padA: { x: -126, y: getTerrainHeight(-126, -104), z: -104 },
      padB: { x: -118, y: getTerrainHeight(-118, -104), z: -104 },
      padAActive: false,
      padBActive: false,
      open: false
    }
  ];
}

export function createInitialTraps(): TrapState[] {
  const locs: Array<{ id: string; x: number; z: number; kind: TrapState['kind'] }> = [
    { id: 'trap_sr_1', x: -82, z: -86, kind: 'flame_vent' },
    { id: 'trap_sr_2', x: -90, z: -96, kind: 'spike_rune' },
    { id: 'trap_sr_3', x: -110, z: -84, kind: 'flame_vent' },
    { id: 'trap_sr_4', x: -118, z: -98, kind: 'spike_rune' }
  ];
  return locs.map((t, idx) => ({
    id: t.id,
    region: 'sunken_ruins',
    pos: { x: t.x, y: getTerrainHeight(t.x, t.z), z: t.z },
    kind: t.kind,
    active: false,
    timer: idx * 1.1
  }));
}

export function createInitialEnemies(): EnemyState[] {
  const spawns: Array<{ id: string; type: EnemyType; region: RegionId; x: number; z: number }> = [
    // Forgotten Kingdom (Village, Bridge, Castle, Graveyard)
    { id: 'e_sol_1', type: 'corrupted_soldier', region: 'forgotten_kingdom', x: -18, z: 14 },
    { id: 'e_orc_1', type: 'orc', region: 'forgotten_kingdom', x: -24, z: -2 },
    { id: 'e_orc_2', type: 'orc', region: 'forgotten_kingdom', x: 18, z: -6 },
    { id: 'e_troll_1', type: 'troll', region: 'forgotten_kingdom', x: -12, z: -48 },
    { id: 'e_ghost_1', type: 'ghost', region: 'forgotten_kingdom', x: 30, z: -52 },
    { id: 'e_skel_1', type: 'skeleton_warrior', region: 'forgotten_kingdom', x: 28, z: -58 },
    { id: 'e_skel_2', type: 'skeleton_warrior', region: 'forgotten_kingdom', x: 35, z: -66 },
    { id: 'e_knight_1', type: 'cursed_knight', region: 'forgotten_kingdom', x: 0, z: -64 },
    { id: 'e_knight_2', type: 'cursed_knight', region: 'forgotten_kingdom', x: 12, z: -78 },

    // Whispering Forest (Spiders, Wolves, Orcs, Trolls, Wraiths, Forest Monsters)
    { id: 'e_wolf_1', type: 'shadow_wolf', region: 'whispering_forest', x: 70, z: -4 },
    { id: 'e_wolf_2', type: 'shadow_wolf', region: 'whispering_forest', x: 86, z: 16 },
    { id: 'e_spider_1', type: 'giant_spider', region: 'whispering_forest', x: 94, z: 2 },
    { id: 'e_spider_2', type: 'giant_spider', region: 'whispering_forest', x: 118, z: 22 },
    { id: 'e_troll_2', type: 'troll', region: 'whispering_forest', x: 106, z: 10 },
    { id: 'e_wraith_1', type: 'soul_wraith', region: 'whispering_forest', x: 92, z: 42 },
    { id: 'e_ent_1', type: 'forest_monster', region: 'whispering_forest', x: 100, z: 40 },
    { id: 'e_ent_2', type: 'forest_monster', region: 'whispering_forest', x: 126, z: 54 },

    // Sunken Ruins (Wraiths, Ghosts, Skeletons, Knights, Spiders)
    { id: 'e_ghost_2', type: 'ghost', region: 'sunken_ruins', x: -66, z: -64 },
    { id: 'e_wraith_2', type: 'soul_wraith', region: 'sunken_ruins', x: -82, z: -88 },
    { id: 'e_skel_3', type: 'skeleton_warrior', region: 'sunken_ruins', x: -68, z: -74 },
    { id: 'e_skel_4', type: 'skeleton_warrior', region: 'sunken_ruins', x: -78, z: -90 },
    { id: 'e_knight_3', type: 'cursed_knight', region: 'sunken_ruins', x: -88, z: -80 },
    { id: 'e_spider_3', type: 'giant_spider', region: 'sunken_ruins', x: -112, z: -94 }
  ];

  return spawns.map((s) => {
    const def = ENEMY_DEFS[s.type];
    const y = getTerrainHeight(s.x, s.z);
    return {
      id: s.id,
      type: s.type,
      region: s.region,
      spawnPos: { x: s.x, y, z: s.z },
      pos: { x: s.x, y, z: s.z },
      yaw: Math.random() * Math.PI * 2,
      hp: def.maxHp,
      maxHp: def.maxHp,
      stagger: 0,
      maxStagger: def.maxStagger,
      state: 'patrol',
      stateTimer: 1.5,
      targetPlayerId: null,
      attackKind: def.attackKind,
      attackVariant: 0,
      invisibleTimer: 0,
      blocking: false,
      respawnTimer: 0
    };
  });
}

export function createInitialBosses(): BossState[] {
  const locs: Array<{ id: BossId; region: RegionId; x: number; z: number; radius: number }> = [
    { id: 'ashen_warden', region: 'forgotten_kingdom', x: 0, z: -122, radius: 21 },
    { id: 'hollow_beast', region: 'whispering_forest', x: 146, z: 42, radius: 22 },
    { id: 'queen_of_shadows', region: 'sunken_ruins', x: -100, z: -88, radius: 20 },
    { id: 'fallen_king', region: 'sunken_ruins', x: -150, z: -142, radius: 24 },
    // v3 bosses in existing regions: Thornmother SE Whispering Forest,
    // Drowned Choirmaster southern Sunken Ruins.
    { id: 'thornmother', region: 'whispering_forest', x: 88, z: 64, radius: 17 },
    { id: 'drowned_choirmaster', region: 'sunken_ruins', x: -92, z: -124, radius: 18 }
  ];

  return locs.map((b) => {
    const def = BOSS_DEFS[b.id];
    const y = getTerrainHeight(b.x, b.z);
    return {
      id: b.id,
      name: def.name,
      title: def.title,
      region: b.region,
      arenaCenter: { x: b.x, y, z: b.z },
      arenaRadius: b.radius,
      pos: { x: b.x, y, z: b.z },
      yaw: 0,
      hp: def.maxHp,
      maxHp: def.maxHp,
      stagger: 0,
      maxStagger: def.maxStagger,
      phase: 1,
      state: 'dormant',
      stateTimer: 0,
      currentAttack: 'sweep',
      targetPlayerId: null,
      introShown: false,
      defeated: false,
      respawnTimer: 0,
      rematchLevel: 0,
      enraged: false,
      firstKillDone: false
    };
  });
}


/** Correct node order per puzzle (server-only logic reads this; the hint
 *  shown to players describes the same order in lore terms). */
export const PUZZLE_ORDER: Record<string, string[]> = {
  puzzle_runes: ['rune_ember', 'rune_moon', 'rune_thorn', 'rune_crown'],
  puzzle_braziers: ['brazier_dawn', 'brazier_tide', 'brazier_abyss']
};

export function createInitialPuzzles(): PuzzleState[] {
  const node = (id: string, label: string, x: number, z: number) => ({
    id,
    label,
    pos: { x, y: getTerrainHeight(x, z), z },
    active: false
  });
  return [
    {
      id: 'puzzle_runes',
      name: 'Runes of the Fallen Court',
      region: 'forgotten_kingdom',
      hint: 'Castle courtyard rune stones: wake Ember first, then Moon, then Thorn, and Crown last. A wrong stone forgets all.',
      solved: false,
      progress: 0,
      nodes: [
        node('rune_ember', 'Ember Rune', -14, -70),
        node('rune_moon', 'Moon Rune', 14, -70),
        node('rune_thorn', 'Thorn Rune', -14, -88),
        node('rune_crown', 'Crown Rune', 14, -88)
      ],
      rewardLabel: '300 Gold + 2 Ember Shards'
    },
    {
      id: 'puzzle_braziers',
      name: 'Braziers of the Drowned Choir',
      region: 'sunken_ruins',
      hint: 'Sunken Ruins braziers: light Dawn, then Tide, then Abyss. A wrong flame drowns the rest.',
      solved: false,
      progress: 0,
      nodes: [
        node('brazier_dawn', 'Dawn Brazier', -76, -84),
        node('brazier_tide', 'Tide Brazier', -84, -102),
        node('brazier_abyss', 'Abyss Brazier', -64, -96)
      ],
      rewardLabel: '350 Gold + 2 Ember Shards'
    }
  ];
}

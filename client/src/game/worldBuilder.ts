import * as THREE from 'three';
import {
  getRegionAt,
  getTerrainHeight,
  WORLD_OBSTACLES
} from '../../../shared/worldLayout';
import {
  ChestState,
  CollectibleState,
  CoopDoorState,
  RegionId,
  ShrineState,
  TrapState
} from '../../../shared/types';
import { assetManager, ModelKey } from './assetLoader';
import { generateTerrainPBRTextures } from './pbrTextures';

export interface WorldHandles {
  waterMesh: THREE.Mesh;
  foliageGroups: THREE.Object3D[];
  shrineVisuals: Map<string, { flame: THREE.Mesh; light: THREE.PointLight; ring: THREE.Mesh }>;
  chestVisuals: Map<string, { closedMesh: THREE.Group; openMesh: THREE.Group; glow: THREE.Mesh }>;
  collectibleVisuals: Map<string, THREE.Group>;
  doorVisuals: Map<string, { gate: THREE.Group; padA: THREE.Mesh; padB: THREE.Mesh }>;
  trapVisuals: Map<string, THREE.Mesh>;
  particles: THREE.Points;
  ambientLight: THREE.HemisphereLight;
  dirLight: THREE.DirectionalLight;
  update: (
    time: number,
    playerRegion: RegionId,
    shrines: ShrineState[],
    chests: ChestState[],
    collectibles: CollectibleState[],
    doors: CoopDoorState[],
    traps: TrapState[],
    scene: THREE.Scene
  ) => void;
}

// Deterministic pseudo-random helper so both players see the exact same forest & rocks
function seeded(i: number): number {
  const x = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function placeModel(
  scene: THREE.Scene,
  key: ModelKey,
  x: number,
  z: number,
  height: number,
  yaw = 0,
  yOverride?: number
): THREE.Group {
  const m = assetManager.spawnClone(key, height);
  const y = yOverride !== undefined ? yOverride : getTerrainHeight(x, z);
  m.position.set(x, m.position.y + y, z);
  m.rotation.y = yaw;
  scene.add(m);
  return m;
}

function getVisualTerrainHeight(x: number, z: number): number {
  const base = getTerrainHeight(x, z);
  // Surrounding distant mountain ring outside playable bounds (x in [-178..176], z in [-172..82])
  const distEdgeX = Math.max(0, Math.abs(x) - 168);
  const distEdgeZ = Math.max(0, z > 72 ? z - 72 : z < -164 ? -164 - z : 0);
  const edge = Math.max(distEdgeX, distEdgeZ);
  if (edge > 0) {
    const ridge =
      Math.sin(x * 0.045) * Math.cos(z * 0.042) * 0.5 + 0.5 +
      Math.sin(x * 0.11 + z * 0.09) * 0.25;
    return base + Math.min(44, edge * 0.85 * (0.65 + ridge));
  }
  return base;
}

export function buildFantasyWorld(scene: THREE.Scene, renderer: THREE.WebGLRenderer): WorldHandles {
  // 1. HDRI Environment Reflection Map for realistic PBR metal/water speculars
  const hdr = assetManager.getHDRI();
  if (hdr) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envRT = pmrem.fromEquirectangular(hdr);
    scene.environment = envRT.texture;
    scene.environmentIntensity = 0.65;
    pmrem.dispose();
  }

  // 2. Atmospheric Sky Dome + Moon + Stars
  const skyGeo = new THREE.SphereGeometry(280, 32, 20);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color('#090f24') },
      midColor: { value: new THREE.Color('#1d243b') },
      horizonColor: { value: new THREE.Color('#3b3248') }
    },
    vertexShader: `
      varying vec3 vWorldPos;
      void main() {
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      varying vec3 vWorldPos;
      void main() {
        float h = normalize(vWorldPos).y;
        vec3 col = mix(horizonColor, midColor, smoothstep(-0.05, 0.22, h));
        col = mix(col, topColor, smoothstep(0.22, 0.78, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  scene.add(new THREE.Mesh(skyGeo, skyMat));

  const moonMesh = new THREE.Mesh(
    new THREE.SphereGeometry(9, 24, 18),
    new THREE.MeshBasicMaterial({ color: '#fef3c7', fog: false })
  );
  moonMesh.position.set(-68, 86, -195);
  scene.add(moonMesh);

  const starCount = 450;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const theta = seeded(i * 3) * Math.PI * 2;
    const phi = seeded(i * 3 + 1) * Math.PI * 0.42;
    const r = 245;
    starPos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
    starPos[i * 3 + 1] = Math.cos(phi) * r + 15;
    starPos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r - 45;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  scene.add(
    new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({ color: '#f1f5f9', size: 0.9, transparent: true, opacity: 0.85, fog: false })
    )
  );

  // 3. Directional Sunlight / Moonlight + Hemisphere Light
  const ambientLight = new THREE.HemisphereLight('#a5b8db', '#272432', 1.25);
  scene.add(ambientLight);

  const dirLight = new THREE.DirectionalLight('#ffdfb8', 2.05);
  dirLight.position.set(55, 85, 42);
  dirLight.castShadow = true;
  dirLight.shadow.mapSize.set(2048, 2048);
  dirLight.shadow.bias = -0.0005;
  dirLight.shadow.camera.near = 10;
  dirLight.shadow.camera.far = 240;
  const d = 92;
  dirLight.shadow.camera.left = -d;
  dirLight.shadow.camera.right = d;
  dirLight.shadow.camera.top = d;
  dirLight.shadow.camera.bottom = -d;
  scene.add(dirLight);
  scene.add(dirLight.target);

  // 4. PBR Textured Landscape Terrain with Surrounding Mountain Peaks
  const pbr = generateTerrainPBRTextures();
  const width = 440;
  const depth = 320;
  const centerX = 0;
  const centerZ = -48;
  const segX = 180;
  const segZ = 140;

  const terrainGeo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);

  const colGrass = new THREE.Color('#3c5e3a');
  const colDirt = new THREE.Color('#6b5742');
  const colCobble = new THREE.Color('#5a5b63');
  const colForest = new THREE.Color('#274d33');
  const colRuins = new THREE.Color('#2a283d');
  const colMountain = new THREE.Color('#3a3e4d');
  const tempCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const wx = posAttr.getX(i) + centerX;
    const wz = posAttr.getZ(i) + centerZ;
    const wy = getVisualTerrainHeight(wx, wz);
    posAttr.setXYZ(i, wx, wy, wz);

    const reg = getRegionAt(wx, wz);
    if (wy > 6.5) {
      tempCol.copy(colMountain);
    } else if (reg === 'whispering_forest') {
      tempCol.copy(colForest);
      // Forest trail toward Boss 2
      if (Math.abs(wz - 12) < 3.2 && wx < 95) tempCol.lerp(colDirt, 0.72);
    } else if (reg === 'sunken_ruins') {
      tempCol.copy(colRuins);
    } else {
      tempCol.copy(colGrass);
      // Dirt & stone roads from Spawn -> Bridge -> Castle -> Ashen Warden
      if (Math.abs(wx) < 4.5 && wz > -135 && wz < 22) {
        tempCol.lerp(wz < -48 ? colCobble : colDirt, 0.85);
      }
      // East forest trail
      if (Math.abs(wz - 10) < 3.5 && wx > 0 && wx < 56) {
        tempCol.lerp(colDirt, 0.8);
      }
      // Village dirt plaza
      if (Math.hypot(wx + 24, wz - 14) < 12) {
        tempCol.lerp(colDirt, 0.6);
      }
    }
    const n = Math.sin(wx * 0.22) * Math.cos(wz * 0.21) * 0.05;
    colors[i * 3] = Math.max(0, Math.min(1, tempCol.r + n));
    colors[i * 3 + 1] = Math.max(0, Math.min(1, tempCol.g + n));
    colors[i * 3 + 2] = Math.max(0, Math.min(1, tempCol.b + n));
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: pbr.albedoMap,
    normalMap: pbr.normalMap,
    normalScale: new THREE.Vector2(0.95, 0.95),
    roughnessMap: pbr.roughnessMap,
    vertexColors: true,
    roughness: 0.9,
    metalness: 0.05
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);

  // 5. High-Quality Water River & Waterfall
  const waterGeo = new THREE.PlaneGeometry(118, 28, 48, 16);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#17485c',
    normalMap: pbr.waterNormalMap,
    normalScale: new THREE.Vector2(0.8, 0.8),
    roughness: 0.12,
    metalness: 0.85,
    transparent: true,
    opacity: 0.84
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(0, -2.05, -32);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  // Small Pond in Whispering Forest (around 78, -14)
  const pond = new THREE.Mesh(new THREE.CircleGeometry(9.5, 28), waterMat);
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(78, getTerrainHeight(78, -14) - 0.15, -14);
  scene.add(pond);

  // Waterfall cascading down western cliff into river gorge at (-44, -32)
  const wfMat = new THREE.MeshStandardMaterial({
    color: '#7dd3fc',
    emissive: '#38bdf8',
    emissiveIntensity: 0.45,
    normalMap: pbr.waterNormalMap,
    transparent: true,
    opacity: 0.72,
    roughness: 0.15
  });
  const waterfall = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 13), wfMat);
  waterfall.position.set(-44, 3.8, -32);
  waterfall.rotation.y = Math.PI / 2;
  scene.add(waterfall);

  // 6. Stone Bridge (Real medieval stone bridge segments + Watchtowers + Torches)
  for (let z = -46; z <= -18; z += 4) {
    const h = getTerrainHeight(0, z);
    const seg = assetManager.spawnClone('env_bridge', 3.4);
    seg.scale.x *= 2.8;
    seg.scale.z *= 1.6;
    seg.position.set(0, h - 1.15, z);
    scene.add(seg);

    if (z === -46 || z === -34 || z === -22) {
      for (const sx of [-4.4, 4.4]) {
        placeModel(scene, 'prop_torch', sx, z, 2.2, 0, h + 0.35);
      }
    }
  }
  placeModel(scene, 'env_watchtower', -6.8, -18, 9.5, 0);
  placeModel(scene, 'env_watchtower', 6.8, -18, 9.5, 0);

  // 7. World Obstacles -> Real 3D Medieval Houses, Castle Walls, Towers, Trees, Statues, Pillars!
  const foliageGroups: THREE.Object3D[] = [];
  let treeVar = 0;
  let houseVar = 0;

  for (const obs of WORLD_OBSTACLES) {
    const baseY = obs.yBase ?? getTerrainHeight(obs.x, obs.z);
    if (obs.kind === 'house') {
      const keys: ModelKey[] = ['env_house_1', 'env_house_2', 'env_house_3', 'env_inn'];
      const key = keys[houseVar++ % keys.length];
      const h = placeModel(scene, key, obs.x, obs.z, obs.height * 1.45, (houseVar % 4) * (Math.PI / 2), baseY);
      h.scale.x *= 1.15;
      h.scale.z *= 1.15;
    } else if (obs.kind === 'tower') {
      const key: ModelKey = obs.z < -70 ? 'env_tower_pointy' : 'env_tower_large';
      const t = placeModel(scene, key, obs.x, obs.z, obs.height * 1.15, 0, baseY);
      t.scale.x *= 1.35;
      t.scale.z *= 1.35;
    } else if (obs.kind === 'wall') {
      // Span wall models cleanly across the obstacle's width or depth
      const alongX = obs.halfW >= obs.halfD;
      const span = (alongX ? obs.halfW : obs.halfD) * 2;
      const count = Math.max(1, Math.round(span / 6.5));
      for (let i = 0; i < count; i++) {
        const offset = -span / 2 + ((i + 0.5) / count) * span;
        const wx = alongX ? obs.x + offset : obs.x;
        const wz = alongX ? obs.z : obs.z + offset;
        const w = placeModel(
          scene,
          i === Math.floor(count / 2) && obs.id === 'cast_w1' ? 'env_wall_gate' : 'env_wall_tall',
          wx,
          wz,
          obs.height,
          alongX ? 0 : Math.PI / 2,
          baseY
        );
        w.scale.x *= 1.3;
      }
    } else if (obs.kind === 'ruin_pillar') {
      const pKey: ModelKey = obs.id.includes('3') ? 'prop_column_broken' : 'prop_column';
      placeModel(scene, pKey, obs.x, obs.z, obs.height, seeded(obs.x) * Math.PI, baseY);
      placeModel(scene, 'prop_torch', obs.x + 1.2, obs.z + 1.2, 2.3, 0, baseY);
    } else if (obs.kind === 'statue') {
      placeModel(scene, 'prop_column', obs.x, obs.z, obs.height * 0.85, 0, baseY);
      placeModel(scene, 'prop_candelabrum', obs.x + 1.4, obs.z, 2.4, 0, baseY);
    } else if (obs.kind === 'tree') {
      const keys: ModelKey[] = ['env_tree_1', 'env_tree_2', 'env_willow_1', 'env_pine_1', 'env_pine_2'];
      const t = placeModel(scene, keys[treeVar++ % keys.length], obs.x, obs.z, obs.height * 0.85, seeded(treeVar) * Math.PI * 2, baseY);
      foliageGroups.push(t);
    } else if (obs.kind === 'rock') {
      const span = obs.halfD * 2;
      for (let i = -1; i <= 1; i++) {
        placeModel(scene, 'env_rock_moss_3', obs.x, obs.z + i * (span / 3), obs.height * 0.85, i * 1.1, baseY);
      }
    }
  }

  // Castle Banners, Ruin Archway & Village Storytelling Props (Carts, Barrels, Crates, Campfires, Fences)
  placeModel(scene, 'env_banner', -5.6, -49, 4.0, 0);
  placeModel(scene, 'env_banner', 5.6, -49, 4.0, 0);
  placeModel(scene, 'env_well', -14, 15, 2.6, 0.4);
  placeModel(scene, 'env_bell_tower', 24, 24, 9.2, -0.5);
  placeModel(scene, 'prop_cart', -18, 18, 1.8, 0.8);
  placeModel(scene, 'prop_cart', 18, 14, 1.8, -0.6);
  placeModel(scene, 'prop_bonfire', -21, 13, 1.1, 0);
  placeModel(scene, 'prop_bonfire', 14, 11, 1.1, 0);
  placeModel(scene, 'prop_barrel', -19.5, 19.5, 1.0, 0.2);
  placeModel(scene, 'prop_barrel', -18.6, 20.2, 1.0, 1.1);
  placeModel(scene, 'prop_crate', -21, 21, 0.95, 0.4);
  placeModel(scene, 'prop_crate', 21, 15, 0.95, -0.3);
  placeModel(scene, 'prop_fence', -13, 21, 1.1, 0.15);
  placeModel(scene, 'prop_fence', -10.5, 21.4, 1.1, 0.15);

  // Graveyard Gravestones, Skulls & Dead Trees (east of castle)
  for (let i = 0; i < 14; i++) {
    const gx = 22 + (i % 4) * 5.2 + seeded(i) * 1.1;
    const gz = -52 - Math.floor(i / 4) * 5.6 + seeded(i + 30) * 1.0;
    const gs = placeModel(scene, 'prop_gravestone', gx, gz, 1.8, (seeded(i + 10) - 0.5) * 0.5);
    gs.rotation.z = (seeded(i + 20) - 0.5) * 0.18;
    if (i % 3 === 0) placeModel(scene, 'prop_skull', gx + 0.6, gz + 0.7, 0.45, seeded(i));
  }
  placeModel(scene, 'env_dead_tree_1', 39, -54, 7.2, 0.8);
  placeModel(scene, 'env_dead_tree_2', 36, -74, 8.0, -1.2);

  // Sunken Ruins Entrance Archways & Underground Pillars
  placeModel(scene, 'prop_dungeon_arch', -58, -62, 7.5, Math.PI / 2);
  placeModel(scene, 'prop_candelabrum', -65, -62, 2.5, 0);
  placeModel(scene, 'prop_candelabrum', -65, -70, 2.5, 0);
  placeModel(scene, 'prop_dungeon_arch', -122, -108, 7.8, 0);

  // 8. Dense Natural Forests, Dead Trees, Bushes, Grass Patches, Flowers & Boulders
  const treeKeys: ModelKey[] = ['env_tree_1', 'env_tree_2', 'env_pine_1', 'env_pine_2', 'env_willow_1'];
  const deadKeys: ModelKey[] = ['env_dead_tree_1', 'env_dead_tree_2'];

  // Forest & Kingdom Perimeter Trees (avoiding roads, bridge, and boss arenas)
  for (let i = 0; i < 110; i++) {
    const isForest = i < 72;
    const tx = isForest
      ? 56 + seeded(i * 7 + 1) * 116
      : (seeded(i * 7 + 1) > 0.5 ? 1 : -1) * (16 + seeded(i * 11 + 2) * 38);
    const tz = isForest
      ? -40 + seeded(i * 13 + 3) * 118
      : -135 + seeded(i * 17 + 4) * 195;

    // Keep clear of bridge channel, castle interior, trails, and boss arenas
    if (Math.abs(tz + 32) < 15 && Math.abs(tx) < 52) continue;
    if (Math.abs(tx) < 33 && tz < -47 && tz > -98) continue;
    if (Math.hypot(tx, tz - 14) < 13) continue;
    if (Math.hypot(tx, tz + 122) < 23) continue;
    if (Math.hypot(tx - 146, tz - 42) < 23) continue;
    if (Math.hypot(tx - 78, tz + 14) < 11) continue;
    if (Math.abs(tz - 12) < 4.5 && tx > 0 && tx < 95) continue;

    const isDead = !isForest && seeded(i * 19) > 0.55;
    const key = isDead
      ? deadKeys[i % deadKeys.length]
      : treeKeys[i % treeKeys.length];
    const h = 6.2 + seeded(i * 23) * 5.8;
    const tr = placeModel(scene, key, tx, tz, h, seeded(i * 29) * Math.PI * 2);
    if (!isDead) foliageGroups.push(tr);
  }

  // Bushes, Grass Patches, Flowers, Mossy Logs & Stumps
  const natureClutter: ModelKey[] = [
    'env_grass_1',
    'env_grass_2',
    'env_grass_1',
    'env_bush_1',
    'env_bush_2',
    'env_flowers',
    'env_plant_1',
    'env_stump_moss',
    'env_log_moss'
  ];
  for (let i = 0; i < 240; i++) {
    const gx = -52 + seeded(i * 31 + 5) * 222;
    const gz = -138 + seeded(i * 37 + 7) * 214;
    if (Math.abs(tzCheck(gz)) < 11 && Math.abs(gx) < 50) continue;
    if (Math.abs(gx) < 5.5 && gz > -135 && gz < 20) continue;
    if (gx < -45 && gz < -35) continue; // underground ruins
    if (Math.hypot(gx - 78, gz + 14) < 9.5) continue;

    const key = natureClutter[i % natureClutter.length];
    const targetH =
      key === 'env_grass_1' || key === 'env_grass_2'
        ? 0.8 + seeded(i) * 0.65
        : key === 'env_flowers'
        ? 0.65
        : key === 'env_bush_1' || key === 'env_bush_2'
        ? 1.4 + seeded(i) * 0.9
        : 1.05;
    placeModel(scene, key, gx, gz, targetH, seeded(i * 41) * Math.PI * 2);
  }

  // Glowing Bioluminescent Mushrooms in Whispering Forest
  for (let i = 0; i < 36; i++) {
    const mx = 60 + seeded(i * 43 + 9) * 108;
    const mz = -28 + seeded(i * 47 + 11) * 102;
    const mKey: ModelKey = i % 2 === 0 ? 'env_mushroom_1' : 'env_mushroom_2';
    const mush = placeModel(scene, mKey, mx, mz, 0.75 + seeded(i) * 0.45, seeded(i) * Math.PI * 2);
    mush.traverse((o) => {
      const mm = o as THREE.Mesh;
      if (mm.isMesh && mm.material) {
        const mat = (mm.material as THREE.MeshStandardMaterial).clone();
        mat.emissive = new THREE.Color('#2dd4bf');
        mat.emissiveIntensity = 0.85;
        mm.material = mat;
      }
    });
  }

  // Rocks & Boulders scattered naturally across hills, cliffs & riverbanks
  const rockKeys: ModelKey[] = ['env_rock_1', 'env_rock_3', 'env_rock_5', 'env_rock_moss_1', 'env_rock_moss_3'];
  for (let i = 0; i < 85; i++) {
    const rx = -158 + seeded(i * 53 + 13) * 328;
    const rz = -158 + seeded(i * 59 + 17) * 234;
    if (Math.abs(rx) < 8 && rz > -135 && rz < 24) continue;
    if (Math.hypot(rx - 146, rz - 42) < 20) continue;
    if (Math.hypot(rx + 150, rz + 142) < 22) continue;
    const rH = 1.1 + seeded(i * 61) * 2.4;
    placeModel(scene, rockKeys[i % rockKeys.length], rx, rz, rH, seeded(i * 67) * Math.PI * 2);
  }

  // Sunken Ruins Cavern Canopy Overhang
  const cavernRoof = new THREE.Mesh(
    new THREE.BoxGeometry(128, 4, 134),
    new THREE.MeshStandardMaterial({ color: '#11101a', roughness: 0.95 })
  );
  cavernRoof.position.set(-116, 12.5, -104);
  scene.add(cavernRoof);

  // 9. Eternal Shrines (Bonfire + Sword Pedestal + Point Light + Glowing Rune Ring)
  const shrineVisuals = new Map<string, { flame: THREE.Mesh; light: THREE.PointLight; ring: THREE.Mesh }>();
  const shrinePositions = [
    { id: 'shrine_awakening', x: 0, z: 14 },
    { id: 'shrine_castle', x: -18, z: -85 },
    { id: 'shrine_forest', x: 76, z: 12 },
    { id: 'shrine_ruins', x: -72, z: -66 },
    { id: 'shrine_throne', x: -122, z: -118 }
  ];
  for (const sp of shrinePositions) {
    const y = getTerrainHeight(sp.x, sp.z);
    const grp = new THREE.Group();
    grp.position.set(sp.x, y, sp.z);

    const bonfire = assetManager.spawnClone('prop_bonfire', 0.95);
    grp.add(bonfire);
    const sword = assetManager.spawnClone('wep_moon_sword', 1.65);
    sword.position.set(0, 0.9, 0);
    sword.rotation.x = Math.PI;
    grp.add(sword);

    const flame = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.32, 1),
      new THREE.MeshBasicMaterial({ color: '#fbbf24' })
    );
    flame.position.y = 1.2;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.65, 2.0, 32),
      new THREE.MeshBasicMaterial({ color: '#f59e0b', transparent: true, opacity: 0.55, side: THREE.DoubleSide })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    const light = new THREE.PointLight('#fb923c', 4.5, 22);
    light.position.y = 2.1;
    grp.add(flame, ring, light);
    scene.add(grp);
    shrineVisuals.set(sp.id, { flame, light, ring });
  }

  // 10. Treasure Chests (Real Closed/Open GLB Chests)
  const chestVisuals = new Map<string, { closedMesh: THREE.Group; openMesh: THREE.Group; glow: THREE.Mesh }>();
  const chestDefs = [
    { id: 'chest_village', x: -28, z: 16, yaw: 0.6 },
    { id: 'chest_graveyard', x: 36, z: -62, yaw: -1.1 },
    { id: 'chest_forest_glade', x: 92, z: -6, yaw: 0.2 },
    { id: 'chest_forest_armor', x: 132, z: 66, yaw: -2.2 },
    { id: 'chest_ruins_staff', x: -80, z: -98, yaw: 0.9 },
    { id: 'chest_ruins_halberd', x: -115, z: -70, yaw: -0.7 }
  ];
  for (const cd of chestDefs) {
    const y = getTerrainHeight(cd.x, cd.z);
    const grp = new THREE.Group();
    grp.position.set(cd.x, y, cd.z);
    grp.rotation.y = cd.yaw;

    const closedMesh = assetManager.spawnClone('prop_chest_closed', 1.15);
    const openMesh = assetManager.spawnClone('prop_chest_open', 1.45);
    openMesh.visible = false;
    const glow = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.2, 0),
      new THREE.MeshBasicMaterial({ color: '#fde047' })
    );
    glow.position.y = 1.45;
    grp.add(closedMesh, openMesh, glow);
    scene.add(grp);
    chestVisuals.set(cd.id, { closedMesh, openMesh, glow });
  }

  // 11. Collectibles (Real Scrolls & Glowing Crystals)
  const collectibleVisuals = new Map<string, THREE.Group>();
  const colPositions = [
    { id: 'col_lore_1', x: 6, z: -2, color: '#fde68a', isScroll: true },
    { id: 'col_shard_1', x: -19, z: 8, color: '#fb923c', isScroll: false },
    { id: 'col_shard_2', x: 22, z: -72, color: '#fb923c', isScroll: false },
    { id: 'col_lore_2', x: 84, z: 22, color: '#fde68a', isScroll: true },
    { id: 'col_bloom_1', x: 105, z: -12, color: '#2dd4bf', isScroll: false },
    { id: 'col_shard_3', x: 128, z: 22, color: '#fb923c', isScroll: false },
    { id: 'col_lore_3', x: -76, z: -74, color: '#fde68a', isScroll: true },
    { id: 'col_shard_4', x: -94, z: -104, color: '#fb923c', isScroll: false },
    { id: 'col_bloom_2', x: -128, z: -114, color: '#c084fc', isScroll: false }
  ];
  for (const cp of colPositions) {
    const y = getTerrainHeight(cp.x, cp.z) + 0.65;
    const grp = new THREE.Group();
    grp.position.set(cp.x, y, cp.z);
    const item = assetManager.spawnClone(cp.isScroll ? 'prop_scroll' : 'wep_staff_gem', cp.isScroll ? 0.55 : 0.75);
    const halo = new THREE.Mesh(
      new THREE.TorusGeometry(0.45, 0.035, 8, 20),
      new THREE.MeshBasicMaterial({ color: cp.color, transparent: true, opacity: 0.75 })
    );
    grp.add(item, halo);
    scene.add(grp);
    collectibleVisuals.set(cp.id, grp);
  }

  // 12. Co-Op Twin Seal Ancient Gates
  const doorVisuals = new Map<string, { gate: THREE.Group; padA: THREE.Mesh; padB: THREE.Mesh }>();
  const doorDefs = [
    { id: 'door_grove', x: 110, z: 30, yaw: Math.PI / 2, width: 9, padA: [104, 26], padB: [104, 34] },
    { id: 'door_throne', x: -122, z: -110, yaw: 0, width: 10, padA: [-126, -104], padB: [-118, -104] }
  ];
  for (const dd of doorDefs) {
    const y = getTerrainHeight(dd.x, dd.z);
    const gate = assetManager.spawnClone('env_wall_gate', 6.8);
    gate.scale.x *= 1.65;
    gate.position.set(dd.x, y, dd.z);
    gate.rotation.y = dd.yaw;
    scene.add(gate);

    const makePad = (px: number, pz: number) => {
      const py = getTerrainHeight(px, pz);
      const pad = new THREE.Mesh(
        new THREE.CylinderGeometry(1.55, 1.7, 0.16, 24),
        new THREE.MeshStandardMaterial({
          color: '#312e81',
          emissive: '#6366f1',
          emissiveIntensity: 0.75
        })
      );
      pad.position.set(px, py + 0.08, pz);
      scene.add(pad);
      return pad;
    };
    doorVisuals.set(dd.id, {
      gate,
      padA: makePad(dd.padA[0], dd.padA[1]),
      padB: makePad(dd.padB[0], dd.padB[1])
    });
  }

  // 13. Traps in Sunken Ruins
  const trapVisuals = new Map<string, THREE.Mesh>();
  for (const tc of [
    { id: 'trap_sr_1', x: -82, z: -86 },
    { id: 'trap_sr_2', x: -90, z: -96 },
    { id: 'trap_sr_3', x: -110, z: -84 },
    { id: 'trap_sr_4', x: -118, z: -98 }
  ]) {
    const y = getTerrainHeight(tc.x, tc.z);
    const plate = new THREE.Mesh(
      new THREE.CylinderGeometry(1.5, 1.5, 0.12, 16),
      new THREE.MeshStandardMaterial({ color: '#451a1a', emissive: '#ef4444', emissiveIntensity: 0.45 })
    );
    plate.position.set(tc.x, y + 0.06, tc.z);
    scene.add(plate);
    trapVisuals.set(tc.id, plate);
  }

  // 14. Atmospheric Floating Fireflies / Ash Particles
  const pCount = 600;
  const pPos = new Float32Array(pCount * 3);
  for (let i = 0; i < pCount; i++) {
    pPos[i * 3] = (seeded(i * 71) - 0.5) * 350;
    pPos[i * 3 + 1] = 0.8 + seeded(i * 73) * 14;
    pPos[i * 3 + 2] = -165 + seeded(i * 79) * 245;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({
    color: '#fde68a',
    size: 0.3,
    transparent: true,
    opacity: 0.68
  });
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);

  const fogColorKingdom = new THREE.Color('#192033');
  const fogColorForest = new THREE.Color('#0f2923');
  const fogColorRuins = new THREE.Color('#100c1f');
  const currentFogColor = new THREE.Color('#192033');

  const update: WorldHandles['update'] = (
    time,
    playerRegion,
    shrines,
    chests,
    collectibles,
    doors,
    traps,
    sc
  ) => {
    // Animate water normal offset & gentle tide
    pbr.waterNormalMap.offset.x = time * 0.03;
    pbr.waterNormalMap.offset.y = time * 0.018;
    waterMesh.position.y = -2.05 + Math.sin(time * 1.4) * 0.05;

    // Gentle tree sway in wind
    for (let i = 0; i < foliageGroups.length; i++) {
      foliageGroups[i].rotation.z = Math.sin(time * 0.85 + i) * 0.018;
    }

    // Drift atmospheric fireflies/ash
    const arr = particles.geometry.attributes.position.array as Float32Array;
    for (let i = 0; i < pCount; i++) {
      arr[i * 3 + 1] += Math.sin(time * 1.2 + i) * 0.007;
    }
    particles.geometry.attributes.position.needsUpdate = true;

    // Region-based atmospheric fog
    const targetFog =
      playerRegion === 'whispering_forest'
        ? fogColorForest
        : playerRegion === 'sunken_ruins'
        ? fogColorRuins
        : fogColorKingdom;
    currentFogColor.lerp(targetFog, 0.04);
    if (sc.fog instanceof THREE.FogExp2) {
      sc.fog.color.copy(currentFogColor);
      const targetDensity =
        playerRegion === 'whispering_forest' ? 0.011 : playerRegion === 'sunken_ruins' ? 0.015 : 0.007;
      sc.fog.density += (targetDensity - sc.fog.density) * 0.04;
    }
    pMat.color.set(
      playerRegion === 'whispering_forest'
        ? '#5eead4'
        : playerRegion === 'sunken_ruins'
        ? '#a78bfa'
        : '#fbbf24'
    );

    for (const s of shrines) {
      const v = shrineVisuals.get(s.id);
      if (!v) continue;
      v.flame.rotation.y = time * 2.1;
      v.flame.scale.setScalar(s.lit ? 1.0 + Math.sin(time * 6) * 0.14 : 0.45);
      (v.flame.material as THREE.MeshBasicMaterial).color.set(s.lit ? '#fbbf24' : '#64748b');
      v.light.intensity = s.lit ? 4.8 + Math.sin(time * 5) * 0.8 : 0.9;
      v.ring.visible = s.lit;
    }

    for (const c of chests) {
      const v = chestVisuals.get(c.id);
      if (!v) continue;
      v.closedMesh.visible = !c.opened;
      v.openMesh.visible = c.opened;
      v.glow.visible = !c.opened;
      v.glow.rotation.y = time * 2.5;
    }

    for (const col of collectibles) {
      const v = collectibleVisuals.get(col.id);
      if (!v) continue;
      v.visible = !col.collected;
      v.rotation.y = time * 1.8;
      v.position.y = col.pos.y + Math.sin(time * 2.5) * 0.14;
    }

    for (const d of doors) {
      const v = doorVisuals.get(d.id);
      if (!v) continue;
      const baseY = getTerrainHeight(d.pos.x, d.pos.z);
      const targetY = d.open ? baseY - 7.5 : baseY;
      v.gate.position.y += (targetY - v.gate.position.y) * 0.1;
      (v.padA.material as THREE.MeshStandardMaterial).emissive.set(
        d.padAActive || d.open ? '#fbbf24' : '#6366f1'
      );
      (v.padB.material as THREE.MeshStandardMaterial).emissive.set(
        d.padBActive || d.open ? '#fbbf24' : '#6366f1'
      );
    }

    for (const t of traps) {
      const v = trapVisuals.get(t.id);
      if (!v) continue;
      (v.material as THREE.MeshStandardMaterial).emissiveIntensity = t.active ? 3.2 : 0.4;
    }
  };

  return {
    waterMesh,
    foliageGroups,
    shrineVisuals,
    chestVisuals,
    collectibleVisuals,
    doorVisuals,
    trapVisuals,
    particles,
    ambientLight,
    dirLight,
    update
  };
}

function tzCheck(z: number): number {
  return z + 32;
}

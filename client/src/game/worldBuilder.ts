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
  TrapState,
  WorldEnvironmentState
} from '../../../shared/types';
import { assetManager, ModelKey } from './assetLoader';
import { generateTerrainPBRTextures } from './pbrTextures';
import { ResolvedGraphicsProfile } from './graphicsSettings';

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
    dt: number,
    playerRegion: RegionId,
    env: WorldEnvironmentState,
    shrines: ShrineState[],
    chests: ChestState[],
    collectibles: CollectibleState[],
    doors: CoopDoorState[],
    traps: TrapState[],
    scene: THREE.Scene
  ) => void;
}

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
  const distEdgeX = Math.max(0, Math.abs(x) - 168);
  const distEdgeZ = Math.max(0, z > 72 ? z - 72 : z < -164 ? -164 - z : 0);
  const edge = Math.max(distEdgeX, distEdgeZ);
  if (edge > 0) {
    const ridge =
      Math.sin(x * 0.045) * Math.cos(z * 0.042) * 0.5 +
      0.5 +
      Math.sin(x * 0.11 + z * 0.09) * 0.25;
    return base + Math.min(46, edge * 0.88 * (0.65 + ridge));
  }
  return base;
}

/**
 * Creates GPU-instanced meshes from a GLB asset for mobile & 1080p performance.
 */
function addInstancedModel(
  scene: THREE.Scene,
  key: ModelKey,
  transforms: Array<{ x: number; y: number; z: number; rotY: number; scale: number }>,
  castShadow: boolean
) {
  if (transforms.length === 0) return;
  const asset = assetManager.getAsset(key);
  if (!asset) return;

  const baseScale = asset.rawSize.y > 0.001 ? 1 / asset.rawSize.y : 1;
  const dummy = new THREE.Object3D();

  asset.scene.updateMatrixWorld(true);
  asset.scene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;

    const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, transforms.length);
    inst.castShadow = castShadow;
    inst.receiveShadow = true;

    // Preserve local transform inside GLB root relative to scene root
    const localMat = mesh.matrixWorld.clone();

    for (let i = 0; i < transforms.length; i++) {
      const t = transforms[i];
      const s = t.scale * baseScale;
      dummy.position.set(t.x, t.y - asset.rawMinY * s, t.z);
      dummy.rotation.set(0, t.rotY, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix.clone().multiply(localMat));
    }
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
  });
}

export function buildFantasyWorld(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  profile: ResolvedGraphicsProfile
): WorldHandles {
  // 1. HDRI Environment Reflection Map
  const hdr = assetManager.getHDRI();
  if (hdr) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envRT = pmrem.fromEquirectangular(hdr);
    scene.environment = envRT.texture;
    scene.environmentIntensity = profile.isMobile ? 0.45 : 0.65;
    pmrem.dispose();
  }

  // 2. Dynamic Day/Night Sky Dome + Sun + Moon + Stars + Moving Clouds
  const skyUniforms = {
    topColor: { value: new THREE.Color('#091638') },
    midColor: { value: new THREE.Color('#274373') },
    horizonColor: { value: new THREE.Color('#6b7a96') }
  };
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: skyUniforms,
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
        vec3 col = mix(horizonColor, midColor, smoothstep(-0.05, 0.25, h));
        col = mix(col, topColor, smoothstep(0.25, 0.82, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(310, 32, 20), skyMat));

  const sunDisc = new THREE.Mesh(
    new THREE.SphereGeometry(8.5, 20, 16),
    new THREE.MeshBasicMaterial({ color: '#fff3c4', fog: false })
  );
  scene.add(sunDisc);

  const moonMesh = new THREE.Mesh(
    new THREE.SphereGeometry(9.5, 24, 18),
    new THREE.MeshBasicMaterial({ color: '#e2e8f0', fog: false })
  );
  scene.add(moonMesh);

  const starCount = profile.isMobile ? 220 : 480;
  const starPos = new Float32Array(starCount * 3);
  for (let i = 0; i < starCount; i++) {
    const theta = seeded(i * 3) * Math.PI * 2;
    const phi = seeded(i * 3 + 1) * Math.PI * 0.44;
    const r = 265;
    starPos[i * 3] = Math.sin(phi) * Math.cos(theta) * r;
    starPos[i * 3 + 1] = Math.cos(phi) * r + 15;
    starPos[i * 3 + 2] = Math.sin(phi) * Math.sin(theta) * r - 45;
  }
  const starGeo = new THREE.BufferGeometry();
  starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const starMat = new THREE.PointsMaterial({
    color: '#f8fafc',
    size: 1.0,
    transparent: true,
    opacity: 0.4,
    fog: false
  });
  scene.add(new THREE.Points(starGeo, starMat));

  // Moving Clouds
  const cloudGroup = new THREE.Group();
  const cloudMat = new THREE.MeshStandardMaterial({
    color: '#e2e8f0',
    roughness: 1.0,
    metalness: 0.0,
    transparent: true,
    opacity: 0.42,
    depthWrite: false
  });
  const clouds: Array<{ mesh: THREE.Mesh; speed: number }> = [];
  for (let i = 0; i < 16; i++) {
    const c = new THREE.Mesh(new THREE.SphereGeometry(1, 10, 8), cloudMat);
    c.scale.set(16 + seeded(i) * 14, 3.2 + seeded(i + 5) * 2.4, 9 + seeded(i + 9) * 8);
    c.position.set(-190 + seeded(i * 3) * 380, 62 + seeded(i * 7) * 18, -190 + seeded(i * 11) * 290);
    cloudGroup.add(c);
    clouds.push({ mesh: c, speed: 1.2 + seeded(i * 13) * 1.4 });
  }
  scene.add(cloudGroup);

  // 3. Directional Sunlight / Moonlight + Hemisphere Light
  const ambientLight = new THREE.HemisphereLight('#a5b8db', '#272432', 1.25);
  scene.add(ambientLight);

  const dirLight = new THREE.DirectionalLight('#ffdfb8', 2.05);
  dirLight.position.set(55, 85, 42);
  dirLight.castShadow = profile.shadowsEnabled;
  if (profile.shadowsEnabled) {
    dirLight.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
    dirLight.shadow.bias = -0.0005;
    dirLight.shadow.camera.near = 10;
    dirLight.shadow.camera.far = 240;
    const d = profile.isMobile ? 62 : 95;
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
  }
  scene.add(dirLight);
  scene.add(dirLight.target);

  // 4. Poly Haven 1K PBR Terrain + Road Biome Blending
  const fallbackPbr = generateTerrainPBRTextures();
  const grassDiff = assetManager.getTexture('tex_grass_diff') || fallbackPbr.albedoMap;
  const grassNor = assetManager.getTexture('tex_grass_nor') || fallbackPbr.normalMap;
  const grassRough = assetManager.getTexture('tex_grass_rough') || fallbackPbr.roughnessMap;
  [grassDiff, grassNor, grassRough].forEach((t) => {
    t.repeat.set(44, 34);
  });

  const width = 440;
  const depth = 320;
  const centerX = 0;
  const centerZ = -48;
  const segX = profile.isMobile ? 120 : 180;
  const segZ = profile.isMobile ? 96 : 140;

  const terrainGeo = new THREE.PlaneGeometry(width, depth, segX, segZ);
  terrainGeo.rotateX(-Math.PI / 2);
  const posAttr = terrainGeo.attributes.position;
  const colors = new Float32Array(posAttr.count * 3);

  const colGrass = new THREE.Color('#6b8f5e');
  const colDirt = new THREE.Color('#8c6d4e');
  const colMud = new THREE.Color('#5a4635');
  const colSand = new THREE.Color('#a89371');
  const colCobble = new THREE.Color('#777a85');
  const colForest = new THREE.Color('#446b4b');
  const colRuins = new THREE.Color('#3a3754');
  const colMountain = new THREE.Color('#4c5061');
  const tempCol = new THREE.Color();

  for (let i = 0; i < posAttr.count; i++) {
    const wx = posAttr.getX(i) + centerX;
    const wz = posAttr.getZ(i) + centerZ;
    const wy = getVisualTerrainHeight(wx, wz);
    posAttr.setXYZ(i, wx, wy, wz);

    const reg = getRegionAt(wx, wz);
    if (wy > 6.5) {
      tempCol.copy(colMountain);
    } else if (Math.abs(wz + 32) < 13 && Math.abs(wx) < 52 && wy < -0.5) {
      // Sandy / muddy riverbank
      tempCol.copy(wy < -2 ? colMud : colSand);
    } else if (reg === 'whispering_forest') {
      tempCol.copy(colForest);
      if (Math.abs(wz - 12) < 3.2 && wx < 95) tempCol.lerp(colMud, 0.72);
    } else if (reg === 'sunken_ruins') {
      tempCol.copy(colRuins);
    } else {
      tempCol.copy(colGrass);
      if (Math.abs(wx) < 4.5 && wz > -135 && wz < 22) {
        tempCol.lerp(wz < -48 ? colCobble : colDirt, 0.85);
      }
      if (Math.abs(wz - 10) < 3.5 && wx > 0 && wx < 56) {
        tempCol.lerp(colDirt, 0.8);
      }
      if (Math.hypot(wx + 24, wz - 14) < 14) {
        tempCol.lerp(colCobble, 0.65);
      }
    }
    const n = Math.sin(wx * 0.22) * Math.cos(wz * 0.21) * 0.06;
    colors[i * 3] = Math.max(0, Math.min(1, tempCol.r + n));
    colors[i * 3 + 1] = Math.max(0, Math.min(1, tempCol.g + n));
    colors[i * 3 + 2] = Math.max(0, Math.min(1, tempCol.b + n));
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();

  const terrainMat = new THREE.MeshStandardMaterial({
    map: grassDiff,
    normalMap: grassNor,
    normalScale: new THREE.Vector2(1.05, 1.05),
    roughnessMap: grassRough,
    vertexColors: true,
    roughness: 0.88,
    metalness: 0.05
  });
  const terrainMesh = new THREE.Mesh(terrainGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  scene.add(terrainMesh);

  // Stone-paved main road slabs from Spawn -> Bridge -> Castle
  const cobbleDiff = assetManager.getTexture('tex_cobble_diff');
  const cobbleNor = assetManager.getTexture('tex_cobble_nor');
  if (cobbleDiff && cobbleNor) {
    cobbleDiff.repeat.set(2, 24);
    cobbleNor.repeat.set(2, 24);
    const roadMat = new THREE.MeshStandardMaterial({
      map: cobbleDiff,
      normalMap: cobbleNor,
      roughness: 0.78,
      metalness: 0.08
    });
    const roadMesh = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 72, 4, 24), roadMat);
    roadMesh.rotation.x = -Math.PI / 2;
    roadMesh.position.set(0, 0.06, -86);
    roadMesh.receiveShadow = true;
    scene.add(roadMesh);
  }

  // 5. Reflective Water River, Pond & Waterfall
  const waterGeo = new THREE.PlaneGeometry(118, 28, 36, 12);
  waterGeo.rotateX(-Math.PI / 2);
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#17485c',
    normalMap: fallbackPbr.waterNormalMap,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.1,
    metalness: 0.88,
    transparent: true,
    opacity: 0.84
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(0, -2.05, -32);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  const pond = new THREE.Mesh(new THREE.CircleGeometry(9.5, 28), waterMat);
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(78, getTerrainHeight(78, -14) - 0.15, -14);
  scene.add(pond);

  const wfMat = new THREE.MeshStandardMaterial({
    color: '#7dd3fc',
    emissive: '#38bdf8',
    emissiveIntensity: 0.45,
    normalMap: fallbackPbr.waterNormalMap,
    transparent: true,
    opacity: 0.74,
    roughness: 0.15
  });
  const waterfall = new THREE.Mesh(new THREE.PlaneGeometry(6.5, 13), wfMat);
  waterfall.position.set(-44, 3.8, -32);
  waterfall.rotation.y = Math.PI / 2;
  scene.add(waterfall);

  // 6. Stone Bridge + Wooden Footbridge into Whispering Forest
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
  // Wooden footbridge crossing east forest trail
  placeModel(scene, 'env_bridge', 52, 10, 2.2, Math.PI / 2);

  // 7. Medieval Village, Blacksmith, Tavern, Hall, Church/Bell Tower, Mill, Castle Walls & Ruins
  const foliageGroups: THREE.Object3D[] = [];
  let treeVar = 0;
  let houseVar = 0;

  const applyCastleStoneTone = (rootObj: THREE.Object3D) => {
    rootObj.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh) return;
      const toneMat = (orig: THREE.Material) => {
        const m = orig.clone() as THREE.MeshStandardMaterial;
        if (m.color) {
          const lum = 0.2126 * m.color.r + 0.7152 * m.color.g + 0.0722 * m.color.b;
          if (lum > 0.42) {
            m.color.multiplyScalar(0.56);
          }
        }
        m.roughness = Math.max(m.roughness ?? 0.85, 0.85);
        if (cobbleNor && !m.normalMap) {
          m.normalMap = cobbleNor;
          m.normalScale = new THREE.Vector2(0.65, 0.65);
        }
        return m;
      };
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(toneMat) : toneMat(mesh.material);
    });
  };

  for (const obs of WORLD_OBSTACLES) {
    const baseY = obs.yBase ?? getTerrainHeight(obs.x, obs.z);
    if (obs.kind === 'house') {
      let key: ModelKey = 'env_house_1';
      if (obs.id === 'vil_smith') key = 'env_blacksmith';
      else if (obs.id === 'vil_tavern') key = 'env_inn';
      else if (obs.id === 'vil_hall') key = 'env_bell_tower';
      else {
        const keys: ModelKey[] = ['env_house_1', 'env_house_2', 'env_house_3'];
        key = keys[houseVar++ % keys.length];
      }
      const h = placeModel(scene, key, obs.x, obs.z, obs.height * 1.45, (houseVar % 4) * (Math.PI / 2), baseY);
      h.scale.x *= 1.15;
      h.scale.z *= 1.15;
    } else if (obs.kind === 'tower') {
      const key: ModelKey = obs.z < -70 ? 'env_tower_pointy' : 'env_tower_large';
      const t = placeModel(scene, key, obs.x, obs.z, obs.height * 1.15, 0, baseY);
      t.scale.x *= 1.35;
      t.scale.z *= 1.35;
      applyCastleStoneTone(t);
    } else if (obs.kind === 'wall') {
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
        applyCastleStoneTone(w);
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

  // Rich Medieval Village Props (Market Stalls, Mill, Haystacks, Tables, Chairs, Benches, Wagons, Barrels, Crates)
  placeModel(scene, 'env_banner', -5.6, -49, 4.0, 0);
  placeModel(scene, 'env_banner', 5.6, -49, 4.0, 0);
  placeModel(scene, 'env_well', -14, 15, 2.6, 0.4);
  placeModel(scene, 'env_mill', -36, 36, 10.5, -0.4);
  placeModel(scene, 'env_market_stall', -12, 8, 2.9, 0.25);
  placeModel(scene, 'env_market_stall', 12, 10, 2.9, -0.35);
  placeModel(scene, 'prop_cart', -18, 18, 1.8, 0.8);
  placeModel(scene, 'prop_cart', 18, 14, 1.8, -0.6);
  placeModel(scene, 'prop_haystack', -29, 25, 1.6, 0.4);
  placeModel(scene, 'prop_haystack', -31, 26, 1.4, 1.1);
  placeModel(scene, 'prop_table', 15, 6, 1.0, 0.1);
  placeModel(scene, 'prop_chair', 14.2, 5.4, 1.1, 0.7);
  placeModel(scene, 'prop_chair', 15.8, 6.6, 1.1, -2.4);
  placeModel(scene, 'prop_bench', -7, 13, 0.9, 1.57);
  placeModel(scene, 'prop_bench', 7, 13, 0.9, -1.57);
  placeModel(scene, 'prop_bonfire', -21, 13, 1.1, 0);
  placeModel(scene, 'prop_bonfire', 14, 11, 1.1, 0);
  placeModel(scene, 'prop_barrel', -19.5, 19.5, 1.0, 0.2);
  placeModel(scene, 'prop_barrel', -18.6, 20.2, 1.0, 1.1);
  placeModel(scene, 'prop_crate', -21, 21, 0.95, 0.4);
  placeModel(scene, 'prop_crate', 21, 15, 0.95, -0.3);
  placeModel(scene, 'prop_fence', -13, 21, 1.1, 0.15);
  placeModel(scene, 'prop_fence', -10.5, 21.4, 1.1, 0.15);

  // Graveyard Gravestones, Skulls & Dead Trees
  for (let i = 0; i < 14; i++) {
    const gx = 22 + (i % 4) * 5.2 + seeded(i) * 1.1;
    const gz = -52 - Math.floor(i / 4) * 5.6 + seeded(i + 30) * 1.0;
    const gs = placeModel(scene, 'prop_gravestone', gx, gz, 1.8, (seeded(i + 10) - 0.5) * 0.5);
    gs.rotation.z = (seeded(i + 20) - 0.5) * 0.18;
    if (i % 3 === 0) placeModel(scene, 'prop_skull', gx + 0.6, gz + 0.7, 0.45, seeded(i));
  }
  placeModel(scene, 'env_dead_tree_1', 39, -54, 7.2, 0.8);
  placeModel(scene, 'env_dead_tree_2', 36, -74, 8.0, -1.2);

  // Sunken Ruins Entrance Archways
  placeModel(scene, 'prop_dungeon_arch', -58, -62, 7.5, Math.PI / 2);
  placeModel(scene, 'prop_candelabrum', -65, -62, 2.5, 0);
  placeModel(scene, 'prop_candelabrum', -65, -70, 2.5, 0);
  placeModel(scene, 'prop_dungeon_arch', -122, -108, 7.8, 0);

  // 8. Trees (kept as distinct hero trees with wind sway; density scaled by device profile)
  const treeKeys: ModelKey[] = ['env_tree_1', 'env_tree_2', 'env_pine_1', 'env_pine_2', 'env_willow_1'];
  const deadKeys: ModelKey[] = ['env_dead_tree_1', 'env_dead_tree_2'];
  const maxTrees = Math.round(115 * profile.vegetationDensity);

  for (let i = 0; i < maxTrees; i++) {
    const isForest = i < Math.round(maxTrees * 0.66);
    const tx = isForest
      ? 56 + seeded(i * 7 + 1) * 116
      : (seeded(i * 7 + 1) > 0.5 ? 1 : -1) * (16 + seeded(i * 11 + 2) * 38);
    const tz = isForest
      ? -40 + seeded(i * 13 + 3) * 118
      : -135 + seeded(i * 17 + 4) * 195;

    if (Math.abs(tz + 32) < 15 && Math.abs(tx) < 52) continue;
    if (Math.abs(tx) < 33 && tz < -47 && tz > -98) continue;
    if (Math.hypot(tx, tz - 14) < 14) continue;
    if (Math.hypot(tx, tz + 122) < 23) continue;
    if (Math.hypot(tx - 146, tz - 42) < 23) continue;
    if (Math.hypot(tx - 78, tz + 14) < 11) continue;
    if (Math.abs(tz - 12) < 4.5 && tx > 0 && tx < 95) continue;

    const isDead = !isForest && seeded(i * 19) > 0.55;
    const key = isDead ? deadKeys[i % deadKeys.length] : treeKeys[i % treeKeys.length];
    const h = 6.2 + seeded(i * 23) * 5.8;
    const tr = placeModel(scene, key, tx, tz, h, seeded(i * 29) * Math.PI * 2);
    if (!isDead) foliageGroups.push(tr);
  }

  // 9. GPU-Instanced Grass, Bushes, Flowers, Ferns & Rocks (High density, minimal draw calls!)
  const instBuckets = new Map<ModelKey, Array<{ x: number; y: number; z: number; rotY: number; scale: number }>>();
  const pushInst = (k: ModelKey, x: number, z: number, scale: number, rotY: number) => {
    if (!instBuckets.has(k)) instBuckets.set(k, []);
    instBuckets.get(k)!.push({ x, y: getTerrainHeight(x, z), z, rotY, scale });
  };

  const vegCount = Math.round(520 * profile.vegetationDensity);
  const vegPool: ModelKey[] = [
    'env_grass_1',
    'env_grass_2',
    'env_flowers',
    'env_bush_1',
    'env_bush_2',
    'env_plant_1',
    'env_plant_2',
    'env_plant_3'
  ];
  for (let i = 0; i < vegCount; i++) {
    const gx = -54 + seeded(i * 31 + 5) * 224;
    const gz = -138 + seeded(i * 37 + 7) * 214;
    if (Math.abs(gz + 32) < 11 && Math.abs(gx) < 50) continue;
    if (Math.abs(gx) < 5.5 && gz > -135 && gz < 20) continue;
    if (gx < -45 && gz < -35) continue;
    if (Math.hypot(gx - 78, gz + 14) < 9.5) continue;

    const key = vegPool[i % vegPool.length];
    const s =
      key === 'env_grass_1' || key === 'env_grass_2'
        ? 0.85 + seeded(i) * 0.65
        : key === 'env_flowers'
        ? 0.72
        : key === 'env_bush_1' || key === 'env_bush_2'
        ? 1.35 + seeded(i) * 0.85
        : 1.05;
    pushInst(key, gx, gz, s, seeded(i * 41) * Math.PI * 2);
  }

  const rockCount = Math.round(120 * profile.vegetationDensity);
  const rockKeys: ModelKey[] = ['env_rock_1', 'env_rock_3', 'env_rock_5', 'env_rock_moss_1', 'env_rock_moss_3'];
  for (let i = 0; i < rockCount; i++) {
    const rx = -158 + seeded(i * 53 + 13) * 328;
    const rz = -158 + seeded(i * 59 + 17) * 234;
    if (Math.abs(rx) < 8 && rz > -135 && rz < 24) continue;
    if (Math.hypot(rx - 146, rz - 42) < 20) continue;
    if (Math.hypot(rx + 150, rz + 142) < 22) continue;
    pushInst(rockKeys[i % rockKeys.length], rx, rz, 1.1 + seeded(i * 61) * 2.5, seeded(i * 67) * Math.PI * 2);
  }

  for (const [k, list] of instBuckets.entries()) {
    addInstancedModel(scene, k, list, k.includes('rock') || k.includes('bush'));
  }

  // Mossy Logs, Stumps & Bioluminescent Forest Mushrooms
  for (let i = 0; i < 18; i++) {
    const mx = 60 + seeded(i * 43 + 9) * 108;
    const mz = -28 + seeded(i * 47 + 11) * 102;
    placeModel(scene, i % 2 === 0 ? 'env_log_moss' : 'env_stump_moss', mx, mz, 1.1, seeded(i) * Math.PI * 2);
  }
  for (let i = 0; i < 32; i++) {
    const mx = 60 + seeded(i * 43 + 19) * 108;
    const mz = -28 + seeded(i * 47 + 21) * 102;
    const mush = placeModel(scene, i % 2 === 0 ? 'env_mushroom_1' : 'env_mushroom_2', mx, mz, 0.8 + seeded(i) * 0.45, seeded(i) * Math.PI * 2);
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

  // Sunken Ruins Cavern Canopy Overhang
  const cavernRoof = new THREE.Mesh(
    new THREE.BoxGeometry(128, 4, 134),
    new THREE.MeshStandardMaterial({ color: '#11101a', roughness: 0.95 })
  );
  cavernRoof.position.set(-116, 12.5, -104);
  scene.add(cavernRoof);

  // 10. Ambient Wildlife (Flying Birds & Forest Deer / Foxes)
  const birds: Array<{ root: THREE.Group; mixer: THREE.AnimationMixer; cx: number; cz: number; radius: number; speed: number; y: number; phase: number }> = [];
  const birdAsset = assetManager.getAsset('wild_bird');
  for (let i = 0; i < (profile.isMobile ? 3 : 6); i++) {
    const bird = assetManager.spawnClone('wild_bird', 1.4);
    const mixer = new THREE.AnimationMixer(bird);
    if (birdAsset?.animations[0]) {
      const act = mixer.clipAction(birdAsset.animations[0]);
      act.setEffectiveTimeScale(1.1 + i * 0.1);
      act.play();
    }
    scene.add(bird);
    birds.push({
      root: bird,
      mixer,
      cx: i % 2 === 0 ? 0 : 95,
      cz: i % 2 === 0 ? -32 : 18,
      radius: 26 + i * 9,
      speed: 0.22 + i * 0.04,
      y: 22 + i * 3.5,
      phase: i * 1.3
    });
  }

  const wildlife: Array<{ root: THREE.Group; mixer: THREE.AnimationMixer; homeX: number; homeZ: number; yaw: number }> = [];
  const wildlifeCoords = [
    { key: 'wild_deer' as ModelKey, x: 64, z: 6, h: 1.65 },
    { key: 'wild_deer' as ModelKey, x: 82, z: -22, h: 1.55 },
    { key: 'wild_fox' as ModelKey, x: 58, z: 24, h: 0.72 },
    { key: 'wild_fox' as ModelKey, x: -34, z: 30, h: 0.72 }
  ];
  for (const w of wildlifeCoords) {
    const m = placeModel(scene, w.key, w.x, w.z, w.h, seeded(w.x));
    const mixer = new THREE.AnimationMixer(m);
    const clips = assetManager.getAsset(w.key)?.animations || [];
    const walkClip = clips.find((c) => c.name.includes('Walk') || c.name.includes('Idle'));
    if (walkClip) {
      const clean = new THREE.AnimationClip('w', walkClip.duration, walkClip.tracks.filter((t) => !t.name.endsWith('.position')));
      mixer.clipAction(clean).play();
    }
    wildlife.push({ root: m, mixer, homeX: w.x, homeZ: w.z, yaw: seeded(w.z) * Math.PI * 2 });
  }

  // 11. Eternal Shrines
  const shrineVisuals = new Map<string, { flame: THREE.Mesh; light: THREE.PointLight; ring: THREE.Mesh }>();
  for (const sp of [
    { id: 'shrine_awakening', x: 0, z: 14 },
    { id: 'shrine_castle', x: -18, z: -85 },
    { id: 'shrine_forest', x: 76, z: 12 },
    { id: 'shrine_ruins', x: -72, z: -66 },
    { id: 'shrine_throne', x: -122, z: -118 }
  ]) {
    const y = getTerrainHeight(sp.x, sp.z);
    const grp = new THREE.Group();
    grp.position.set(sp.x, y, sp.z);
    grp.add(assetManager.spawnClone('prop_bonfire', 0.95));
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

  // 12. Interactive Treasure Chests & Crates
  const chestVisuals = new Map<string, { closedMesh: THREE.Group; openMesh: THREE.Group; glow: THREE.Mesh }>();
  const lootContainers: Array<{ id: string; kind: 'chest' | 'crate'; x: number; z: number; yaw: number }> = [
    { id: 'crate_spawn_blade', kind: 'crate', x: -11, z: 18, yaw: 0.4 },
    { id: 'crate_village_shield', kind: 'crate', x: 13, z: 16, yaw: -0.5 },
    { id: 'chest_village', kind: 'chest', x: -28, z: 16, yaw: 0.6 },
    { id: 'crate_smith_axe', kind: 'crate', x: -22, z: 28, yaw: 1.2 },
    { id: 'chest_castle_katana', kind: 'chest', x: -21, z: -62, yaw: 0.9 },
    { id: 'chest_castle_helm', kind: 'chest', x: 20, z: -84, yaw: -0.7 },
    { id: 'chest_graveyard', kind: 'chest', x: 36, z: -62, yaw: -1.1 },
    { id: 'chest_forest_glade', kind: 'chest', x: 92, z: -6, yaw: 0.2 },
    { id: 'crate_forest_shield', kind: 'crate', x: 84, z: 36, yaw: 0.5 },
    { id: 'chest_forest_armor', kind: 'chest', x: 132, z: 66, yaw: -2.2 },
    { id: 'chest_ruins_staff', kind: 'chest', x: -80, z: -98, yaw: 0.9 },
    { id: 'chest_ruins_halberd', kind: 'chest', x: -115, z: -70, yaw: -0.7 },
    { id: 'chest_ruins_crown', kind: 'chest', x: -129, z: -124, yaw: 0.3 }
  ];
  for (const cd of lootContainers) {
    const y = getTerrainHeight(cd.x, cd.z);
    const grp = new THREE.Group();
    grp.position.set(cd.x, y, cd.z);
    grp.rotation.y = cd.yaw;

    const closedMesh = assetManager.spawnClone(cd.kind === 'crate' ? 'prop_crate' : 'prop_chest_closed', cd.kind === 'crate' ? 1.1 : 1.15);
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

  // 13. Collectibles
  const collectibleVisuals = new Map<string, THREE.Group>();
  for (const cp of [
    { id: 'col_lore_1', x: 6, z: -2, color: '#fde68a', isScroll: true },
    { id: 'col_shard_1', x: -19, z: 8, color: '#fb923c', isScroll: false },
    { id: 'col_shard_2', x: 22, z: -72, color: '#fb923c', isScroll: false },
    { id: 'col_lore_2', x: 84, z: 22, color: '#fde68a', isScroll: true },
    { id: 'col_bloom_1', x: 105, z: -12, color: '#2dd4bf', isScroll: false },
    { id: 'col_shard_3', x: 128, z: 22, color: '#fb923c', isScroll: false },
    { id: 'col_lore_3', x: -76, z: -74, color: '#fde68a', isScroll: true },
    { id: 'col_shard_4', x: -94, z: -104, color: '#fb923c', isScroll: false },
    { id: 'col_bloom_2', x: -128, z: -114, color: '#c084fc', isScroll: false }
  ]) {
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

  // 14. Co-Op Twin Seal Ancient Gates
  const doorVisuals = new Map<string, { gate: THREE.Group; padA: THREE.Mesh; padB: THREE.Mesh }>();
  for (const dd of [
    { id: 'door_grove', x: 110, z: 30, yaw: Math.PI / 2, padA: [104, 26], padB: [104, 34] },
    { id: 'door_throne', x: -122, z: -110, yaw: 0, padA: [-126, -104], padB: [-118, -104] }
  ]) {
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
        new THREE.MeshStandardMaterial({ color: '#312e81', emissive: '#6366f1', emissiveIntensity: 0.75 })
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

  // 15. Traps in Sunken Ruins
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

  // 16. Atmospheric Floating Fireflies / Ash Particles
  const pCount = profile.maxParticles;
  const pPos = new Float32Array(pCount * 3);
  for (let i = 0; i < pCount; i++) {
    pPos[i * 3] = (seeded(i * 71) - 0.5) * 350;
    pPos[i * 3 + 1] = 0.8 + seeded(i * 73) * 14;
    pPos[i * 3 + 2] = -165 + seeded(i * 79) * 245;
  }
  const pGeo = new THREE.BufferGeometry();
  pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
  const pMat = new THREE.PointsMaterial({ color: '#fde68a', size: 0.28, transparent: true, opacity: 0.65 });
  const particles = new THREE.Points(pGeo, pMat);
  scene.add(particles);

  // 17. Dynamic Rain Particle System
  const rainCount = profile.isMobile ? 260 : 620;
  const rainPos = new Float32Array(rainCount * 3);
  for (let i = 0; i < rainCount; i++) {
    rainPos[i * 3] = (seeded(i * 83) - 0.5) * 90;
    rainPos[i * 3 + 1] = seeded(i * 89) * 32;
    rainPos[i * 3 + 2] = (seeded(i * 97) - 0.5) * 90;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.PointsMaterial({
    color: '#cbd5e1',
    size: 0.22,
    transparent: true,
    opacity: 0.6
  });
  const rainPoints = new THREE.Points(rainGeo, rainMat);
  rainPoints.visible = false;
  scene.add(rainPoints);

  const fogColorDay = new THREE.Color('#4d5f78');
  const fogColorSunset = new THREE.Color('#4f3644');
  const fogColorNight = new THREE.Color('#13192c');
  const fogColorForest = new THREE.Color('#152e27');
  const fogColorRuins = new THREE.Color('#100c1f');
  const currentFogColor = new THREE.Color('#273248');

  const skyDayTop = new THREE.Color('#1d4ed8');
  const skyDayMid = new THREE.Color('#60a5fa');
  const skyDayHor = new THREE.Color('#bae6fd');

  const skySunsetTop = new THREE.Color('#1e1b4b');
  const skySunsetMid = new THREE.Color('#9d174d');
  const skySunsetHor = new THREE.Color('#fb923c');

  const skyNightTop = new THREE.Color('#050914');
  const skyNightMid = new THREE.Color('#131a33');
  const skyNightHor = new THREE.Color('#272b45');

  const update: WorldHandles['update'] = (
    time,
    dt,
    playerRegion,
    env,
    shrines,
    chests,
    collectibles,
    doors,
    traps,
    sc
  ) => {
    // Day/Night Sun & Moon Orbital Elevation
    const sunAngle = (env.timeOfDay - 0.25) * Math.PI * 2; // 0.25 = sunrise (angle 0), 0.5 = noon (PI/2)
    const sunY = Math.sin(sunAngle);
    const sunX = Math.cos(sunAngle);

    sunDisc.position.set(sunX * 220, sunY * 180, -140);
    sunDisc.visible = sunY > -0.1;

    moonMesh.position.set(-sunX * 220, -sunY * 180, -165);
    moonMesh.visible = -sunY > -0.1;

    // Sky Colors & Star Visibility
    const daylight = Math.max(0, Math.min(1, (sunY + 0.12) / 0.55));
    const sunsetFactor = Math.max(0, 1 - Math.abs(sunY) * 4.5);

    skyUniforms.topColor.value.copy(skyNightTop).lerp(skyDayTop, daylight).lerp(skySunsetTop, sunsetFactor * 0.65);
    skyUniforms.midColor.value.copy(skyNightMid).lerp(skyDayMid, daylight).lerp(skySunsetMid, sunsetFactor * 0.75);
    skyUniforms.horizonColor.value.copy(skyNightHor).lerp(skyDayHor, daylight).lerp(skySunsetHor, sunsetFactor * 0.85);

    const isOvercast = env.weather === 'overcast' || env.weather === 'heavy_rain' || env.weather === 'thunderstorm';
    if (isOvercast) {
      skyUniforms.topColor.value.lerp(new THREE.Color('#1f2937'), 0.6);
      skyUniforms.midColor.value.lerp(new THREE.Color('#374151'), 0.65);
      skyUniforms.horizonColor.value.lerp(new THREE.Color('#4b5563'), 0.65);
    }

    starMat.opacity = Math.max(0, (1 - daylight * 1.4) * (isOvercast ? 0.15 : 0.9));

    // Directional Light Color & Intensity + Lightning Flash
    const flash = env.lightningFlash || 0;
    if (sunY > 0) {
      dirLight.position.set(sunX * 75, Math.max(22, sunY * 95), -45);
      dirLight.color.set('#fff1d6').lerp(new THREE.Color('#fb923c'), sunsetFactor * 0.65);
      dirLight.intensity = (1.15 + daylight * 1.15) * (isOvercast ? 0.65 : 1.0) + flash * 3.5;
    } else {
      dirLight.position.set(-sunX * 70, Math.max(25, -sunY * 85), -55);
      dirLight.color.set('#a5b4fc');
      dirLight.intensity = 1.05 + flash * 4.0;
    }
    ambientLight.intensity = 0.75 + daylight * 0.6 + flash * 1.5;

    // Moving Clouds
    cloudMat.opacity = env.weather === 'sunny' ? 0.25 : isOvercast ? 0.7 : 0.45;
    cloudMat.color.set(daylight > 0.35 && !isOvercast ? '#f1f5f9' : '#475569');
    for (const c of clouds) {
      c.mesh.position.x += c.speed * dt;
      if (c.mesh.position.x > 210) c.mesh.position.x = -210;
    }

    // Weather Rain & Wet Ground
    const isRaining =
      env.weather === 'light_rain' || env.weather === 'heavy_rain' || env.weather === 'thunderstorm';
    rainPoints.visible = isRaining;
    if (isRaining) {
      rainPoints.position.set(dirLight.target.position.x, 0, dirLight.target.position.z);
      const rArr = rainPoints.geometry.attributes.position.array as Float32Array;
      const fallSpeed = env.weather === 'light_rain' ? 22 : 34;
      for (let i = 0; i < rainCount; i++) {
        rArr[i * 3 + 1] -= fallSpeed * dt;
        if (rArr[i * 3 + 1] < 0) rArr[i * 3 + 1] = 30;
      }
      rainPoints.geometry.attributes.position.needsUpdate = true;
    }

    const targetRoughness = isRaining ? 0.32 : 0.88;
    terrainMat.roughness += (targetRoughness - terrainMat.roughness) * 0.05;

    // Water ripple
    fallbackPbr.waterNormalMap.offset.x = time * 0.035;
    fallbackPbr.waterNormalMap.offset.y = time * 0.02;
    waterMesh.position.y = -2.05 + Math.sin(time * 1.4) * 0.05;

    // Wind sway on trees
    for (let i = 0; i < foliageGroups.length; i++) {
      foliageGroups[i].rotation.z = Math.sin(time * 0.9 + i) * 0.018;
    }

    // Flying Birds & Ambient Wildlife
    for (const b of birds) {
      b.mixer.update(dt);
      const ang = time * b.speed + b.phase;
      const nx = b.cx + Math.cos(ang) * b.radius;
      const nz = b.cz + Math.sin(ang) * b.radius;
      b.root.position.set(nx, b.y + Math.sin(time * 0.8 + b.phase) * 1.4, nz);
      b.root.rotation.y = -ang;
    }
    for (let i = 0; i < wildlife.length; i++) {
      const w = wildlife[i];
      w.mixer.update(dt);
      w.yaw += Math.sin(time * 0.3 + i * 2) * dt * 0.35;
      w.root.position.x += Math.sin(w.yaw) * 1.1 * dt;
      w.root.position.z += Math.cos(w.yaw) * 1.1 * dt;
      if (Math.hypot(w.root.position.x - w.homeX, w.root.position.z - w.homeZ) > 9) {
        w.yaw = Math.atan2(w.homeX - w.root.position.x, w.homeZ - w.root.position.z);
      }
      w.root.position.y = getTerrainHeight(w.root.position.x, w.root.position.z);
      w.root.rotation.y = w.yaw;
    }

    // Atmospheric particles
    const arr = particles.geometry.attributes.position.array as Float32Array;
    for (let i = 0; i < pCount; i++) {
      arr[i * 3 + 1] += Math.sin(time * 1.2 + i) * 0.007;
    }
    particles.geometry.attributes.position.needsUpdate = true;

    // Region + Weather Fog Blending
    const baseKingdomFog = fogColorNight.clone().lerp(fogColorDay, daylight).lerp(fogColorSunset, sunsetFactor * 0.55);
    const targetFog =
      playerRegion === 'whispering_forest'
        ? fogColorForest
        : playerRegion === 'sunken_ruins'
        ? fogColorRuins
        : baseKingdomFog;
    currentFogColor.lerp(targetFog, 0.04);
    if (sc.fog instanceof THREE.FogExp2) {
      sc.fog.color.copy(currentFogColor);
      let targetDensity =
        playerRegion === 'whispering_forest' ? 0.01 : playerRegion === 'sunken_ruins' ? 0.014 : 0.0048;
      if (env.weather === 'fog') targetDensity += 0.012;
      else if (env.weather === 'heavy_rain' || env.weather === 'thunderstorm') targetDensity += 0.005;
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

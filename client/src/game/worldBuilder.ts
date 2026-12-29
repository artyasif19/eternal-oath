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
import { generateCobbleTexture, generateGlowSpriteTexture, generateTerrainPBRTextures } from './pbrTextures';
import { AdaptiveQualityController, ResolvedGraphicsProfile } from './graphicsSettings';

/** v3 snapshot extras (all optional; absent on old servers). */
export interface V3WorldState {
  puzzles?: Array<{
    id: string; name?: string; solved?: boolean; progress?: number;
    nodes?: Array<{ id: string; label?: string; pos: { x: number; y: number; z: number }; active?: boolean }>;
  }>;
  markers?: Array<{
    id: string; kind?: string; pos: { x: number; y: number; z: number }; expiresAt?: number;
  }>;
  story?: {
    objectiveText?: string; objectiveHint?: string;
    objectivePos?: { x: number; y: number; z: number };
    pos?: { x: number; y: number; z: number };
  };
}

export interface WorldHandles {
  /** v3 instance counts for perf reporting. */
  v3InstanceCounts?: Record<string, number>;
  waterMesh: THREE.Mesh;
  foliageGroups: THREE.Object3D[];
  shrineVisuals: Map<
    string,
    {
      flame: THREE.Mesh; light: THREE.PointLight; ring: THREE.Mesh; glow: THREE.Sprite;
      shopGlow?: THREE.Sprite; shopBanner?: THREE.Object3D;
    }
  >;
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
    scene: THREE.Scene,
    v3?: V3WorldState
  ) => void;
}

// Materials already art-directed by the template tint pass. GLB clones share
// materials with their template, so tinting the template once recolours every
// clone and instanced copy at zero per-instance cost.
const tintedMaterials = new WeakSet<object>();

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
  transforms: Array<{
    x: number;
    y: number;
    z: number;
    rotY: number;
    scale: number;
    tiltX?: number;
    tiltZ?: number;
  }>,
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
    // Instances span the whole map; per-instance culling is not available, so
    // never let the small source-geometry bounds cull the whole batch.
    inst.frustumCulled = false;

    // Preserve local transform inside GLB root relative to scene root
    const localMat = mesh.matrixWorld.clone();

    for (let i = 0; i < transforms.length; i++) {
      const t = transforms[i];
      const s = t.scale * baseScale;
      dummy.position.set(t.x, t.y - asset.rawMinY * s, t.z);
      dummy.rotation.set(t.tiltX ?? 0, t.rotY, t.tiltZ ?? 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix.clone().multiply(localMat));
      // Cheap per-instance tonal variation so repeated stylised assets do not
      // read as identical stamps.
      const v = 0.82 + seeded(i * 7 + t.x) * 0.34;
      inst.setColorAt(i, new THREE.Color(v, v * (0.96 + seeded(i * 11) * 0.08), v * 0.94));
    }
    inst.instanceMatrix.needsUpdate = true;
    if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
    scene.add(inst);
  });
}

export function buildFantasyWorld(
  scene: THREE.Scene,
  renderer: THREE.WebGLRenderer,
  profile: ResolvedGraphicsProfile
): WorldHandles {
  // 0. Renderer colour pipeline: ACES filmic with a per-preset exposure
  // balanced for candlelight/moonlight (deep shadows, warm highlights that
  // roll off instead of clipping to neon).
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = profile.toneMappingExposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const adaptive = new AdaptiveQualityController(profile.adaptive);
  const glowTex = generateGlowSpriteTexture();
  const v3InstanceCounts: Record<string, number> = {};

  // 1. HDRI Environment Reflection Map (kept subtle: moonlight ambience,
  // not daylight fill)
  const hdr = assetManager.getHDRI();
  if (hdr) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    pmrem.compileEquirectangularShader();
    const envRT = pmrem.fromEquirectangular(hdr);
    scene.environment = envRT.texture;
    scene.environmentIntensity = profile.envMapIntensity;
    pmrem.dispose();
  }

  // 1b. Template art-direction pass: pull every bundled env/prop material
  // toward the premium palette (deep forest green, charcoal, weathered
  // stone, dark silver, antique gold, subtle crimson) by desaturating and
  // darkening. One pass over shared template materials recolours all clones.
  const cobbleNorForStone = assetManager.getTexture('tex_cobble_nor')?.clone();
  if (cobbleNorForStone) {
    cobbleNorForStone.repeat.set(1, 1);
    cobbleNorForStone.needsUpdate = true;
  }
  const tintGroups: Array<{
    keys: ModelKey[];
    mul: [number, number, number];
    desat: number;
    stone?: boolean;
    emissive?: string;
    emissiveIntensity?: number;
  }> = [
    {
      keys: ['env_tree_1', 'env_tree_2', 'env_pine_1', 'env_pine_2', 'env_willow_1', 'env_bush_1', 'env_bush_2', 'env_grass_1', 'env_grass_2', 'env_plant_1', 'env_plant_2', 'env_plant_3', 'env_log_moss', 'env_stump_moss'],
      mul: [0.6, 0.78, 0.58],
      desat: 0.2
    },
    { keys: ['env_dead_tree_1', 'env_dead_tree_2'], mul: [0.52, 0.5, 0.48], desat: 0.45 },
    { keys: ['env_flowers'], mul: [0.82, 0.68, 0.74], desat: 0.3 },
    {
      keys: ['env_mushroom_1', 'env_mushroom_2'],
      mul: [0.7, 0.85, 0.8],
      desat: 0.15,
      emissive: '#1f7a6d',
      emissiveIntensity: 0.55
    },
    {
      keys: ['env_wall_tall', 'env_wall_gate', 'env_tower_large', 'env_tower_pointy', 'env_watchtower', 'env_bridge', 'env_bell_tower', 'env_well', 'prop_column', 'prop_column_broken', 'prop_dungeon_arch', 'prop_gravestone'],
      mul: [0.7, 0.72, 0.8],
      desat: 0.38,
      stone: true
    },
    {
      keys: ['env_house_1', 'env_house_2', 'env_house_3', 'env_inn', 'env_blacksmith', 'env_mill', 'env_market_stall', 'prop_cart', 'prop_fence', 'prop_table', 'prop_chair', 'prop_bench', 'prop_barrel', 'prop_crate', 'prop_haystack'],
      mul: [0.76, 0.68, 0.6],
      desat: 0.24
    },
    { keys: ['env_rock_1', 'env_rock_3', 'env_rock_5', 'env_rock_moss_1', 'env_rock_moss_3'], mul: [0.64, 0.68, 0.64], desat: 0.32 },
    { keys: ['prop_torch', 'prop_candelabrum', 'prop_bonfire', 'prop_chest_closed', 'prop_chest_open', 'prop_skull', 'prop_scroll'], mul: [0.84, 0.74, 0.6], desat: 0.18 },
    { keys: ['env_banner'], mul: [1.02, 0.4, 0.4], desat: 0.08 },
    { keys: ['wep_moon_sword'], mul: [0.85, 0.88, 0.95], desat: 0.25 }
  ];
  for (const group of tintGroups) {
    for (const key of group.keys) {
      const asset = assetManager.getAsset(key);
      if (!asset) continue;
      asset.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (!mesh.isMesh) return;
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
        for (const mat of mats) {
          if (tintedMaterials.has(mat)) continue;
          tintedMaterials.add(mat);
          const std = mat as THREE.MeshStandardMaterial;
          if (!std.color) continue;
          const lum = 0.2126 * std.color.r + 0.7152 * std.color.g + 0.0722 * std.color.b;
          std.color.lerp(new THREE.Color(lum, lum, lum), group.desat);
          std.color.multiply(new THREE.Color(group.mul[0], group.mul[1], group.mul[2]));
          std.roughness = Math.max(std.roughness ?? 0.85, 0.82);
          std.metalness = Math.min(std.metalness ?? 0, 0.3);
          std.envMapIntensity = 0.85;
          if (group.stone && cobbleNorForStone && !std.normalMap) {
            std.normalMap = cobbleNorForStone;
            std.normalScale = new THREE.Vector2(0.45, 0.45);
          }
          if (group.emissive && std.emissive) {
            std.emissive = new THREE.Color(group.emissive);
            std.emissiveIntensity = group.emissiveIntensity ?? 0.5;
          }
        }
      });
    }
  }

  // Soft contact-shadow discs (instanced, flushed before the particle
  // section) ground hero props even on the no-shadow Low preset.
  const blobTransforms: Array<{ x: number; y: number; z: number; r: number }> = [];
  const addBlobShadow = (x: number, z: number, r: number, y?: number) => {
    blobTransforms.push({ x, y: (y ?? getTerrainHeight(x, z)) + 0.05, z, r });
  };

  // Candle-glow sprites + a strictly capped set of hero point lights.
  const glowMaterials = new Map<string, THREE.SpriteMaterial>();
  const addGlow = (x: number, y: number, z: number, scale: number, color = '#ff9a3c') => {
    let mat = glowMaterials.get(color);
    if (!mat) {
      mat = new THREE.SpriteMaterial({
        map: glowTex,
        color,
        transparent: true,
        opacity: 0.42,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      });
      glowMaterials.set(color, mat);
    }
    const sprite = new THREE.Sprite(mat);
    sprite.position.set(x, y, z);
    sprite.scale.set(scale, scale, 1);
    scene.add(sprite);
    return sprite;
  };
  const candleLights: Array<{ light: THREE.PointLight; base: number; phase: number }> = [];
  const addCandleLight = (x: number, y: number, z: number, base = 14, distance = 20) => {
    // Reserve 5 point lights for the shrines; hero candles only fill the
    // remaining preset budget (Low/Medium therefore get sprites only).
    if (candleLights.length + 5 >= profile.maxPointLights) return;
    const light = new THREE.PointLight('#ff9a3c', base, distance, 2);
    light.position.set(x, y, z);
    scene.add(light);
    candleLights.push({ light, base, phase: candleLights.length * 1.7 });
  };

  // 2. Dynamic Day/Night Sky Dome + Sun + Moon + Stars + Moving Clouds
  const skyUniforms = {
    topColor: { value: new THREE.Color('#0a1424') },
    midColor: { value: new THREE.Color('#22344c') },
    horizonColor: { value: new THREE.Color('#54626f') }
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
        // Low horizon glow (last light / moonrise) + dither against banding.
        col += horizonColor * pow(max(0.0, 1.0 - abs(h)), 9.0) * 0.4;
        col += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) * 0.008;
        gl_FragColor = vec4(col, 1.0);
      }
    `
  });
  scene.add(new THREE.Mesh(new THREE.SphereGeometry(310, 32, 20), skyMat));

  const sunDisc = new THREE.Mesh(
    new THREE.SphereGeometry(7.5, 20, 16),
    new THREE.MeshBasicMaterial({ color: '#f2d492', fog: false })
  );
  scene.add(sunDisc);
  const sunGlow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTex,
      color: '#e8b45a',
      transparent: true,
      opacity: 0.5,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false
    })
  );
  sunGlow.scale.set(85, 85, 1);
  scene.add(sunGlow);

  const moonMesh = new THREE.Mesh(
    new THREE.SphereGeometry(8.5, 24, 18),
    new THREE.MeshBasicMaterial({ color: '#d7dee8', fog: false })
  );
  scene.add(moonMesh);
  const moonGlow = new THREE.Sprite(
    new THREE.SpriteMaterial({
      map: glowTex,
      color: '#93a7cc',
      transparent: true,
      opacity: 0.45,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      fog: false
    })
  );
  moonGlow.scale.set(70, 70, 1);
  scene.add(moonGlow);

  const starCount = Math.round(profile.maxParticles * 0.75);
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
    color: '#dbe4f0',
    size: 1.6,
    sizeAttenuation: false,
    transparent: true,
    opacity: 0.4,
    fog: false,
    depthWrite: false
  });
  scene.add(new THREE.Points(starGeo, starMat));

  // Moving Clouds
  const cloudGroup = new THREE.Group();
  const cloudMat = new THREE.MeshStandardMaterial({
    color: '#8b98a8',
    roughness: 1.0,
    metalness: 0.0,
    transparent: true,
    opacity: 0.34,
    depthWrite: false,
    flatShading: true
  });
  const cloudGeo = new THREE.SphereGeometry(1, 10, 8);
  const clouds: Array<{ mesh: THREE.Mesh; speed: number }> = [];
  const cloudCount = profile.mode === 'low' ? 8 : profile.mode === 'medium' ? 12 : 16;
  for (let i = 0; i < cloudCount; i++) {
    const c = new THREE.Mesh(cloudGeo, cloudMat);
    c.scale.set(18 + seeded(i) * 16, 2.6 + seeded(i + 5) * 2.0, 10 + seeded(i + 9) * 9);
    c.position.set(-190 + seeded(i * 3) * 380, 62 + seeded(i * 7) * 18, -190 + seeded(i * 11) * 290);
    cloudGroup.add(c);
    clouds.push({ mesh: c, speed: 1.2 + seeded(i * 13) * 1.4 });
  }
  scene.add(cloudGroup);

  // 3. Directional Sunlight / Moonlight + Hemisphere Light
  // Blue-grey sky bounce over deep green/charcoal ground bounce.
  const ambientLight = new THREE.HemisphereLight('#7d90ad', '#1c2420', 0.85);
  scene.add(ambientLight);

  const dirLight = new THREE.DirectionalLight('#f2d9ae', 1.9);
  dirLight.position.set(55, 85, 42);
  dirLight.castShadow = profile.shadowsEnabled;
  if (profile.shadowsEnabled) {
    dirLight.shadow.mapSize.set(profile.shadowMapSize, profile.shadowMapSize);
    dirLight.shadow.bias = -0.0002;
    dirLight.shadow.normalBias = 0.18;
    dirLight.shadow.camera.near = 20;
    dirLight.shadow.camera.far = 260;
    // Tighter frustum around the player (the light follows the shadow
    // target in update) = far crisper shadows at the same map size.
    const d = profile.shadowCameraExtent;
    dirLight.shadow.camera.left = -d;
    dirLight.shadow.camera.right = d;
    dirLight.shadow.camera.top = d;
    dirLight.shadow.camera.bottom = -d;
  }
  scene.add(dirLight);
  scene.add(dirLight.target);

  // 4. Poly Haven 1K PBR Terrain + Road Biome Blending
  const fallbackPbr = generateTerrainPBRTextures(profile.anisotropy);
  const grassDiff = assetManager.getTexture('tex_grass_diff') || fallbackPbr.albedoMap;
  const grassNor = assetManager.getTexture('tex_grass_nor') || fallbackPbr.normalMap;
  const grassRough = assetManager.getTexture('tex_grass_rough') || fallbackPbr.roughnessMap;
  [grassDiff, grassNor, grassRough].forEach((t) => {
    t.repeat.set(44, 34);
    t.anisotropy = profile.anisotropy;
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

  // Premium palette: deep forest green, charcoal earth, weathered stone.
  const colGrass = new THREE.Color('#42563a');
  const colDirt = new THREE.Color('#66503a');
  const colMud = new THREE.Color('#423325');
  const colSand = new THREE.Color('#857556');
  const colCobble = new THREE.Color('#585c66');
  const colForest = new THREE.Color('#2b4433');
  const colRuins = new THREE.Color('#2c2a3c');
  const colMountain = new THREE.Color('#3b3f4c');
  const colAsh = new THREE.Color('#5c5a63');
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
        // Worn, darker wheel-rut centre line.
        if (Math.abs(wx) < 2.1) tempCol.lerp(colMud, 0.4);
      }
      if (Math.abs(wz - 10) < 3.5 && wx > 0 && wx < 56) {
        tempCol.lerp(colDirt, 0.8);
      }
      if (Math.hypot(wx + 24, wz - 14) < 14) {
        tempCol.lerp(colCobble, 0.65);
      }
    }
    // Two-frequency mottling + ash patches in the ruins so large flat areas
    // never read as a single flat colour.
    const n =
      Math.sin(wx * 0.22) * Math.cos(wz * 0.21) * 0.045 +
      Math.sin(wx * 0.045 + wz * 0.06) * 0.05;
    if (reg === 'sunken_ruins') {
      const ash = Math.max(0, Math.sin(wx * 0.09) * Math.cos(wz * 0.08) - 0.25);
      tempCol.lerp(colAsh, ash * 0.55);
    }
    if (reg === 'whispering_forest') {
      const mossPatch = Math.max(0, Math.sin(wx * 0.07 + 2) * Math.cos(wz * 0.06) - 0.2);
      tempCol.lerp(colGrass, mossPatch * 0.4);
    }
    // v3 Low-preset fix: no shadows/bloom there made spawn ground muddy;
    // lift vertex colours so Low reads clearly without washing out.
    const lowLift = profile.mode === 'low' ? 0.09 : 0;
    colors[i * 3] = Math.max(0, Math.min(1, tempCol.r + n + lowLift));
    colors[i * 3 + 1] = Math.max(0, Math.min(1, tempCol.g + n + lowLift));
    colors[i * 3 + 2] = Math.max(0, Math.min(1, tempCol.b + n + lowLift * 0.7));
  }
  terrainGeo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  terrainGeo.computeVertexNormals();
  // Slope-based rock: steep faces (ravine walls, rim mountains) become
  // weathered stone regardless of region colour.
  const normalAttr = terrainGeo.attributes.normal;
  for (let i = 0; i < posAttr.count; i++) {
    const ny = normalAttr.getY(i);
    if (ny < 0.84) {
      const t = Math.min(1, (0.84 - ny) * 3.2);
      colors[i * 3] += (colMountain.r - colors[i * 3]) * t;
      colors[i * 3 + 1] += (colMountain.g - colors[i * 3 + 1]) * t;
      colors[i * 3 + 2] += (colMountain.b - colors[i * 3 + 2]) * t;
    }
  }

  const terrainMat = new THREE.MeshStandardMaterial({
    color: profile.mode === 'low' ? '#d8e2cc' : '#ffffff',
    map: grassDiff,
    normalMap: grassNor,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughnessMap: grassRough,
    vertexColors: true,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.7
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
    cobbleDiff.anisotropy = profile.anisotropy;
    cobbleNor.anisotropy = profile.anisotropy;
    const roadMat = new THREE.MeshStandardMaterial({
      map: cobbleDiff,
      normalMap: cobbleNor,
      color: '#9aa0ab', // dark silver-grey stone, not bright pavement
      roughness: 0.72,
      metalness: 0.0,
      envMapIntensity: 0.8
    });
    const roadMesh = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 72, 4, 24), roadMat);
    roadMesh.rotation.x = -Math.PI / 2;
    roadMesh.position.set(0, 0.06, -86);
    roadMesh.receiveShadow = true;
    scene.add(roadMesh);
  }


  // 4b. v3 cobble streets & paths: terrain-hugging ribbon strips linking
  // village <-> shrines <-> arenas (procedural cobble texture fallback).
  {
    const cobbleTex = assetManager.getTexture('tex_cobble_diff')?.clone() || generateCobbleTexture();
    cobbleTex.wrapS = THREE.RepeatWrapping;
    cobbleTex.wrapT = THREE.RepeatWrapping;
    cobbleTex.needsUpdate = true;
    const pathMat = new THREE.MeshStandardMaterial({
      map: cobbleTex, color: '#6e737c', roughness: 0.8, metalness: 0,
      envMapIntensity: 0.6, polygonOffset: true, polygonOffsetFactor: -1
    });
    const dirtMat = new THREE.MeshStandardMaterial({
      map: cobbleTex, color: '#5d4e39', roughness: 0.95, metalness: 0,
      polygonOffset: true, polygonOffsetFactor: -1
    });
    const buildPath = (
      pts: Array<[number, number]>, width: number, mat: THREE.Material
    ) => {
      // Resample polyline every ~3m so the ribbon hugs terrain height.
      const samples: Array<[number, number]> = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i]; const [bx, bz] = pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        const steps = Math.max(1, Math.round(len / 3));
        for (let k = 0; k < steps; k++) {
          samples.push([ax + (bx - ax) * (k / steps), az + (bz - az) * (k / steps)]);
        }
      }
      samples.push(pts[pts.length - 1]);
      const verts: number[] = []; const uvs: number[] = []; const idx: number[] = [];
      let dist = 0;
      for (let i = 0; i < samples.length; i++) {
        const [x, z] = samples[i];
        const [px, pz] = samples[Math.max(0, i - 1)];
        const [nx, nz] = samples[Math.min(samples.length - 1, i + 1)];
        let dx = nx - px, dz = nz - pz;
        const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
        if (i > 0) dist += Math.hypot(x - samples[i - 1][0], z - samples[i - 1][1]);
        for (const side of [-1, 1]) {
          const vx = x + (-dz) * side * width / 2;
          const vz = z + dx * side * width / 2;
          verts.push(vx, getTerrainHeight(vx, vz) + 0.07, vz);
          uvs.push(side * 0.5 + 0.5, dist / 3.2);
        }
        if (i > 0) {
          const a = (i - 1) * 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.receiveShadow = true;
      scene.add(mesh);
      return samples.length;
    };
    let pathVerts = 0;
    // Village streets (cobble).
    pathVerts += buildPath([[-30, 16], [0, 14], [28, 14]], 4.6, pathMat);
    pathVerts += buildPath([[0, 30], [0, 14], [0, -14]], 4.6, pathMat);
    pathVerts += buildPath([[-20, 28], [-6, 18], [12, 6], [22, 2]], 3.4, pathMat);
    // Village -> forest shrine -> co-op gate -> beast arena approach.
    pathVerts += buildPath([[4, 12], [30, 11], [52, 10], [76, 12], [96, 20], [110, 30], [128, 38], [140, 42]], 3.6, dirtMat);
    // Castle courtyard -> castle shrine -> warden arena.
    pathVerts += buildPath([[0, -52], [-10, -70], [-18, -85]], 3.4, pathMat);
    pathVerts += buildPath([[0, -96], [0, -112]], 4.2, pathMat);
    // Village -> ruins shrine -> throne shrine (descending west path).
    pathVerts += buildPath([[-6, 6], [-30, -8], [-48, -34], [-62, -52], [-72, -66], [-92, -84], [-108, -102], [-122, -118]], 3.4, dirtMat);
    v3InstanceCounts.pathRibbonSamples = pathVerts;
  }

  // 5. Reflective Water River, Pond & Waterfall
  const waterGeo = new THREE.PlaneGeometry(118, 28, 36, 12);
  waterGeo.rotateX(-Math.PI / 2);
  // Dielectric water: near-black blue-green body, moon/candle specular from
  // low roughness + environment reflection (metalness 0.88 was wrong: it
  // tinted reflections like metal and killed the diffuse depth).
  const waterMat = new THREE.MeshStandardMaterial({
    color: '#0d2a36',
    normalMap: fallbackPbr.waterNormalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughness: 0.14,
    metalness: 0.0,
    envMapIntensity: 1.25,
    emissive: '#04101a',
    emissiveIntensity: 0.7,
    transparent: true,
    opacity: 0.9
  });
  const waterMesh = new THREE.Mesh(waterGeo, waterMat);
  waterMesh.position.set(0, -2.05, -32);
  waterMesh.receiveShadow = true;
  scene.add(waterMesh);

  const pond = new THREE.Mesh(new THREE.CircleGeometry(9.5, 28), waterMat);
  pond.rotation.x = -Math.PI / 2;
  pond.position.set(78, getTerrainHeight(78, -14) - 0.15, -14);
  scene.add(pond);

  const wfNormal = fallbackPbr.waterNormalMap.clone();
  wfNormal.repeat.set(2, 3);
  wfNormal.needsUpdate = true;
  const wfMat = new THREE.MeshStandardMaterial({
    color: '#5d7d8c',
    emissive: '#1d3542',
    emissiveIntensity: 0.5,
    normalMap: wfNormal,
    normalScale: new THREE.Vector2(0.8, 0.8),
    transparent: true,
    opacity: 0.6,
    roughness: 0.2,
    metalness: 0.0,
    depthWrite: false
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
        addGlow(sx, h + 2.6, z, 2.4);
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

  // Premium-v2 dressing: lived-in clusters kept clear of the main road
  // (|x| < 4.5), spawn shrine, door pads and every boss arena. All props sit
  // on getTerrainHeight via placeModel, so nothing floats.
  const dress = (
    key: ModelKey,
    x: number,
    z: number,
    h: number,
    yaw = 0,
    blobR = 0
  ) => {
    placeModel(scene, key, x, z, h, yaw);
    if (blobR > 0) addBlobShadow(x, z, blobR);
  };
  // Village: tavern yard, smithy yard, mill, hall, road fences, torch posts.
  dress('prop_barrel', 16.4, 8.2, 1.0, 0.4, 0.8);
  dress('prop_barrel', 17.3, 8.9, 1.0, 1.2, 0.8);
  dress('prop_crate', 15.9, 6.7, 0.95, -0.3, 0.9);
  dress('prop_barrel', -13.4, 25.2, 1.0, 0.9, 0.8);
  dress('prop_crate', -12.9, 27.6, 0.95, 0.5, 0.9);
  dress('prop_haystack', -31.5, 32, 1.5, 0.7, 1.6);
  dress('prop_cart', -33, 17.5, 1.8, 1.9, 1.8);
  dress('prop_bench', -11.2, 11.8, 0.9, 0.6, 1.1);
  dress('prop_table', 15.2, 0.8, 1.0, -0.2, 1.0);
  dress('prop_chair', 14.4, 0.2, 1.1, 2.6);
  dress('prop_chair', 16.1, 1.5, 1.1, -0.8);
  dress('prop_fence', -8.6, 3.5, 1.1, Math.PI / 2);
  dress('prop_fence', -8.6, 6.2, 1.1, Math.PI / 2);
  dress('prop_fence', 8.6, -2.5, 1.1, Math.PI / 2);
  dress('prop_fence', 8.6, 0.2, 1.1, Math.PI / 2);
  for (const [tx, tz] of [
    [-5.6, 20],
    [5.6, 20],
    [-5.6, -6],
    [5.6, -6]
  ] as const) {
    dress('prop_torch', tx, tz, 2.3, 0, 0.6);
    addGlow(tx, getTerrainHeight(tx, tz) + 2.4, tz, 2.6);
  }
  dress('prop_candelabrum', -2.8, 11.6, 2.2, 0, 0.7);
  dress('prop_candelabrum', 2.8, 11.6, 2.2, 0, 0.7);
  addGlow(-21, getTerrainHeight(-21, 13) + 1.5, 13, 4.2);
  addGlow(14, getTerrainHeight(14, 11) + 1.5, 11, 4.2);
  addCandleLight(-21, getTerrainHeight(-21, 13) + 1.8, 13, 16, 22);
  // Castle gate + courtyard + boss-approach banners (outside arena radius).
  addGlow(0, getTerrainHeight(0, -49) + 4.2, -49, 6, '#ffb45e');
  addCandleLight(0, getTerrainHeight(0, -49) + 3.4, -49, 20, 26);
  dress('prop_candelabrum', -6, -66, 2.4, 0, 0.7);
  dress('prop_candelabrum', 6, -66, 2.4, 0, 0.7);
  dress('prop_candelabrum', -6, -82, 2.4, 0, 0.7);
  dress('prop_candelabrum', 6, -82, 2.4, 0, 0.7);
  dress('prop_crate', -24, -57, 1.0, 0.4, 0.9);
  dress('prop_barrel', -23, -58.2, 1.0, 1.1, 0.8);
  dress('prop_crate', 24, -88, 1.0, -0.6, 0.9);
  dress('prop_barrel', 23, -86.8, 1.0, 0.2, 0.8);
  dress('env_banner', -9, -99, 4.2, 0.3, 0.8);
  dress('env_banner', 9, -99, 4.2, -0.3, 0.8);
  // Graveyard enclosure.
  dress('prop_fence', 24, -47.5, 1.1, 0.1);
  dress('prop_fence', 27, -47.8, 1.1, 0.1);
  dress('env_dead_tree_1', 44, -64, 7.6, 2.1);
  dress('prop_skull', 27.5, -56.5, 0.45, 1.4);
  // Forest entrance ruin + trail-side dressing (trail is z ~= 12).
  dress('prop_dungeon_arch', 54, 2.5, 7.2, Math.PI / 2);
  dress('prop_candelabrum', 56.5, 6.5, 2.3, 0, 0.7);
  addGlow(56.5, getTerrainHeight(56.5, 6.5) + 2.4, 6.5, 2.6, '#a8d8b0');
  dress('env_log_moss', 66, 18.5, 1.15, 0.9, 1.4);
  dress('env_stump_moss', 72, 5.5, 1.0, 2.2, 1.0);
  dress('env_log_moss', 96, 19, 1.2, -0.5, 1.4);
  dress('prop_torch', 104, 8, 2.3, 0, 0.6);
  addGlow(104, getTerrainHeight(104, 8) + 2.4, 8, 2.6);
  // Sunken Ruins: descent candelabra, throne-approach columns, arena torches
  // (all outside the queen/fallen-king arena radii and clear of trap plates).
  dress('prop_candelabrum', -64, -78, 2.4, 0, 0.7);
  dress('prop_candelabrum', -64, -92, 2.4, 0, 0.7);
  addGlow(-64, getTerrainHeight(-64, -85) + 2.6, -85, 5, '#b49ae0');
  addCandleLight(-64, getTerrainHeight(-64, -85) + 2.8, -85, 16, 24);
  dress('prop_column_broken', -130, -98, 3.4, 0.6, 1.3);
  dress('prop_column_broken', -114, -98, 2.8, 2.1, 1.3);
  dress('prop_torch', -84, -70, 2.3, 0, 0.6);
  dress('prop_torch', -84, -106, 2.3, 0, 0.6);
  addGlow(-84, getTerrainHeight(-84, -70) + 2.4, -70, 2.6, '#b49ae0');
  addGlow(-84, getTerrainHeight(-84, -106) + 2.4, -106, 2.6, '#b49ae0');
  dress('prop_torch', -134, -120, 2.3, 0, 0.6);
  dress('prop_torch', -166, -120, 2.3, 0, 0.6);
  addGlow(-134, getTerrainHeight(-134, -120) + 2.4, -120, 2.6, '#c0392b');
  addGlow(-166, getTerrainHeight(-166, -120) + 2.4, -120, 2.6, '#c0392b');

  // Graveyard Gravestones, Skulls & Dead Trees. Sketchfab tombs (Wah Marco,
  // CC BY) are drawn as one InstancedMesh; CC0 gravestones fill the rest.
  const tombSpots: Array<{ x: number; z: number; yaw: number; tilt: number; h: number }> = [];
  for (let i = 0; i < 14; i++) {
    const gx = 22 + (i % 4) * 5.2 + seeded(i) * 1.1;
    const gz = -52 - Math.floor(i / 4) * 5.6 + seeded(i + 30) * 1.0;
    if (i % 2 === 0) {
      tombSpots.push({ x: gx, z: gz, yaw: (seeded(i + 10) - 0.5) * 0.5, tilt: (seeded(i + 20) - 0.5) * 0.1, h: 1.7 + seeded(i + 40) * 0.35 });
    } else {
      const gs = placeModel(scene, 'prop_gravestone', gx, gz, 1.8, (seeded(i + 10) - 0.5) * 0.5);
      gs.rotation.z = (seeded(i + 20) - 0.5) * 0.18;
    }
    if (i % 3 === 0) placeModel(scene, 'prop_skull', gx + 0.6, gz + 0.7, 0.45, seeded(i));
  }
  // Sunken Ruins tomb dressing (outside arena radii / trap plates).
  tombSpots.push(
    { x: -70, z: -74, yaw: 0.4, tilt: 0.05, h: 1.9 },
    { x: -72.5, z: -90, yaw: -0.3, tilt: -0.04, h: 1.7 },
    { x: -118, z: -84, yaw: 1.2, tilt: 0.08, h: 2.0 }
  );
  {
    const tombAsset = assetManager.getAsset('sf_tomb');
    let tombMesh: THREE.Mesh | null = null;
    tombAsset?.scene.traverse((o) => { if (!tombMesh && (o as THREE.Mesh).isMesh) tombMesh = o as THREE.Mesh; });
    if (tombMesh && tombAsset) {
      const src = tombMesh as THREE.Mesh;
      src.updateWorldMatrix(true, false);
      const geo = src.geometry.clone().applyMatrix4(src.matrixWorld);
      const inst = new THREE.InstancedMesh(geo, src.material as THREE.Material, tombSpots.length);
      const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), sc = new THREE.Vector3();
      tombSpots.forEach((t, i) => {
        const s = t.h / Math.max(0.1, tombAsset.rawSize.y);
        e.set(0, t.yaw, t.tilt); q.setFromEuler(e);
        v.set(t.x, getTerrainHeight(t.x, t.z) - 0.04, t.z);
        sc.setScalar(s);
        m4.compose(v, q, sc);
        inst.setMatrixAt(i, m4);
      });
      inst.castShadow = true; inst.receiveShadow = true;
      scene.add(inst);
    }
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
  const maxTrees = Math.round(92 * profile.vegetationDensity);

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

  // 8b. Instanced backdrop forest: dense tree line filling the horizon and
  // forest depth for a handful of draw calls (hero trees above keep sway).
  const backdropBuckets = new Map<ModelKey, Array<{ x: number; y: number; z: number; rotY: number; scale: number }>>();
  const pushBackdrop = (k: ModelKey, x: number, z: number, scale: number, i: number) => {
    if (!backdropBuckets.has(k)) backdropBuckets.set(k, []);
    backdropBuckets.get(k)!.push({ x, y: getTerrainHeight(x, z), z, rotY: seeded(i * 3) * Math.PI * 2, scale });
  };
  const backdropClear = (x: number, z: number) =>
    !(Math.abs(z + 32) < 15 && Math.abs(x) < 54) && // river/ravine
    !(Math.abs(x) < 8 && z > -140 && z < 26) && // main road + bridge
    !(Math.abs(z - 12) < 5.5 && x > 0 && x < 112) && // forest trail
    Math.hypot(x, z - 14) > 18 && // spawn/village centre
    Math.hypot(x, z + 122) > 26 && // Ashen Warden arena
    Math.hypot(x - 146, z - 42) > 27 && // Hollow Beast arena
    Math.hypot(x + 100, z + 88) > 24 && // Queen of Shadows arena
    Math.hypot(x + 150, z + 142) > 29 && // Fallen King arena
    Math.hypot(x - 78, z + 14) > 12; // pond
  const backdropCount = Math.round(210 * profile.backdropDensity);
  for (let i = 0; i < backdropCount; i++) {
    const zone = seeded(i * 101 + 7);
    let bx: number;
    let bz: number;
    let key: ModelKey;
    if (zone < 0.52) {
      // Whispering Forest depth
      bx = 54 + seeded(i * 103) * 118;
      bz = -44 + seeded(i * 107) * 122;
      key = treeKeys[i % treeKeys.length];
    } else if (zone < 0.78) {
      // Kingdom flanks + northern rim behind the castle
      bx = (seeded(i * 109) > 0.5 ? 1 : -1) * (34 + seeded(i * 103) * 20);
      bz = -150 + seeded(i * 107) * 205;
      key = seeded(i * 113) > 0.4 ? treeKeys[i % treeKeys.length] : deadKeys[i % deadKeys.length];
    } else {
      // Sunken Ruins dead grove (under the cavern canopy, kept short)
      bx = -172 + seeded(i * 103) * 112;
      bz = -162 + seeded(i * 107) * 118;
      key = deadKeys[i % deadKeys.length];
    }
    if (!backdropClear(bx, bz)) continue;
    const h = key.includes('dead') ? 5.5 + seeded(i * 127) * 3.2 : 7 + seeded(i * 127) * 6;
    pushBackdrop(key, bx, bz, h, i);
  }
  for (const [k, list] of backdropBuckets.entries()) {
    addInstancedModel(scene, k, list, profile.shadowsEnabled && profile.mode !== 'medium');
  }

  // 9. GPU-Instanced Grass, Bushes, Flowers, Ferns & Rocks (High density, minimal draw calls!)
  const instBuckets = new Map<
    ModelKey,
    Array<{ x: number; y: number; z: number; rotY: number; scale: number; tiltX?: number; tiltZ?: number }>
  >();
  const pushInst = (k: ModelKey, x: number, z: number, scale: number, rotY: number) => {
    if (!instBuckets.has(k)) instBuckets.set(k, []);
    instBuckets.get(k)!.push({ x, y: getTerrainHeight(x, z), z, rotY, scale });
  };

  const vegCount = Math.round(880 * profile.vegetationDensity);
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

  const rockKeys: ModelKey[] = ['env_rock_1', 'env_rock_3', 'env_rock_5', 'env_rock_moss_1', 'env_rock_moss_3'];
  // Concentrated forest floor: ferns, plants and glowing mushrooms clustered
  // under the canopy rather than spread uniformly over the whole map.
  const forestFloorCount = Math.round(300 * profile.vegetationDensity);
  const forestFloorPool: ModelKey[] = ['env_plant_1', 'env_plant_2', 'env_plant_3', 'env_bush_1', 'env_bush_2', 'env_grass_2'];
  for (let i = 0; i < forestFloorCount; i++) {
    const fx = 55 + seeded(i * 131 + 3) * 116;
    const fz = -40 + seeded(i * 137 + 5) * 114;
    if (Math.abs(fz - 12) < 4 && fx < 112) continue;
    if (Math.hypot(fx - 146, fz - 42) < 23) continue;
    if (Math.hypot(fx - 78, fz + 14) < 10.5) continue;
    pushInst(forestFloorPool[i % forestFloorPool.length], fx, fz, 0.9 + seeded(i * 139) * 0.9, seeded(i * 149) * Math.PI * 2);
  }
  // Ruins rubble: fallen stone and broken columns (tilted, half-buried).
  const rubbleCount = Math.round(150 * profile.vegetationDensity);
  for (let i = 0; i < rubbleCount; i++) {
    const rx = -170 + seeded(i * 151 + 11) * 114;
    const rz = -164 + seeded(i * 157 + 13) * 122;
    if (Math.hypot(rx + 100, rz + 88) < 21) continue;
    if (Math.hypot(rx + 150, rz + 142) < 25) continue;
    if (Math.abs(rx + 122) < 9 && Math.abs(rz + 110) < 8) continue;
    if (i % 5 === 0) {
      if (!instBuckets.has('prop_column_broken')) instBuckets.set('prop_column_broken', []);
      instBuckets.get('prop_column_broken')!.push({
        x: rx,
        y: getTerrainHeight(rx, rz) - 0.25,
        z: rz,
        rotY: seeded(i * 163) * Math.PI * 2,
        scale: 1.8 + seeded(i * 167) * 1.8,
        tiltX: (seeded(i * 173) - 0.5) * 0.22,
        tiltZ: (seeded(i * 179) - 0.5) * 0.22
      });
    } else {
      pushInst(rockKeys[i % rockKeys.length], rx, rz, 0.7 + seeded(i * 181) * 1.6, seeded(i * 191) * Math.PI * 2);
    }
  }
  // Roadside stones + grass tufts lining the kingdom road (off the roadway).
  const roadsideCount = Math.round(90 * profile.vegetationDensity);
  for (let i = 0; i < roadsideCount; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const rz = -102 + seeded(i * 193) * 118;
    if (rz > -52 && rz < -12) continue; // bridge span
    const rx = side * (5.8 + seeded(i * 197) * 2.6);
    pushInst(
      i % 3 === 0 ? 'env_rock_3' : 'env_grass_1',
      rx,
      rz,
      0.55 + seeded(i * 199) * 0.6,
      seeded(i * 211) * Math.PI * 2
    );
  }

  const rockCount = Math.round(160 * profile.vegetationDensity);
  for (let i = 0; i < rockCount; i++) {
    const rx = -158 + seeded(i * 53 + 13) * 328;
    const rz = -158 + seeded(i * 59 + 17) * 234;
    if (Math.abs(rx) < 8 && rz > -135 && rz < 24) continue;
    if (Math.hypot(rx - 146, rz - 42) < 20) continue;
    if (Math.hypot(rx + 150, rz + 142) < 22) continue;
    pushInst(rockKeys[i % rockKeys.length], rx, rz, 1.1 + seeded(i * 61) * 2.5, seeded(i * 67) * Math.PI * 2);
  }


  // v3 environment variety: region-true tree species, bush clusters along
  // paths/forest edge, and extra rock variety. All instanced via the same
  // buckets; counts scale with the quality preset (Low stays minimal).
  {
    const d = profile.vegetationDensity;
    const regionTrees = Math.round(60 * d);
    let regionTreesPlaced = 0;
    for (let i = 0; i < regionTrees; i++) {
      const zone = i % 4;
      let x = 0, z = 0, key: ModelKey = 'env_tree_1';
      if (zone === 0) { // pines on kingdom flanks / castle north
        x = (seeded(i * 301) > 0.5 ? 1 : -1) * (36 + seeded(i * 307) * 16);
        z = -140 + seeded(i * 311) * 170; key = i % 8 === 0 ? 'env_pine_1' : 'env_pine_2';
      } else if (zone === 1) { // willows near pond + river banks
        const a = seeded(i * 313) * Math.PI * 2;
        x = 78 + Math.cos(a) * (12 + seeded(i * 317) * 7);
        z = -14 + Math.sin(a) * (12 + seeded(i * 331) * 7); key = 'env_willow_1';
      } else if (zone === 2) { // dead trees in the ruins
        x = -168 + seeded(i * 337) * 105; z = -160 + seeded(i * 347) * 105;
        key = i % 8 === 2 ? 'env_dead_tree_1' : 'env_dead_tree_2';
        if (Math.hypot(x + 100, z + 88) < 23 || Math.hypot(x + 150, z + 142) < 27) continue;
      } else { // oaks (tree_1/2) deep forest
        x = 58 + seeded(i * 349) * 112; z = -38 + seeded(i * 353) * 112;
        key = i % 8 === 3 ? 'env_tree_1' : 'env_tree_2';
        if (Math.abs(z - 12) < 5 && x < 112) continue;
        if (Math.hypot(x - 146, z - 42) < 25) continue;
      }
      if (Math.abs(x) < 9 && z > -140 && z < 26) continue;
      pushInst(key, x, z, 6.5 + seeded(i * 359) * 5, seeded(i * 367) * Math.PI * 2);
      regionTreesPlaced++;
    }
    v3InstanceCounts.regionTrees = regionTreesPlaced;

    const bushClusters = Math.round(90 * d);
    let bushPlaced = 0;
    for (let i = 0; i < bushClusters; i++) {
      // Cluster along the forest trail, village edge and castle road.
      const t = seeded(i * 373);
      let x: number, z: number;
      if (t < 0.45) { x = 8 + seeded(i * 379) * 100; z = 12 + (seeded(i * 383) > 0.5 ? 1 : -1) * (4.5 + seeded(i * 389) * 3); }
      else if (t < 0.75) { const a = seeded(i * 397) * Math.PI * 2; x = Math.cos(a) * (17 + seeded(i * 401) * 9); z = 14 + Math.sin(a) * (17 + seeded(i * 409) * 9); }
      else { x = (seeded(i * 419) > 0.5 ? 1 : -1) * (6.5 + seeded(i * 421) * 3); z = -100 + seeded(i * 431) * 105; if (z > -52 && z < -12) continue; }
      pushInst(i % 2 ? 'env_bush_1' : 'env_bush_2', x, z,
        1.15 + seeded(i * 433) * 0.95, seeded(i * 439) * Math.PI * 2);
      bushPlaced++;
    }
    v3InstanceCounts.bushClusters = bushPlaced;

    const extraRocks = Math.round(45 * d);
    let rocksPlaced = 0;
    for (let i = 0; i < extraRocks; i++) {
      const x = -160 + seeded(i * 443) * 330;
      const z = -160 + seeded(i * 449) * 235;
      if (Math.abs(x) < 8 && z > -135 && z < 24) continue;
      pushInst(rockKeys[i % rockKeys.length], x, z,
        0.55 + seeded(i * 457) * 1.15, seeded(i * 461) * Math.PI * 2);
      rocksPlaced++;
    }
    v3InstanceCounts.extraRocks = rocksPlaced;
  }

  let instTotal = 0;
  for (const [k, list] of instBuckets.entries()) {
    instTotal += list.length;
    addInstancedModel(scene, k, list, k.includes('rock') || k.includes('bush') || k.includes('tree') || k.includes('pine') || k.includes('willow'));
  }
  v3InstanceCounts.instancedVegRockTree = instTotal;


  // v3 tall grass: instanced crossed blades with a cheap vertex-shader
  // wind sway (one uniform, no per-instance CPU work). Split into 4
  // quadrant batches with real bounding spheres so frustum culling works
  // (unlike the whole-map instanced buckets above).
  const windUniform = { value: 0 };
  {
    const tallCount =
      profile.mode === 'low' ? 300 :
      profile.mode === 'medium' ? 900 :
      profile.mode === 'high' ? 1600 : 2400;
    v3InstanceCounts.tallGrassRequested = tallCount;
    const bladeGeo = new THREE.PlaneGeometry(0.55, 1.05, 1, 2);
    bladeGeo.translate(0, 0.5, 0);
    const bladeMat = new THREE.MeshStandardMaterial({
      color: '#4a6b3a', roughness: 0.95, metalness: 0,
      side: THREE.DoubleSide, emissive: '#16280f', emissiveIntensity: 0.35
    });
    bladeMat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = windUniform;
      shader.vertexShader = 'uniform float uWindTime;\n' + shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
         #ifdef USE_INSTANCING
           float windPhase = instanceMatrix[3][0] * 0.35 + instanceMatrix[3][2] * 0.27;
           float sway = sin(uWindTime * 1.9 + windPhase) * 0.14 * smoothstep(0.0, 1.05, position.y);
           transformed.x += sway;
           transformed.z += sway * 0.6;
         #endif`
      );
    };
    const quadrants: Array<Array<{ x: number; z: number; s: number; r: number }>> = [[], [], [], []];
    for (let i = 0; i < tallCount; i++) {
      const zone = seeded(i * 503);
      let x: number, z: number;
      if (zone < 0.55) { x = 54 + seeded(i * 509) * 118; z = -42 + seeded(i * 521) * 118; }
      else if (zone < 0.85) { x = -52 + seeded(i * 523) * 104; z = -120 + seeded(i * 541) * 180; }
      else { x = -160 + seeded(i * 547) * 100; z = -155 + seeded(i * 557) * 110; }
      if (Math.abs(x) < 5.5 && z > -135 && z < 22) continue;
      if (Math.abs(z - 12) < 3.4 && x > 0 && x < 112) continue;
      if (Math.hypot(x - 146, z - 42) < 22 || Math.hypot(x, z + 122) < 21) continue;
      const qi = (x > 20 ? 1 : 0) + (z > -40 ? 2 : 0);
      quadrants[qi].push({ x, z, s: 0.75 + seeded(i * 563) * 0.85, r: seeded(i * 569) * Math.PI });
    }
    v3InstanceCounts.tallGrass = quadrants.reduce((n, l) => n + l.length, 0);
    const dummy = new THREE.Object3D();
    for (const list of quadrants) {
      if (list.length === 0) continue;
      // Two crossed blades per tuft via a second instanced mesh rotated 90°.
      for (const cross of [0, Math.PI / 2]) {
        const inst = new THREE.InstancedMesh(bladeGeo, bladeMat, list.length);
        list.forEach((t, i) => {
          dummy.position.set(t.x, getTerrainHeight(t.x, t.z) - 0.03, t.z);
          dummy.rotation.set(0, t.r + cross, 0);
          dummy.scale.setScalar(t.s);
          dummy.updateMatrix();
          inst.setMatrixAt(i, dummy.matrix);
          const v = 0.8 + seeded(i * 7 + cross) * 0.45;
          inst.setColorAt(i, new THREE.Color(v * 0.9, v, v * 0.82));
        });
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.computeBoundingSphere();
        inst.frustumCulled = true;
        inst.receiveShadow = true;
        scene.add(inst);
      }
    }
  }

  // Mossy logs, stumps & bioluminescent mushrooms: instanced (previously 50
  // individual clones with cloned materials). Emissive comes from the
  // template tint pass.
  const logTransforms: Array<{ x: number; y: number; z: number; rotY: number; scale: number }> = [];
  const stumpTransforms: typeof logTransforms = [];
  const mushroomTransforms: typeof logTransforms = [];
  for (let i = 0; i < Math.round(26 * profile.vegetationDensity); i++) {
    const mx = 58 + seeded(i * 43 + 9) * 110;
    const mz = -30 + seeded(i * 47 + 11) * 104;
    if (Math.abs(mz - 12) < 4 && mx < 112) continue;
    if (Math.hypot(mx - 146, mz - 42) < 23) continue;
    (i % 2 === 0 ? logTransforms : stumpTransforms).push({
      x: mx,
      y: getTerrainHeight(mx, mz),
      z: mz,
      rotY: seeded(i) * Math.PI * 2,
      scale: 1.0 + seeded(i * 3) * 0.5
    });
  }
  for (let i = 0; i < Math.round(64 * profile.vegetationDensity); i++) {
    const mx = 58 + seeded(i * 43 + 19) * 110;
    const mz = -30 + seeded(i * 47 + 21) * 104;
    if (Math.abs(mz - 12) < 3.5 && mx < 112) continue;
    if (Math.hypot(mx - 146, mz - 42) < 22) continue;
    mushroomTransforms.push({
      x: mx,
      y: getTerrainHeight(mx, mz),
      z: mz,
      rotY: seeded(i) * Math.PI * 2,
      scale: 0.7 + seeded(i * 5) * 0.6
    });
  }
  // Fairy ring around the forest pond.
  for (let i = 0; i < 10; i++) {
    const ang = (i / 10) * Math.PI * 2;
    const mx = 78 + Math.cos(ang) * 11;
    const mz = -14 + Math.sin(ang) * 11;
    mushroomTransforms.push({ x: mx, y: getTerrainHeight(mx, mz), z: mz, rotY: ang, scale: 0.9 });
  }
  addInstancedModel(scene, 'env_log_moss', logTransforms, profile.shadowsEnabled);
  addInstancedModel(scene, 'env_stump_moss', stumpTransforms, profile.shadowsEnabled);
  addInstancedModel(scene, 'env_mushroom_1', mushroomTransforms.filter((_, i) => i % 2 === 0), false);
  addInstancedModel(scene, 'env_mushroom_2', mushroomTransforms.filter((_, i) => i % 2 === 1), false);

  // Sunken Ruins Cavern Canopy Overhang
  const cavernRoof = new THREE.Mesh(
    new THREE.BoxGeometry(128, 4, 134),
    new THREE.MeshStandardMaterial({
      color: '#17151f',
      roughness: 0.97,
      normalMap: cobbleNorForStone ?? undefined,
      normalScale: new THREE.Vector2(1.4, 1.4)
    })
  );
  cavernRoof.position.set(-116, 12.5, -104);
  scene.add(cavernRoof);
  // Stalactites + faint violet glow-crystals under the cavern canopy: two
  // instanced draws that sell the underground volume.
  {
    const dummy = new THREE.Object3D();
    const stalCount = Math.round(90 * profile.backdropDensity);
    const stalactites = new THREE.InstancedMesh(
      new THREE.ConeGeometry(0.7, 3.4, 7),
      new THREE.MeshStandardMaterial({ color: '#2a2735', roughness: 0.95, flatShading: true }),
      Math.max(1, stalCount)
    );
    for (let i = 0; i < stalCount; i++) {
      const sx = -176 + seeded(i * 223) * 120;
      const sz = -166 + seeded(i * 227) * 124;
      const len = 0.6 + seeded(i * 229) * 1.3;
      dummy.position.set(sx, 10.6 - len * 1.2, sz);
      dummy.rotation.set(Math.PI, 0, (seeded(i * 233) - 0.5) * 0.25);
      dummy.scale.set(0.8 + seeded(i * 239), len, 0.8 + seeded(i * 241));
      dummy.updateMatrix();
      stalactites.setMatrixAt(i, dummy.matrix);
    }
    stalactites.count = stalCount;
    stalactites.frustumCulled = false;
    scene.add(stalactites);

    const crystalCount = Math.round(42 * profile.backdropDensity);
    const crystals = new THREE.InstancedMesh(
      new THREE.OctahedronGeometry(0.32, 0),
      new THREE.MeshStandardMaterial({
        color: '#4a3f6b',
        emissive: '#6b5a9e',
        emissiveIntensity: 0.9,
        roughness: 0.35,
        flatShading: true
      }),
      Math.max(1, crystalCount)
    );
    for (let i = 0; i < crystalCount; i++) {
      const cx = -172 + seeded(i * 251) * 112;
      const cz = -160 + seeded(i * 257) * 112;
      dummy.position.set(cx, getTerrainHeight(cx, cz) + 0.35, cz);
      dummy.rotation.set(0, seeded(i * 263) * Math.PI, 0.3);
      dummy.scale.set(1, 1.6 + seeded(i * 269) * 1.8, 1);
      dummy.updateMatrix();
      crystals.setMatrixAt(i, dummy.matrix);
    }
    crystals.count = crystalCount;
    crystals.frustumCulled = false;
    scene.add(crystals);
  }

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
  const shrineVisuals: WorldHandles['shrineVisuals'] = new Map();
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
      new THREE.MeshBasicMaterial({ color: '#ffb45e', fog: false })
    );
    flame.position.y = 1.2;
    flame.scale.set(0.8, 1.5, 0.8); // teardrop candle flame
    const glow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex,
        color: '#ff9a3c',
        transparent: true,
        opacity: 0.55,
        blending: THREE.AdditiveBlending,
        depthWrite: false
      })
    );
    glow.position.y = 1.35;
    glow.scale.set(3.4, 3.4, 1);
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.65, 2.0, 40),
      new THREE.MeshBasicMaterial({
        color: '#b08d4f', // antique gold
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.06;
    // Physical decay (2) with candela-scale intensity: warm pool of light
    // around the shrine instead of a flat orange wash.
    const light = new THREE.PointLight('#ff9a3c', 18, 24, 2);
    light.position.y = 2.1;
    grp.add(flame, glow, ring, light);
    // v3 shrine shop cue: market stall + banner + gold glow beside the
    // shrine (bright when lit = shop/rest/travel available, dim unlit).
    const stall = assetManager.spawnClone('env_market_stall', 2.5);
    stall.position.set(3.1, 0, 1.6);
    stall.rotation.y = -0.7;
    const banner = assetManager.spawnClone('env_banner', 3.1);
    banner.position.set(-2.7, 0, 1.9);
    banner.rotation.y = 0.5;
    const shopGlow = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: glowTex, color: '#e8c877', transparent: true, opacity: 0.4,
        blending: THREE.AdditiveBlending, depthWrite: false
      })
    );
    shopGlow.position.set(3.1, 2.5, 1.6);
    shopGlow.scale.set(3.2, 3.2, 1);
    grp.add(stall, banner, shopGlow);
    scene.add(grp);
    addBlobShadow(sp.x, sp.z, 2.1, y);
    addBlobShadow(sp.x + 3.1, sp.z + 1.6, 1.7, y);
    shrineVisuals.set(sp.id, { flame, light, ring, glow, shopGlow, shopBanner: banner });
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
      new THREE.MeshBasicMaterial({ color: '#e8c877', fog: false })
    );
    glow.position.y = 1.45;
    grp.add(closedMesh, openMesh, glow);
    scene.add(grp);
    addBlobShadow(cd.x, cd.z, 1.15, y);
    chestVisuals.set(cd.id, { closedMesh, openMesh, glow });
  }

  // 13. Collectibles
  const collectibleVisuals = new Map<string, THREE.Group>();
  for (const cp of [
    { id: 'col_lore_1', x: 6, z: -2, color: '#e8c877', isScroll: true },
    { id: 'col_shard_1', x: -19, z: 8, color: '#e07b39', isScroll: false },
    { id: 'col_shard_2', x: 22, z: -72, color: '#e07b39', isScroll: false },
    { id: 'col_lore_2', x: 84, z: 22, color: '#e8c877', isScroll: true },
    { id: 'col_bloom_1', x: 105, z: -12, color: '#5fae9d', isScroll: false },
    { id: 'col_shard_3', x: 128, z: 22, color: '#e07b39', isScroll: false },
    { id: 'col_lore_3', x: -76, z: -74, color: '#e8c877', isScroll: true },
    { id: 'col_shard_4', x: -94, z: -104, color: '#e07b39', isScroll: false },
    { id: 'col_bloom_2', x: -128, z: -114, color: '#9a7fc0', isScroll: false }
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
        new THREE.MeshStandardMaterial({ color: '#2e2a3c', emissive: '#6b5a9e', emissiveIntensity: 0.7, roughness: 0.6 })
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
      new THREE.MeshStandardMaterial({ color: '#3a1a1a', emissive: '#a02c22', emissiveIntensity: 0.5, roughness: 0.7 })
    );
    plate.position.set(tc.x, y + 0.06, tc.z);
    scene.add(plate);
    trapVisuals.set(tc.id, plate);
  }

  // Flush instanced contact-shadow discs collected during dressing.
  if (blobTransforms.length > 0) {
    const blobs = new THREE.InstancedMesh(
      new THREE.CircleGeometry(1, 20),
      new THREE.MeshBasicMaterial({
        color: '#000000',
        transparent: true,
        opacity: 0.3,
        depthWrite: false
      }),
      blobTransforms.length
    );
    const dummy = new THREE.Object3D();
    blobTransforms.forEach((b, i) => {
      dummy.position.set(b.x, b.y, b.z);
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      dummy.scale.setScalar(b.r);
      dummy.updateMatrix();
      blobs.setMatrixAt(i, dummy.matrix);
    });
    blobs.instanceMatrix.needsUpdate = true;
    blobs.frustumCulled = false;
    blobs.renderOrder = 1;
    scene.add(blobs);
  }

  // 16. Regional atmospheric particles (soft sprites, additive):
  // kingdom = rising candle embers/dust, forest = drifting fireflies,
  // ruins = slowly falling ash motes. Counts split the preset budget.
  interface ParticleSystem {
    points: THREE.Points;
    base: Float32Array;
    count: number;
    kind: 'ember' | 'firefly' | 'ash';
  }
  const particleSystems: ParticleSystem[] = [];
  const makeParticles = (
    kind: ParticleSystem['kind'],
    count: number,
    color: string,
    size: number,
    opacity: number,
    place: (i: number) => [number, number, number]
  ): THREE.Points => {
    const pos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const [x, y, z] = place(i);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = z;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const mat = new THREE.PointsMaterial({
      color,
      size,
      map: glowTex,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    scene.add(points);
    particleSystems.push({ points, base: pos.slice(), count, kind });
    return points;
  };
  const emberClusters: Array<[number, number]> = [
    [0, 14],
    [-20, 16],
    [20, 8],
    [0, -70],
    [30, -60],
    [0, -108],
    [28, -60]
  ];
  const particles = makeParticles(
    'ember',
    Math.round(profile.maxParticles * 0.34),
    '#e8a34f',
    0.34,
    0.55,
    (i) => {
      const [cx, cz] = emberClusters[i % emberClusters.length];
      const x = cx + (seeded(i * 71) - 0.5) * 30;
      const z = cz + (seeded(i * 73) - 0.5) * 30;
      return [x, getTerrainHeight(x, z) + 0.5 + seeded(i * 79) * 5.5, z];
    }
  );
  makeParticles('firefly', Math.round(profile.maxParticles * 0.38), '#8fd8a8', 0.32, 0.7, (i) => {
    const x = 55 + seeded(i * 83) * 115;
    const z = -38 + seeded(i * 89) * 112;
    return [x, getTerrainHeight(x, z) + 0.5 + seeded(i * 97) * 4.5, z];
  });
  makeParticles('ash', Math.round(profile.maxParticles * 0.28), '#9a8fb8', 0.28, 0.5, (i) => {
    const x = -170 + seeded(i * 101) * 112;
    const z = -162 + seeded(i * 103) * 118;
    return [x, getTerrainHeight(x, z) + 0.6 + seeded(i * 107) * 7.5, z];
  });

  // 17. Dynamic rain (budget from preset; slant + adaptive draw range).
  const rainCount = profile.rainParticleCount;
  const rainPos = new Float32Array(rainCount * 3);
  for (let i = 0; i < rainCount; i++) {
    rainPos[i * 3] = (seeded(i * 83) - 0.5) * 84;
    rainPos[i * 3 + 1] = seeded(i * 89) * 32;
    rainPos[i * 3 + 2] = (seeded(i * 97) - 0.5) * 84;
  }
  const rainGeo = new THREE.BufferGeometry();
  rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
  const rainMat = new THREE.PointsMaterial({
    color: '#aebfd2',
    size: 0.17,
    transparent: true,
    opacity: 0.45,
    depthWrite: false
  });
  const rainPoints = new THREE.Points(rainGeo, rainMat);
  rainPoints.frustumCulled = false;
  rainPoints.visible = false;
  scene.add(rainPoints);

  // Blue-grey fog family; region tints stay in the same value range so
  // crossing region borders never pops.
  const fogColorDay = new THREE.Color('#4a5a6e');
  const fogColorSunset = new THREE.Color('#4a3038');
  const fogColorNight = new THREE.Color('#101625');
  const fogColorForest = new THREE.Color('#12241e');
  const fogColorRuins = new THREE.Color('#0d0b18');
  const currentFogColor = new THREE.Color('#232e3f');
  const overcastTop = new THREE.Color('#232b36');
  const overcastMid = new THREE.Color('#39434f');
  const overcastHor = new THREE.Color('#525c66');
  const sunWarm = new THREE.Color('#f2d9ae');
  const sunSet = new THREE.Color('#d97b4a');
  const moonTint = new THREE.Color('#93a7cc');

  // Muted, desaturated sky: overcast northern light, crimson dusk, deep
  // charcoal-blue night. (Was saturated cartoon blue / magenta / orange.)
  const skyDayTop = new THREE.Color('#2c4a73');
  const skyDayMid = new THREE.Color('#5b7896');
  const skyDayHor = new THREE.Color('#9db0bd');

  const skySunsetTop = new THREE.Color('#1c2340');
  const skySunsetMid = new THREE.Color('#6e2f3d');
  const skySunsetHor = new THREE.Color('#c96f3f');

  const skyNightTop = new THREE.Color('#04060e');
  const skyNightMid = new THREE.Color('#0d1424');
  const skyNightHor = new THREE.Color('#1c2438');

  let adaptiveScale = 1;
  let frameCounter = 0;
  const baseKingdomFog = new THREE.Color();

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
    sc,
    v3
  ) => {
    windUniform.value = time;
    frameCounter++;
    // Adaptive quality ('auto' preset only): scale cheap-to-toggle costs —
    // particle/rain draw ranges, cloud visibility, shadow-map cadence.
    const q = adaptive.sample(dt);
    if (q !== adaptiveScale) {
      adaptiveScale = q;
      for (const sys of particleSystems) {
        sys.points.geometry.setDrawRange(0, Math.max(12, Math.floor(sys.count * q)));
      }
      cloudGroup.visible = q > 0.45;
      if (profile.shadowsEnabled) {
        renderer.shadowMap.autoUpdate = q > 0.7;
      }
    }
    if (profile.shadowsEnabled && !renderer.shadowMap.autoUpdate) {
      // Degraded cadence: refresh shadows every 2nd (or 3rd) frame.
      const cadence = adaptiveScale <= 0.55 ? 3 : 2;
      if (frameCounter % cadence === 0) renderer.shadowMap.needsUpdate = true;
    }

    // Day/Night Sun & Moon Orbital Elevation
    const sunAngle = (env.timeOfDay - 0.25) * Math.PI * 2; // 0.25 = sunrise (angle 0), 0.5 = noon (PI/2)
    const sunY = Math.sin(sunAngle);
    const sunX = Math.cos(sunAngle);

    sunDisc.position.set(sunX * 220, sunY * 180, -140);
    sunDisc.visible = sunY > -0.1;
    sunGlow.position.copy(sunDisc.position);
    sunGlow.visible = sunDisc.visible;
    (sunGlow.material as THREE.SpriteMaterial).opacity = 0.25 + Math.max(0, sunY) * 0.3;

    moonMesh.position.set(-sunX * 220, -sunY * 180, -165);
    moonMesh.visible = -sunY > -0.1;
    moonGlow.position.copy(moonMesh.position);
    moonGlow.visible = moonMesh.visible;

    // Sky Colors & Star Visibility
    const daylight = Math.max(0, Math.min(1, (sunY + 0.12) / 0.55));
    const sunsetFactor = Math.max(0, 1 - Math.abs(sunY) * 4.5);

    skyUniforms.topColor.value.copy(skyNightTop).lerp(skyDayTop, daylight).lerp(skySunsetTop, sunsetFactor * 0.65);
    skyUniforms.midColor.value.copy(skyNightMid).lerp(skyDayMid, daylight).lerp(skySunsetMid, sunsetFactor * 0.75);
    skyUniforms.horizonColor.value.copy(skyNightHor).lerp(skyDayHor, daylight).lerp(skySunsetHor, sunsetFactor * 0.85);

    const isOvercast = env.weather === 'overcast' || env.weather === 'heavy_rain' || env.weather === 'thunderstorm';
    if (isOvercast) {
      skyUniforms.topColor.value.lerp(overcastTop, 0.6);
      skyUniforms.midColor.value.lerp(overcastMid, 0.65);
      skyUniforms.horizonColor.value.lerp(overcastHor, 0.65);
    }

    starMat.opacity = Math.max(0, (1 - daylight * 1.4) * (isOvercast ? 0.12 : 0.85));

    // Directional sun/moon light, positioned relative to the shadow target
    // (which the engine centres on the player) so the tight shadow frustum
    // actually covers the player in every region — previously the light sat
    // at a fixed world position and shadows fell apart away from spawn.
    const flash = env.lightningFlash || 0;
    const focus = dirLight.target.position;
    if (sunY > 0) {
      dirLight.position.set(
        focus.x + sunX * 82,
        focus.y + Math.max(38, sunY * 105),
        focus.z - 48
      );
      dirLight.color.copy(sunWarm).lerp(sunSet, sunsetFactor * 0.7);
      dirLight.intensity =
        (1.35 + daylight * 1.25) * (isOvercast ? 0.55 : 1.0) + flash * 3.5;
    } else {
      dirLight.position.set(
        focus.x - sunX * 76,
        focus.y + Math.max(42, -sunY * 95),
        focus.z - 54
      );
      dirLight.color.copy(moonTint);
      dirLight.intensity = 0.85 * (isOvercast ? 0.6 : 1.0) + flash * 4.0;
    }
    ambientLight.intensity = 0.42 + daylight * 0.5 + flash * 1.2 + (profile.mode === 'low' ? 0.22 : 0);
    // Environment reflections + exposure breathe with the day cycle: dim,
    // candlelit nights; slightly brighter (never washed-out) days.
    scene.environmentIntensity = profile.envMapIntensity * (0.5 + daylight * 0.55);
    renderer.toneMappingExposure =
      profile.toneMappingExposure * (0.93 + daylight * 0.09 + flash * 0.12);

    // Moving Clouds
    cloudMat.opacity = env.weather === 'sunny' ? 0.18 : isOvercast ? 0.55 : 0.32;
    cloudMat.color.set(daylight > 0.35 && !isOvercast ? '#aeb9c6' : '#3d4654');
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
      const density = (env.weather === 'light_rain' ? 0.5 : 1) * adaptiveScale;
      rainPoints.geometry.setDrawRange(0, Math.floor(rainCount * density));
      rainMat.opacity = env.weather === 'light_rain' ? 0.32 : 0.5;
      const rArr = rainPoints.geometry.attributes.position.array as Float32Array;
      const fallSpeed = env.weather === 'light_rain' ? 22 : 34;
      for (let i = 0; i < rainCount; i++) {
        rArr[i * 3 + 1] -= fallSpeed * dt;
        rArr[i * 3] += dt * 5.5; // wind slant
        if (rArr[i * 3 + 1] < 0) rArr[i * 3 + 1] = 30;
        if (rArr[i * 3] > 42) rArr[i * 3] = -42;
      }
      rainPoints.geometry.attributes.position.needsUpdate = true;
    }

    // Wet ground: rain drops terrain roughness so paths and stone pick up
    // specular streaks from moon/candle light; dries back slowly.
    const targetRoughness = isRaining ? 0.38 : 0.92;
    terrainMat.roughness += (targetRoughness - terrainMat.roughness) * Math.min(1, dt * 0.7);
    waterMat.roughness = isRaining ? 0.24 : 0.14;

    // Water ripple: two counter-scrolling scales via offset + waterfall fall.
    fallbackPbr.waterNormalMap.offset.x = time * 0.028;
    fallbackPbr.waterNormalMap.offset.y = time * 0.017;
    wfNormal.offset.y = -time * 0.55;
    wfNormal.offset.x = Math.sin(time * 0.7) * 0.03;
    waterMesh.position.y = -2.05 + Math.sin(time * 1.4) * 0.05;

    // Candle flicker (hero lights + shared glow sprites).
    for (const c of candleLights) {
      c.light.intensity =
        c.base * (0.88 + Math.sin(time * 9 + c.phase) * 0.07 + Math.sin(time * 23 + c.phase * 2) * 0.05);
    }
    for (const mat of glowMaterials.values()) {
      mat.opacity = 0.38 + Math.sin(time * 7.3) * 0.05 + (1 - daylight) * 0.14;
    }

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

    // Atmospheric particles drift around fixed base positions (the old code
    // accumulated a sine into y every frame, so particles slowly wandered
    // away from where they spawned).
    for (const sys of particleSystems) {
      const arr = sys.points.geometry.attributes.position.array as Float32Array;
      const base = sys.base;
      for (let i = 0; i < sys.count; i++) {
        const bx = base[i * 3];
        const by = base[i * 3 + 1];
        const bz = base[i * 3 + 2];
        if (sys.kind === 'ember') {
          const rise = ((time * 0.35 + seeded(i * 13) * 6) % 6) - 3;
          arr[i * 3] = bx + Math.sin(time * 0.7 + i) * 0.7;
          arr[i * 3 + 1] = by + rise;
          arr[i * 3 + 2] = bz + Math.cos(time * 0.55 + i * 1.3) * 0.7;
        } else if (sys.kind === 'firefly') {
          arr[i * 3] = bx + Math.sin(time * 0.45 + i * 1.7) * 1.6;
          arr[i * 3 + 1] = by + Math.sin(time * 0.9 + i * 2.3) * 0.55;
          arr[i * 3 + 2] = bz + Math.cos(time * 0.38 + i) * 1.6;
        } else {
          const fall = 4 - ((time * 0.28 + seeded(i * 17) * 8) % 8);
          arr[i * 3] = bx + Math.sin(time * 0.3 + i) * 0.9;
          arr[i * 3 + 1] = by + fall;
          arr[i * 3 + 2] = bz + Math.cos(time * 0.26 + i * 1.1) * 0.9;
        }
      }
      sys.points.geometry.attributes.position.needsUpdate = true;
      // Embers/fireflies read strongest at night; ash stays visible always.
      const mat = sys.points.material as THREE.PointsMaterial;
      mat.opacity =
        sys.kind === 'ash' ? 0.5 : (sys.kind === 'ember' ? 0.3 : 0.38) + (1 - daylight) * 0.38;
    }

    // Region + Weather Fog Blending
    baseKingdomFog.copy(fogColorNight).lerp(fogColorDay, daylight).lerp(fogColorSunset, sunsetFactor * 0.55);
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
        playerRegion === 'whispering_forest' ? 0.0085 : playerRegion === 'sunken_ruins' ? 0.012 : 0.0039;
      if (env.weather === 'fog') targetDensity += 0.011;
      else if (env.weather === 'heavy_rain' || env.weather === 'thunderstorm') targetDensity += 0.0045;
      else if (isOvercast) targetDensity += 0.0015;
      targetDensity *= profile.fogDensityScale;
      sc.fog.density += (targetDensity - sc.fog.density) * Math.min(1, dt * 1.6);
    }

    for (const s of shrines) {
      const v = shrineVisuals.get(s.id);
      if (!v) continue;
      v.flame.rotation.y = time * 2.1;
      const flicker = 0.9 + Math.sin(time * 9.1) * 0.08 + Math.sin(time * 23.7) * 0.05;
      if (s.lit) {
        v.flame.scale.set(0.8 * flicker, 1.5 * (2 - flicker), 0.8 * flicker);
      } else {
        v.flame.scale.set(0.36, 0.6, 0.36);
      }
      (v.flame.material as THREE.MeshBasicMaterial).color.set(s.lit ? '#ffb45e' : '#5a6270');
      v.glow.visible = s.lit;
      (v.glow.material as THREE.SpriteMaterial).opacity =
        (0.42 + (1 - daylight) * 0.25) * flicker;
      const glowScale = 3.4 * flicker;
      v.glow.scale.set(glowScale, glowScale, 1);
      v.light.intensity = s.lit ? 18 * flicker : 2.2;
      if (v.shopGlow) {
        v.shopGlow.visible = s.lit;
        v.shopGlow.material.opacity = (0.32 + Math.sin(time * 2.2) * 0.08) * flicker;
      }
      if (v.shopBanner) v.shopBanner.rotation.y = 0.5 + Math.sin(time * 1.4) * 0.06;
      v.ring.visible = s.lit;
      (v.ring.material as THREE.MeshBasicMaterial).opacity =
        0.38 + Math.sin(time * 2.4) * 0.12;
    }

    for (const c of chests) {
      const v = chestVisuals.get(c.id);
      if (!v) continue;
      v.closedMesh.visible = !c.opened;
      v.openMesh.visible = c.opened;
      v.glow.visible = !c.opened;
      v.glow.rotation.y = time * 2.5;
      v.glow.scale.setScalar(1 + Math.sin(time * 3.2) * 0.18);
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
        d.padAActive || d.open ? '#e8c877' : '#6b5a9e'
      );
      (v.padB.material as THREE.MeshStandardMaterial).emissive.set(
        d.padBActive || d.open ? '#e8c877' : '#6b5a9e'
      );
    }

    for (const t of traps) {
      const v = trapVisuals.get(t.id);
      if (!v) continue;
      (v.material as THREE.MeshStandardMaterial).emissiveIntensity = t.active
        ? 2.4 + Math.sin(time * 10) * 0.7
        : 0.45;
    }

    // ---- v3 snapshot visuals: puzzles, ping markers, story objective ----
    syncV3Visuals(time, v3);
  };

  // Persistent v3 visual pools (created lazily, reused across snapshots).
  const puzzleVisuals = new Map<string, {
    grp: THREE.Group; core: THREE.Mesh; ring: THREE.Mesh; flame?: THREE.Mesh;
  }>();
  const markerVisuals = new Map<string, {
    grp: THREE.Group; icon: THREE.Mesh; beam: THREE.Mesh; ring: THREE.Mesh;
  }>();
  const objectiveBeam = (() => {
    const grp = new THREE.Group();
    const beam = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.9, 26, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: '#e8c877', transparent: true, opacity: 0.28,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false
      })
    );
    beam.position.y = 13;
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(1.5, 2.0, 36),
      new THREE.MeshBasicMaterial({
        color: '#e8c877', transparent: true, opacity: 0.7,
        side: THREE.DoubleSide, depthWrite: false
      })
    );
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.12;
    const diamond = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.55, 0),
      new THREE.MeshBasicMaterial({ color: '#f5d98b', fog: false })
    );
    diamond.position.y = 3.2;
    grp.add(beam, ring, diamond);
    grp.visible = false;
    grp.userData.diamond = diamond;
    grp.userData.ring = ring;
    scene.add(grp);
    return grp;
  })();

  const disposeGroup = (grp: THREE.Group) => {
    grp.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry?.dispose();
        (mesh.material as THREE.Material)?.dispose?.();
      }
    });
  };
  function syncV3Visuals(time: number, v3?: V3WorldState) {
    // Puzzle nodes: rune stone / brazier / pressure plate by label.
    const seenNodes = new Set<string>();
    for (const puzzle of v3?.puzzles ?? []) {
      for (const node of puzzle.nodes ?? []) {
        const key = `${puzzle.id}:${node.id}`;
        seenNodes.add(key);
        let v = puzzleVisuals.get(key);
        if (!v) {
          const label = (node.label || '').toLowerCase();
          const isBrazier = label.includes('brazier') || label.includes('flame') || label.includes('fire');
          const isPlate = label.includes('plate') || label.includes('seal') || label.includes('pad');
          const grp = new THREE.Group();
          const stoneMat = new THREE.MeshStandardMaterial({
            color: '#4b4f5a', roughness: 0.85, metalness: 0.1
          });
          let core: THREE.Mesh;
          let flame: THREE.Mesh | undefined;
          if (isPlate) {
            const plate = new THREE.Mesh(new THREE.CylinderGeometry(1.15, 1.3, 0.22, 20), stoneMat);
            plate.position.y = 0.11;
            core = new THREE.Mesh(
              new THREE.CylinderGeometry(0.72, 0.72, 0.1, 20),
              new THREE.MeshBasicMaterial({ color: '#6b5a9e' })
            );
            core.position.y = 0.26;
            grp.add(plate, core);
          } else if (isBrazier) {
            const bowl = new THREE.Mesh(new THREE.CylinderGeometry(0.62, 0.3, 0.5, 12), stoneMat);
            bowl.position.y = 0.85;
            const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.22, 0.7, 8), stoneMat);
            stem.position.y = 0.35;
            flame = new THREE.Mesh(
              new THREE.OctahedronGeometry(0.34, 1),
              new THREE.MeshBasicMaterial({ color: '#5a6270', fog: false })
            );
            flame.position.y = 1.45;
            flame.scale.set(0.8, 1.5, 0.8);
            core = flame;
            grp.add(bowl, stem, flame);
          } else {
            const stone = new THREE.Mesh(new THREE.BoxGeometry(0.85, 1.9, 0.5), stoneMat);
            stone.position.y = 0.95;
            stone.rotation.y = seeded(node.pos.x) * 0.6;
            stone.castShadow = true;
            core = new THREE.Mesh(
              new THREE.OctahedronGeometry(0.3, 0),
              new THREE.MeshBasicMaterial({ color: '#6b5a9e', fog: false })
            );
            core.position.set(0, 1.45, 0.34);
            grp.add(stone, core);
          }
          const ring = new THREE.Mesh(
            new THREE.RingGeometry(1.05, 1.3, 32),
            new THREE.MeshBasicMaterial({
              color: '#a78bfa', transparent: true, opacity: 0.45,
              side: THREE.DoubleSide, depthWrite: false
            })
          );
          ring.rotation.x = -Math.PI / 2;
          ring.position.y = 0.08;
          grp.add(ring);
          grp.position.set(node.pos.x, node.pos.y, node.pos.z);
          scene.add(grp);
          v = { grp, core, ring, flame };
          puzzleVisuals.set(key, v);
        }
        const solved = Boolean(puzzle.solved);
        const active = Boolean(node.active) || solved;
        const col = solved ? '#4ade80' : active ? '#e8c877' : '#6b5a9e';
        (v.core.material as THREE.MeshBasicMaterial).color.set(
          v.flame && !active ? '#5a6270' : v.flame ? '#ffb45e' : col
        );
        v.core.rotation.y = time * (active ? 2.6 : 0.8);
        const pulse = active ? 1 + Math.sin(time * 5) * 0.14 : 1;
        if (v.flame) v.flame.scale.set(0.8 * pulse, (active ? 1.7 : 0.7) * pulse, 0.8 * pulse);
        else v.core.scale.setScalar(pulse);
        const ringMat = v.ring.material as THREE.MeshBasicMaterial;
        ringMat.color.set(col);
        ringMat.opacity = active ? 0.65 + Math.sin(time * 4) * 0.2 : 0.3;
        v.ring.rotation.z = time * 0.9;
      }
    }
    for (const [key, v] of puzzleVisuals.entries()) {
      if (!seenNodes.has(key)) {
        scene.remove(v.grp);
        disposeGroup(v.grp);
        puzzleVisuals.delete(key);
      }
    }

    // Ping markers: beacon + floating icon, colour by kind.
    const MARKER_COLORS: Record<string, string> = {
      danger: '#ef4444', loot: '#fbbf24', here: '#38bdf8', boss: '#c084fc'
    };
    const seenMarkers = new Set<string>();
    for (const marker of v3?.markers ?? []) {
      seenMarkers.add(marker.id);
      let v = markerVisuals.get(marker.id);
      if (!v) {
        const col = MARKER_COLORS[marker.kind || 'here'] || MARKER_COLORS.here;
        const grp = new THREE.Group();
        const beam = new THREE.Mesh(
          new THREE.CylinderGeometry(0.13, 0.34, 6.5, 10, 1, true),
          new THREE.MeshBasicMaterial({
            color: col, transparent: true, opacity: 0.4,
            blending: THREE.AdditiveBlending, depthWrite: false,
            side: THREE.DoubleSide, fog: false
          })
        );
        beam.position.y = 3.25;
        const icon = new THREE.Mesh(
          new THREE.OctahedronGeometry(0.42, 0),
          new THREE.MeshBasicMaterial({ color: col, fog: false })
        );
        icon.position.y = 2.1;
        const ring = new THREE.Mesh(
          new THREE.RingGeometry(0.65, 0.9, 28),
          new THREE.MeshBasicMaterial({
            color: col, transparent: true, opacity: 0.75,
            side: THREE.DoubleSide, depthWrite: false
          })
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.1;
        grp.add(beam, icon, ring);
        grp.position.set(marker.pos.x, marker.pos.y, marker.pos.z);
        scene.add(grp);
        v = { grp, icon, beam, ring };
        markerVisuals.set(marker.id, v);
      }
      v.icon.position.y = 2.1 + Math.sin(time * 4.2) * 0.22;
      v.icon.rotation.y = time * 3;
      const ringScale = 1 + Math.sin(time * 5) * 0.16;
      v.ring.scale.setScalar(ringScale);
      (v.beam.material as THREE.MeshBasicMaterial).opacity = 0.32 + Math.sin(time * 5) * 0.12;
    }
    for (const [id, v] of markerVisuals.entries()) {
      if (!seenMarkers.has(id)) {
        scene.remove(v.grp);
        disposeGroup(v.grp);
        markerVisuals.delete(id);
      }
    }

    // Story objective beam (only when the server sends a position).
    const objPos = v3?.story?.objectivePos ?? v3?.story?.pos;
    if (objPos && Number.isFinite(objPos.x) && Number.isFinite(objPos.z)) {
      objectiveBeam.visible = true;
      objectiveBeam.position.set(objPos.x, objPos.y ?? getTerrainHeight(objPos.x, objPos.z), objPos.z);
      const diamond = objectiveBeam.userData.diamond as THREE.Mesh;
      diamond.rotation.y = time * 2.4;
      diamond.position.y = 3.2 + Math.sin(time * 2.6) * 0.3;
      (objectiveBeam.userData.ring as THREE.Mesh).rotation.z = time * 1.1;
    } else {
      objectiveBeam.visible = false;
    }
  }


  return {
    v3InstanceCounts,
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

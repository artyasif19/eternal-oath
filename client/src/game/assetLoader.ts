import * as THREE from 'three';
import { GLTFLoader, GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import * as SkeletonUtils from 'three/examples/jsm/utils/SkeletonUtils.js';
import { AnimState } from '../../../shared/types';

export interface LoadedAsset {
  scene: THREE.Group;
  animations: THREE.AnimationClip[];
  rawSize: THREE.Vector3;
  rawMinY: number;
}

const MODEL_MANIFEST: Record<string, string> = {
  // Humanoid Players & Orc/Troll Rigs
  char_q_knight: '/models/chars/q_knight.glb',
  char_q_man_adv: '/models/chars/q_man_adv.glb',
  char_q_man_king: '/models/chars/q_man_king.glb',
  char_q_woman_med: '/models/chars/q_woman_med.glb',
  char_q_woman_soldier: '/models/chars/q_woman_soldier.glb',
  char_q_woman_witch: '/models/chars/q_woman_witch.glb',
  char_kk_barbarian: '/models/chars/kk_barbarian.glb',
  anim_source_kk: '/models/chars/kk_knight.glb',

  // Enemies, Bosses & Wildlife
  enemy_wolf: '/models/enemies/q_wolf.glb',
  enemy_spider: '/models/enemies/q_spider.glb',
  enemy_stag: '/models/enemies/q_stag.glb',
  enemy_skel_war: '/models/enemies/kk_skel_war.glb',
  enemy_skel_mage: '/models/enemies/kk_skel_mage.glb',
  enemy_skel_min: '/models/enemies/kk_skel_min.glb',
  wild_deer: '/models/wildlife/deer.glb',
  wild_fox: '/models/wildlife/fox.glb',
  wild_bird: '/models/wildlife/bird.glb',

  // Weapons, Shields & Helmets
  wep_sword: '/models/weapons/sword.glb',
  wep_katana: '/models/weapons/katana.glb',
  wep_greatsword: '/models/weapons/greatsword.glb',
  wep_dagger: '/models/weapons/dagger.glb',
  wep_halberd: '/models/weapons/halberd.glb',
  wep_moon_sword: '/models/weapons/moon_sword.glb',
  wep_shield: '/models/weapons/shield.glb',
  wep_shield_wood: '/models/weapons/shield_wood.glb',
  wep_shield_iron: '/models/weapons/shield_iron.glb',
  wep_shield_tower: '/models/weapons/shield_tower.glb',
  wep_axe_double: '/models/weapons/axe_double.glb',
  wep_club: '/models/weapons/club.glb',
  wep_helmet_1: '/models/weapons/helmet_1.glb',
  wep_helmet_2: '/models/weapons/helmet_2.glb',
  wep_staff_gem: '/models/weapons/staff_book.glb',
  wep_staff_sun: '/models/weapons/staff_sun.glb',

  // Sketchfab prototype (CC BY — optimised, see ASSET_MANIFEST.md)
  sf_dagger: '/models/sketchfab/emberfang_dagger.glb',
  sf_sword: '/models/sketchfab/oathrune_sword.glb',
  sf_flail: '/models/sketchfab/morning_star.glb',
  sf_miracle: '/models/sketchfab/miracle_blade.glb',
  sf_helm: '/models/sketchfab/crusader_helm.glb',
  sf_tomb: '/models/sketchfab/stylized_tomb.glb',
  sf_hair_bob: '/models/sketchfab/hair_bob.glb',
  sf_hair_hime: '/models/sketchfab/hair_hime.glb',
  sf_hair_bun: '/models/sketchfab/hair_bun_waves.glb',
  sf_hair_waves: '/models/sketchfab/hair_side_waves.glb',

  // Nature & Landscape
  env_tree_1: '/models/env/tree_1.glb',
  env_tree_2: '/models/env/tree_2.glb',
  env_pine_1: '/models/env/pine_1.glb',
  env_pine_2: '/models/env/pine_2.glb',
  env_willow_1: '/models/env/willow_1.glb',
  env_dead_tree_1: '/models/env/dead_tree_1.glb',
  env_dead_tree_2: '/models/env/dead_tree_2.glb',
  env_bush_1: '/models/env/bush_1.glb',
  env_bush_2: '/models/env/bush_2.glb',
  env_grass_1: '/models/env/grass_1.glb',
  env_grass_2: '/models/env/grass_2.glb',
  env_flowers: '/models/env/flowers.glb',
  env_plant_1: '/models/env/plant_1.glb',
  env_plant_2: '/models/env/plant_2.glb',
  env_plant_3: '/models/env/plant_3.glb',
  env_stump_moss: '/models/env/stump_moss.glb',
  env_log_moss: '/models/env/log_moss.glb',
  env_rock_1: '/models/env/rock_1.glb',
  env_rock_3: '/models/env/rock_3.glb',
  env_rock_5: '/models/env/rock_5.glb',
  env_rock_moss_1: '/models/env/rock_moss_1.glb',
  env_rock_moss_3: '/models/env/rock_moss_3.glb',
  env_mushroom_1: '/models/env/mushroom_1.glb',
  env_mushroom_2: '/models/env/mushroom_2.glb',

  // Architecture & Ruins
  env_house_1: '/models/env/house_1.glb',
  env_house_2: '/models/env/house_2.glb',
  env_house_3: '/models/env/house_3.glb',
  env_inn: '/models/env/inn.glb',
  env_blacksmith: '/models/env/blacksmith.glb',
  env_market_stall: '/models/env/market_stall.glb',
  env_mill: '/models/env/mill.glb',
  env_well: '/models/env/well.glb',
  env_bell_tower: '/models/env/bell_tower.glb',
  env_tower_large: '/models/env/tower_large.glb',
  env_tower_pointy: '/models/env/tower_pointy.glb',
  env_wall_tall: '/models/env/wall_tall.glb',
  env_wall_gate: '/models/env/wall_gate.glb',
  env_bridge: '/models/env/bridge.glb',
  env_watchtower: '/models/env/watchtower.glb',
  env_banner: '/models/env/banner.glb',

  // Props & Relics
  prop_column: '/models/props/column.glb',
  prop_column_broken: '/models/props/column_broken.glb',
  prop_dungeon_arch: '/models/props/dungeon_arch.glb',
  prop_torch: '/models/props/torch.glb',
  prop_candelabrum: '/models/props/candelabrum.glb',
  prop_chest_closed: '/models/props/chest_closed.glb',
  prop_chest_open: '/models/props/chest_open.glb',
  prop_barrel: '/models/props/barrel.glb',
  prop_crate: '/models/props/crate.glb',
  prop_cart: '/models/props/cart.glb',
  prop_bonfire: '/models/props/bonfire.glb',
  prop_fence: '/models/props/fence.glb',
  prop_haystack: '/models/props/haystack.glb',
  prop_bench: '/models/props/bench.glb',
  prop_table: '/models/props/table.glb',
  prop_chair: '/models/props/chair.glb',
  prop_scroll: '/models/props/scroll.glb',
  prop_skull: '/models/props/skull.glb',
  prop_crown: '/models/props/crown.glb',
  prop_gravestone: '/models/props/gravestone.glb'
};

const TEXTURE_MANIFEST: Record<string, { url: string; srgb: boolean }> = {
  tex_grass_diff: { url: '/textures/grass_diff_1k.jpg', srgb: true },
  tex_grass_nor: { url: '/textures/grass_nor_gl_1k.jpg', srgb: false },
  tex_grass_rough: { url: '/textures/grass_rough_1k.jpg', srgb: false },
  tex_cobble_diff: { url: '/textures/cobble_diff_1k.jpg', srgb: true },
  tex_cobble_nor: { url: '/textures/cobble_nor_gl_1k.jpg', srgb: false },
  tex_cobble_rough: { url: '/textures/cobble_rough_1k.jpg', srgb: false }
};

export type ModelKey = keyof typeof MODEL_MANIFEST;

export interface AssetLoadFailure {
  key: string;
  url: string;
  error: string;
}

const MODEL_TIMEOUT_MS = 25_000;
const TEXTURE_TIMEOUT_MS = 15_000;
const MAX_CONCURRENT_LOADS = 6;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out after ${ms}ms loading ${label}`)),
      ms
    );
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

class AssetManager {
  private gltfLoader = new GLTFLoader();
  private rgbeLoader = new RGBELoader();
  private texLoader = new THREE.TextureLoader();
  private cache = new Map<string, LoadedAsset>();
  private texCache = new Map<string, THREE.Texture>();
  private retargetCache = new Map<string, Partial<Record<AnimState, THREE.AnimationClip>>>();
  private hdrTexture: THREE.DataTexture | null = null;
  private loadingPromise: Promise<void> | null = null;
  private failures: AssetLoadFailure[] = [];
  private progress = { loaded: 0, total: 0 };
  private progressListeners = new Set<(loaded: number, total: number) => void>();
  private placeholderWarned = new Set<string>();

  /**
   * Preload every manifest asset. Progress counts each asset exactly once
   * (success, failure or timeout), is monotonic, starts at 0 and ends at
   * total — a single failed/hung model can never stall the loading screen.
   * Concurrent callers share one load and each still receives progress.
   */
  public preloadAll(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    if (onProgress) {
      this.progressListeners.add(onProgress);
      // Replay current progress so late subscribers are never behind.
      onProgress(this.progress.loaded, Math.max(this.progress.total, this.progress.loaded));
    }
    if (this.loadingPromise) {
      return this.loadingPromise.finally(() => {
        if (onProgress) this.progressListeners.delete(onProgress);
      });
    }

    const modelEntries = Object.entries(MODEL_MANIFEST);
    const texEntries = Object.entries(TEXTURE_MANIFEST);
    const total = modelEntries.length + texEntries.length + 1; // + HDRI
    this.progress = { loaded: 0, total };
    this.failures = [];
    this.emitProgress();

    const tick = () => {
      this.progress.loaded = Math.min(total, this.progress.loaded + 1);
      this.emitProgress();
    };

    const loadModel = async (key: string, url: string): Promise<void> => {
      // One retry: transient network blips shouldn't cost a model, while a
      // genuine 404 fails fast twice and is recorded.
      let lastErr: unknown = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const gltf = await withTimeout(
            new Promise<GLTF>((res, rej) => this.gltfLoader.load(url, res, undefined, rej)),
            MODEL_TIMEOUT_MS,
            key
          );
          gltf.scene.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(gltf.scene);
          const rawSize = new THREE.Vector3();
          box.getSize(rawSize);
          if (!Number.isFinite(rawSize.y) || rawSize.y <= 0.001) {
            rawSize.set(1, 1, 1);
          }
          this.cache.set(key, {
            scene: gltf.scene,
            animations: gltf.animations || [],
            rawSize,
            rawMinY: Number.isFinite(box.min.y) ? box.min.y : 0
          });
          return;
        } catch (err) {
          lastErr = err;
        }
      }
      this.recordFailure(key, url, lastErr);
    };

    const loadTexture = async (key: string, cfg: { url: string; srgb: boolean }): Promise<void> => {
      try {
        const tex = await withTimeout(
          new Promise<THREE.Texture>((res, rej) => this.texLoader.load(cfg.url, res, undefined, rej)),
          TEXTURE_TIMEOUT_MS,
          key
        );
        tex.wrapS = THREE.RepeatWrapping;
        tex.wrapT = THREE.RepeatWrapping;
        if (cfg.srgb) tex.colorSpace = THREE.SRGBColorSpace;
        this.texCache.set(key, tex);
      } catch (err) {
        this.recordFailure(key, cfg.url, err);
      }
    };

    const loadHdri = async (): Promise<void> => {
      try {
        const tex = await withTimeout(
          new Promise<THREE.DataTexture>((res, rej) =>
            this.rgbeLoader.load('/models/hdri/sky.hdr', res, undefined, rej)
          ),
          TEXTURE_TIMEOUT_MS,
          'hdri'
        );
        tex.mapping = THREE.EquirectangularReflectionMapping;
        this.hdrTexture = tex;
      } catch (err) {
        this.recordFailure('hdri', '/models/hdri/sky.hdr', err);
      }
    };

    // Bounded-concurrency pool: 70 simultaneous GLB fetches saturate mobile
    // connections and make progress lumpy; 6 at a time is steadier.
    const jobs: (() => Promise<void>)[] = [
      ...modelEntries.map(([key, url]) => async () => {
        try {
          await loadModel(key, url);
        } finally {
          tick();
        }
      }),
      ...texEntries.map(([key, cfg]) => async () => {
        try {
          await loadTexture(key, cfg);
        } finally {
          tick();
        }
      }),
      async () => {
        try {
          await loadHdri();
        } finally {
          tick();
        }
      }
    ];

    const runPool = async (): Promise<void> => {
      let next = 0;
      const workers = Array.from(
        { length: Math.min(MAX_CONCURRENT_LOADS, jobs.length) },
        async () => {
          while (next < jobs.length) {
            const job = jobs[next];
            next += 1;
            await job();
          }
        }
      );
      await Promise.all(workers);
      // Belt and braces: progress must end exactly at total.
      this.progress.loaded = total;
      this.emitProgress();
      if (this.failures.length > 0) {
        console.warn(
          `[AssetManager] ${this.failures.length} asset(s) failed to load; placeholders/fallbacks will be used:`,
          this.failures.map((f) => f.key).join(', ')
        );
      }
    };

    this.loadingPromise = runPool();
    return this.loadingPromise.finally(() => {
      if (onProgress) this.progressListeners.delete(onProgress);
    });
  }

  private emitProgress() {
    for (const listener of this.progressListeners) {
      try {
        listener(this.progress.loaded, this.progress.total);
      } catch {
        /* a broken progress UI must not break loading */
      }
    }
  }

  private recordFailure(key: string, url: string, err: unknown) {
    this.failures.push({
      key,
      url,
      error: err instanceof Error ? err.message : String(err)
    });
  }

  /** Assets that failed/timed out during the last preload (may be empty). */
  public getFailures(): AssetLoadFailure[] {
    return [...this.failures];
  }

  public hasAsset(key: string): boolean {
    return this.cache.has(key);
  }

  public getProgress(): { loaded: number; total: number } {
    return { ...this.progress };
  }

  public getCacheStats(): { models: number; textures: number; failures: number } {
    return {
      models: this.cache.size,
      textures: this.texCache.size,
      failures: this.failures.length
    };
  }

  public getHDRI(): THREE.DataTexture | null {
    return this.hdrTexture;
  }

  public getTexture(key: string): THREE.Texture | undefined {
    return this.texCache.get(key);
  }

  public getAsset(key: string): LoadedAsset | undefined {
    return this.cache.get(key);
  }

  /**
   * Clone a cached model. A missing/failed asset yields a visible
   * placeholder instead of throwing, so one bad model never hangs or
   * crashes world building; the failure is in getFailures().
   */
  public spawnClone(key: string, targetHeight?: number): THREE.Group {
    const asset = this.cache.get(key);
    if (!asset) {
      if (!this.placeholderWarned.has(key)) {
        this.placeholderWarned.add(key);
        console.warn(`[AssetManager] Missing GLB asset "${key}" — using placeholder.`);
      }
      const group = new THREE.Group();
      const h = targetHeight && targetHeight > 0 ? targetHeight : 1;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(h * 0.45, h, h * 0.45),
        new THREE.MeshStandardMaterial({ color: 0x8a6d2f, roughness: 0.85 })
      );
      mesh.position.y = h / 2;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      group.add(mesh);
      return group;
    }
    const clone = SkeletonUtils.clone(asset.scene) as THREE.Group;
    clone.traverse((obj) => {
      const m = obj as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = true;
      }
    });

    if (targetHeight && asset.rawSize.y > 0.001) {
      const scale = targetHeight / asset.rawSize.y;
      clone.scale.setScalar(scale);
      clone.position.y = -asset.rawMinY * scale;
    }
    return clone;
  }

  /**
   * Detach a spawned clone from its parent. Geometries/materials are shared
   * with the cache, so they are deliberately NOT disposed here.
   */
  public releaseClone(root: THREE.Object3D): void {
    root.parent?.remove(root);
  }

  /**
   * Dispose one cached model/texture and evict it. Only call when no live
   * clones of it remain in the scene (clones share geometry/materials).
   */
  public disposeAsset(key: string): void {
    const asset = this.cache.get(key);
    if (asset) {
      asset.scene.traverse((obj) => {
        const mesh = obj as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of mats) {
            for (const value of Object.values(mat as unknown as Record<string, unknown>)) {
              if (value instanceof THREE.Texture) value.dispose();
            }
            mat?.dispose();
          }
        }
      });
      this.cache.delete(key);
      this.retargetCache.delete(key);
    }
    const tex = this.texCache.get(key);
    if (tex) {
      tex.dispose();
      this.texCache.delete(key);
    }
  }

  /** Dispose everything and reset, so preloadAll() can run again cleanly. */
  public disposeAll(): void {
    for (const key of [...this.cache.keys()]) this.disposeAsset(key);
    for (const key of [...this.texCache.keys()]) this.disposeAsset(key);
    this.hdrTexture?.dispose();
    this.hdrTexture = null;
    this.retargetCache.clear();
    this.failures = [];
    this.placeholderWarned.clear();
    this.progress = { loaded: 0, total: 0 };
    this.loadingPromise = null;
  }

  public getRetargetedHumanClips(modelKey: string): Partial<Record<AnimState, THREE.AnimationClip>> {
    try {
      return this.computeRetargetedHumanClips(modelKey);
    } catch (err) {
      // A rig that fails retargeting degrades to bind-pose, never a crash.
      console.warn(`[AssetManager] Animation retarget failed for "${modelKey}":`, err);
      return {};
    }
  }

  private computeRetargetedHumanClips(modelKey: string): Partial<Record<AnimState, THREE.AnimationClip>> {
    const cached = this.retargetCache.get(modelKey);
    if (cached) return cached;

    const targetAsset = this.cache.get(modelKey);
    const qkAsset = this.cache.get('char_q_knight');
    const kkAsset = this.cache.get('anim_source_kk');
    if (!targetAsset || !qkAsset || !kkAsset) return {};

    // Retarget on throwaway clones so cached template skeletons stay untouched
    const tgtClone = SkeletonUtils.clone(targetAsset.scene) as THREE.Group;
    const findSkinned = (o: THREE.Object3D): THREE.SkinnedMesh | null => {
      let found: THREE.SkinnedMesh | null = null;
      o.traverse((c) => {
        if ((c as THREE.SkinnedMesh).isSkinnedMesh && !found) found = c as THREE.SkinnedMesh;
      });
      return found;
    };

    const tgtSk = findSkinned(tgtClone);
    const qkSk = findSkinned(qkAsset.scene);
    const kkSk = findSkinned(kkAsset.scene);
    if (!tgtSk || !qkSk || !kkSk) return {};

    tgtClone.updateMatrixWorld(true);
    qkAsset.scene.updateMatrixWorld(true);
    kkAsset.scene.updateMatrixWorld(true);

    const mapQk: Record<string, string> = {};
    for (const b of tgtSk.skeleton.bones) {
      const mapped = b.name === 'HandL' ? 'PalmL' : b.name === 'HandR' ? 'PalmR' : b.name;
      if (qkSk.skeleton.bones.some((sb) => sb.name === mapped)) {
        mapQk[b.name] = mapped;
      }
    }

    const mapKk: Record<string, string> = {
      Hips: 'hips',
      Abdomen: 'spine',
      Chest: 'chest',
      Head: 'head',
      UpperArmL: 'upperarml',
      LowerArmL: 'lowerarml',
      HandL: 'handl',
      PalmL: 'handl',
      UpperArmR: 'upperarmr',
      LowerArmR: 'lowerarmr',
      HandR: 'handr',
      PalmR: 'handr',
      UpperLegL: 'upperlegl',
      LowerLegL: 'lowerlegl',
      FootL: 'footl',
      UpperLegR: 'upperlegr',
      LowerLegR: 'lowerlegr',
      FootR: 'footr'
    };

    const toDirectClip = (clip: THREE.AnimationClip, name: string) => {
      const tracks = clip.tracks
        .filter((t) => t.name.endsWith('.quaternion'))
        .map((t) => {
          const m = t.name.match(/^\.bones\[([^\]]+)\]\.(.+)$/);
          const bonePath = m ? `${m[1]}.${m[2]}` : t.name;
          return new THREE.QuaternionKeyframeTrack(bonePath, t.times, t.values);
        });
      return new THREE.AnimationClip(name, clip.duration, tracks);
    };

    const fromQk = (clipMatch: string, outName: string): THREE.AnimationClip | undefined => {
      const raw = qkAsset.animations.find((a) => a.name.endsWith(clipMatch) || a.name === clipMatch);
      if (!raw) return undefined;
      if (modelKey === 'char_q_knight') {
        // Strip root translation so player stays grounded by server physics
        const tracks = raw.tracks.filter((t) => !t.name.endsWith('.position'));
        return new THREE.AnimationClip(outName, raw.duration, tracks);
      }
      const ret = SkeletonUtils.retargetClip(tgtSk, qkSk, raw, {
        names: mapQk,
        hip: 'Hips',
        preserveBoneMatrix: false,
        useTargetMatrix: false
      });
      return toDirectClip(ret, outName);
    };

    const fromKk = (clipName: string, outName: string): THREE.AnimationClip | undefined => {
      const raw = kkAsset.animations.find((a) => a.name === clipName);
      if (!raw) return undefined;
      const ret = SkeletonUtils.retargetClip(tgtSk, kkSk, raw, {
        names: mapKk,
        hip: 'hips',
        preserveBoneMatrix: false,
        useTargetMatrix: false
      });
      return toDirectClip(ret, outName);
    };

    // String-keyed so v3 states compile before/after the shared AnimState update.
    const clips: Partial<Record<string, THREE.AnimationClip>> = {
      idle: fromQk('Idle_swordRight', 'idle') || fromQk('Idle', 'idle'),
      walk: fromQk('Walking', 'walk'),
      run: fromQk('Run', 'run'),
      sprint: fromKk('Running_B', 'sprint') || fromQk('Run', 'sprint'),
      jump: fromQk('Jump', 'jump'),
      fall: fromKk('Jump_Idle', 'fall') || fromQk('Jump', 'fall'),
      dodge: fromQk('Roll_sword', 'dodge') || fromQk('Roll', 'dodge'),
      attack1: fromKk('1H_Melee_Attack_Slice_Diagonal', 'attack1') || fromQk('Run_swordAttack', 'attack1'),
      attack2: fromKk('1H_Melee_Attack_Slice_Horizontal', 'attack2') || fromQk('Run_swordAttack', 'attack2'),
      attack3: fromKk('1H_Melee_Attack_Chop', 'attack3') || fromQk('swordAttackJump', 'attack3'),
      heavy: fromKk('2H_Melee_Attack_Chop', 'heavy') || fromQk('swordAttackJump', 'heavy'),
      charged: fromKk('2H_Melee_Attack_Spinning', 'charged') || fromKk('2H_Melee_Attack_Chop', 'charged'),
      special: fromKk('2H_Melee_Attack_Spin', 'special') || fromQk('swordAttackJump', 'special'),
      block: fromKk('Block', 'block'),
      parry: fromKk('Block_Attack', 'parry') || fromKk('Block_Hit', 'parry'),
      cast: fromKk('Spellcast_Shoot', 'cast'),
      hit: fromKk('Hit_A', 'hit'),
      downed: fromKk('Lie_Idle', 'downed') || fromQk('Death', 'downed'),
      dead: fromKk('Death_A', 'dead') || fromQk('Death', 'dead'),
      reviving: fromKk('Interact', 'reviving'),
      emote_wave: fromKk('Cheer', 'emote_wave'),
      emote_sit: fromKk('Sit_Floor_Idle', 'emote_sit'),
      emote_point: fromKk('Spellcast_Raise', 'emote_point'),
      // v3 states: closest existing clips; procedural pose layer in
      // characterMesh differentiates them (drink raise, flinch, riposte).
      drink: fromKk('Interact', 'drink') || fromKk('Spellcast_Raise', 'drink'),
      hurt: fromKk('Hit_B', 'hurt') || fromKk('Hit_A', 'hurt'),
      parry_success: fromKk('Block_Attack', 'parry_success') || fromKk('Block_Hit', 'parry_success'),
      boss_phase: fromKk('Spellcast_Raise', 'boss_phase') || fromKk('Cheer', 'boss_phase'),
      emote_bow: fromKk('Interact', 'emote_bow'),
      emote_cheer: fromKk('Cheer', 'emote_cheer')
    };

    const typed = clips as Partial<Record<AnimState, THREE.AnimationClip>>;
    this.retargetCache.set(modelKey, typed);
    return typed;
  }
}

export const assetManager = new AssetManager();

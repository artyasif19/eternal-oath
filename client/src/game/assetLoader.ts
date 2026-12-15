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

class AssetManager {
  private gltfLoader = new GLTFLoader();
  private rgbeLoader = new RGBELoader();
  private texLoader = new THREE.TextureLoader();
  private cache = new Map<string, LoadedAsset>();
  private texCache = new Map<string, THREE.Texture>();
  private retargetCache = new Map<string, Partial<Record<AnimState, THREE.AnimationClip>>>();
  private hdrTexture: THREE.DataTexture | null = null;
  private loadingPromise: Promise<void> | null = null;

  public preloadAll(onProgress?: (loaded: number, total: number) => void): Promise<void> {
    if (this.loadingPromise) return this.loadingPromise;

    const entries = Object.entries(MODEL_MANIFEST);
    const texEntries = Object.entries(TEXTURE_MANIFEST);
    const total = entries.length + texEntries.length + 1;
    let done = 0;

    const tick = () => {
      done += 1;
      onProgress?.(done, total);
    };

    const tasks: Promise<void>[] = entries.map(async ([key, url]) => {
      try {
        const gltf = await new Promise<GLTF>((res, rej) =>
          this.gltfLoader.load(url, res, undefined, rej)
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
      } catch (err) {
        console.error(`[AssetManager] Failed to load GLB "${key}" (${url}):`, err);
      } finally {
        tick();
      }
    });

    for (const [key, cfg] of texEntries) {
      tasks.push(
        new Promise<void>((res) => {
          this.texLoader.load(
            cfg.url,
            (tex) => {
              tex.wrapS = THREE.RepeatWrapping;
              tex.wrapT = THREE.RepeatWrapping;
              if (cfg.srgb) tex.colorSpace = THREE.SRGBColorSpace;
              this.texCache.set(key, tex);
              tick();
              res();
            },
            undefined,
            (err) => {
              console.warn(`[AssetManager] Texture warning "${key}":`, err);
              tick();
              res();
            }
          );
        })
      );
    }

    tasks.push(
      new Promise<void>((res) => {
        this.rgbeLoader.load(
          '/models/hdri/sky.hdr',
          (tex) => {
            tex.mapping = THREE.EquirectangularReflectionMapping;
            this.hdrTexture = tex;
            tick();
            res();
          },
          undefined,
          (err) => {
            console.warn('[AssetManager] HDRI load warning:', err);
            tick();
            res();
          }
        );
      })
    );

    this.loadingPromise = Promise.all(tasks).then(() => {});
    return this.loadingPromise;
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

  public spawnClone(key: string, targetHeight?: number): THREE.Group {
    const asset = this.cache.get(key);
    if (!asset) {
      throw new Error(`[AssetManager] Missing required GLB asset: ${key}`);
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

  public getRetargetedHumanClips(modelKey: string): Partial<Record<AnimState, THREE.AnimationClip>> {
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

    const clips: Partial<Record<AnimState, THREE.AnimationClip>> = {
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
      emote_point: fromKk('Spellcast_Raise', 'emote_point')
    };

    this.retargetCache.set(modelKey, clips);
    return clips;
  }
}

export const assetManager = new AssetManager();

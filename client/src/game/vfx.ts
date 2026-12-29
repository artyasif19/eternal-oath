import * as THREE from 'three';
import { PlayerState, ProjectileState, Vec3 } from '../../../shared/types';
import { loadUserSettings, resolveGraphicsProfile } from './graphicsSettings';
import { generateGlowSpriteTexture } from './pbrTextures';

/**
 * Combat VFX in the premium dark-fantasy palette: antique gold, candle
 * amber, subtle crimson and moonlit silver-blue. All geometries are shared,
 * burst/ring materials are pooled, and live particle counts are capped by
 * the active graphics preset so mobile GPUs never see unbounded overdraw.
 * (Previously every burst/ring/projectile allocated fresh geometry+material
 * and never disposed them.)
 */

interface BurstParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  spin: THREE.Vector3;
  life: number;
  maxLife: number;
  baseScale: number;
  gravity: number;
}

interface RingFx {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  maxScale: number;
}

// Muted, candlelit replacements for the old neon projectile colours.
const PROJECTILE_COLORS: Record<string, string> = {
  astral_bolt: '#7ea6d8', // moonlit silver-blue
  astral_comet: '#7ea6d8',
  lunar_arc: '#a8c8d8', // pale moon silver
  fire_wave: '#e07b39', // candle amber-orange
  venom_spit: '#7fa653', // sickly moss green
  web_shot: '#cfd4d8', // ash white
  boulder_throw: '#6e6259', // weathered stone
  soul_bolt: '#8fb8c9',
  ghost_wisp: '#b8d4d0'
};
const PROJECTILE_FALLBACK = '#b08d4f'; // antique gold

export class VFXManager {
  private scene: THREE.Scene;
  private bursts: BurstParticle[] = [];
  private rings: RingFx[] = [];
  private projectileMeshes = new Map<string, THREE.Group>();
  private bondBeam: THREE.Mesh;
  private bondGlow: THREE.Mesh;
  private lockReticle: THREE.Group;
  private lockInner: THREE.Mesh;
  private maxBursts: number;
  private elapsed = 0;

  // Shared geometry/material pools (created once, never disposed per-fx).
  private burstGeo = new THREE.OctahedronGeometry(0.11, 0);
  private ringGeo = new THREE.RingGeometry(0.42, 0.8, 36);
  private projectileGeo = new THREE.OctahedronGeometry(0.5, 1);
  private arcGeo = new THREE.TorusGeometry(0.65, 0.09, 6, 16, Math.PI);
  private materialPool: THREE.MeshBasicMaterial[] = [];

  constructor(scene: THREE.Scene, maxBursts?: number) {
    this.scene = scene;
    if (typeof maxBursts === 'number') {
      this.maxBursts = maxBursts;
    } else {
      // Match the preset the engine resolved from the same saved settings.
      try {
        const profile = resolveGraphicsProfile(loadUserSettings().quality);
        this.maxBursts = Math.round(profile.maxParticles * 0.55);
      } catch {
        this.maxBursts = 220;
      }
    }

    // Eternal Bond tether: antique-gold core with a soft additive halo.
    const beamGeo = new THREE.CylinderGeometry(0.045, 0.045, 1, 8, 1, true);
    beamGeo.rotateX(Math.PI / 2);
    this.bondBeam = new THREE.Mesh(
      beamGeo,
      new THREE.MeshBasicMaterial({
        color: '#e8c877',
        transparent: true,
        opacity: 0.9,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false
      })
    );
    const haloGeo = new THREE.CylinderGeometry(0.16, 0.16, 1, 8, 1, true);
    haloGeo.rotateX(Math.PI / 2);
    this.bondGlow = new THREE.Mesh(
      haloGeo,
      new THREE.MeshBasicMaterial({
        color: '#b08d4f',
        transparent: true,
        opacity: 0.22,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        fog: false
      })
    );
    this.bondBeam.visible = false;
    this.bondGlow.visible = false;
    this.scene.add(this.bondBeam, this.bondGlow);

    // Lock-on reticle: crimson outer ring + counter-rotating gold diamond.
    this.lockReticle = new THREE.Group();
    const outer = new THREE.Mesh(
      new THREE.RingGeometry(0.72, 0.86, 36),
      new THREE.MeshBasicMaterial({
        color: '#c0392b',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.9,
        depthWrite: false
      })
    );
    outer.rotation.x = -Math.PI / 2;
    this.lockInner = new THREE.Mesh(
      new THREE.RingGeometry(0.34, 0.44, 4),
      new THREE.MeshBasicMaterial({
        color: '#e8c877',
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthWrite: false
      })
    );
    this.lockInner.rotation.x = -Math.PI / 2;
    this.lockReticle.add(outer, this.lockInner);
    this.lockReticle.visible = false;
    this.scene.add(this.lockReticle);
  }

  private acquireMaterial(color: string | number, opacity: number): THREE.MeshBasicMaterial {
    const mat = this.materialPool.pop() ?? new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false });
    mat.color.set(color);
    mat.opacity = opacity;
    mat.blending = THREE.AdditiveBlending;
    mat.side = THREE.DoubleSide;
    mat.fog = true;
    return mat;
  }

  private releaseMaterial(mat: THREE.Material) {
    if (mat instanceof THREE.MeshBasicMaterial && this.materialPool.length < 96) {
      this.materialPool.push(mat);
    } else {
      mat.dispose();
    }
  }

  public spawnBurst(
    pos: Vec3,
    color: string | number,
    count = 12,
    speed = 5.5,
    opts?: { life?: number; gravity?: number; scale?: number }
  ) {
    const life = opts?.life ?? 0.55;
    const gravity = opts?.gravity ?? 9.5;
    const scale = opts?.scale ?? 1;
    for (let i = 0; i < count; i++) {
      if (this.bursts.length >= this.maxBursts) {
        // Recycle the oldest particle instead of growing without bound.
        const old = this.bursts.shift();
        if (old) {
          this.scene.remove(old.mesh);
          this.releaseMaterial(old.mesh.material as THREE.Material);
        }
      }
      const m = new THREE.Mesh(this.burstGeo, this.acquireMaterial(color, 1));
      m.position.set(pos.x, pos.y + 0.8, pos.z);
      m.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, 0);
      const ang = Math.random() * Math.PI * 2;
      const spd = (0.35 + Math.random() * 0.85) * speed;
      const vel = new THREE.Vector3(
        Math.cos(ang) * spd,
        1.4 + Math.random() * 3.4,
        Math.sin(ang) * spd
      );
      const baseScale = scale * (0.7 + Math.random() * 0.9);
      m.scale.setScalar(baseScale);
      this.scene.add(m);
      this.bursts.push({
        mesh: m,
        vel,
        spin: new THREE.Vector3(
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 14,
          (Math.random() - 0.5) * 14
        ),
        life: life * (0.75 + Math.random() * 0.5),
        maxLife: life,
        baseScale,
        gravity
      });
    }
  }

  public spawnShockwave(pos: Vec3, color: string | number, maxScale = 4.5) {
    // Double ring: a bright leading edge and a slower, fainter echo.
    for (const [scaleMul, opacity, life] of [
      [1, 0.85, 0.5],
      [0.72, 0.4, 0.68]
    ] as const) {
      const mesh = new THREE.Mesh(this.ringGeo, this.acquireMaterial(color, opacity));
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(pos.x, pos.y + 0.12, pos.z);
      this.scene.add(mesh);
      this.rings.push({ mesh, life, maxLife: life, maxScale: maxScale * scaleMul });
    }
  }

  public syncProjectiles(projectiles: ProjectileState[]) {
    const activeIds = new Set(projectiles.map((p) => p.id));
    for (const [id, grp] of this.projectileMeshes.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(grp);
        grp.traverse((o) => {
          const mesh = o as THREE.Mesh;
          if (mesh.isMesh) this.releaseMaterial(mesh.material as THREE.Material);
          const sprite = o as THREE.Sprite;
          if (sprite.isSprite) (sprite.material as THREE.Material).dispose();
        });
        this.projectileMeshes.delete(id);
      }
    }

    for (const p of projectiles) {
      let grp = this.projectileMeshes.get(p.id);
      if (!grp) {
        const col = PROJECTILE_COLORS[p.kind] ?? PROJECTILE_FALLBACK;
        grp = new THREE.Group();
        const core = new THREE.Mesh(
          p.kind === 'lunar_arc' ? this.arcGeo : this.projectileGeo,
          new THREE.MeshBasicMaterial({ color: col, fog: false })
        );
        if (p.kind !== 'lunar_arc') core.scale.setScalar(Math.max(0.35, p.radius * 1.1));
        const halo = new THREE.Sprite(
          new THREE.SpriteMaterial({
            map: generateGlowSpriteTexture(),
            color: col,
            transparent: true,
            opacity: 0.55,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
            fog: false
          })
        );
        const haloScale = Math.max(1.1, p.radius * 3.4);
        halo.scale.set(haloScale, haloScale, 1);
        grp.add(core, halo);
        grp.userData.core = core;
        grp.userData.halo = halo;
        this.scene.add(grp);
        this.projectileMeshes.set(p.id, grp);
      }
      grp.position.set(p.pos.x, p.pos.y, p.pos.z);
      const core = grp.userData.core as THREE.Mesh;
      core.rotation.y += 0.22;
      core.rotation.x += 0.13;
      const halo = grp.userData.halo as THREE.Sprite;
      const pulse = 1 + Math.sin(this.elapsed * 14 + p.pos.x) * 0.12;
      halo.material.opacity = 0.45 + Math.sin(this.elapsed * 14 + p.pos.x) * 0.1;
      halo.scale.setScalar(Math.max(1.1, p.radius * 3.4) * pulse);
    }
  }

  public updateBondTether(players: PlayerState[], time: number) {
    if (players.length >= 2 && players[0].eternalBondTimer > 0 && players[1].eternalBondTimer > 0) {
      const a = new THREE.Vector3(players[0].pos.x, players[0].pos.y + 1.1, players[0].pos.z);
      const b = new THREE.Vector3(players[1].pos.x, players[1].pos.y + 1.1, players[1].pos.z);
      const mid = a.clone().add(b).multiplyScalar(0.5);
      const dist = a.distanceTo(b);
      const pulse = 1 + Math.sin(time * 8) * 0.25;
      for (const beam of [this.bondBeam, this.bondGlow]) {
        beam.visible = dist > 0.1;
        beam.position.copy(mid);
        beam.scale.set(pulse, pulse, dist);
        beam.lookAt(b);
      }
    } else {
      this.bondBeam.visible = false;
      this.bondGlow.visible = false;
    }
  }

  public updateLockReticle(targetPos: Vec3 | null, time: number) {
    if (!targetPos) {
      this.lockReticle.visible = false;
      return;
    }
    this.lockReticle.visible = true;
    this.lockReticle.position.set(targetPos.x, targetPos.y + 0.12, targetPos.z);
    this.lockReticle.rotation.y = time * 2.2;
    this.lockInner.rotation.z = -time * 3.6;
    const s = 1 + Math.sin(time * 6) * 0.07;
    this.lockReticle.scale.setScalar(s);
  }

  /** Vertical light beam (ping marker / objective / puzzle solved). */
  public spawnBeam(pos: Vec3, color: string | number, height = 7) {
    const geo = new THREE.CylinderGeometry(0.16, 0.42, height, 10, 1, true);
    const mesh = new THREE.Mesh(geo, this.acquireMaterial(color, 0.55));
    mesh.position.set(pos.x, pos.y + height / 2, pos.z);
    this.scene.add(mesh);
    mesh.userData.isBeam = true;
    this.rings.push({ mesh, life: 0.9, maxLife: 0.9, maxScale: 0 });
    this.spawnBurst({ x: pos.x, y: pos.y + 0.4, z: pos.z }, color, 10, 3.2);
  }

  /** v3 bond heal: gold shockwave + rising motes at each healed player. */
  public spawnBondHeal(positions: Vec3[]) {
    for (const pos of positions) {
      this.spawnShockwave(pos, '#f5d0fe', 4.2);
      this.spawnBurst({ x: pos.x, y: pos.y + 0.6, z: pos.z }, '#e8c877', 16, 2.6,
        { life: 0.9, gravity: -2.5 });
    }
  }

  /** v3 flask drink: crimson-gold rising sparkle. */
  public spawnFlaskFx(pos: Vec3) {
    this.spawnBurst({ x: pos.x, y: pos.y + 1.1, z: pos.z }, '#f87171', 12, 1.8,
      { life: 0.8, gravity: -3 });
    this.spawnShockwave(pos, '#dc2626', 1.8);
  }

  public update(dt: number) {
    const step = Math.min(dt, 0.05);
    this.elapsed += step;
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i];
      b.life -= step;
      if (b.life <= 0) {
        this.scene.remove(b.mesh);
        this.releaseMaterial(b.mesh.material as THREE.Material);
        this.bursts.splice(i, 1);
        continue;
      }
      b.vel.y -= b.gravity * step;
      b.vel.multiplyScalar(Math.max(0, 1 - 1.6 * step)); // air drag
      b.mesh.position.addScaledVector(b.vel, step);
      b.mesh.rotation.x += b.spin.x * step;
      b.mesh.rotation.y += b.spin.y * step;
      b.mesh.rotation.z += b.spin.z * step;
      const t = b.life / b.maxLife;
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = t;
      b.mesh.scale.setScalar(b.baseScale * (0.35 + 0.65 * t));
    }

    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      r.life -= step;
      if (r.life <= 0) {
        this.scene.remove(r.mesh);
        if (r.mesh.userData.isBeam) r.mesh.geometry.dispose();
        this.releaseMaterial(r.mesh.material as THREE.Material);
        this.rings.splice(i, 1);
        continue;
      }
      const p = 1 - r.life / r.maxLife;
      const eased = 1 - Math.pow(1 - p, 3); // ease-out expansion
      if (r.mesh.userData.isBeam) {
        r.mesh.scale.set(1 + eased * 0.8, 1, 1 + eased * 0.8);
        r.mesh.rotation.y += step * 3;
        (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.55;
      } else {
        r.mesh.scale.setScalar(1 + eased * r.maxScale);
        (r.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - p) * 0.8;
      }
    }
  }
}

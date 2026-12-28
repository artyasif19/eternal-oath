import * as THREE from 'three';

function hash2D(x: number, y: number): number {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return n - Math.floor(n);
}

function fbm(x: number, y: number, octaves = 4): number {
  let val = 0;
  let amp = 0.5;
  let freq = 1;
  for (let o = 0; o < octaves; o++) {
    const ix = Math.floor(x * freq);
    const iy = Math.floor(y * freq);
    const fx = x * freq - ix;
    const fy = y * freq - iy;
    const ux = fx * fx * (3 - 2 * fx);
    const uy = fy * fy * (3 - 2 * fy);
    const a = hash2D(ix, iy);
    const b = hash2D(ix + 1, iy);
    const c = hash2D(ix, iy + 1);
    const d = hash2D(ix + 1, iy + 1);
    val += (a * (1 - ux) + b * ux + (c - a) * uy * (1 - ux) + (d - b) * ux * uy) * amp;
    amp *= 0.5;
    freq *= 2;
  }
  return val;
}

export interface TerrainPBRSet {
  albedoMap: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  waterNormalMap: THREE.CanvasTexture;
}

/**
 * Procedural fallback PBR set (used when the bundled Poly Haven maps are
 * absent) plus the water normal map, which is always procedural.
 *
 * Art direction: deep moss green / charcoal earth / weathered grey stone.
 * The albedo is intentionally mid-dark and desaturated because it is
 * multiplied by terrain vertex colours; damp low spots get lower roughness
 * so moonlight/candlelight picks up a wet sheen instead of a flat matte.
 */
export function generateTerrainPBRTextures(anisotropy = 4): TerrainPBRSet {
  const size = 512;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = size;
  albedoCanvas.height = size;
  const aCtx = albedoCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(size, size);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = size;
  roughCanvas.height = size;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(size, size);

  const heightBuf = new Float32Array(size * size);

  // Palette anchors (linear-ish 0..255 values, multiplied by vertex colour)
  const moss = [86, 108, 74]; // deep forest green
  const earth = [96, 78, 58]; // charcoal-brown earth
  const stone = [104, 106, 112]; // weathered grey stone

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x / size) * 8;
      const ny = (y / size) * 8;
      const n1 = fbm(nx, ny, 5);
      const n2 = fbm(nx * 3.1 + 11.3, ny * 3.1 + 7.7, 3);
      const patch = fbm(nx * 0.55 + 31.7, ny * 0.55 + 17.9, 3); // large biome patches
      const grain = hash2D(x, y); // per-pixel grit
      const h = n1 * 0.72 + n2 * 0.28;
      const idx = y * size + x;
      heightBuf[idx] = h;

      // Blend moss -> earth -> stone by patch noise and height.
      const earthMix = Math.max(0, Math.min(1, (patch - 0.38) * 2.4));
      const stoneMix = Math.max(0, Math.min(1, (h - 0.62) * 2.6)) * 0.7;
      const shade = 0.72 + h * 0.55 + (grain - 0.5) * 0.14;
      const p = idx * 4;
      for (let c = 0; c < 3; c++) {
        const base = moss[c] + (earth[c] - moss[c]) * earthMix;
        const col = base + (stone[c] - base) * stoneMix;
        aImg.data[p + c] = Math.max(0, Math.min(255, Math.round(col * shade * 1.55)));
      }
      aImg.data[p + 3] = 255;

      // Damp hollows (low h) are smoother; dry gritty highs are roughest.
      const rough = Math.round(150 + h * 95 + (grain - 0.5) * 22);
      const rc = Math.max(90, Math.min(255, rough));
      rImg.data[p] = rc;
      rImg.data[p + 1] = rc;
      rImg.data[p + 2] = rc;
      rImg.data[p + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // Sobel normal map from the heightfield (gentler than before: stylised
  // assets read better with soft relief than with crunchy noise).
  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nCtx = normCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);
  const strength = 3.1;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const ym = (y - 1 + size) % size;
      const yp = (y + 1) % size;
      const dx = (heightBuf[y * size + xp] - heightBuf[y * size + xm]) * strength;
      const dy = (heightBuf[yp * size + x] - heightBuf[ym * size + x]) * strength;
      const len = Math.hypot(-dx, -dy, 1);
      const p = (y * size + x) * 4;
      nImg.data[p] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
      nImg.data[p + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
      nImg.data[p + 2] = Math.round(((1 / len) * 0.5 + 0.5) * 255);
      nImg.data[p + 3] = 255;
    }
  }
  nCtx.putImageData(nImg, 0, 0);

  // Water normal map: two crossing ripple scales so scrolling reads as
  // moving water rather than a sliding pattern.
  const wSize = 256;
  const wCanvas = document.createElement('canvas');
  wCanvas.width = wSize;
  wCanvas.height = wSize;
  const wCtx = wCanvas.getContext('2d')!;
  const wImg = wCtx.createImageData(wSize, wSize);
  const wHeight = new Float32Array(wSize * wSize);
  for (let y = 0; y < wSize; y++) {
    for (let x = 0; x < wSize; x++) {
      const u = (x / wSize) * Math.PI * 2;
      const v = (y / wSize) * Math.PI * 2;
      wHeight[y * wSize + x] =
        Math.sin(u * 4 + v * 2) * 0.3 +
        Math.cos(v * 6 - u * 3) * 0.26 +
        Math.sin(u * 11 - v * 7) * 0.12 +
        fbm((x / wSize) * 10, (y / wSize) * 10, 3) * 0.32;
    }
  }
  for (let y = 0; y < wSize; y++) {
    for (let x = 0; x < wSize; x++) {
      const xm = (x - 1 + wSize) % wSize;
      const xp = (x + 1) % wSize;
      const ym = (y - 1 + wSize) % wSize;
      const yp = (y + 1) % wSize;
      const dx = (wHeight[y * wSize + xp] - wHeight[y * wSize + xm]) * 1.9;
      const dy = (wHeight[yp * wSize + x] - wHeight[ym * wSize + x]) * 1.9;
      const len = Math.hypot(-dx, -dy, 1);
      const p = (y * wSize + x) * 4;
      wImg.data[p] = Math.round(((-dx / len) * 0.5 + 0.5) * 255);
      wImg.data[p + 1] = Math.round(((-dy / len) * 0.5 + 0.5) * 255);
      wImg.data[p + 2] = Math.round(((1 / len) * 0.5 + 0.5) * 255);
      wImg.data[p + 3] = 255;
    }
  }
  wCtx.putImageData(wImg, 0, 0);

  const makeTex = (canvas: HTMLCanvasElement, repeat: number, isColor = false) => {
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(repeat, repeat);
    tex.anisotropy = anisotropy;
    tex.generateMipmaps = true;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.magFilter = THREE.LinearFilter;
    if (isColor) tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  };

  return {
    albedoMap: makeTex(albedoCanvas, 42, true),
    normalMap: makeTex(normCanvas, 42, false),
    roughnessMap: makeTex(roughCanvas, 42, false),
    waterNormalMap: makeTex(wCanvas, 12, false)
  };
}

let glowTextureCache: THREE.CanvasTexture | null = null;

/**
 * Soft radial-gradient sprite used for candle/moon glow, fireflies, embers
 * and projectile halos. Generated once and shared; tint via material colour.
 */
export function generateGlowSpriteTexture(): THREE.CanvasTexture {
  if (glowTextureCache) return glowTextureCache;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.55)');
  grad.addColorStop(0.6, 'rgba(255,255,255,0.16)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  glowTextureCache = tex;
  return tex;
}

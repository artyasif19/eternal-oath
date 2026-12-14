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

export function generateTerrainPBRTextures(): TerrainPBRSet {
  const size = 512;

  // 1. Ground Albedo + Heightfield for Normal & Roughness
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

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      // Seamless wrap sampling
      const nx = (x / size) * 8;
      const ny = (y / size) * 8;
      const n1 = fbm(nx, ny, 5);
      const n2 = fbm(nx * 3.1 + 11.3, ny * 3.1 + 7.7, 3);
      const h = n1 * 0.72 + n2 * 0.28;
      const idx = y * size + x;
      heightBuf[idx] = h;

      // Rich earthy mossy grass / stone variation (modulated by terrain vertex colors!)
      const shade = Math.round(165 + (h - 0.5) * 95);
      const gBoost = Math.round(shade * 1.06);
      const bTint = Math.round(shade * 0.94);

      const p = idx * 4;
      aImg.data[p] = Math.max(0, Math.min(255, shade));
      aImg.data[p + 1] = Math.max(0, Math.min(255, gBoost));
      aImg.data[p + 2] = Math.max(0, Math.min(255, bTint));
      aImg.data[p + 3] = 255;

      const rough = Math.round(190 + (1 - h) * 55);
      rImg.data[p] = rough;
      rImg.data[p + 1] = rough;
      rImg.data[p + 2] = rough;
      rImg.data[p + 3] = 255;
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  // Sobel Normal Map from heightBuf
  const normCanvas = document.createElement('canvas');
  normCanvas.width = size;
  normCanvas.height = size;
  const nCtx = normCanvas.getContext('2d')!;
  const nImg = nCtx.createImageData(size, size);
  const strength = 4.2;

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

  // 2. Water Normal Map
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
        Math.sin(u * 4 + v * 2) * 0.35 +
        Math.cos(v * 6 - u * 3) * 0.3 +
        fbm((x / wSize) * 10, (y / wSize) * 10, 3) * 0.35;
    }
  }
  for (let y = 0; y < wSize; y++) {
    for (let x = 0; x < wSize; x++) {
      const xm = (x - 1 + wSize) % wSize;
      const xp = (x + 1) % wSize;
      const ym = (y - 1 + wSize) % wSize;
      const yp = (y + 1) % wSize;
      const dx = (wHeight[y * wSize + xp] - wHeight[y * wSize + xm]) * 2.4;
      const dy = (wHeight[yp * wSize + x] - wHeight[ym * wSize + x]) * 2.4;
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

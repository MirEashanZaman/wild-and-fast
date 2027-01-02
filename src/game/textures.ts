import * as THREE from 'three';

/**
 * Advanced Procedural PBR Texture Suite:
 * 1. Procedural Noise (seeded 2D FBM + Worley cellular noise)
 * 2. Normal Mapping (Sobel tangent-space RGB normal maps)
 * 3. Roughness Mapping (per-pixel matte/gloss micro-variation)
 * 4. Ambient Occlusion Mapping (crevice & groove darkening)
 */

export interface FullPBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  aoMap: THREE.CanvasTexture;
}

function makeCanvas(size: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureRepeat(
  tex: THREE.CanvasTexture,
  rx: number,
  ry: number,
  isColor = true
): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(rx, ry);
  tex.anisotropy = 8;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  tex.needsUpdate = true;
  return tex;
}

/** Tileable 2D value noise */
function hash2(ix: number, iy: number, period: number, seed: number): number {
  const x = ((ix % period) + period) % period;
  const y = ((iy % period) + period) % period;
  let n = Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041);
  n = (n ^ (n >>> 13)) * 1274126177;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

function tileableNoise(u: number, v: number, freq: number, seed: number): number {
  const x = u * freq;
  const y = v * freq;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const n00 = hash2(ix, iy, freq, seed);
  const n10 = hash2(ix + 1, iy, freq, seed);
  const n01 = hash2(ix, iy + 1, freq, seed);
  const n11 = hash2(ix + 1, iy + 1, freq, seed);

  const nx0 = n00 + (n10 - n00) * sx;
  const nx1 = n01 + (n11 - n01) * sx;
  return nx0 + (nx1 - nx0) * sy;
}

/** Multi-octave tileable Fractal Brownian Motion (FBM) procedural noise */
export function tileableFBM(u: number, v: number, baseFreq: number, octaves: number, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = baseFreq;
  let norm = 0;
  for (let o = 0; o < octaves; o++) {
    sum += tileableNoise(u, v, freq, seed + o * 31) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2;
  }
  return sum / norm;
}

/** Builds a tangent-space RGB Normal Map from a scalar height buffer via Sobel filter */
export function buildNormalMapFromHeight(
  heights: Float32Array,
  size: number,
  strength: number
): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(size);
  const img = ctx.createImageData(size, size);

  const sample = (x: number, y: number) => {
    const wx = ((x % size) + size) % size;
    const wy = ((y % size) + size) % size;
    return heights[wy * size + wx];
  };

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1.0;
      const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx /= len;
      ny /= len;
      nz /= len;

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.floor((nx * 0.5 + 0.5) * 255);
      img.data[idx + 1] = Math.floor((ny * 0.5 + 0.5) * 255);
      img.data[idx + 2] = Math.floor((nz * 0.5 + 0.5) * 255);
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Packed desert rally track: Slightly darker packed sand, deep tire ruts, and soft noise-feathered alpha edges */
export function createRallyRoadTextures(): FullPBRTextureSet {
  const size = 512;
  const [albedoC, aCtx] = makeCanvas(size);
  const [roughC, rCtx] = makeCanvas(size);
  const [aoC, aoCtx] = makeCanvas(size);

  const aImg = aCtx.createImageData(size, size);
  const rImg = rCtx.createImageData(size, size);
  const aoImg = aoCtx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;

      const fbm = tileableFBM(u, v, 8, 4, 211);
      const pebbles = tileableFBM(u, v, 32, 3, 503);

      // Pronounced twin compacted tire ruts at u=0.28 and u=0.72 + secondary worn tracks
      const rutL = Math.exp(-Math.pow((u - 0.28) / 0.085, 2));
      const rutR = Math.exp(-Math.pow((u - 0.72) / 0.085, 2));
      const rutMid = Math.exp(-Math.pow((u - 0.5) / 0.055, 2)) * 0.25;
      const rut = Math.max(rutL, rutR, rutMid);

      // Noise-feathered soft edge alpha so track melts naturally into golden-tan dunes
      const edgeNoise = (fbm - 0.5) * 0.065;
      const leftDist = (u + edgeNoise) / 0.14;
      const rightDist = (1.0 - u + edgeNoise) / 0.14;
      const edgeT = Math.max(0, Math.min(1, Math.min(leftDist, rightDist)));
      const softAlpha = edgeT * edgeT * (3 - 2 * edgeT);

      const h = 0.58 - rut * 0.34 + (fbm - 0.5) * 0.2 + (pebbles - 0.5) * 0.16;
      heights[y * size + x] = h;

      // Clearly readable slightly darker compacted desert sand with deeper tire-rut contrast
      let r = 132 - rut * 38 + (fbm - 0.5) * 24 + (pebbles - 0.5) * 16;
      let g = 88 - rut * 28 + (fbm - 0.5) * 18 + (pebbles - 0.5) * 12;
      let b = 52 - rut * 18 + (fbm - 0.5) * 12 + (pebbles - 0.5) * 8;

      // Subtle weathered desert chalk shoulder lines so bends read clearly at 200 km/h
      const isEdgeLine = (u > 0.125 && u < 0.142) || (u > 0.858 && u < 0.875);
      if (isEdgeLine && pebbles > 0.36) {
        r = r * 0.45 + 235 * 0.55;
        g = g * 0.45 + 216 * 0.55;
        b = b * 0.45 + 182 * 0.55;
      }

      const idx = (y * size + x) * 4;
      aImg.data[idx] = Math.max(0, Math.min(255, Math.floor(r)));
      aImg.data[idx + 1] = Math.max(0, Math.min(255, Math.floor(g)));
      aImg.data[idx + 2] = Math.max(0, Math.min(255, Math.floor(b)));
      aImg.data[idx + 3] = Math.floor(softAlpha * 255);

      // Burnished smoother roughness inside compacted tire ruts, matte sandy shoulders
      const roughVal = Math.max(120, Math.min(248, Math.floor(222 - rut * 68 + (pebbles - 0.5) * 26)));
      rImg.data[idx] = roughVal;
      rImg.data[idx + 1] = roughVal;
      rImg.data[idx + 2] = roughVal;
      rImg.data[idx + 3] = 255;

      // AO darkens tire ruts & gravel crevices
      const aoVal = Math.max(120, Math.min(255, Math.floor(215 - rut * 52 + (pebbles - 0.5) * 32)));
      aoImg.data[idx] = aoVal;
      aoImg.data[idx + 1] = aoVal;
      aoImg.data[idx + 2] = aoVal;
      aoImg.data[idx + 3] = 255;
    }
  }

  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);
  aoCtx.putImageData(aoImg, 0, 0);
  const normalC = buildNormalMapFromHeight(heights, size, 3.8);

  return {
    map: configureRepeat(new THREE.CanvasTexture(albedoC), 1, 120, true),
    normalMap: configureRepeat(new THREE.CanvasTexture(normalC), 1, 120, false),
    roughnessMap: configureRepeat(new THREE.CanvasTexture(roughC), 1, 120, false),
    aoMap: configureRepeat(new THREE.CanvasTexture(aoC), 1, 120, false),
  };
}

/** Soft oval contact shadow texture placed directly on the ground under each car */
export function createContactAOTexture(): THREE.CanvasTexture {
  const size = 256;
  const [canvas, ctx] = makeCanvas(size);
  ctx.clearRect(0, 0, size, size);

  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.16, size / 2, size / 2, size * 0.49);
  grad.addColorStop(0, 'rgba(12, 6, 2, 0.88)');
  grad.addColorStop(0.55, 'rgba(18, 9, 3, 0.56)');
  grad.addColorStop(0.82, 'rgba(22, 11, 4, 0.18)');
  grad.addColorStop(1, 'rgba(22, 11, 4, 0.0)');

  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** Checkered start/finish motorsport banner */
export function createCheckeredBannerTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512);
  canvas.height = 128;

  const cell = 32;
  for (let y = 0; y < 128; y += cell) {
    for (let x = 0; x < 512; x += cell) {
      const dark = (x / cell + y / cell) % 2 === 0;
      ctx.fillStyle = dark ? '#18181b' : '#fef3c7';
      ctx.fillRect(x, y, cell, cell);
    }
  }

  ctx.fillStyle = 'rgba(20, 12, 8, 0.88)';
  ctx.fillRect(0, 32, 512, 64);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(0, 32, 512, 5);
  ctx.fillRect(0, 91, 512, 5);

  ctx.fillStyle = '#fffbeb';
  ctx.font = 'bold 38px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('WILD & FAST  •  START / FINISH', 256, 65);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Motorsport Checkpoint Arch Banner Texture ("CHECKPOINT 01" etc.) */
export function createCheckpointBannerTexture(index: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512);
  canvas.height = 96;

  ctx.fillStyle = '#1a120d';
  ctx.fillRect(0, 0, 512, 96);

  // Diagonal hazard chevrons on left & right ends
  ctx.fillStyle = '#f59e0b';
  for (let i = -2; i < 6; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 18, 96);
    ctx.lineTo(i * 18 + 10, 96);
    ctx.lineTo(i * 18 + 34, 0);
    ctx.lineTo(i * 18 + 24, 0);
    ctx.closePath();
    ctx.fill();

    const rx = 420 + i * 18;
    ctx.beginPath();
    ctx.moveTo(rx, 96);
    ctx.lineTo(rx + 10, 96);
    ctx.lineTo(rx + 34, 0);
    ctx.lineTo(rx + 24, 0);
    ctx.closePath();
    ctx.fill();
  }

  // Dark center nameplate with amber accent rules
  ctx.fillStyle = '#140e0a';
  ctx.fillRect(92, 6, 328, 84);
  ctx.fillStyle = '#f59e0b';
  ctx.fillRect(92, 6, 328, 5);
  ctx.fillRect(92, 85, 328, 5);

  ctx.fillStyle = '#fffbeb';
  ctx.font = 'bold 34px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`CHECKPOINT ${String(index).padStart(2, '0')}`, 256, 50);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Glowing chevron boost pad texture */
export function createBoostPadTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256);
  ctx.fillStyle = '#18100c';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#f59e0b';
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 240, 240);

  const colors = ['#f97316', '#f59e0b', '#fde047'];
  for (let i = 0; i < 3; i++) {
    const baseY = 58 + i * 68;
    ctx.strokeStyle = colors[i];
    ctx.lineWidth = 22;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(46, baseY + 34);
    ctx.lineTo(128, baseY - 14);
    ctx.lineTo(210, baseY + 34);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Golden-hour desert sky dome with HDR sun disc (triggers Emissive Bloom + ACES Filmic) */
export function createDesertSkyDome(): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(950, 32, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color('#19457a') },
      midColor: { value: new THREE.Color('#df8547') },
      horizonColor: { value: new THREE.Color('#f7c986') },
      sunDir: { value: new THREE.Vector3(0.55, 0.34, -0.76).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunDir;
      varying vec3 vWorldPosition;
      void main() {
        vec3 dir = normalize(vWorldPosition);
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.28, h));
        col = mix(col, topColor, smoothstep(0.22, 0.85, h));

        // HDR Sun disc + Mie atmospheric scattering glow
        float sunAmt = max(dot(dir, sunDir), 0.0);
        col += vec3(1.0, 0.72, 0.35) * pow(sunAmt, 12.0) * 0.65;
        col += vec3(1.8, 1.55, 1.15) * smoothstep(0.9965, 0.9992, sunAmt) * 1.8;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  return new THREE.Mesh(skyGeo, skyMat);
}

/** Crisp alpine winter sky dome fallback (cobalt zenith -> pale ice horizon -> bright winter sun) */
export function createAlpineSkyDome(): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(950, 32, 24);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      topColor: { value: new THREE.Color('#1d4e89') },
      midColor: { value: new THREE.Color('#7db4e0') },
      horizonColor: { value: new THREE.Color('#d8ecfa') },
      sunDir: { value: new THREE.Vector3(-0.42, 0.36, -0.83).normalize() },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 sunDir;
      varying vec3 vWorldPosition;
      void main() {
        vec3 dir = normalize(vWorldPosition);
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.26, h));
        col = mix(col, topColor, smoothstep(0.20, 0.84, h));

        float sunAmt = max(dot(dir, sunDir), 0.0);
        col += vec3(0.75, 0.88, 1.0) * pow(sunAmt, 14.0) * 0.45;
        col += vec3(1.65, 1.75, 1.95) * smoothstep(0.9968, 0.9993, sunAmt) * 1.4;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  return new THREE.Mesh(skyGeo, skyMat);
}

/** Dark overcast midnight urban sky dome used while the CC0 night city HDRI streams in */
export function createNightCitySkyDome(): THREE.Mesh {
  const skyGeo = new THREE.SphereGeometry(950, 28, 18);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      topColor: { value: new THREE.Color('#050811') },
      midColor: { value: new THREE.Color('#0c1220') },
      horizonColor: { value: new THREE.Color('#182132') },
    },
    vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      varying vec3 vWorldPosition;
      void main() {
        vec3 dir = normalize(vWorldPosition);
        float h = clamp(dir.y, 0.0, 1.0);
        vec3 col = mix(horizonColor, midColor, smoothstep(0.0, 0.25, h));
        col = mix(col, topColor, smoothstep(0.22, 0.85, h));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });

  return new THREE.Mesh(skyGeo, skyMat);
}

/** Alpine Frost Start/Finish banner (glacial cyan & crisp alpine navy) */
export function createAlpineCheckeredBannerTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512);
  canvas.height = 128;

  const cell = 32;
  for (let y = 0; y < 128; y += cell) {
    for (let x = 0; x < 512; x += cell) {
      const dark = (x / cell + y / cell) % 2 === 0;
      ctx.fillStyle = dark ? '#0f172a' : '#e0f2fe';
      ctx.fillRect(x, y, cell, cell);
    }
  }

  ctx.fillStyle = 'rgba(15, 23, 42, 0.90)';
  ctx.fillRect(0, 32, 512, 64);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(0, 32, 512, 5);
  ctx.fillRect(0, 91, 512, 5);

  ctx.fillStyle = '#f0f9ff';
  ctx.font = 'bold 36px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('ALPINE FROST  •  START / FINISH', 256, 65);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Alpine Frost Checkpoint banner (glacial cyan chevrons on slate-navy plate) */
export function createAlpineCheckpointBannerTexture(index: number): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512);
  canvas.height = 96;

  ctx.fillStyle = '#0f172a';
  ctx.fillRect(0, 0, 512, 96);

  ctx.fillStyle = '#38bdf8';
  for (let i = -2; i < 6; i++) {
    ctx.beginPath();
    ctx.moveTo(i * 18, 96);
    ctx.lineTo(i * 18 + 10, 96);
    ctx.lineTo(i * 18 + 34, 0);
    ctx.lineTo(i * 18 + 24, 0);
    ctx.closePath();
    ctx.fill();

    const rx = 420 + i * 18;
    ctx.beginPath();
    ctx.moveTo(rx, 96);
    ctx.lineTo(rx + 10, 96);
    ctx.lineTo(rx + 34, 0);
    ctx.lineTo(rx + 24, 0);
    ctx.closePath();
    ctx.fill();
  }

  ctx.fillStyle = '#0c1524';
  ctx.fillRect(92, 6, 328, 84);
  ctx.fillStyle = '#38bdf8';
  ctx.fillRect(92, 6, 328, 5);
  ctx.fillRect(92, 85, 328, 5);

  ctx.fillStyle = '#e0f2fe';
  ctx.font = 'bold 34px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(`ALPINE GATE ${String(index).padStart(2, '0')}`, 256, 50);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/** Glacial cyan alpine boost pad texture */
export function createAlpineBoostPadTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256);
  ctx.fillStyle = '#0c1829';
  ctx.fillRect(0, 0, 256, 256);

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 10;
  ctx.strokeRect(8, 8, 240, 240);

  const colors = ['#0284c7', '#38bdf8', '#bae6fd'];
  for (let i = 0; i < 3; i++) {
    const baseY = 58 + i * 68;
    ctx.strokeStyle = colors[i];
    ctx.lineWidth = 22;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(46, baseY + 34);
    ctx.lineTo(128, baseY - 14);
    ctx.lineTo(210, baseY + 34);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

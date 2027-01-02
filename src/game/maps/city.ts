import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { loadKTX2Texture } from '../ktx2';
import { createVolumetricShaftMaterial, createWaterCausticsMaterial } from '../shaders';
import { mountInstancedGLBProp, mountWaterShoreline } from './glbInstancer';
import type {
  MapConfig,
  MapSceneryContext,
  MapSceneryResult,
  SurfaceZone,
  TrackLimitsConfig,
} from './types';

export const CITY_TRACK_LIMITS: TrackLimitsConfig = {
  carWidthMeters: 2.4,
  shoulderCarWidths: 1.5,
  sharpCornerExtraCarWidths: 1.0,
  cornerCurvatureStart: 0.30,
  cornerCurvatureFull: 0.62,
  shoulderDrag: 0.18,
  offTrackDrag: 0.95,
  offTrackResetSeconds: 3.0,
  rockClearanceBufferMeters: 1.4,
};

const CITY_CONTROL_POINTS: [number, number, number][] = [
  [0, 0, 0],
  [0, 0, -115],
  [55, 0.8, -190],
  [160, 2.0, -190],
  [235, 2.5, -115],
  [235, 1.0, 15],
  [165, 0.4, 70],
  [195, 0.8, 155],
  [110, 1.5, 205],
  [5, 0.6, 175],
  [-65, 0.2, 110],
  [-55, 0, 35],
];

const WET_PUDDLE_TS = [0.09, 0.24, 0.41, 0.58, 0.73, 0.88];

function buildCityWetZones(): SurfaceZone[] {
  const curve = new THREE.CatmullRomCurve3(
    CITY_CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    'catmullrom',
    0.45
  );
  return WET_PUDDLE_TS.map((t) => {
    const pt = curve.getPointAt(t);
    return {
      type: 'wet',
      x: pt.x,
      z: pt.z,
      radius: 11.5,
      gripMultiplier: 0.74,
      extraDrag: 0.06,
    };
  });
}

/** Crisp road lane-marking overlay texture (transparent asphalt, painted white shoulders, dashed lanes & double amber center) */
function createCityLaneOverlayTexture(): THREE.CanvasTexture {
  const size = 512;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);

  // Solid reflective white outer shoulder lines
  ctx.fillStyle = 'rgba(235, 242, 250, 0.92)';
  ctx.fillRect(Math.floor(size * 0.035), 0, Math.floor(size * 0.018), size);
  ctx.fillRect(Math.floor(size * 0.947), 0, Math.floor(size * 0.018), size);

  // Dashed white lane dividers (left & right lanes)
  ctx.fillStyle = 'rgba(220, 230, 242, 0.85)';
  const dashCount = 4;
  for (let i = 0; i < dashCount; i++) {
    const y0 = Math.floor((i / dashCount) * size);
    const h = Math.floor((0.46 / dashCount) * size);
    ctx.fillRect(Math.floor(size * 0.275), y0, Math.floor(size * 0.014), h);
    ctx.fillRect(Math.floor(size * 0.711), y0, Math.floor(size * 0.014), h);
  }

  // Solid double-amber center divider
  ctx.fillStyle = 'rgba(245, 182, 66, 0.94)';
  ctx.fillRect(Math.floor(size * 0.482), 0, Math.floor(size * 0.012), size);
  ctx.fillRect(Math.floor(size * 0.506), 0, Math.floor(size * 0.012), size);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 110);
  tex.anisotropy = 12;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Soft radial warm sodium-vapor streetlight pool decal texture (zero real lights, 1 instanced draw call!) */
function createStreetlightPoolTexture(): THREE.CanvasTexture {
  const size = 128;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  const half = size / 2;
  const grad = ctx.createRadialGradient(half, half, 2, half, half, half);
  grad.addColorStop(0.0, 'rgba(255, 212, 152, 0.92)');
  grad.addColorStop(0.32, 'rgba(255, 184, 108, 0.48)');
  grad.addColorStop(0.68, 'rgba(235, 155, 80, 0.14)');
  grad.addColorStop(1.0, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** Tiled urban concrete sidewalk texture with expansion joints */
function createSidewalkTileTexture(): THREE.CanvasTexture {
  const size = 256;
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#6f7987';
  ctx.fillRect(0, 0, size, size);

  // Subtle concrete slab tonal variation + expansion joint seams
  const tiles = 4;
  const step = size / tiles;
  for (let ty = 0; ty < tiles; ty++) {
    for (let tx = 0; tx < tiles; tx++) {
      const v = 104 + ((tx * 7 + ty * 13) % 14);
      ctx.fillStyle = `rgb(${v}, ${v + 4}, ${v + 10})`;
      ctx.fillRect(tx * step + 2, ty * step + 2, step - 4, step - 4);
    }
  }
  ctx.strokeStyle = '#3f4752';
  ctx.lineWidth = 3;
  for (let i = 0; i <= tiles; i++) {
    ctx.beginPath();
    ctx.moveTo(i * step, 0);
    ctx.lineTo(i * step, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, i * step);
    ctx.lineTo(size, i * step);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 160);
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createPhotoscannedCityTerrainMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const mat = new THREE.MeshStandardMaterial({
    color: '#7a879a',
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughness: 0.82,
    aoMapIntensity: 0.85,
    metalness: 0.12,
  });
  const opts = { repeatX: 48, repeatY: 48, anisotropy: 4 };
  const hDiff = loadKTX2Texture('/assets/textures/city/concrete_floor_02_diff_1k.ktx2', '', { ...opts, isColor: true }, (t) => { mat.map = t; mat.needsUpdate = true; });
  const hNor = loadKTX2Texture('/assets/textures/city/concrete_floor_02_nor_1k.ktx2', '', { ...opts, isColor: false, isNormal: true }, (t) => { mat.normalMap = t; mat.needsUpdate = true; });
  const hRough = loadKTX2Texture('/assets/textures/city/concrete_floor_02_rough_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.roughnessMap = t; mat.needsUpdate = true; });
  const hAo = loadKTX2Texture('/assets/textures/city/concrete_floor_02_ao_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.aoMap = t; mat.needsUpdate = true; });
  mat.map = hDiff.placeholder;
  mat.normalMap = hNor.placeholder;
  mat.roughnessMap = hRough.placeholder;
  mat.aoMap = hAo.placeholder;
  return {
    material: mat,
    dispose: () => {
      hDiff.dispose();
      hNor.dispose();
      hRough.dispose();
      hAo.dispose();
      mat.dispose();
    },
  };
}

function createPhotoscannedCityRoadMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const mat = new THREE.MeshStandardMaterial({
    color: '#3b4352',
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.72,
    aoMapIntensity: 0.88,
    metalness: 0.14,
    envMapIntensity: 2.2,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  // World-space rain puddle variation: glossy dark mirror puddles (roughness ~0.055, flat normals)
  // contrasting against damp micro-textured asphalt (cheap PMREM HDRI reflections, 0 extra passes!)
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWetRoadWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vWetRoadWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vWetRoadWorldPos;
        float wetHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float wetNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(wetHash(i), wetHash(i + vec2(1.0, 0.0)), u.x),
            mix(wetHash(i + vec2(0.0, 1.0)), wetHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float computePuddleMask(vec2 xz) {
          float n1 = wetNoise(xz * 0.065);
          float n2 = wetNoise(xz * 0.19 + vec2(13.7, -7.4));
          return smoothstep(0.49, 0.71, n1 * 0.68 + n2 * 0.32);
        }`
      )
      .replace(
        '#include <map_fragment>',
        `#include <map_fragment>
        float roadPuddle = computePuddleMask(vWetRoadWorldPos.xz);
        // Standing rain puddles darken porous wet asphalt noticeably
        diffuseColor.rgb *= mix(0.86, 0.54, roadPuddle);`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
        // Damp asphalt (~0.30..0.44) vs mirror-slick standing puddles (~0.055)
        roughnessFactor = mix(roughnessFactor * 0.52, 0.055, roadPuddle);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 mapN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
          mapN.xy *= normalScale * (1.0 - roadPuddle * 0.88);
          normal = normalize( tbn * mapN );
        #endif`
      );
  };
  mat.customProgramCacheKey = () => 'city-wet-asphalt-puddles-v1';
  mat.needsUpdate = true;

  const opts = { repeatX: 2, repeatY: 115, anisotropy: 12 };
  const hDiff = loadKTX2Texture('/assets/textures/city/asphalt_02_diff_1k.ktx2', '', { ...opts, isColor: true }, (t) => { mat.map = t; mat.needsUpdate = true; });
  const hNor = loadKTX2Texture('/assets/textures/city/asphalt_02_nor_1k.ktx2', '', { ...opts, isColor: false, isNormal: true }, (t) => { mat.normalMap = t; mat.needsUpdate = true; });
  const hRough = loadKTX2Texture('/assets/textures/city/asphalt_02_rough_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.roughnessMap = t; mat.needsUpdate = true; });
  const hAo = loadKTX2Texture('/assets/textures/city/asphalt_02_ao_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.aoMap = t; mat.needsUpdate = true; });
  mat.map = hDiff.placeholder;
  mat.normalMap = hNor.placeholder;
  mat.roughnessMap = hRough.placeholder;
  mat.aoMap = hAo.placeholder;
  return {
    material: mat,
    dispose: () => {
      hDiff.dispose();
      hNor.dispose();
      hRough.dispose();
      hAo.dispose();
      mat.dispose();
    },
  };
}

export const CITY_MAP_CONFIG: MapConfig = {
  id: 'city',
  name: 'Neon Harbor',
  subtitle: 'Midnight Wet Asphalt Street Circuit',
  badge: 'Night Street',
  accentColor: '#c084fc',
  available: true,
  track: {
    controlPoints: CITY_CONTROL_POINTS,
    roadWidth: 19,
    checkpointCount: 12,
    boostPadTs: [0.06, 0.27, 0.52, 0.79],
    terrainSize: 740,
    terrainSegs: 96,
    terrainCenter: [85, 8],
    limits: CITY_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Phantom', vehicleId: 'apex-v10', t: 0.995, lane: 3.4, speed: 46 },
      { id: 'ai-2', name: 'Hellcat', vehicleId: 'hemi-challenger', t: 0.977, lane: 3.4, speed: 44 },
      { id: 'ai-3', name: 'Kuro', vehicleId: 'tokyo-drift', t: 0.968, lane: -3.4, speed: 45 },
    ],
    sampleGroundHeight: (x, z, roadY, dist, roadWidth) => {
      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) return roadY;
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 22);
      let h = THREE.MathUtils.lerp(roadY, 0, blend);
      // Carve a recessed harbor mirror basin around (95, -55)
      const bd = Math.hypot(x - 95, z - -55);
      if (bd < 29) {
        const bowl = 1.0 - THREE.MathUtils.smoothstep(bd, 17, 29);
        h -= bowl * 1.85;
      }
      return h;
    },
    surfaceZones: buildCityWetZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/kloppenheim_02_puresky_1k.hdr',
    backgroundIntensity: 0.35,
    fogColor: '#05070c',
    fogDensity: 0.00095,
    envIntensity: { low: 0.28, medium: 0.36, high: 0.41 },
  },
  lighting: {
    hemiSky: '#5c6d82',
    hemiGround: '#181e28',
    hemiIntensity: 0.30,
    sunColor: '#cbd5e1',
    sunIntensity: 0.78,
    exposure: 0.76,
    enableLightShafts: true,
    colorGrade: {
      exposure: 0.90,
      contrast: 1.10,
      saturation: 0.94,
      vignette: 0.24,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
      shadowTint: [0.97, 0.98, 1.02],
      highlightTint: [1.01, 1.00, 0.99],
    },
  },
  ground: {
    terrainFriction: 0.95,
    terrainRestitution: 0.04,
    createTerrainMaterial: createPhotoscannedCityTerrainMaterial,
    createRoadMaterial: createPhotoscannedCityRoadMaterial,
    tireTrackColor: '#090d16',
  },
  scenery: {
    build: buildCityScenery,
  },
  weather: {
    dustColor: '#8ba4be',
    driftColor: '#cbd5e1',
    ambientMoteColor: '#93c5fd',
    ambientMoteMode: 'rain',
  },
  grip: {
    roadGripMultiplier: 0.94,
  },
  sounds: {
    surfaceType: 'asphalt',
    skidBaseFreq: 1380,
    skidQ: 2.2,
  },
  cars: {
    allowedVehicleIds: ['apex-v10', 'hemi-challenger', 'tokyo-drift'],
    defaultVehicleId: 'apex-v10',
  },
};

/**
 * Tiling Architectural Facade Texture + Matching Emissive Window Map:
 * - Physical scale: 12m x 12m tile (4 bays wide x 4 floors tall = 3.0m per floor!)
 * - Dark gray-blue concrete/composite wall (#2e3c50, NOT pure black)
 * - Recessed multi-pane windows with mullions, spandrel ledges, and ~30% randomized warm/cool lit interiors
 */
function createArchitecturalFacadeTextures(seedOffset: number): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const size = 512;
  const cols = 4; // 4 bays per 12m = 3.0m bay width
  const rows = 4; // 4 floors per 12m = 3.0m per floor
  const cellW = size / cols;
  const cellH = size / rows;

  const colC = document.createElement('canvas');
  colC.width = size;
  colC.height = size;
  const ctx = colC.getContext('2d')!;

  const rC = document.createElement('canvas');
  rC.width = size;
  rC.height = size;
  const rCtx = rC.getContext('2d')!;

  const emC = document.createElement('canvas');
  emC.width = size;
  emC.height = size;
  const emCtx = emC.getContext('2d')!;

  // Dark gray-blue architectural cladding (NOT pure black)
  ctx.fillStyle = '#314054';
  ctx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#c4c4c4'; // matte masonry/cladding
  rCtx.fillRect(0, 0, size, size);
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, size, size);

  const rand = mulberry32(8191 + seedOffset * 257);

  // Subtle vertical cladding seams & floor spandrel bands
  for (let r = 0; r < rows; r++) {
    const y0 = r * cellH;
    // Horizontal concrete spandrel band between floors
    ctx.fillStyle = '#263345';
    ctx.fillRect(0, y0, size, 22);
    ctx.fillStyle = '#3d4f66'; // crisp ledge highlight
    ctx.fillRect(0, y0 + 22, size, 4);

    for (let c = 0; c < cols; c++) {
      const x0 = c * cellW;
      // Subtle vertical concrete pilaster shadow
      ctx.fillStyle = '#283648';
      ctx.fillRect(x0, y0, 12, cellH);

      // Recessed architectural double-pane window opening
      const wx = x0 + 18;
      const wy = y0 + 30;
      const ww = cellW - 36;
      const wh = cellH - 42;

      // Dark anodized window frame
      ctx.fillStyle = '#1b2432';
      ctx.fillRect(wx - 3, wy - 3, ww + 6, wh + 6);

      // Reflective dark slate-blue glass
      ctx.fillStyle = '#162233';
      ctx.fillRect(wx, wy, ww, wh);
      rCtx.fillStyle = '#262626'; // glossy glass
      rCtx.fillRect(wx, wy, ww, wh);

      // Center vertical mullion bar
      ctx.fillStyle = '#243142';
      ctx.fillRect(wx + Math.floor(ww * 0.5) - 2, wy, 4, wh);

      // ~30% randomized lit interiors (warm tungsten & cool office light)
      if (rand() < 0.30) {
        const tone = rand();
        let hex = '#f5ca82';
        if (tone < 0.35) hex = '#b8d8f4';
        else if (tone < 0.58) hex = '#ebe4d6';
        else hex = '#e8b36d';

        const lum = 0.55 + rand() * 0.45;
        emCtx.globalAlpha = lum;
        const grad = emCtx.createLinearGradient(wx, wy, wx, wy + wh);
        grad.addColorStop(0, hex);
        grad.addColorStop(0.62, hex);
        grad.addColorStop(1, '#222d3d');
        emCtx.fillStyle = grad;
        emCtx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
        emCtx.globalAlpha = 1.0;

        // Keep center mullion & subtle interior blinds dark over the emissive window
        emCtx.fillStyle = '#000000';
        emCtx.fillRect(wx + Math.floor(ww * 0.5) - 2, wy, 4, wh);
        emCtx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        emCtx.fillRect(wx + 2, wy + Math.floor(wh * 0.68), ww - 4, Math.floor(wh * 0.32));
      }
    }
  }

  const setup = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return {
    map: setup(colC, true),
    roughnessMap: setup(rC, false),
    emissiveMap: setup(emC, true),
  };
}

/** Lit ground-floor shopfront & entrance lobby texture (4.2m tall street-level retail bays) */
function createShopfrontTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const w = 512;
  const h = 192;
  const colC = document.createElement('canvas');
  colC.width = w;
  colC.height = h;
  const ctx = colC.getContext('2d')!;

  const rC = document.createElement('canvas');
  rC.width = w;
  rC.height = h;
  const rCtx = rC.getContext('2d')!;

  const emC = document.createElement('canvas');
  emC.width = w;
  emC.height = h;
  const emCtx = emC.getContext('2d')!;

  // Dark gray-blue stone/concrete ground-floor piers & cornice
  ctx.fillStyle = '#2c394b';
  ctx.fillRect(0, 0, w, h);
  rCtx.fillStyle = '#bcbcbc';
  rCtx.fillRect(0, 0, w, h);
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, w, h);

  // Upper storefront fascia cornice band
  ctx.fillStyle = '#1f2937';
  ctx.fillRect(0, 0, w, 34);

  const bays = 4;
  const bayW = w / bays;
  const warmTones = ['#f6cb86', '#f2d9b1', '#cfe6f7', '#f0bf78'];

  for (let b = 0; b < bays; b++) {
    const bx = b * bayW + 14;
    const bw = bayW - 28;
    const isDoor = b === 1;
    const wy = isDoor ? 46 : 44;
    const wh = isDoor ? h - 48 : h - 64;

    // Glass storefront / recessed lobby entrance
    ctx.fillStyle = '#182433';
    ctx.fillRect(bx, wy, bw, wh);
    rCtx.fillStyle = '#1c1c1c';
    rCtx.fillRect(bx, wy, bw, wh);

    // Warm inviting interior glow
    const grad = emCtx.createLinearGradient(bx, wy, bx, wy + wh);
    grad.addColorStop(0, warmTones[b % warmTones.length]);
    grad.addColorStop(0.75, warmTones[b % warmTones.length]);
    grad.addColorStop(1, '#3b332b');
    emCtx.fillStyle = grad;
    emCtx.fillRect(bx + 3, wy + 3, bw - 6, wh - 6);

    // Door frame or display mullions
    emCtx.fillStyle = '#000000';
    if (isDoor) {
      emCtx.fillRect(bx + Math.floor(bw * 0.5) - 2, wy, 4, wh);
    } else {
      emCtx.fillRect(bx + Math.floor(bw * 0.33), wy, 3, wh);
      emCtx.fillRect(bx + Math.floor(bw * 0.66), wy, 3, wh);
    }

    // Subtle illuminated storefront sign strip above bay
    emCtx.fillStyle = b % 2 === 0 ? '#d8e6f5' : '#f5cf93';
    emCtx.fillRect(bx + 8, 12, bw - 16, 10);
  }

  const setup = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.ClampToEdgeWrapping;
    t.anisotropy = 8;
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return {
    map: setup(colC, true),
    roughnessMap: setup(rC, false),
    emissiveMap: setup(emC, true),
  };
}

/**
 * High-detail PBR Architectural Glass & Steel Skyscraper Curtain-Wall Textures:
 * - Dark anodized aluminum mullions + brushed concrete floor spandrels
 * - Glossy reflective architectural glass panes (low roughness ~0.12) reflecting the night HDRI
 * - Realistic warm/cool interior office & apartment lit window emissiveMap
 */
function createGlassTowerTextures(seedOffset: number): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const size = 512;
  const cols = 8;
  const rows = 16;
  const cellW = size / cols;
  const cellH = size / rows;

  const colC = document.createElement('canvas');
  colC.width = size;
  colC.height = size;
  const ctx = colC.getContext('2d')!;

  const rC = document.createElement('canvas');
  rC.width = size;
  rC.height = size;
  const rCtx = rC.getContext('2d')!;

  const emC = document.createElement('canvas');
  emC.width = size;
  emC.height = size;
  const emCtx = emC.getContext('2d')!;

  // Dark brushed concrete & anodized steel frame base
  ctx.fillStyle = '#18202c';
  ctx.fillRect(0, 0, size, size);
  rCtx.fillStyle = '#c8c8c8'; // matte concrete mullions
  rCtx.fillRect(0, 0, size, size);
  emCtx.fillStyle = '#000000';
  emCtx.fillRect(0, 0, size, size);

  const rand = mulberry32(4099 + seedOffset * 131);

  for (let r = 0; r < rows; r++) {
    // Occasional dark mechanical/unoccupied floor; average ~30% lit windows across the facade
    const isDarkFloor = rand() < 0.14;
    const floorLitProb = isDarkFloor ? 0.04 : 0.18 + rand() * 0.28;
    for (let c = 0; c < cols; c++) {
      const px = c * cellW + 5;
      const py = r * cellH + 5;
      const pw = cellW - 10;
      const ph = cellH - 10;

      // Reflective dark architectural glass pane
      ctx.fillStyle = '#0d1522';
      ctx.fillRect(px, py, pw, ph);
      rCtx.fillStyle = '#1f1f1f'; // glossy mirror-like glass
      rCtx.fillRect(px, py, pw, ph);

      // Realistic lit interior windows (~30% lit, mixed warm tungsten & cool office tones)
      if (rand() < floorLitProb) {
        const tone = rand();
        let hex = '#f5ca82'; // warm tungsten apartment
        if (tone < 0.34) hex = '#b6d8f2'; // cool office LED
        else if (tone < 0.56) hex = '#e8e2d5'; // neutral warm white
        else if (tone < 0.84) hex = '#eab671'; // warm amber desk lamp
        else hex = '#9fc5e8'; // pale cool monitor glow

        const lum = 0.52 + rand() * 0.48;
        emCtx.globalAlpha = lum;
        // Vertical interior blinds/depth gradient so windows look 3D, not flat solid squares
        const grad = emCtx.createLinearGradient(px, py, px, py + ph);
        grad.addColorStop(0, hex);
        grad.addColorStop(0.65, hex);
        grad.addColorStop(1, '#1e293b');
        emCtx.fillStyle = grad;
        emCtx.fillRect(px + 1, py + 1, pw - 2, ph - 2);
        emCtx.globalAlpha = 1.0;

        // Subtle interior ceiling/desk sill silhouette
        emCtx.fillStyle = 'rgba(10, 14, 22, 0.46)';
        emCtx.fillRect(px + 1, py + Math.floor(ph * 0.68), pw - 2, Math.floor(ph * 0.32));
      }
    }
  }

  const setup = (c: HTMLCanvasElement, isColor: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    if (isColor) t.colorSpace = THREE.SRGBColorSpace;
    t.needsUpdate = true;
    return t;
  };

  return {
    map: setup(colC, true),
    roughnessMap: setup(rC, false),
    emissiveMap: setup(emC, true),
  };
}

function buildCityScenery(ctx: MapSceneryContext): MapSceneryResult {
  const {
    group,
    world,
    curve,
    roadWidth,
    terrainCenter,
    getTrackLimitsAt,
    getClosestSample,
    sampleGroundHeight,
    addBoxCollider,
    trackDisposable,
  } = ctx;

  let disposed = false;
  const curbBodyIds: number[] = [];
  const localDisposables: { dispose: () => void }[] = [];
  const own = <T extends { dispose: () => void }>(r: T): T => {
    localDisposables.push(r);
    trackDisposable(r);
    return r;
  };

  const up = new THREE.Vector3(0, 1, 0);
  const roadHalfWidth = roadWidth * 0.5;
  const [centerX, centerZ] = terrainCenter;
  const dummy = new THREE.Object3D();

  // 0. Crisp Road Lane-Marking Overlay + Continuous Raised Concrete Curbs & Sidewalks (3 draw calls)
  {
    const segs = 240;
    const curbW = 0.52;
    const curbH = 0.18;
    const walkW = 3.2;

    // 0a. Dedicated painted road markings overlay cleanly above roadMesh (y = +0.105 vs road +0.08, zero z-fighting)
    {
      const lPos: number[] = [];
      const lUv: number[] = [];
      const lIdx: number[] = [];
      for (let i = 0; i <= segs; i++) {
        const t = (i % segs) / segs;
        const pt = curve.getPointAt(t);
        const tan = curve.getTangentAt(t).normalize();
        const right = new THREE.Vector3().crossVectors(tan, up).normalize();
        const pL = pt.clone().addScaledVector(right, -roadHalfWidth);
        const pR = pt.clone().addScaledVector(right, roadHalfWidth);
        lPos.push(pL.x, pL.y + 0.105, pL.z, pR.x, pR.y + 0.105, pR.z);
        const v = i / segs;
        lUv.push(0, v, 1, v);
        if (i < segs) {
          const a = i * 2;
          lIdx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
        }
      }
      const laneGeo = own(new THREE.BufferGeometry());
      laneGeo.setAttribute('position', new THREE.Float32BufferAttribute(lPos, 3));
      laneGeo.setAttribute('uv', new THREE.Float32BufferAttribute(lUv, 2));
      laneGeo.setIndex(lIdx);
      laneGeo.computeVertexNormals();

      const laneTex = own(createCityLaneOverlayTexture());
      const laneMat = own(new THREE.MeshStandardMaterial({
        map: laneTex,
        emissive: new THREE.Color('#ffffff'),
        emissiveMap: laneTex,
        emissiveIntensity: 0.45,
        roughness: 0.45,
        metalness: 0.05,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -3,
      }));
      const laneMesh = new THREE.Mesh(laneGeo, laneMat);
      laneMesh.renderOrder = 1;
      group.add(laneMesh);
    }

    const buildRibbon = (innerOff: number, outerOff: number, yInner: number, yOuter: number) => {
      const positions: number[] = [];
      const uvs: number[] = [];
      const indices: number[] = [];
      let vIdx = 0;

      for (const side of [-1, 1]) {
        const baseV = vIdx;
        for (let i = 0; i <= segs; i++) {
          const t = (i % segs) / segs;
          const pt = curve.getPointAt(t);
          const tan = curve.getTangentAt(t).normalize();
          const right = new THREE.Vector3().crossVectors(tan, up).normalize();

          const pIn = pt.clone().addScaledVector(right, side * innerOff);
          const pOut = pt.clone().addScaledVector(right, side * outerOff);
          positions.push(pIn.x, pt.y + yInner, pIn.z);
          positions.push(pOut.x, pt.y + yOuter, pOut.z);
          const v = i / segs;
          uvs.push(0, v, 1, v);
          vIdx += 2;
        }
        for (let i = 0; i < segs; i++) {
          const a = baseV + i * 2;
          const b = a + 1;
          const c = a + 2;
          const d = a + 3;
          // Correct upward (+Y) winding order so FrontSide is always visible from above!
          if (side > 0) {
            indices.push(a, b, c, b, d, c);
          } else {
            indices.push(a, c, b, b, c, d);
          }
        }
      }
      const geo = own(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      return geo;
    };

    // Raised beveled concrete curb clearly above the +0.08 asphalt edge (10cm drivable ramp in LAYER_TERRAIN)
    const curbGeo = buildRibbon(roadHalfWidth - 0.04, roadHalfWidth + curbW, 0.085, curbH);
    const curbMat = own(new THREE.MeshStandardMaterial({
      color: '#a3b0c0',
      emissive: new THREE.Color('#27303d'),
      emissiveIntensity: 0.32,
      roughness: 0.68,
      metalness: 0.06,
    }));
    const curbMesh = new THREE.Mesh(curbGeo, curbMat);
    curbMesh.receiveShadow = true;
    group.add(curbMesh);

    // Paved tiled concrete sidewalk flanking both sides of the circuit
    const walkGeo = buildRibbon(roadHalfWidth + curbW, roadHalfWidth + curbW + walkW, curbH, curbH - 0.01);
    const walkTex = own(createSidewalkTileTexture());
    const walkMat = own(new THREE.MeshStandardMaterial({
      color: '#9aa6b5',
      map: walkTex,
      roughness: 0.74,
      metalness: 0.05,
      envMapIntensity: 0.8,
    }));
    const walkMesh = new THREE.Mesh(walkGeo, walkMat);
    walkMesh.receiveShadow = true;
    group.add(walkMesh);

    // Register exact visible curb & sidewalk trimeshes in LAYER_TERRAIN so wheels ride smoothly over them!
    const curbVerts = new Float32Array((curbGeo.attributes.position as THREE.BufferAttribute).array);
    const curbIdx = new Uint32Array(curbGeo.index!.array);
    curbBodyIds.push(world.addStaticTrimesh(curbVerts, curbIdx, 0.92, 0.02));

    const walkVerts = new Float32Array((walkGeo.attributes.position as THREE.BufferAttribute).array);
    const walkIdx = new Uint32Array(walkGeo.index!.array);
    curbBodyIds.push(world.addStaticTrimesh(walkVerts, walkIdx, 0.92, 0.02));
  }

  // 0.5 PROTOTYPE HERO BUILDING (Placed right beside Start Straight for inspection before rolling out city-wide!)
  {
    const protoT = 0.036;
    const pt = curve.getPointAt(protoT);
    const tan = curve.getTangentAt(protoT).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const yaw = Math.atan2(tan.x, tan.z);

    const baseW = 20;
    const baseD = 16;
    const groundH = 4.2;
    const midH = 24.0; // 8 floors x 3.0m
    const topW = 14;
    const topD = 12;
    const topH = 15.0; // 5 floors x 3.0m

    const bx = pt.x + right.x * (roadHalfWidth + 4.5 + baseW * 0.5);
    const bz = pt.z + right.z * (roadHalfWidth + 4.5 + baseW * 0.5);
    const by = sampleGroundHeight(bx, bz) - 0.1;

    const protoGroup = new THREE.Group();
    protoGroup.position.set(bx, by, bz);
    protoGroup.rotation.y = yaw;

    // World-scale 3.0m-per-floor architectural facade material (dark gray-blue + matching emissive window map)
    const facTex = createArchitecturalFacadeTextures(1);
    own(facTex.map);
    own(facTex.roughnessMap);
    own(facTex.emissiveMap);
    const facadeMat = own(new THREE.MeshStandardMaterial({
      color: '#b8c4d4',
      map: facTex.map,
      roughnessMap: facTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.32,
      envMapIntensity: 1.35,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: facTex.emissiveMap,
      emissiveIntensity: 0.55,
    }));

    // Helper: creates a box whose side UVs are mapped in real meters (12m = 4 floors of 3.0m!)
    const makeWorldUvBox = (w: number, h: number, d: number, tileMeters = 12.0) => {
      const geo = own(new THREE.BoxGeometry(w, h, d));
      const pos = geo.attributes.position;
      const nor = geo.attributes.normal;
      const uv = geo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        const nx = Math.abs(nor.getX(i));
        const ny = Math.abs(nor.getY(i));
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        if (ny > 0.5) {
          uv.setXY(i, x / tileMeters, z / tileMeters);
        } else if (nx > 0.5) {
          uv.setXY(i, (z + d * 0.5) / tileMeters, (y + h * 0.5) / tileMeters);
        } else {
          uv.setXY(i, (x + w * 0.5) / tileMeters, (y + h * 0.5) / tileMeters);
        }
      }
      uv.needsUpdate = true;
      return geo;
    };

    const trimMat = own(new THREE.MeshStandardMaterial({
      color: '#253142',
      roughness: 0.68,
      metalness: 0.35,
    }));

    // 1) Lit Ground Floor: Shopfronts & Entrances (0m -> 4.2m)
    const shopTex = createShopfrontTextures();
    own(shopTex.map);
    own(shopTex.roughnessMap);
    own(shopTex.emissiveMap);
    const shopMat = own(new THREE.MeshStandardMaterial({
      color: '#cbd5e1',
      map: shopTex.map,
      roughnessMap: shopTex.roughnessMap,
      roughness: 1.0,
      metalness: 0.25,
      envMapIntensity: 1.25,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: shopTex.emissiveMap,
      emissiveIntensity: 0.62,
    }));
    const shopGeo = makeWorldUvBox(baseW, groundH, baseD, 14.0);
    // Keep vertical UV 0..1 on ground floor shopfront
    {
      const pos = shopGeo.attributes.position;
      const nor = shopGeo.attributes.normal;
      const uv = shopGeo.attributes.uv;
      for (let i = 0; i < pos.count; i++) {
        if (Math.abs(nor.getY(i)) < 0.5) {
          uv.setY(i, (pos.getY(i) + groundH * 0.5) / groundH);
        }
      }
      uv.needsUpdate = true;
    }
    const groundMesh = new THREE.Mesh(shopGeo, shopMat);
    groundMesh.position.y = groundH * 0.5;
    groundMesh.receiveShadow = true;
    protoGroup.add(groundMesh);

    // Cantilevered dark-metal storefront awning ledge
    const awningMesh = new THREE.Mesh(own(new THREE.BoxGeometry(baseW + 1.1, 0.32, baseD + 1.1)), trimMat);
    awningMesh.position.y = groundH + 0.05;
    protoGroup.add(awningMesh);

    // 2) Main Mid-Rise Body (8 floors @ 3.0m = 24m)
    const midMesh = new THREE.Mesh(makeWorldUvBox(baseW, midH, baseD, 12.0), facadeMat);
    midMesh.position.y = groundH + midH * 0.5;
    midMesh.receiveShadow = true;
    protoGroup.add(midMesh);

    // Mid-level setback parapet ledge
    const ledge1 = new THREE.Mesh(own(new THREE.BoxGeometry(baseW + 0.6, 0.55, baseD + 0.6)), trimMat);
    ledge1.position.y = groundH + midH + 0.2;
    protoGroup.add(ledge1);

    // 3) Upper Stepped Setback Tower (5 floors @ 3.0m = 15m)
    const topMesh = new THREE.Mesh(makeWorldUvBox(topW, topH, topD, 12.0), facadeMat);
    topMesh.position.set(1.2, groundH + midH + topH * 0.5, 0);
    topMesh.receiveShadow = true;
    protoGroup.add(topMesh);

    // 4) Roof Details: Parapet rim, elevator penthouse, twin HVAC units, and aviation mast
    const roofY = groundH + midH + topH;
    const roofCap = new THREE.Mesh(own(new THREE.BoxGeometry(topW + 0.5, 0.6, topD + 0.5)), trimMat);
    roofCap.position.set(1.2, roofY + 0.3, 0);
    protoGroup.add(roofCap);

    const penthouse = new THREE.Mesh(own(new THREE.BoxGeometry(5.5, 3.2, 4.8)), trimMat);
    penthouse.position.set(0.5, roofY + 1.8, -1.2);
    protoGroup.add(penthouse);

    const hvacGeo = own(new THREE.BoxGeometry(2.2, 1.3, 1.8));
    const hvac1 = new THREE.Mesh(hvacGeo, trimMat);
    hvac1.position.set(4.2, roofY + 0.9, 2.4);
    const hvac2 = new THREE.Mesh(hvacGeo, trimMat);
    hvac2.position.set(1.4, roofY + 0.9, 2.4);
    protoGroup.add(hvac1, hvac2);

    const mast = new THREE.Mesh(own(new THREE.CylinderGeometry(0.06, 0.11, 7.5, 6)), trimMat);
    mast.position.set(0.5, roofY + 7.0, -1.2);
    protoGroup.add(mast);

    const beaconMat = own(new THREE.MeshBasicMaterial({ color: new THREE.Color('#ef4444').multiplyScalar(1.6) }));
    const beacon = new THREE.Mesh(own(new THREE.SphereGeometry(0.18, 8, 8)), beaconMat);
    beacon.position.set(0.5, roofY + 10.8, -1.2);
    protoGroup.add(beacon);

    group.add(protoGroup);
    addBoxCollider(bx, by + (groundH + midH) * 0.5, bz, baseW * 0.5, (groundH + midH) * 0.5, baseD * 0.5, yaw, 'building');
  }

  // 1. Realistic PBR Glass & Steel Roadside Skyscrapers (strict 4-corner road clearance check!)
  const seededRand = mulberry32(2077);
  const unitBox = own(new THREE.BoxGeometry(1, 1, 1));

  // Verify center AND all 4 rotated footprint corners stay strictly clear of road + shoulder + margin
  const isFootprintClear = (bx: number, bz: number, halfW: number, halfD: number, yaw: number, extraMargin: number) => {
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const pts: [number, number][] = [
      [bx, bz],
      [bx + halfW * cosY - halfD * sinY, bz + halfW * sinY + halfD * cosY],
      [bx - halfW * cosY - halfD * sinY, bz - halfW * sinY + halfD * cosY],
      [bx + halfW * cosY + halfD * sinY, bz + halfW * sinY - halfD * cosY],
      [bx - halfW * cosY + halfD * sinY, bz - halfW * sinY - halfD * cosY],
    ];
    for (const [px, pz] of pts) {
      const { sample, dist } = getClosestSample(px, pz);
      if (dist < sample.limits.rockClearanceRadius + extraMargin) return false;
    }
    return true;
  };

  const towerBuckets: THREE.Matrix4[][] = [[], [], [], []];
  let totalTowers = 0;
  const rooftopMats: THREE.Matrix4[] = [];
  const steelGantryMats: THREE.Matrix4[] = [];
  const cyanNeonMats: THREE.Matrix4[] = [];
  const magentaNeonMats: THREE.Matrix4[] = [];

  for (let i = 0; i < 160; i++) {
    if (totalTowers >= 44) break;
    const bx = centerX + (seededRand() - 0.5) * 520;
    const bz = centerZ + (seededRand() - 0.5) * 480;
    const w = 14 + seededRand() * 14;
    const d = 14 + seededRand() * 14;
    const h = 24 + seededRand() * 52;
    const yaw = Math.floor(seededRand() * 4) * (Math.PI / 2);

    if (!isFootprintClear(bx, bz, w * 0.5, d * 0.5, yaw, 7.5)) continue;

    const by = sampleGroundHeight(bx, bz);
    dummy.position.set(bx, by + h * 0.5 - 0.2, bz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    towerBuckets[totalTowers % 4].push(dummy.matrix.clone());
    totalTowers++;

    // Architectural rooftop mechanical penthouse / parapet trim
    dummy.position.set(bx, by + h + 1.1, bz);
    dummy.scale.set(w * 0.62, 2.4, d * 0.62);
    dummy.updateMatrix();
    rooftopMats.push(dummy.matrix.clone());

    // Subtle thin architectural LED crown accent along tall towers
    if (h > 42) {
      dummy.position.set(bx, by + h - 0.35, bz);
      dummy.scale.set(w + 0.25, 0.22, d + 0.25);
      dummy.updateMatrix();
      if (i % 3 === 0) cyanNeonMats.push(dummy.matrix.clone());
      else if (i % 3 === 1) magentaNeonMats.push(dummy.matrix.clone());
    }

    addBoxCollider(bx, by + h * 0.5, bz, w * 0.5, h * 0.5, d * 0.5, yaw, 'building');
  }

  // Mount two PBR architectural glass tower styles (2 draw calls total, glossy night HDRI reflections!)
  const mountGlassTowers = (mats: THREE.Matrix4[], seed: number, tint: string) => {
    if (mats.length === 0) return;
    const tex = createGlassTowerTextures(seed);
    own(tex.map);
    own(tex.roughnessMap);
    own(tex.emissiveMap);
    const mat = own(new THREE.MeshStandardMaterial({
      color: tint,
      map: tex.map,
      roughnessMap: tex.roughnessMap,
      roughness: 1.0,
      metalness: 0.72,
      envMapIntensity: 1.75,
      emissive: new THREE.Color('#ffffff'),
      emissiveMap: tex.emissiveMap,
      emissiveIntensity: 0.42,
    }));
    const inst = new THREE.InstancedMesh(unitBox, mat, mats.length);
    inst.frustumCulled = false;
    inst.castShadow = false;
    inst.receiveShadow = true;
    mats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  };
  mountGlassTowers(towerBuckets[0], 1, '#94a3b8');
  mountGlassTowers(towerBuckets[1], 2, '#64748b');
  mountGlassTowers(towerBuckets[2], 3, '#7b8796');
  mountGlassTowers(towerBuckets[3], 4, '#566170');

  if (rooftopMats.length > 0) {
    const roofMat = own(new THREE.MeshStandardMaterial({
      color: '#1e293b',
      roughness: 0.65,
      metalness: 0.45,
    }));
    const rInst = new THREE.InstancedMesh(unitBox, roofMat, rooftopMats.length);
    rInst.frustumCulled = false;
    rooftopMats.forEach((m, idx) => rInst.setMatrixAt(idx, m));
    rInst.instanceMatrix.needsUpdate = true;
    group.add(rInst);
  }

  // Distant Outer Harbor Skyline Ring (city_buildings.glb is 188m wide — keep strictly >=165m outside track!)
  const skylineRingMats: THREE.Matrix4[] = [];
  const ringCount = 8;
  for (let i = 0; i < ringCount; i++) {
    const angle = (i / ringCount) * Math.PI * 2;
    const rx = centerX + Math.cos(angle) * 355;
    const rz = centerZ + Math.sin(angle) * 355;
    const { dist } = getClosestSample(rx, rz);
    if (dist < 135) continue;
    dummy.position.set(rx, -1.0, rz);
    dummy.rotation.set(0, -angle + Math.PI / 2, 0);
    dummy.scale.setScalar(1.1);
    dummy.updateMatrix();
    skylineRingMats.push(dummy.matrix.clone());
  }
  if (skylineRingMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/city_buildings.glb',
      group,
      skylineRingMats,
      {
        targetHeight: 62,
        castShadow: false,
        receiveShadow: false,
        emissiveBoost: 0.45,
        filterMesh: (m) => !/flare/i.test(m.name),
      },
      () => disposed,
      own
    );
  }

  // Sleek Dark-Steel Expressway Highway Gantries with Thin Recessed LED Accent Strips
  for (const archT of [0.14, 0.36, 0.62, 0.86]) {
    const pt = curve.getPointAt(archT);
    const tan = curve.getTangentAt(archT).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(archT);
    const archHalf = lim.offTrackRadius + 2.0;
    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    // Brushed dark-steel structural overhead beam + twin steel support columns (no floating LED strips)
    dummy.position.set(pt.x, pt.y + 8.8, pt.z);
    dummy.quaternion.copy(q);
    dummy.scale.set(archHalf * 2 + 1.4, 0.68, 0.65);
    dummy.updateMatrix();
    steelGantryMats.push(dummy.matrix.clone());

    for (const side of [-1, 1]) {
      const pp = pt.clone().addScaledVector(right, side * archHalf);
      dummy.position.set(pp.x, pt.y + 4.4, pp.z);
      dummy.quaternion.copy(q);
      dummy.scale.set(0.52, 8.8, 0.52);
      dummy.updateMatrix();
      steelGantryMats.push(dummy.matrix.clone());
      addBoxCollider(pp.x, pt.y + 4.4, pp.z, 0.42, 4.4, 0.42, yaw, 'barrier');
    }
  }

  const cyanNeonMat = own(new THREE.MeshBasicMaterial({
    color: new THREE.Color('#38bdf8').multiplyScalar(1.25),
  }));
  const magentaNeonMat = own(new THREE.MeshBasicMaterial({
    color: new THREE.Color('#f43f5e').multiplyScalar(1.25),
  }));

  // 2. Concrete Jersey Barriers + Glowing Streetlamps & Warm Road Light Pool Decals
  const barrierMats: THREE.Matrix4[] = [];
  const poleMats: THREE.Matrix4[] = [];
  const lightPoolMats: THREE.Matrix4[] = [];

  const pushBarrierClear = (x: number, z: number, halfW: number) => {
    let cx = x;
    let cz = z;
    for (let iter = 0; iter < 5; iter++) {
      const { sample, dist } = getClosestSample(cx, cz);
      const req = sample.limits.rockClearanceRadius + halfW + 0.4;
      if (dist >= req) break;
      const dx = cx - sample.point.x;
      const dz = cz - sample.point.z;
      const len = Math.max(0.001, Math.hypot(dx, dz));
      cx += (dx / len) * (req - dist + 0.25);
      cz += (dz / len) * (req - dist + 0.25);
    }
    return { x: cx, z: cz };
  };

  const segCount = 96;
  const barrierPositions: { x: number; z: number }[] = [];

  // Pass A: Place all solid concrete barriers FIRST and record their world positions
  for (let i = 0; i < segCount; i++) {
    const t = i / segCount;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const yaw = Math.atan2(tan.x, tan.z);

    const tNext = (t + 0.02) % 1;
    const tanNext = curve.getTangentAt(tNext).normalize();
    const crossY = new THREE.Vector3().crossVectors(tan, tanNext).y;
    if (Math.abs(crossY) >= 0.085) {
      const outsideSign = crossY > 0 ? 1 : -1;
      const halfW = 0.58;
      const raw = pt.clone().addScaledVector(right, outsideSign * (lim.rockClearanceRadius + halfW + 0.45));
      const safe = pushBarrierClear(raw.x, raw.z, halfW);
      const by = sampleGroundHeight(safe.x, safe.z);
      const barQ = new THREE.Quaternion().setFromAxisAngle(up, yaw + Math.PI / 2);
      barrierMats.push(
        new THREE.Matrix4().compose(
          new THREE.Vector3(safe.x, by - 0.05, safe.z),
          barQ,
          new THREE.Vector3(1.55, 1.0, 1.15)
        )
      );
      barrierPositions.push({ x: safe.x, z: safe.z });
      addBoxCollider(safe.x, by + 0.65, safe.z, halfW, 0.68, 2.0, yaw, 'barrier');
    }
  }

  // Pass B: Place streetlamps cleanly behind barriers (guaranteed zero intersection anywhere on the track!)
  for (let i = 0; i < segCount; i += 2) {
    const t = i / segCount;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    const side = i % 4 === 0 ? 1 : -1;
    let lampOffset = lim.rockClearanceRadius + 2.35;
    let lp = pt.clone().addScaledVector(right, side * lampOffset);

    // If any concrete barrier is within 2.8m, push the lamp post cleanly behind the barrier
    for (let iter = 0; iter < 3; iter++) {
      let overlaps = false;
      for (let b = 0; b < barrierPositions.length; b++) {
        const dx = lp.x - barrierPositions[b].x;
        const dz = lp.z - barrierPositions[b].z;
        if (dx * dx + dz * dz < 2.8 * 2.8) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) break;
      lampOffset += 1.65;
      lp = pt.clone().addScaledVector(right, side * lampOffset);
    }

    const ly = sampleGroundHeight(lp.x, lp.z);
    dummy.position.set(lp.x, ly - 0.05, lp.z);
    dummy.quaternion.copy(q);
    dummy.scale.setScalar(1.0);
    dummy.updateMatrix();
    poleMats.push(dummy.matrix.clone());
    ctx.addCylinderCollider(lp.x, ly + 4.5, lp.z, 4.5, 0.36, 'barrier');

    // Cast warm sodium-vapor streetlight pools evenly along BOTH sides of the wet road (1 draw call total!)
    for (const poolSide of [-1, 1]) {
      const poolPos = pt.clone().addScaledVector(right, poolSide * (roadHalfWidth * 0.58));
      dummy.position.set(poolPos.x, pt.y + 0.115, poolPos.z);
      dummy.rotation.set(-Math.PI / 2, 0, 0);
      dummy.scale.set(12.5, 12.5, 1);
      dummy.updateMatrix();
      lightPoolMats.push(dummy.matrix.clone());
    }
  }

  if (steelGantryMats.length > 0) {
    const steelMat = own(new THREE.MeshStandardMaterial({
      color: '#3b495c',
      roughness: 0.36,
      metalness: 0.78,
      envMapIntensity: 1.4,
    }));
    const sInst = new THREE.InstancedMesh(unitBox, steelMat, steelGantryMats.length);
    sInst.frustumCulled = false;
    sInst.castShadow = true;
    sInst.receiveShadow = true;
    steelGantryMats.forEach((m, idx) => sInst.setMatrixAt(idx, m));
    sInst.instanceMatrix.needsUpdate = true;
    group.add(sInst);
  }
  if (cyanNeonMats.length > 0) {
    const inst = new THREE.InstancedMesh(unitBox, cyanNeonMat, cyanNeonMats.length);
    inst.frustumCulled = false;
    cyanNeonMats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }
  if (magentaNeonMats.length > 0) {
    const inst = new THREE.InstancedMesh(unitBox, magentaNeonMat, magentaNeonMats.length);
    inst.frustumCulled = false;
    magentaNeonMats.forEach((m, idx) => inst.setMatrixAt(idx, m));
    inst.instanceMatrix.needsUpdate = true;
    group.add(inst);
  }
  // Instanced warm streetlight pools on the road (1 draw call, zero real lights!)
  if (lightPoolMats.length > 0) {
    const poolGeo = own(new THREE.PlaneGeometry(1, 1));
    const poolTex = own(createStreetlightPoolTexture());
    const poolMat = own(new THREE.MeshBasicMaterial({
      map: poolTex,
      transparent: true,
      opacity: 0.34,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    }));
    const poolInst = new THREE.InstancedMesh(poolGeo, poolMat, lightPoolMats.length);
    poolInst.frustumCulled = false;
    poolInst.renderOrder = 1;
    lightPoolMats.forEach((m, idx) => poolInst.setMatrixAt(idx, m));
    poolInst.instanceMatrix.needsUpdate = true;
    group.add(poolInst);
  }
  // Realistic instanced Cast-Iron Street Lamps (Poly Haven CC0, Meshopt + WebP)
  if (poleMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/street_lamp.glb',
      group,
      poleMats,
      {
        targetHeight: 8.8,
        castShadow: false,
        receiveShadow: true,
        emissiveBoost: 1.8,
      },
      () => disposed,
      own
    );
  }
  // Realistic instanced Concrete Road Barriers (Poly Haven CC0, Meshopt + WebP)
  if (barrierMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/concrete_barrier.glb',
      group,
      barrierMats,
      {
        targetHeight: 1.35,
        castShadow: true,
        receiveShadow: true,
      },
      () => disposed,
      own
    );
  }

  // 4. Planar Reflection: Recessed Neon Harbor Basin + Wooden Pier, Boat & Breakwater Boulders
  const basinX = 95;
  const basinZ = -55;
  const basinY = sampleGroundHeight(basinX + 27, basinZ) - 0.52;
  const basinGeo = own(new THREE.CircleGeometry(24, 32));
  const basinReflector = new Reflector(basinGeo, {
    clipBias: 0.003,
    textureWidth: 256,
    textureHeight: 256,
    color: 0x3b5998,
  });
  basinReflector.rotation.x = -Math.PI / 2;
  basinReflector.position.set(basinX, basinY, basinZ);
  group.add(basinReflector);
  localDisposables.push({ dispose: () => basinReflector.dispose() });

  const basinFallbackMat = own(new THREE.MeshPhysicalMaterial({
    color: '#1e3a5f',
    roughness: 0.06,
    metalness: 0.35,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.88,
  }));
  const basinFallback = new THREE.Mesh(basinGeo, basinFallbackMat);
  basinFallback.rotation.x = -Math.PI / 2;
  basinFallback.position.set(basinX, basinY, basinZ);
  basinFallback.visible = false;
  group.add(basinFallback);

  // Animated neon-cyan harbor water caustics overlay
  const basinCausticsMat = own(createWaterCausticsMaterial());
  basinCausticsMat.uniforms.uColor.value.set('#38bdf8');
  const basinCaustics = new THREE.Mesh(basinGeo, basinCausticsMat);
  basinCaustics.rotation.x = -Math.PI / 2;
  basinCaustics.position.set(basinX, basinY + 0.06, basinZ);
  basinCaustics.renderOrder = 2;
  group.add(basinCaustics);

  mountWaterShoreline(
    group,
    {
      x: basinX,
      z: basinZ,
      waterY: basinY,
      radius: 23.5,
      boulderCount: 14,
      fernCount: 0,
      includePier: true,
      includeBoat: true,
      seed: 2078,
      sampleGroundHeight,
      addCylinderCollider: ctx.addCylinderCollider,
    },
    () => disposed,
    own
  );

  // 5. Volumetric Neon-Blue / Moonlight Shafts (5 additive skybeams, auto-disabled on Low)
  const lightShafts: THREE.Mesh[] = [];
  const shaftMat = own(createVolumetricShaftMaterial('#64748b', 0.05));
  const shaftGeo = own(new THREE.CylinderGeometry(4.0, 14.0, 96, 12, 1, true));
  const shaftTs = [0.06, 0.25, 0.48, 0.68, 0.88];
  for (let i = 0; i < shaftTs.length; i++) {
    const pt = curve.getPointAt(shaftTs[i]);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    const side = i % 2 === 0 ? 1 : -1;
    shaft.position.set(pt.x + side * 28, pt.y + 38, pt.z - 16);
    shaft.rotation.z = side * 0.16;
    shaft.renderOrder = 3;
    group.add(shaft);
    lightShafts.push(shaft);
  }

  // 6. Urban Boulevard Ornamental Trees with Nocturnal Backlit SSS (14 well-spaced trees = -207k tris!)
  const boulevardTreeMats: THREE.Matrix4[] = [];
  const treeSamples = 14;
  for (let i = 0; i < treeSamples; i++) {
    const t = (i + 0.35) / treeSamples;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const side = i % 2 === 0 ? -1 : 1;
    const tp = pt.clone().addScaledVector(right, side * (lim.rockClearanceRadius + 4.8));
    const check = getClosestSample(tp.x, tp.z);
    if (check.dist < check.sample.limits.rockClearanceRadius + 3.2) continue;
    const ty = sampleGroundHeight(tp.x, tp.z);
    const s = 0.72 + seededRand() * 0.35;
    dummy.position.set(tp.x, ty - 0.1, tp.z);
    dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
    dummy.scale.setScalar(s);
    dummy.updateMatrix();
    boulevardTreeMats.push(dummy.matrix.clone());
    ctx.addCylinderCollider(tp.x, ty + 2.6 * s, tp.z, 2.6 * s, 0.46 * s, 'tree');
  }
  if (boulevardTreeMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/oak_tree.glb',
      group,
      boulevardTreeMats,
      {
        targetHeight: 8.2,
        castShadow: false,
        receiveShadow: true,
        foliageSssColor: '#38bdf8',
      },
      () => disposed,
      own
    );
  }

  let planarEnabled = true;
  const BASIN_REFLECT_DIST_SQ = 125 * 125;

  return {
    lightShafts,
    setPlanarReflectionsEnabled: (enabled: boolean) => {
      planarEnabled = enabled;
      basinReflector.visible = enabled;
      basinFallback.visible = !enabled;
    },
    updateShaders: (timeSec: number, cameraPos?: THREE.Vector3) => {
      basinCausticsMat.uniforms.uTime.value = timeSec;
      shaftMat.uniforms.uTime.value = timeSec;
      // Proximity-gate the expensive second-pass Reflector mirror so it only renders when near the harbor basin
      if (cameraPos) {
        const dx = cameraPos.x - basinX;
        const dz = cameraPos.z - basinZ;
        const showMirror = planarEnabled && dx * dx + dz * dz < BASIN_REFLECT_DIST_SQ;
        if (basinReflector.visible !== showMirror) {
          basinReflector.visible = showMirror;
          basinFallback.visible = !showMirror;
        }
      }
    },
    dispose: () => {
      disposed = true;
      if (curbBodyIds.length > 0) {
        world.removeStaticBodies(curbBodyIds);
        curbBodyIds.length = 0;
      }
      for (const r of localDisposables) {
        r.dispose();
      }
      localDisposables.length = 0;
    },
  };
}

function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

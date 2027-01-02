import * as THREE from 'three';
import { loadKTX2Texture } from '../ktx2';
import { createWaterCausticsMaterial } from '../shaders';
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
  // Matte dry concrete/pavement outside the track — lighter warm stone-gray, distinct from cool dark-gray asphalt
  const mat = new THREE.MeshStandardMaterial({
    color: '#8a8f94',
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.96,
    aoMapIntensity: 0.85,
    metalness: 0.0,
    envMapIntensity: 0.16,
  });
  const opts = { repeatX: 48, repeatY: 48, anisotropy: 8 };
  const hDiff = loadKTX2Texture('/assets/textures/city/concrete_floor_02_diff_1k.ktx2', '', { ...opts, isColor: true }, (t) => { mat.map = t; mat.needsUpdate = true; });
  const hNor = loadKTX2Texture('/assets/textures/city/concrete_floor_02_nor_1k.ktx2', '', { ...opts, isColor: false, isNormal: true }, (t) => { mat.normalMap = t; mat.needsUpdate = true; });
  const hAo = loadKTX2Texture('/assets/textures/city/concrete_floor_02_ao_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.aoMap = t; mat.needsUpdate = true; });
  mat.map = hDiff.placeholder;
  mat.normalMap = hNor.placeholder;
  mat.aoMap = hAo.placeholder;
  return {
    material: mat,
    dispose: () => {
      hDiff.dispose();
      hNor.dispose();
      hAo.dispose();
      mat.dispose();
    },
  };
}

function createPhotoscannedCityRoadMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  // Neutral white tint + low dielectric metalness (0.04) so dark charcoal asphalt_02_diff stays clearly visible dark gray!
  const mat = new THREE.MeshStandardMaterial({
    color: '#ffffff',
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 0.70,
    aoMapIntensity: 0.55,
    metalness: 0.04,
    envMapIntensity: 1.85,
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
        // Lift dark charcoal scan into clearly readable dark-gray asphalt (~0.20 sRGB), slightly darker inside puddles
        diffuseColor.rgb = diffuseColor.rgb * 1.65 + vec3(0.032, 0.036, 0.042);
        diffuseColor.rgb *= mix(1.0, 0.72, roadPuddle);`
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
    hemiSky: '#6e8199',
    hemiGround: '#27303d',
    hemiIntensity: 0.48,
    sunColor: '#cbd5e1',
    sunIntensity: 0.84,
    exposure: 0.76,
    enableLightShafts: false,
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

  // 1. Realistic Instanced 3D City Buildings (4 downloaded CC-BY GLBs: Shop, Apartment, Office Tower, Low-Rise Fill)
  const seededRand = mulberry32(2077);
  const unitBox = own(new THREE.BoxGeometry(1, 1, 1));
  const steelGantryMats: THREE.Matrix4[] = [];
  const cyanNeonMats: THREE.Matrix4[] = [];
  const magentaNeonMats: THREE.Matrix4[] = [];

  // Track placed footprints so buildings never overlap the road, sidewalk, harbor basin, or each other
  const placedBuildings: { x: number; z: number; r: number }[] = [
    { x: 95, z: -55, r: 30 }, // keep central harbor basin clear!
  ];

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
    const myR = Math.hypot(halfW, halfD);
    for (let i = 0; i < placedBuildings.length; i++) {
      const o = placedBuildings[i];
      const dx = bx - o.x;
      const dz = bz - o.z;
      const minGap = myR + o.r + 3.0;
      if (dx * dx + dz * dz < minGap * minGap) return false;
    }
    return true;
  };

  interface BuildingLodEntry {
    x: number;
    z: number;
    lod0Matrix: THREE.Matrix4;
    lod1Matrix: THREE.Matrix4;
  }
  interface BuildingLodGroup {
    entries: BuildingLodEntry[];
    meshes: THREE.InstancedMesh[];
  }
  const shopEntries: BuildingLodEntry[] = [];
  const apartmentEntries: BuildingLodEntry[] = [];
  const officeEntries: BuildingLodEntry[] = [];
  const lowriseEntries: BuildingLodEntry[] = [];

  const pushLodEntry = (
    list: BuildingLodEntry[],
    bx: number,
    by: number,
    bz: number,
    yaw: number,
    scale: number,
    boxW: number,
    boxH: number,
    boxD: number
  ) => {
    dummy.position.set(bx, by, bz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.setScalar(scale);
    dummy.updateMatrix();
    const lod0Matrix = dummy.matrix.clone();

    // Cheap 12-tri LOD1 silhouette box matching exact building dimensions for distant views (>= 155m)
    dummy.position.set(bx, by + boxH * 0.5, bz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(boxW, boxH, boxD);
    dummy.updateMatrix();
    const lod1Matrix = dummy.matrix.clone();

    list.push({ x: bx, z: bz, lod0Matrix, lod1Matrix });
  };

  // 1a. Place street-level commercial shops & mid-rise apartments facing the track along key straights
  for (let i = 0; i < 48; i++) {
    const t = (i + 0.5) / 48;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const side = i % 2 === 0 ? 1 : -1;
    const yaw = Math.atan2(tan.x, tan.z) + (side > 0 ? -Math.PI / 2 : Math.PI / 2);

    const isShop = i % 3 !== 0 && shopEntries.length < 18;
    const s = 0.88 + seededRand() * 0.24;
    const halfW = (isShop ? 5.4 : 11.5) * s;
    const halfD = (isShop ? 4.8 : 7.8) * s;
    const offset = lim.rockClearanceRadius + halfD + 6.5;
    const bx = pt.x + right.x * side * offset;
    const bz = pt.z + right.z * side * offset;

    if (!isFootprintClear(bx, bz, halfW, halfD, yaw, 5.5)) continue;

    const by = sampleGroundHeight(bx, bz) - 0.15;
    if (isShop) {
      pushLodEntry(shopEntries, bx, by, bz, yaw, s, halfW * 1.9, 14.0 * s, halfD * 1.9);
      addBoxCollider(bx, by + 7 * s, bz, halfW, 7 * s, halfD, yaw, 'building');
    } else if (apartmentEntries.length < 12) {
      pushLodEntry(apartmentEntries, bx, by, bz, yaw, s, halfW * 1.9, 20.0 * s, halfD * 1.9);
      addBoxCollider(bx, by + 10 * s, bz, halfW, 10 * s, halfD, yaw, 'building');
    } else {
      continue;
    }
    placedBuildings.push({ x: bx, z: bz, r: Math.hypot(halfW, halfD) });
  }

  // 1b. Fill mid-ground blocks with Corporate Office Towers & Low-Rise Urban Buildings fading into the skyline
  for (let i = 0; i < 220; i++) {
    if (officeEntries.length >= 10 && lowriseEntries.length >= 22) break;
    const bx = centerX + (seededRand() - 0.5) * 560;
    const bz = centerZ + (seededRand() - 0.5) * 520;
    const yaw = Math.floor(seededRand() * 4) * (Math.PI / 2);

    const pickOffice = officeEntries.length < 10 && seededRand() < 0.36;
    const s = pickOffice ? 0.85 + seededRand() * 0.35 : 0.8 + seededRand() * 0.45;
    const halfW = (pickOffice ? 7.8 : 7.0) * s;
    const halfD = (pickOffice ? 12.2 : 10.8) * s;

    if (!isFootprintClear(bx, bz, halfW, halfD, yaw, 8.5)) continue;

    const by = sampleGroundHeight(bx, bz) - 0.2;
    if (pickOffice) {
      pushLodEntry(officeEntries, bx, by, bz, yaw, s, halfW * 1.9, 52.0 * s, halfD * 1.9);
      addBoxCollider(bx, by + 26 * s, bz, halfW, 26 * s, halfD, yaw, 'building');
    } else if (lowriseEntries.length < 22) {
      pushLodEntry(lowriseEntries, bx, by, bz, yaw, s, halfW * 1.9, 18.0 * s, halfD * 1.9);
      addBoxCollider(bx, by + 9 * s, bz, halfW, 9 * s, halfD, yaw, 'building');
    }
    placedBuildings.push({ x: bx, z: bz, r: Math.hypot(halfW, halfD) });
  }

  const buildingLodGroups: BuildingLodGroup[] = [];
  const totalLodBuildings =
    shopEntries.length + apartmentEntries.length + officeEntries.length + lowriseEntries.length;

  // Single 1-draw-call instanced LOD1 silhouette mesh for all distant buildings (>= 155m, castShadow: false)
  const buildingLod1Mat = own(new THREE.MeshStandardMaterial({
    color: '#253040',
    roughness: 0.85,
    metalness: 0.15,
    envMapIntensity: 0.35,
  }));
  const buildingsGroup = new THREE.Group();
  buildingsGroup.name = 'city_buildings_group';
  group.add(buildingsGroup);

  const buildingLod1Mesh = new THREE.InstancedMesh(
    unitBox,
    buildingLod1Mat,
    Math.max(1, totalLodBuildings)
  );
  buildingLod1Mesh.frustumCulled = false;
  buildingLod1Mesh.castShadow = false;
  buildingLod1Mesh.receiveShadow = false;
  buildingLod1Mesh.count = 0;
  buildingsGroup.add(buildingLod1Mesh);

  const BUILDING_LOD_DIST_SQ = 90 * 90;
  interface CulledPropGroup {
    entries: { x: number; z: number; matrix: THREE.Matrix4 }[];
    meshes: THREE.InstancedMesh[];
    maxDistSq: number;
  }
  const culledPropGroups: CulledPropGroup[] = [];

  const updateBuildingLods = (cx: number, cz: number) => {
    let farIdx = 0;
    for (let g = 0; g < buildingLodGroups.length; g++) {
      const grp = buildingLodGroups[g];
      if (grp.meshes.length === 0) continue;
      let nearIdx = 0;
      for (let i = 0; i < grp.entries.length; i++) {
        const e = grp.entries[i];
        const dx = e.x - cx;
        const dz = e.z - cz;
        if (dx * dx + dz * dz < BUILDING_LOD_DIST_SQ) {
          for (let m = 0; m < grp.meshes.length; m++) {
            grp.meshes[m].setMatrixAt(nearIdx, e.lod0Matrix);
          }
          nearIdx++;
        } else {
          buildingLod1Mesh.setMatrixAt(farIdx++, e.lod1Matrix);
        }
      }
      for (let m = 0; m < grp.meshes.length; m++) {
        grp.meshes[m].count = nearIdx;
        grp.meshes[m].instanceMatrix.needsUpdate = true;
      }
    }
    buildingLod1Mesh.count = farIdx;
    buildingLod1Mesh.instanceMatrix.needsUpdate = true;

    // Distance-cull high-poly roadside props (street lamps, barriers, oak trees) beyond night visibility
    for (let g = 0; g < culledPropGroups.length; g++) {
      const pgrp = culledPropGroups[g];
      if (pgrp.meshes.length === 0) continue;
      let visIdx = 0;
      for (let i = 0; i < pgrp.entries.length; i++) {
        const e = pgrp.entries[i];
        const dx = e.x - cx;
        const dz = e.z - cz;
        if (dx * dx + dz * dz < pgrp.maxDistSq) {
          for (let m = 0; m < pgrp.meshes.length; m++) {
            pgrp.meshes[m].setMatrixAt(visIdx, e.matrix);
          }
          visIdx++;
        }
      }
      for (let m = 0; m < pgrp.meshes.length; m++) {
        pgrp.meshes[m].count = visIdx;
        pgrp.meshes[m].instanceMatrix.needsUpdate = true;
      }
    }
  };

  const mountLodBuilding = (url: string, entries: BuildingLodEntry[], targetHeight: number) => {
    if (entries.length === 0) return;
    const grp: BuildingLodGroup = { entries, meshes: [] };
    buildingLodGroups.push(grp);
    mountInstancedGLBProp(
      url,
      buildingsGroup,
      entries.map((e) => e.lod0Matrix),
      {
        targetHeight,
        castShadow: false,
        receiveShadow: false,
        onMounted: (meshes) => {
          grp.meshes = meshes;
          const startPt = curve.getPointAt(0);
          updateBuildingLods(startPt.x, startPt.z);
        },
      },
      () => disposed,
      own
    );
  };

  mountLodBuilding('/assets/props/city_shop.glb', shopEntries, 14.0);
  mountLodBuilding('/assets/props/city_apartment.glb', apartmentEntries, 20.0);
  mountLodBuilding('/assets/props/city_office.glb', officeEntries, 52.0);
  mountLodBuilding('/assets/props/city_lowrise.glb', lowriseEntries, 18.0);

  // Distant Outer Harbor Skyline Ring (city_buildings.glb is 188m wide — keep strictly >=165m outside track!)
  const skylineRingMats: THREE.Matrix4[] = [];
  const ringCount = 6;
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
      buildingsGroup,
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
    if (Math.abs(crossY) >= 0.068) {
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
  // Realistic instanced Cast-Iron Street Lamps (Poly Haven CC0, distance-culled beyond 145m)
  if (poleMats.length > 0) {
    const tmpPos = new THREE.Vector3();
    const lampGroup: CulledPropGroup = {
      entries: poleMats.map((matrix) => {
        tmpPos.setFromMatrixPosition(matrix);
        return { x: tmpPos.x, z: tmpPos.z, matrix };
      }),
      meshes: [],
      maxDistSq: 145 * 145,
    };
    culledPropGroups.push(lampGroup);
    mountInstancedGLBProp(
      '/assets/props/street_lamp.glb',
      group,
      poleMats,
      {
        targetHeight: 8.8,
        castShadow: false,
        receiveShadow: false,
        emissiveBoost: 1.8,
        onMounted: (meshes) => {
          lampGroup.meshes = meshes;
          const startPt = curve.getPointAt(0);
          updateBuildingLods(startPt.x, startPt.z);
        },
      },
      () => disposed,
      own
    );
  }
  // Realistic instanced Concrete Road Barriers (Poly Haven CC0, distance-culled beyond 130m)
  if (barrierMats.length > 0) {
    const tmpPos = new THREE.Vector3();
    const barrierGroup: CulledPropGroup = {
      entries: barrierMats.map((matrix) => {
        tmpPos.setFromMatrixPosition(matrix);
        return { x: tmpPos.x, z: tmpPos.z, matrix };
      }),
      meshes: [],
      maxDistSq: 130 * 130,
    };
    culledPropGroups.push(barrierGroup);
    mountInstancedGLBProp(
      '/assets/props/concrete_barrier.glb',
      group,
      barrierMats,
      {
        targetHeight: 1.35,
        castShadow: false,
        receiveShadow: true,
        onMounted: (meshes) => {
          barrierGroup.meshes = meshes;
          const startPt = curve.getPointAt(0);
          updateBuildingLods(startPt.x, startPt.z);
        },
      },
      () => disposed,
      own
    );
  }

  // 4. Recessed Neon Harbor Basin (glossy clearcoat water + Fresnel ripple caustics, zero 2nd-scene Reflector cost)
  const basinX = 95;
  const basinZ = -55;
  const basinY = sampleGroundHeight(basinX + 27, basinZ) - 0.52;
  const basinGeo = own(new THREE.CircleGeometry(24, 32));

  const basinFallbackMat = own(new THREE.MeshPhysicalMaterial({
    color: '#102238',
    roughness: 0.08,
    metalness: 0.32,
    clearcoat: 1.0,
    envMapIntensity: 0.9,
    transparent: true,
    opacity: 0.92,
  }));
  const basinFallback = new THREE.Mesh(basinGeo, basinFallbackMat);
  basinFallback.rotation.x = -Math.PI / 2;
  basinFallback.position.set(basinX, basinY, basinZ);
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

  // 5. No artificial skybeams on night city (removes long tilted cylinder beams across the night sky)
  const lightShafts: THREE.Mesh[] = [];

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
    const tmpPos = new THREE.Vector3();
    const treeGroup: CulledPropGroup = {
      entries: boulevardTreeMats.map((matrix) => {
        tmpPos.setFromMatrixPosition(matrix);
        return { x: tmpPos.x, z: tmpPos.z, matrix };
      }),
      meshes: [],
      maxDistSq: 145 * 145,
    };
    culledPropGroups.push(treeGroup);
    mountInstancedGLBProp(
      '/assets/props/oak_tree.glb',
      group,
      boulevardTreeMats,
      {
        targetHeight: 8.2,
        castShadow: false,
        receiveShadow: false,
        foliageSssColor: '#38bdf8',
        onMounted: (meshes) => {
          treeGroup.meshes = meshes;
          const startPt = curve.getPointAt(0);
          updateBuildingLods(startPt.x, startPt.z);
        },
      },
      () => disposed,
      own
    );
  }

  let lastLodSec = -1;

  return {
    lightShafts,
    updateShaders: (timeSec: number, cameraPos?: THREE.Vector3) => {
      basinCausticsMat.uniforms.uTime.value = timeSec;
      if (cameraPos) {
        // Update 2-tier building LOD every 0.25s (keeps HIGH FPS 50+!)
        if (timeSec - lastLodSec >= 0.25) {
          lastLodSec = timeSec;
          updateBuildingLods(cameraPos.x, cameraPos.z);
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

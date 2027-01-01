import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { loadKTX2Texture } from '../ktx2';
import { applySubsurfaceScattering, createVolumetricShaftMaterial, createWaterCausticsMaterial, ensureAOChannel } from '../shaders';
import { mountInstancedGLBProp } from './glbInstancer';
import type {
  MapConfig,
  MapSceneryContext,
  MapSceneryResult,
  SurfaceZone,
  TrackLimitsConfig,
} from './types';

export const SNOW_TRACK_LIMITS: TrackLimitsConfig = {
  carWidthMeters: 2.4,
  shoulderCarWidths: 1.5,
  sharpCornerExtraCarWidths: 1.0,
  cornerCurvatureStart: 0.30,
  cornerCurvatureFull: 0.62,
  shoulderDrag: 0.32,
  offTrackDrag: 1.25,
  offTrackResetSeconds: 3.0,
  rockClearanceBufferMeters: 1.6,
};

const SNOW_CONTROL_POINTS: [number, number, number][] = [
  [0, 0.0, 0],        // Alpine Village Start Straight
  [0, 2.5, -105],     // Fast North Climb
  [-70, 9.5, -190],   // NW Mountain Ascent
  [-175, 17.0, -205], // High North Ridge
  [-255, 22.0, -130], // Alpine Summit Crest (22m elevation)
  [-235, 17.5, -25],  // Summit Sweep
  [-145, 11.5, 20],   // Mid-Pass S-Bend
  [-190, 7.0, 115],   // SW Switchback
  [-120, 3.5, 195],   // South Glacier Hairpin
  [-10, 2.0, 215],    // Frozen Valley Back-Straight
  [85, 3.5, 185],     // SE Sweeper
  [65, 2.0, 115],     // East Pine Chicane
  [4, 0.2, 72],       // Final Straight Approach
];

const ICE_PATCH_TS = [0.11, 0.26, 0.42, 0.58, 0.72, 0.87];

function buildSnowIceZones(): SurfaceZone[] {
  const curve = new THREE.CatmullRomCurve3(
    SNOW_CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    'catmullrom',
    0.48
  );
  return ICE_PATCH_TS.map((t) => {
    const pt = curve.getPointAt(t);
    return {
      type: 'ice',
      x: pt.x,
      z: pt.z,
      radius: 10.5,
      gripMultiplier: 0.42,
      extraDrag: 0,
    };
  });
}

/**
 * Photoscanned CC0 Snow Terrain Material (Poly Haven, KTX2 Basis Universal GPU-compressed):
 * - World-space domain-warped anti-tiling blend of snow_02 + snow_field_aerial + rock_face_03 on steep slopes
 * - Full Color, Normal, Roughness, and Ambient Occlusion blending with ~6x lower VRAM
 */
function createBlendedSnowTerrainMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const handles: { dispose: () => void }[] = [];
  let activeShader: THREE.WebGLProgramParametersWithUniforms | null = null;

  const uniformTex: Record<string, THREE.Texture> = {};
  const bindKTX2 = (
    key: string,
    baseName: string,
    isColor: boolean,
    isNormal: boolean,
    onMatSlot?: (tex: THREE.Texture) => void
  ): THREE.Texture => {
    const h = loadKTX2Texture(
      `/assets/textures/snow/${baseName}.ktx2`,
      `/assets/textures/snow/${baseName}.jpg`,
      { isColor, isNormal, anisotropy: 4 },
      (tex) => {
        uniformTex[key] = tex;
        if (activeShader && activeShader.uniforms[key]) {
          activeShader.uniforms[key].value = tex;
        }
        onMatSlot?.(tex);
      }
    );
    handles.push(h);
    uniformTex[key] = h.placeholder;
    return h.placeholder;
  };

  const mat = new THREE.MeshStandardMaterial({
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 1.0,
    aoMapIntensity: 0.78,
    metalness: 0.02,
  });

  mat.map = bindKTX2('uSnowADiff', 'snow_02_diff_1k', true, false, (t) => { mat.map = t; });
  mat.normalMap = bindKTX2('uSnowANor', 'snow_02_nor_1k', false, true, (t) => { mat.normalMap = t; });
  mat.roughnessMap = bindKTX2('uSnowARough', 'snow_02_rough_1k', false, false, (t) => { mat.roughnessMap = t; });
  mat.aoMap = bindKTX2('uSnowAAo', 'snow_02_ao_1k', false, false, (t) => { mat.aoMap = t; });

  bindKTX2('uSnowBDiff', 'snow_field_aerial_diff_1k', true, false);
  bindKTX2('uSnowBNor', 'snow_field_aerial_nor_1k', false, true);
  bindKTX2('uSnowBRough', 'snow_field_aerial_rough_1k', false, false);
  bindKTX2('uSnowBAo', 'snow_field_aerial_ao_1k', false, false);

  bindKTX2('uRockDiff', 'rock_face_03_diff_1k', true, false);
  bindKTX2('uRockNor', 'rock_face_03_nor_1k', false, true);
  bindKTX2('uRockRough', 'rock_face_03_rough_1k', false, false);
  bindKTX2('uRockAo', 'rock_face_03_ao_1k', false, false);

  mat.onBeforeCompile = (shader) => {
    activeShader = shader;
    for (const [k, tex] of Object.entries(uniformTex)) {
      shader.uniforms[k] = { value: tex };
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSnowWorldPos;
        varying vec3 vSnowWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vSnowWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vSnowWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uSnowADiff;
        uniform sampler2D uSnowANor;
        uniform sampler2D uSnowARough;
        uniform sampler2D uSnowAAo;
        uniform sampler2D uSnowBDiff;
        uniform sampler2D uSnowBNor;
        uniform sampler2D uSnowBRough;
        uniform sampler2D uSnowBAo;
        uniform sampler2D uRockDiff;
        uniform sampler2D uRockNor;
        uniform sampler2D uRockRough;
        uniform sampler2D uRockAo;
        varying vec3 vSnowWorldPos;
        varying vec3 vSnowWorldNormal;

        float snowHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float snowNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(snowHash(i + vec2(0.0, 0.0)), snowHash(i + vec2(1.0, 0.0)), u.x),
            mix(snowHash(i + vec2(0.0, 1.0)), snowHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float snowFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 2; i++) {
            v += a * snowNoise(p);
            p *= 2.03;
            a *= 0.5;
          }
          return v;
        }
        vec2 snowRotateUV(vec2 uv, float ang) {
          float c = cos(ang);
          float s = sin(ang);
          return mat2(c, -s, s, c) * uv;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `
        vec2 wp = vSnowWorldPos.xz;
        float warpX = snowFbm(wp * 0.015) - 0.5;
        float warpZ = snowFbm(wp * 0.015 + vec2(41.3, 17.9)) - 0.5;
        vec2 warpedWp = wp + vec2(warpX, warpZ) * 8.5;

        vec2 uvFineA = warpedWp * 0.068;
        vec2 uvCoarseA = snowRotateUV(warpedWp * 0.019, 0.68);
        vec2 uvB = snowRotateUV(warpedWp * 0.042, -0.52);
        vec2 uvRock = snowRotateUV(warpedWp * 0.055, 0.24);

        float macroPatch = snowFbm(wp * 0.009);
        float microPatch = snowFbm(wp * 0.028 + 11.4);
        float slope = clamp(1.0 - vSnowWorldNormal.y, 0.0, 1.0);

        float wRock = smoothstep(0.11, 0.30, slope + (macroPatch - 0.5) * 0.12);
        float wSnowB = smoothstep(0.28, 0.74, macroPatch) * (1.0 - wRock);
        float wSnowA = max(0.0, 1.0 - wRock - wSnowB);

        vec3 colA = mix(texture2D(uSnowADiff, uvFineA).rgb, texture2D(uSnowADiff, uvCoarseA).rgb, 0.44);
        vec3 colB = texture2D(uSnowBDiff, uvB).rgb;
        vec3 colRock = texture2D(uRockDiff, uvRock).rgb * vec3(0.86, 0.90, 0.96);

        vec3 blendedAlbedo = (colA * wSnowA + colB * wSnowB) * vec3(0.96, 0.98, 1.02) + colRock * wRock;
        blendedAlbedo *= (0.93 + 0.14 * microPatch);
        diffuseColor.rgb *= blendedAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `
        float roughnessFactor = roughness;
        float rA = mix(texture2D(uSnowARough, uvFineA).g, texture2D(uSnowARough, uvCoarseA).g, 0.42);
        float rB = texture2D(uSnowBRough, uvB).g;
        float rRock = texture2D(uRockRough, uvRock).g;
        roughnessFactor *= clamp(rA * wSnowA + rB * wSnowB + rRock * wRock, 0.48, 0.98);
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        `
        #ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 nA = mix(texture2D(uSnowANor, uvFineA).xyz, texture2D(uSnowANor, uvCoarseA).xyz, 0.42);
          vec3 nB = texture2D(uSnowBNor, uvB).xyz;
          vec3 nRock = texture2D(uRockNor, uvRock).xyz;
          vec3 mapN = (nA * wSnowA + nB * wSnowB + nRock * wRock) * 2.0 - 1.0;
          mapN.xy *= normalScale;
          normal = normalize( tbn * mapN );
        #endif
        `
      )
      .replace(
        '#include <aomap_fragment>',
        `
        #ifdef USE_AOMAP
          float aoA = mix(texture2D(uSnowAAo, uvFineA).r, texture2D(uSnowAAo, uvCoarseA).r, 0.42);
          float aoB = texture2D(uSnowBAo, uvB).r;
          float aoRock = texture2D(uRockAo, uvRock).r;
          float blendedAO = aoA * wSnowA + aoB * wSnowB + aoRock * wRock;
          float ambientOcclusion = (blendedAO - 1.0) * aoMapIntensity + 1.0;
          reflectedLight.indirectDiffuse *= ambientOcclusion;
          #if defined( USE_CLEARCOAT )
            clearcoatSpecularIndirect *= ambientOcclusion;
          #endif
          #if defined( USE_SHEEN )
            sheenSpecularIndirect *= ambientOcclusion;
          #endif
          #if defined( USE_ENVMAP ) && defined( STANDARD )
            float dotNV = saturate( dot( geometryNormal, geometryViewDir ) );
            reflectedLight.indirectSpecular *= computeSpecularOcclusion( dotNV, ambientOcclusion, material.roughness );
          #endif
        #endif
        `
      );
  };

  mat.needsUpdate = true;
  return {
    material: mat,
    dispose: () => {
      for (const h of handles) h.dispose();
      mat.dispose();
    },
  };
}

/** Soft horizontal-only edge feather alphaMap so photoscanned road blends cleanly into snowdrifts */
function createRoadEdgeAlphaMap(): THREE.CanvasTexture {
  const w = 128;
  const h = 4;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let x = 0; x < w; x++) {
    const u = x / (w - 1);
    const edgeT = Math.max(0, Math.min(1, Math.min(u / 0.13, (1 - u) / 0.13)));
    const a = Math.floor(edgeT * edgeT * (3 - 2 * edgeT) * 255);
    for (let y = 0; y < h; y++) {
      const idx = (y * w + x) * 4;
      img.data[idx] = a;
      img.data[idx + 1] = a;
      img.data[idx + 2] = a;
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.needsUpdate = true;
  return tex;
}

/** Photoscanned CC0 Snow-Covered Asphalt Rally Road (Poly Haven asphalt_snow, KTX2 compressed) */
function createPhotoscannedSnowRoadMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const alphaMap = createRoadEdgeAlphaMap();
  const mat = new THREE.MeshStandardMaterial({
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughness: 1.0,
    aoMapIntensity: 0.85,
    alphaMap,
    metalness: 0.04,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  const hMap = loadKTX2Texture(
    '/assets/textures/snow/asphalt_snow_diff_1k.ktx2',
    '/assets/textures/snow/asphalt_snow_diff_1k.jpg',
    { isColor: true, repeatX: 1, repeatY: 72 },
    (t) => { mat.map = t; mat.needsUpdate = true; }
  );
  const hNor = loadKTX2Texture(
    '/assets/textures/snow/asphalt_snow_nor_1k.ktx2',
    '/assets/textures/snow/asphalt_snow_nor_1k.jpg',
    { isColor: false, isNormal: true, repeatX: 1, repeatY: 72 },
    (t) => { mat.normalMap = t; mat.needsUpdate = true; }
  );
  const hRough = loadKTX2Texture(
    '/assets/textures/snow/asphalt_snow_rough_1k.ktx2',
    '/assets/textures/snow/asphalt_snow_rough_1k.jpg',
    { isColor: false, repeatX: 1, repeatY: 72 },
    (t) => { mat.roughnessMap = t; mat.needsUpdate = true; }
  );
  const hAo = loadKTX2Texture(
    '/assets/textures/snow/asphalt_snow_ao_1k.ktx2',
    '/assets/textures/snow/asphalt_snow_ao_1k.jpg',
    { isColor: false, repeatX: 1, repeatY: 72 },
    (t) => { mat.aoMap = t; mat.needsUpdate = true; }
  );

  mat.map = hMap.placeholder;
  mat.normalMap = hNor.placeholder;
  mat.roughnessMap = hRough.placeholder;
  mat.aoMap = hAo.placeholder;

  return {
    material: mat,
    dispose: () => {
      hMap.dispose();
      hNor.dispose();
      hRough.dispose();
      hAo.dispose();
      alphaMap.dispose();
      mat.dispose();
    },
  };
}

/** Radial soft-edge alphaMap for organic cracked ice patches */
function createRadialIceAlphaMap(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, size * 0.22, size / 2, size / 2, size * 0.49);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.68, '#d8d8d8');
  grad.addColorStop(0.88, '#555555');
  grad.addColorStop(1, '#000000');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.needsUpdate = true;
  return tex;
}

/** Creates a realistic snow-dusted evergreen spruce cross-card texture for distant LOD1 pines (zero cones!) */
function createSnowPineCardTexture(): THREE.CanvasTexture {
  const w = 128;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, w, h);

  // Dark weathered pine trunk
  ctx.fillStyle = '#3b281c';
  ctx.fillRect(w * 0.45, h * 0.74, w * 0.1, h * 0.26);

  // Layered organic spruce bough tiers with snow-dusted upper needles
  const tiers = 9;
  for (let i = 0; i < tiers; i++) {
    const t = i / (tiers - 1);
    const yTop = h * (0.04 + t * 0.68);
    const tierH = h * (0.14 + t * 0.05);
    const halfW = w * (0.10 + t * 0.36);

    // Deep alpine spruce needles
    ctx.fillStyle = i % 2 === 0 ? '#1b382a' : '#234635';
    ctx.beginPath();
    ctx.moveTo(w * 0.5, yTop);
    ctx.lineTo(w * 0.5 - halfW, yTop + tierH);
    ctx.lineTo(w * 0.5 - halfW * 0.35, yTop + tierH * 0.82);
    ctx.lineTo(w * 0.5, yTop + tierH * 1.04);
    ctx.lineTo(w * 0.5 + halfW * 0.35, yTop + tierH * 0.82);
    ctx.lineTo(w * 0.5 + halfW, yTop + tierH);
    ctx.closePath();
    ctx.fill();

    // Snow dusting on upper bough ridges
    ctx.fillStyle = 'rgba(226, 240, 252, 0.78)';
    ctx.beginPath();
    ctx.moveTo(w * 0.5, yTop);
    ctx.lineTo(w * 0.5 - halfW * 0.72, yTop + tierH * 0.48);
    ctx.lineTo(w * 0.5, yTop + tierH * 0.32);
    ctx.lineTo(w * 0.5 + halfW * 0.72, yTop + tierH * 0.48);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** High-visibility red/white striped alpine road-edge marker pole texture */
function createSnowPoleTextures(): {
  map: THREE.CanvasTexture;
  roughnessMap: THREE.CanvasTexture;
} {
  const w = 64;
  const h = 256;
  const colC = document.createElement('canvas');
  colC.width = w;
  colC.height = h;
  const ctx = colC.getContext('2d')!;

  const rC = document.createElement('canvas');
  rC.width = w;
  rC.height = h;
  const rCtx = rC.getContext('2d')!;

  // Painted aluminum lower shaft + alternating high-vis alpine orange-red & reflective white bands
  ctx.fillStyle = '#334155';
  ctx.fillRect(0, 0, w, h);
  rCtx.fillStyle = '#a8a8a8';
  rCtx.fillRect(0, 0, w, h);

  const bands = [
    { y: 0, h: 42, col: '#dc2626', r: '#4a4a4a' },
    { y: 42, h: 36, col: '#f8fafc', r: '#282828' },
    { y: 78, h: 42, col: '#dc2626', r: '#4a4a4a' },
    { y: 120, h: 36, col: '#f8fafc', r: '#282828' },
    { y: 156, h: 36, col: '#dc2626', r: '#4a4a4a' },
  ];
  for (const b of bands) {
    ctx.fillStyle = b.col;
    ctx.fillRect(0, b.y, w, b.h);
    rCtx.fillStyle = b.r;
    rCtx.fillRect(0, b.y, w, b.h);
  }

  const map = new THREE.CanvasTexture(colC);
  map.colorSpace = THREE.SRGBColorSpace;
  map.needsUpdate = true;

  const roughnessMap = new THREE.CanvasTexture(rC);
  roughnessMap.needsUpdate = true;
  return { map, roughnessMap };
}

export const SNOW_MAP_CONFIG: MapConfig = {
  id: 'snow',
  name: 'Alpine Frost',
  subtitle: 'Mountain Pass & Low-Grip Ice Circuit',
  badge: 'Snow Rally',
  accentColor: '#38bdf8',
  available: true,
  track: {
    controlPoints: SNOW_CONTROL_POINTS,
    roadWidth: 18,
    checkpointCount: 12,
    boostPadTs: [0.05, 0.32, 0.56, 0.78],
    gateTheme: 'alpine',
    terrainSize: 820,
    terrainSegs: 128,
    terrainCenter: [-75, 5],
    limits: SNOW_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Frostbite', vehicleId: 'frost-rally', t: 0.995, lane: 3.4, speed: 44 },
      { id: 'ai-2', name: 'Avalanche', vehicleId: 'glacier-truck', t: 0.977, lane: 3.4, speed: 40 },
      { id: 'ai-3', name: 'Blizzard', vehicleId: 'polar-subie', t: 0.968, lane: -3.4, speed: 42 },
    ],
    sampleGroundHeight: (x, z, roadY, dist, roadWidth) => {
      // Sculpted alpine mountain-pass terrain:
      // 1) Low roadside snowbanks right past the shoulder
      // 2) Sharp ridged alpine peaks & towering outer mountain amphitheater
      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) return roadY;

      const bankT = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 14);
      const snowBank = Math.sin(Math.min(1, (dist - halfRoad) / 22) * Math.PI) * 1.15;

      const r1 = 1.0 - Math.abs(Math.sin(x * 0.011 + z * 0.009 + Math.cos(z * 0.007) * 1.3));
      const r2 = 1.0 - Math.abs(Math.sin(x * 0.023 - z * 0.019 + 1.1));
      const ridge = Math.pow(r1, 1.8) * 16.5 + Math.pow(r2, 1.6) * 6.5 - 3.2;

      const outerPeaks =
        Math.max(0, (dist - 88) * 0.24) * (0.75 + 0.55 * r1);
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad + 6, halfRoad + 38);
      return THREE.MathUtils.lerp(roadY + snowBank * bankT, roadY + ridge + outerPeaks, blend);
    },
    surfaceZones: buildSnowIceZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/horn_koppe_snow_1k.hdr',
    backgroundIntensity: 0.96,
    fogColor: '#b7d4ec',
    fogDensity: 0.00175,
    envIntensity: { low: 0.54, medium: 0.64, high: 0.74 },
  },
  lighting: {
    hemiSky: '#cfe8ff',
    hemiGround: '#5b7694',
    hemiIntensity: 0.64,
    sunColor: '#eef6ff',
    sunIntensity: 2.9,
    exposure: 0.90,
    enableLightShafts: true,
    colorGrade: {
      exposure: 1.0,
      contrast: 1.05,
      saturation: 1.08,
      vignette: 0.19,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
      shadowTint: [0.86, 0.94, 1.09],
      highlightTint: [0.98, 1.01, 1.05],
    },
  },
  ground: {
    terrainFriction: 0.92,
    terrainRestitution: 0.04,
    createTerrainMaterial: () => createBlendedSnowTerrainMaterial(),
    createRoadMaterial: () => createPhotoscannedSnowRoadMaterial(),
    tireTrackColor: '#6f859c',
  },
  scenery: {
    build: buildSnowScenery,
  },
  weather: {
    dustColor: '#edf6ff',
    driftColor: '#ffffff',
    ambientMoteColor: '#ffffff',
    ambientMoteMode: 'snow',
  },
  grip: {
    roadGripMultiplier: 0.92,
  },
  sounds: {
    surfaceType: 'snow',
    skidBaseFreq: 1150,
    skidQ: 0.9,
  },
  cars: {
    allowedVehicleIds: ['frost-rally', 'glacier-truck', 'polar-subie'],
    defaultVehicleId: 'frost-rally',
  },
};

function buildSnowScenery(ctx: MapSceneryContext): MapSceneryResult {
  const {
    group,
    curve,
    roadWidth,
    terrainCenter,
    limitsConfig,
    maxShoulder,
    getTrackLimitsAt,
    getClosestSample,
    sampleGroundHeight,
    addCylinderCollider,
    trackDisposable,
  } = ctx;

  let disposed = false;
  const localDisposables: { dispose: () => void }[] = [];
  const own = <T extends { dispose: () => void }>(r: T): T => {
    localDisposables.push(r);
    trackDisposable(r);
    return r;
  };

  const up = new THREE.Vector3(0, 1, 0);
  const roadHalfWidth = roadWidth * 0.5;
  const [centerX, centerZ] = terrainCenter;

  // 1. Photoscanned Cracked Ice Patches (ambientCG Ice003 CC0, KTX2 compressed: Color, Normal, Roughness, AO)
  const iceAlpha = own(createRadialIceAlphaMap());
  const iceMat = own(new THREE.MeshPhysicalMaterial({
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughness: 0.44,
    aoMapIntensity: 0.55,
    alphaMap: iceAlpha,
    color: '#d8f1ff',
    metalness: 0.06,
    clearcoat: 1.0,
    clearcoatRoughness: 0.08,
    transparent: true,
    opacity: 0.88,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  }));

  const hIceDiff = own(loadKTX2Texture(
    '/assets/textures/snow/ice_003_diff_1k.ktx2',
    '/assets/textures/snow/ice_003_diff_1k.jpg',
    { isColor: true, repeatX: 2.4, repeatY: 2.4 },
    (t) => { iceMat.map = t; iceMat.needsUpdate = true; }
  ));
  const hIceNor = own(loadKTX2Texture(
    '/assets/textures/snow/ice_003_nor_1k.ktx2',
    '/assets/textures/snow/ice_003_nor_1k.jpg',
    { isColor: false, isNormal: true, repeatX: 2.4, repeatY: 2.4 },
    (t) => { iceMat.normalMap = t; iceMat.needsUpdate = true; }
  ));
  const hIceRough = own(loadKTX2Texture(
    '/assets/textures/snow/ice_003_rough_1k.ktx2',
    '/assets/textures/snow/ice_003_rough_1k.jpg',
    { isColor: false, repeatX: 2.4, repeatY: 2.4 },
    (t) => { iceMat.roughnessMap = t; iceMat.needsUpdate = true; }
  ));
  const hIceAo = own(loadKTX2Texture(
    '/assets/textures/snow/ice_003_ao_1k.ktx2',
    '/assets/textures/snow/ice_003_ao_1k.jpg',
    { isColor: false, repeatX: 2.4, repeatY: 2.4 },
    (t) => { iceMat.aoMap = t; iceMat.needsUpdate = true; }
  ));
  iceMat.map = hIceDiff.placeholder;
  iceMat.normalMap = hIceNor.placeholder;
  iceMat.roughnessMap = hIceRough.placeholder;
  iceMat.aoMap = hIceAo.placeholder;
  const iceGeo = own(new THREE.CircleGeometry(10.2, 28));
  iceGeo.rotateX(-Math.PI / 2);
  ensureAOChannel(iceGeo);

  for (const t of ICE_PATCH_TS) {
    const pt = curve.getPointAt(t);
    const ice = new THREE.Mesh(iceGeo, iceMat);
    ice.position.set(pt.x, pt.y + 0.13, pt.z);
    ice.scale.set(0.84, 1, 1.25);
    ice.renderOrder = 1;
    group.add(ice);
  }

  // 2. Instanced Snow-Dusted Pine Trees + Frosted Alpine Boulders (4 draw calls total!)
  const seededRand = mulberry32(90210);
  const minTrackCorridor =
    roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + 2.4;

  const pineMatrices: THREE.Matrix4[] = [];
  const pinePositions: { x: number; z: number }[] = [];
  const rockMatrices: THREE.Matrix4[] = [];
  const rockPositions: { x: number; z: number }[] = [];
  const dummy = new THREE.Object3D();

  for (let i = 0; i < 210; i++) {
    const rx = centerX + (seededRand() - 0.5) * 520;
    const rz = centerZ + (seededRand() - 0.5) * 480;
    const { dist } = getClosestSample(rx, rz);

    if (seededRand() < 0.76) {
      // Pine tree
      if (dist < minTrackCorridor + 1.8) continue;
      const ry = sampleGroundHeight(rx, rz);
      const s = 0.85 + seededRand() * 0.95;
      dummy.position.set(rx, ry - 0.25, rz);
      dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      pineMatrices.push(dummy.matrix.clone());
      pinePositions.push({ x: rx, z: rz });
      addCylinderCollider(rx, ry + 3.2 * s, rz, 3.2 * s, 0.55 * s, 'tree');
    } else {
      // Frosted alpine boulder
      const s = 1.3 + seededRand() * 3.0;
      const sx = s * (1.1 + seededRand() * 0.3);
      const sy = s * (0.65 + seededRand() * 0.35);
      const sz = s * (1.0 + seededRand() * 0.25);
      const visualRadius = Math.max(sx, sz) * 1.08;
      if (dist < minTrackCorridor + visualRadius) continue;

      const ry = sampleGroundHeight(rx, rz);
      dummy.position.set(rx, ry + sy * 0.2, rz);
      dummy.rotation.set(seededRand() * 0.3, seededRand() * Math.PI * 2, seededRand() * 0.3);
      dummy.scale.set(sx, sy, sz);
      dummy.updateMatrix();
      rockMatrices.push(dummy.matrix.clone());
      rockPositions.push({ x: rx, z: rz });
      addCylinderCollider(rx, ry + sy * 0.5, rz, sy * 0.75, visualRadius * 0.92, 'rock');
    }
  }

  // GPU Instanced 2-Tier LOD for Pine Trees (zero cone trees!):
  // - LOD0 (< 85m): full-detail CC-BY pine_tree.glb (castShadow: true, zero SSS)
  // - LOD1 (>= 85m): 6-tri textured snow-dusted spruce cross-card (1 draw call, castShadow: false)
  let pineLod0Meshes: THREE.InstancedMesh[] = [];
  let pineLod1Mesh: THREE.InstancedMesh | null = null;
  if (pineMatrices.length > 0) {
    const cardA = new THREE.PlaneGeometry(6.2, 13.5);
    cardA.translate(0, 6.75, 0);
    const cardB = new THREE.PlaneGeometry(6.2, 13.5);
    cardB.rotateY(Math.PI / 3);
    cardB.translate(0, 6.75, 0);
    const cardC = new THREE.PlaneGeometry(6.2, 13.5);
    cardC.rotateY(-Math.PI / 3);
    cardC.translate(0, 6.75, 0);
    const lod1Geo = own(mergeGeometries([cardA, cardB, cardC], false)!);
    cardA.dispose();
    cardB.dispose();
    cardC.dispose();

    const pineCardTex = own(createSnowPineCardTexture());
    const lod1Mat = own(new THREE.MeshStandardMaterial({
      map: pineCardTex,
      alphaTest: 0.35,
      side: THREE.DoubleSide,
      roughness: 0.88,
      metalness: 0.02,
    }));
    applySubsurfaceScattering(lod1Mat, '#6ee7b7', 0.36, 0.22);
    pineLod1Mesh = new THREE.InstancedMesh(lod1Geo, lod1Mat, pineMatrices.length);
    pineLod1Mesh.frustumCulled = false;
    pineLod1Mesh.castShadow = false;
    pineLod1Mesh.receiveShadow = true;
    pineLod1Mesh.count = 0;
    group.add(pineLod1Mesh);

    mountInstancedGLBProp(
      '/assets/props/pine_tree.glb',
      group,
      pineMatrices,
      {
        targetHeight: 13.5,
        castShadow: true,
        receiveShadow: true,
        foliageSssColor: '#6ee7b7',
        onMounted: (meshes) => {
          pineLod0Meshes = meshes;
        },
      },
      () => disposed,
      own
    );
  }

  // GPU Instanced 2-Tier LOD for Frosted Alpine Boulders:
  // - LOD0 (< 110m): subdivided rock mesh (320 tris, castShadow: true)
  // - LOD1 (>= 110m): low-poly rock mesh (20 tris, castShadow: false) sharing same KTX2 PBR material
  let rockLod0Mesh: THREE.InstancedMesh | null = null;
  let rockLod1Mesh: THREE.InstancedMesh | null = null;
  if (rockMatrices.length > 0) {
    const buildRockGeo = (detail: number) => {
      const raw = new THREE.IcosahedronGeometry(1.0, detail);
      const geo = own(mergeVertices(raw, 1e-4));
      raw.dispose();
      const pos = geo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const n = Math.sin(x * 2.1 + 17) * Math.cos(z * 1.9 - 9) * 0.22;
        pos.setXYZ(i, x * (1 + n), y * (1 + n * 0.6), z * (1 + n));
      }
      geo.computeVertexNormals();
      ensureAOChannel(geo);
      return geo;
    };

    const rockGeoLod0 = buildRockGeo(2);
    const rockGeoLod1 = buildRockGeo(0);

    // Photoscanned Poly Haven rock_face_03 (KTX2 compressed: Color, Normal, Roughness, AO) + snow-dusted tops
    const rockMat = own(new THREE.MeshStandardMaterial({
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughness: 1.0,
      aoMapIntensity: 0.9,
      metalness: 0.04,
    }));
    const hRockDiff = own(loadKTX2Texture(
      '/assets/textures/snow/rock_face_03_diff_1k.ktx2',
      '/assets/textures/snow/rock_face_03_diff_1k.jpg',
      { isColor: true, repeatX: 2, repeatY: 2 },
      (t) => { rockMat.map = t; rockMat.needsUpdate = true; }
    ));
    const hRockNor = own(loadKTX2Texture(
      '/assets/textures/snow/rock_face_03_nor_1k.ktx2',
      '/assets/textures/snow/rock_face_03_nor_1k.jpg',
      { isColor: false, isNormal: true, repeatX: 2, repeatY: 2 },
      (t) => { rockMat.normalMap = t; rockMat.needsUpdate = true; }
    ));
    const hRockRough = own(loadKTX2Texture(
      '/assets/textures/snow/rock_face_03_rough_1k.ktx2',
      '/assets/textures/snow/rock_face_03_rough_1k.jpg',
      { isColor: false, repeatX: 2, repeatY: 2 },
      (t) => { rockMat.roughnessMap = t; rockMat.needsUpdate = true; }
    ));
    const hRockAo = own(loadKTX2Texture(
      '/assets/textures/snow/rock_face_03_ao_1k.ktx2',
      '/assets/textures/snow/rock_face_03_ao_1k.jpg',
      { isColor: false, repeatX: 2, repeatY: 2 },
      (t) => { rockMat.aoMap = t; rockMat.needsUpdate = true; }
    ));
    rockMat.map = hRockDiff.placeholder;
    rockMat.normalMap = hRockNor.placeholder;
    rockMat.roughnessMap = hRockRough.placeholder;
    rockMat.aoMap = hRockAo.placeholder;

    rockMat.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRockWorldNormal;`
        )
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
          #ifdef USE_INSTANCING
            vRockWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
          #else
            vRockWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
          #endif`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vRockWorldNormal;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          float snowCap = smoothstep(0.54, 0.86, normalize(vRockWorldNormal).y);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.91, 0.96), snowCap * 0.72);`
        );
    };
    rockMat.needsUpdate = true;

    rockLod0Mesh = new THREE.InstancedMesh(rockGeoLod0, rockMat, rockMatrices.length);
    rockLod0Mesh.frustumCulled = false;
    rockLod0Mesh.castShadow = true;
    rockLod0Mesh.receiveShadow = true;
    rockMatrices.forEach((m, idx) => rockLod0Mesh!.setMatrixAt(idx, m));
    rockLod0Mesh.instanceMatrix.needsUpdate = true;
    group.add(rockLod0Mesh);

    rockLod1Mesh = new THREE.InstancedMesh(rockGeoLod1, rockMat, rockMatrices.length);
    rockLod1Mesh.frustumCulled = false;
    rockLod1Mesh.castShadow = false;
    rockLod1Mesh.receiveShadow = true;
    rockLod1Mesh.count = 0;
    group.add(rockLod1Mesh);
  }

  // 3. Alpine Red/White Reflective Snow-Pole Markers along outer shoulders
  const poleCount = 56;
  const poleGeo = own(new THREE.CylinderGeometry(0.065, 0.075, 2.6, 8));
  const poleTex = createSnowPoleTextures();
  own(poleTex.map);
  own(poleTex.roughnessMap);
  const poleMat = own(new THREE.MeshStandardMaterial({
    map: poleTex.map,
    roughnessMap: poleTex.roughnessMap,
    roughness: 1.0,
    metalness: 0.35,
  }));
  const poleInst = new THREE.InstancedMesh(poleGeo, poleMat, poleCount);
  poleInst.frustumCulled = false;
  for (let i = 0; i < poleCount; i++) {
    const t = i / poleCount;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const side = i % 2 === 0 ? 1 : -1;
    const lim = getTrackLimitsAt(t);
    const p = pt.clone().addScaledVector(right, side * (lim.offTrackRadius + 0.7));
    dummy.position.set(p.x, sampleGroundHeight(p.x, p.z) + 1.3, p.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(1);
    dummy.updateMatrix();
    poleInst.setMatrixAt(i, dummy.matrix);
  }
  poleInst.instanceMatrix.needsUpdate = true;
  group.add(poleInst);

  // 4. Unique Alpine Landmarks: Real CC-BY Instanced Wooden Mountain Lodges (wooden_barn.glb + snow-capped roofs)
  const chaletTimberMat = own(new THREE.MeshStandardMaterial({ color: '#6b442a', roughness: 0.86, metalness: 0.04 }));
  const lodgeMatrices: THREE.Matrix4[] = [];
  const chaletPlacements: { t: number; side: number; offset: number }[] = [
    { t: 0.02, side: 1, offset: 32 },   // Start Village Alpine Lodge
    { t: 0.34, side: -1, offset: 30 },  // Summit Overlook Lodge
    { t: 0.74, side: 1, offset: 32 },   // Glacier Valley Lodge
  ];

  for (const cp of chaletPlacements) {
    const pt = curve.getPointAt(cp.t);
    const tan = curve.getTangentAt(cp.t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(cp.t);
    const pos = pt.clone().addScaledVector(right, cp.side * Math.max(cp.offset, lim.rockClearanceRadius + 12));
    const check = getClosestSample(pos.x, pos.z);
    if (check.dist < check.sample.limits.rockClearanceRadius + 8.5) continue;

    const gy = sampleGroundHeight(pos.x, pos.z);
    const yaw = Math.atan2(pt.x - pos.x, pt.z - pos.z);
    dummy.position.set(pos.x, gy - 0.35, pos.z);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.setScalar(1.0);
    dummy.updateMatrix();
    lodgeMatrices.push(dummy.matrix.clone());
    ctx.addBoxCollider(pos.x, gy + 3.2, pos.z, 5.8, 3.8, 4.4, yaw, 'building');
  }

  if (lodgeMatrices.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/wooden_barn.glb',
      group,
      lodgeMatrices,
      {
        targetHeight: 8.6,
        castShadow: true,
        receiveShadow: true,
        snowCapRoof: true,
      },
      () => disposed,
      own
    );
  }

  // 5. Unique Alpine Landmark: Ski-Lift Pylons, Overhead Cables & Gondola Cabins climbing the Summit slope
  const pylonSteelMat = own(new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.45, metalness: 0.72 }));
  const cableMat = own(new THREE.LineBasicMaterial({ color: '#1e293b' }));
  const gondolaMat = own(new THREE.MeshStandardMaterial({ color: '#dc2626', roughness: 0.35, metalness: 0.3 }));
  const gondolaGlassMat = own(new THREE.MeshStandardMaterial({ color: '#bae6fd', roughness: 0.15, metalness: 0.2 }));

  const pylonPostGeo = own(new THREE.CylinderGeometry(0.24, 0.38, 15.0, 6));
  const pylonArmGeo = own(new THREE.BoxGeometry(6.8, 0.36, 0.42));
  const gondolaBodyGeo = own(new THREE.BoxGeometry(1.8, 1.9, 2.2));
  const gondolaWinGeo = own(new THREE.BoxGeometry(1.86, 0.72, 1.7));

  const pylonCoords: [number, number][] = [
    [-55, -75],
    [-115, -110],
    [-175, -135],
    [-235, -165],
    [-290, -195],
  ];
  const validPylonTopsL: THREE.Vector3[] = [];
  const validPylonTopsR: THREE.Vector3[] = [];

  for (const [px, pz] of pylonCoords) {
    const check = getClosestSample(px, pz);
    if (check.dist < check.sample.limits.rockClearanceRadius + 10) continue;
    const py = sampleGroundHeight(px, pz);
    const pylon = new THREE.Group();

    const post = new THREE.Mesh(pylonPostGeo, pylonSteelMat);
    post.position.y = 7.3;
    post.castShadow = true;

    const arm = new THREE.Mesh(pylonArmGeo, pylonSteelMat);
    arm.position.y = 14.4;
    arm.castShadow = true;

    pylon.add(post, arm);
    pylon.position.set(px, py - 0.3, pz);
    pylon.rotation.y = 0.48;
    group.add(pylon);
    addCylinderCollider(px, py + 4.0, pz, 4.0, 0.7, 'barrier');

    const armDir = new THREE.Vector3(Math.cos(0.48), 0, -Math.sin(0.48));
    validPylonTopsL.push(new THREE.Vector3(px, py + 14.1, pz).addScaledVector(armDir, -3.0));
    validPylonTopsR.push(new THREE.Vector3(px, py + 14.1, pz).addScaledVector(armDir, 3.0));
  }

  if (validPylonTopsL.length >= 2) {
    const cableGeoL = own(new THREE.BufferGeometry().setFromPoints(validPylonTopsL));
    const cableGeoR = own(new THREE.BufferGeometry().setFromPoints(validPylonTopsR));
    group.add(new THREE.Line(cableGeoL, cableMat));
    group.add(new THREE.Line(cableGeoR, cableMat));

    // Suspended alpine-red gondola cabins between ski-lift towers
    for (let i = 0; i < validPylonTopsL.length - 1; i++) {
      const midL = validPylonTopsL[i].clone().lerp(validPylonTopsL[i + 1], 0.45);
      midL.y -= 2.2;
      const cab = new THREE.Group();
      cab.add(new THREE.Mesh(gondolaBodyGeo, gondolaMat));
      const win = new THREE.Mesh(gondolaWinGeo, gondolaGlassMat);
      win.position.y = 0.25;
      cab.add(win);
      cab.position.copy(midL);
      cab.rotation.y = 0.48;
      group.add(cab);
    }
  }

  // 6. Timber Corner Guardrails on sharp Summit & Hairpin bends (strictly outside off-track shoulder)
  const railMatrices: THREE.Matrix4[] = [];
  const railSamples = 96;
  for (let i = 0; i < railSamples; i++) {
    const t = i / railSamples;
    const lim = getTrackLimitsAt(t);
    if (lim.cornerFactor < 0.36) continue;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const tanNext = curve.getTangentAt((t + 0.015) % 1).normalize();
    const crossY = tan.x * tanNext.z - tan.z * tanNext.x;
    const outerSide = crossY >= 0 ? -1 : 1;
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const p = pt.clone().addScaledVector(right, outerSide * (lim.rockClearanceRadius + 1.1));
    const check = getClosestSample(p.x, p.z);
    if (check.dist < check.sample.limits.rockClearanceRadius + 0.5) continue;

    const gy = sampleGroundHeight(p.x, p.z);
    const railYaw = Math.atan2(tan.x, tan.z);
    dummy.position.set(p.x, gy + 0.6, p.z);
    dummy.rotation.set(0, railYaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    railMatrices.push(dummy.matrix.clone());
    ctx.addBoxCollider(p.x, gy + 0.6, p.z, 0.25, 0.6, 2.4, railYaw, 'barrier');
  }
  if (railMatrices.length > 0) {
    const railGeo = own(new THREE.BoxGeometry(0.28, 0.95, 4.8));
    const railInst = new THREE.InstancedMesh(railGeo, chaletTimberMat, railMatrices.length);
    railInst.frustumCulled = false;
    railInst.castShadow = true;
    railInst.receiveShadow = true;
    railMatrices.forEach((m, idx) => railInst.setMatrixAt(idx, m));
    railInst.instanceMatrix.needsUpdate = true;
    group.add(railInst);
  }

  // 7. Cheap Fake Alpine Light Shafts (5 additive cool-blue sunbeams, disabled automatically on Low)
  const lightShafts: THREE.Mesh[] = [];
  const shaftMat = own(createVolumetricShaftMaterial('#cce8ff', 0.13));
  const shaftGeo = own(new THREE.CylinderGeometry(4.5, 13.5, 92, 12, 1, true));
  const shaftTs = [0.04, 0.24, 0.42, 0.64, 0.84];
  for (let i = 0; i < shaftTs.length; i++) {
    const pt = curve.getPointAt(shaftTs[i]);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    const side = i % 2 === 0 ? 1 : -1;
    shaft.position.set(pt.x + side * 26, pt.y + 34, pt.z - 18);
    shaft.renderOrder = 3;
    group.add(shaft);
    lightShafts.push(shaft);
  }

  // 8. Planar Reflection: Frozen Glacial Mirror Lake in the open south valley (auto-disabled on Low for 60 FPS)
  const lakeX = -70;
  const lakeZ = 105;
  const lakeY = sampleGroundHeight(lakeX, lakeZ) + 0.35;
  const lakeGeo = own(new THREE.CircleGeometry(22, 32));
  const lakeReflector = new Reflector(lakeGeo, {
    clipBias: 0.003,
    textureWidth: 256,
    textureHeight: 256,
    color: 0xa8d8f0,
  });
  lakeReflector.rotation.x = -Math.PI / 2;
  lakeReflector.position.set(lakeX, lakeY, lakeZ);
  group.add(lakeReflector);
  localDisposables.push({ dispose: () => lakeReflector.dispose() });

  const lakeFallbackMat = own(new THREE.MeshPhysicalMaterial({
    color: '#93c5fd',
    roughness: 0.08,
    metalness: 0.15,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.82,
  }));
  const lakeFallback = new THREE.Mesh(lakeGeo, lakeFallbackMat);
  lakeFallback.rotation.x = -Math.PI / 2;
  lakeFallback.position.set(lakeX, lakeY, lakeZ);
  lakeFallback.visible = false;
  group.add(lakeFallback);

  // Animated glacial water caustics overlay (1 draw call, zero FPS overhead)
  const lakeCausticsMat = own(createWaterCausticsMaterial());
  lakeCausticsMat.uniforms.uColor.value.set('#7dd3fc');
  const lakeCaustics = new THREE.Mesh(lakeGeo, lakeCausticsMat);
  lakeCaustics.rotation.x = -Math.PI / 2;
  lakeCaustics.position.set(lakeX, lakeY + 0.06, lakeZ);
  lakeCaustics.renderOrder = 2;
  group.add(lakeCaustics);

  let lastLodUpdateSec = -1;
  const PINE_LOD_DIST_SQ = 85 * 85;
  const ROCK_LOD_DIST_SQ = 80 * 80;

  return {
    lightShafts,
    setPlanarReflectionsEnabled: (enabled: boolean) => {
      lakeReflector.visible = enabled;
      lakeFallback.visible = !enabled;
    },
    updateShaders: (timeSec: number, cameraPos?: THREE.Vector3) => {
      shaftMat.uniforms.uTime.value = timeSec;
      lakeCausticsMat.uniforms.uTime.value = timeSec;

      // Partition instanced pines & boulders into LOD0 (near) vs LOD1 (far) every 0.25s
      if (cameraPos && timeSec - lastLodUpdateSec >= 0.25) {
        lastLodUpdateSec = timeSec;
        const cx = cameraPos.x;
        const cz = cameraPos.z;

        if (pineLod0Meshes.length > 0 && pineLod1Mesh) {
          let nearIdx = 0;
          let farIdx = 0;
          for (let i = 0; i < pinePositions.length; i++) {
            const dx = pinePositions[i].x - cx;
            const dz = pinePositions[i].z - cz;
            if (dx * dx + dz * dz < PINE_LOD_DIST_SQ) {
              const mtx = pineMatrices[i];
              for (let m = 0; m < pineLod0Meshes.length; m++) {
                pineLod0Meshes[m].setMatrixAt(nearIdx, mtx);
              }
              nearIdx++;
            } else {
              pineLod1Mesh.setMatrixAt(farIdx++, pineMatrices[i]);
            }
          }
          for (let m = 0; m < pineLod0Meshes.length; m++) {
            pineLod0Meshes[m].count = nearIdx;
            pineLod0Meshes[m].instanceMatrix.needsUpdate = true;
          }
          pineLod1Mesh.count = farIdx;
          pineLod1Mesh.instanceMatrix.needsUpdate = true;
        }

        if (rockLod0Mesh && rockLod1Mesh) {
          let nearIdx = 0;
          let farIdx = 0;
          for (let i = 0; i < rockPositions.length; i++) {
            const dx = rockPositions[i].x - cx;
            const dz = rockPositions[i].z - cz;
            if (dx * dx + dz * dz < ROCK_LOD_DIST_SQ) {
              rockLod0Mesh.setMatrixAt(nearIdx++, rockMatrices[i]);
            } else {
              rockLod1Mesh.setMatrixAt(farIdx++, rockMatrices[i]);
            }
          }
          rockLod0Mesh.count = nearIdx;
          rockLod0Mesh.instanceMatrix.needsUpdate = true;
          rockLod1Mesh.count = farIdx;
          rockLod1Mesh.instanceMatrix.needsUpdate = true;
        }
      }
    },
    dispose: () => {
      disposed = true;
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

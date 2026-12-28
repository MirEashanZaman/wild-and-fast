import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ensureAOChannel } from '../shaders';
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
  [0, 0, 0],
  [5, 1.5, -100],
  [70, 5.5, -175],
  [165, 9.5, -165],
  [230, 11.0, -90],
  [210, 7.5, 5],
  [135, 4.0, 45],
  [175, 5.0, 130],
  [105, 6.5, 195],
  [10, 4.0, 175],
  [-65, 2.0, 115],
  [-55, 0.8, 40],
];

const ICE_PATCH_TS = [0.12, 0.27, 0.43, 0.59, 0.74, 0.89];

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

function loadSnowPBRTexture(
  loader: THREE.TextureLoader,
  url: string,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1
): THREE.Texture {
  const tex = loader.load(url);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = 4;
  if (isColor) {
    tex.colorSpace = THREE.SRGBColorSpace;
  }
  return tex;
}

/**
 * Photoscanned CC0 Snow Terrain Material (Poly Haven):
 * - World-space domain-warped anti-tiling blend of snow_02 + snow_field_aerial + rock_face_03 on steep slopes
 * - Full Color, Normal, Roughness, and Ambient Occlusion blending
 */
function createBlendedSnowTerrainMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const loader = new THREE.TextureLoader();

  const snowADiff = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_02_diff_1k.jpg', true);
  const snowANor = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_02_nor_1k.jpg', false);
  const snowARough = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_02_rough_1k.jpg', false);
  const snowAAo = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_02_ao_1k.jpg', false);

  const snowBDiff = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_field_aerial_diff_1k.jpg', true);
  const snowBNor = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_field_aerial_nor_1k.jpg', false);
  const snowBRough = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_field_aerial_rough_1k.jpg', false);
  const snowBAo = loadSnowPBRTexture(loader, '/assets/textures/snow/snow_field_aerial_ao_1k.jpg', false);

  const rockDiff = loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_diff_1k.jpg', true);
  const rockNor = loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_nor_1k.jpg', false);
  const rockRough = loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_rough_1k.jpg', false);
  const rockAo = loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_ao_1k.jpg', false);

  const allTextures = [
    snowADiff, snowANor, snowARough, snowAAo,
    snowBDiff, snowBNor, snowBRough, snowBAo,
    rockDiff, rockNor, rockRough, rockAo,
  ];

  const mat = new THREE.MeshStandardMaterial({
    map: snowADiff,
    normalMap: snowANor,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: snowARough,
    roughness: 1.0,
    aoMap: snowAAo,
    aoMapIntensity: 0.78,
    metalness: 0.02,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSnowADiff = { value: snowADiff };
    shader.uniforms.uSnowANor = { value: snowANor };
    shader.uniforms.uSnowARough = { value: snowARough };
    shader.uniforms.uSnowAAo = { value: snowAAo };
    shader.uniforms.uSnowBDiff = { value: snowBDiff };
    shader.uniforms.uSnowBNor = { value: snowBNor };
    shader.uniforms.uSnowBRough = { value: snowBRough };
    shader.uniforms.uSnowBAo = { value: snowBAo };
    shader.uniforms.uRockDiff = { value: rockDiff };
    shader.uniforms.uRockNor = { value: rockNor };
    shader.uniforms.uRockRough = { value: rockRough };
    shader.uniforms.uRockAo = { value: rockAo };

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
      for (const tex of allTextures) tex.dispose();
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

/** Photoscanned CC0 Snow-Covered Asphalt Rally Road (Poly Haven asphalt_snow) */
function createPhotoscannedSnowRoadMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const loader = new THREE.TextureLoader();
  const map = loadSnowPBRTexture(loader, '/assets/textures/snow/asphalt_snow_diff_1k.jpg', true, 1, 72);
  const normalMap = loadSnowPBRTexture(loader, '/assets/textures/snow/asphalt_snow_nor_1k.jpg', false, 1, 72);
  const roughnessMap = loadSnowPBRTexture(loader, '/assets/textures/snow/asphalt_snow_rough_1k.jpg', false, 1, 72);
  const aoMap = loadSnowPBRTexture(loader, '/assets/textures/snow/asphalt_snow_ao_1k.jpg', false, 1, 72);
  const alphaMap = createRoadEdgeAlphaMap();

  const mat = new THREE.MeshStandardMaterial({
    map,
    normalMap,
    normalScale: new THREE.Vector2(1.25, 1.25),
    roughnessMap,
    roughness: 1.0,
    aoMap,
    aoMapIntensity: 0.85,
    alphaMap,
    metalness: 0.04,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });

  return {
    material: mat,
    dispose: () => {
      map.dispose();
      normalMap.dispose();
      roughnessMap.dispose();
      aoMap.dispose();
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
    boostPadTs: [0.05, 0.31, 0.54, 0.81],
    terrainSize: 740,
    terrainSegs: 112,
    terrainCenter: [80, 10],
    limits: SNOW_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Frostbite', vehicleId: 'frost-rally', t: 0.995, lane: 3.4, speed: 44 },
      { id: 'ai-2', name: 'Avalanche', vehicleId: 'glacier-truck', t: 0.977, lane: 3.4, speed: 40 },
      { id: 'ai-3', name: 'Blizzard', vehicleId: 'polar-subie', t: 0.968, lane: -3.4, speed: 42 },
    ],
    sampleGroundHeight: (x, z, roadY, dist, roadWidth) => {
      // Alpine mountain slopes & rolling snowdrifts
      const ridge =
        Math.sin(x * 0.014 + z * 0.01) * 7.5 +
        Math.cos(x * 0.022 - z * 0.018) * 4.2 +
        Math.sin(z * 0.008) * 5.0;
      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) return roadY;
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 28);
      const outerPeaks = Math.max(0, (dist - 115) * 0.16);
      return THREE.MathUtils.lerp(roadY, roadY + ridge + outerPeaks, blend);
    },
    surfaceZones: buildSnowIceZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/snowy_hillside_1k.hdr',
    backgroundIntensity: 0.92,
    fogColor: '#c9dff0',
    fogDensity: 0.00145,
    envIntensity: { low: 0.52, medium: 0.62, high: 0.72 },
  },
  lighting: {
    hemiSky: '#e0f2fe',
    hemiGround: '#7d9ab5',
    hemiIntensity: 0.58,
    sunColor: '#fff4e0',
    sunIntensity: 2.65,
    exposure: 0.92,
    enableLightShafts: false,
    colorGrade: {
      exposure: 1.0,
      contrast: 1.03,
      saturation: 1.05,
      vignette: 0.16,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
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

  const loader = new THREE.TextureLoader();

  // 1. Photoscanned Cracked Ice Patches (ambientCG Ice003 CC0: Color, Normal, Roughness, AO + soft radial alpha)
  const iceDiff = own(loadSnowPBRTexture(loader, '/assets/textures/snow/ice_003_diff_1k.jpg', true, 2.4, 2.4));
  const iceNor = own(loadSnowPBRTexture(loader, '/assets/textures/snow/ice_003_nor_1k.jpg', false, 2.4, 2.4));
  const iceRough = own(loadSnowPBRTexture(loader, '/assets/textures/snow/ice_003_rough_1k.jpg', false, 2.4, 2.4));
  const iceAo = own(loadSnowPBRTexture(loader, '/assets/textures/snow/ice_003_ao_1k.jpg', false, 2.4, 2.4));
  const iceAlpha = own(createRadialIceAlphaMap());

  const iceMat = own(new THREE.MeshPhysicalMaterial({
    map: iceDiff,
    normalMap: iceNor,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: iceRough,
    roughness: 0.44,
    aoMap: iceAo,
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
  const rockMatrices: THREE.Matrix4[] = [];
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
      if (s >= 1.6) {
        addCylinderCollider(rx, ry + sy * 0.5, rz, sy * 0.75, visualRadius * 0.92, 'rock');
      }
    }
  }

  // Realistic instanced Pine Trees (no Subsurface Scattering on Snow)
  if (pineMatrices.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/pine_tree.glb',
      group,
      pineMatrices,
      {
        targetHeight: 13.5,
        castShadow: true,
        receiveShadow: true,
      },
      () => disposed,
      own
    );
  }

  if (rockMatrices.length > 0) {
    const raw = new THREE.IcosahedronGeometry(1.0, 2);
    const rockGeo = own(mergeVertices(raw, 1e-4));
    raw.dispose();
    const pos = rockGeo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const n = Math.sin(x * 2.1 + 17) * Math.cos(z * 1.9 - 9) * 0.22;
      pos.setXYZ(i, x * (1 + n), y * (1 + n * 0.6), z * (1 + n));
    }
    rockGeo.computeVertexNormals();
    ensureAOChannel(rockGeo);

    // Photoscanned Poly Haven rock_face_03 (Color, Normal, Roughness, AO) + snow-dusted tops
    const rockDiff = own(loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_diff_1k.jpg', true, 2, 2));
    const rockNor = own(loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_nor_1k.jpg', false, 2, 2));
    const rockRough = own(loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_rough_1k.jpg', false, 2, 2));
    const rockAo = own(loadSnowPBRTexture(loader, '/assets/textures/snow/rock_face_03_ao_1k.jpg', false, 2, 2));

    const rockMat = own(new THREE.MeshStandardMaterial({
      map: rockDiff,
      normalMap: rockNor,
      normalScale: new THREE.Vector2(1.3, 1.3),
      roughnessMap: rockRough,
      roughness: 1.0,
      aoMap: rockAo,
      aoMapIntensity: 0.9,
      metalness: 0.04,
    }));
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

    const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, rockMatrices.length);
    rockInst.castShadow = true;
    rockInst.receiveShadow = true;
    rockMatrices.forEach((m, idx) => rockInst.setMatrixAt(idx, m));
    rockInst.instanceMatrix.needsUpdate = true;
    group.add(rockInst);
  }

  // 3. Alpine Red/White Reflective Snow-Pole Markers along outer shoulders
  const poleCount = 48;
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

  return {
    lightShafts: [],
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

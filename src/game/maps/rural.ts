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

export const RURAL_TRACK_LIMITS: TrackLimitsConfig = {
  carWidthMeters: 2.4,
  shoulderCarWidths: 1.5,
  sharpCornerExtraCarWidths: 1.0,
  cornerCurvatureStart: 0.30,
  cornerCurvatureFull: 0.62,
  shoulderDrag: 0.34,
  offTrackDrag: 1.30,
  offTrackResetSeconds: 3.0,
  rockClearanceBufferMeters: 1.6,
};

const RURAL_CONTROL_POINTS: [number, number, number][] = [
  [0, 0, 0],
  [-8, 0.8, -95],
  [48, 3.2, -165],
  [145, 4.8, -175],
  [215, 2.5, -105],
  [225, 0.5, -10],
  [155, 1.4, 55],
  [195, 3.0, 140],
  [115, 4.2, 195],
  [20, 2.2, 175],
  [-55, 1.0, 120],
  [-65, 0.4, 48],
];

const MUD_PATCH_TS = [0.11, 0.26, 0.44, 0.61, 0.77, 0.91];

function buildRuralMudZones(): SurfaceZone[] {
  const curve = new THREE.CatmullRomCurve3(
    RURAL_CONTROL_POINTS.map(([x, y, z]) => new THREE.Vector3(x, y, z)),
    true,
    'catmullrom',
    0.48
  );
  return MUD_PATCH_TS.map((t) => {
    const pt = curve.getPointAt(t);
    return {
      type: 'mud',
      x: pt.x,
      z: pt.z,
      radius: 10.2,
      gripMultiplier: 0.62,
      extraDrag: 0.68,
    };
  });
}

/** Soft horizontal edge feather alphaMap so photoscanned gravel road blends cleanly into meadow grass */
function createRuralRoadEdgeAlphaMap(): THREE.CanvasTexture {
  const w = 128;
  const h = 4;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(w, h);
  for (let x = 0; x < w; x++) {
    const u = x / (w - 1);
    const edgeT = Math.max(0, Math.min(1, Math.min(u / 0.14, (1 - u) / 0.14)));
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

function createPhotoscannedRuralTerrainMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const mat = new THREE.MeshStandardMaterial({
    color: '#b4c998',
    normalScale: new THREE.Vector2(1.75, 1.75),
    roughness: 1.0,
    aoMapIntensity: 0.88,
    metalness: 0.02,
  });
  const opts = { repeatX: 96, repeatY: 96, anisotropy: 12 };
  const hDiff = loadKTX2Texture('/assets/textures/rural/aerial_grass_rock_diff_1k.ktx2', '', { ...opts, isColor: true }, (t) => { mat.map = t; mat.needsUpdate = true; });
  const hNor = loadKTX2Texture('/assets/textures/rural/aerial_grass_rock_nor_1k.ktx2', '', { ...opts, isColor: false, isNormal: true }, (t) => { mat.normalMap = t; mat.needsUpdate = true; });
  const hRough = loadKTX2Texture('/assets/textures/rural/aerial_grass_rock_rough_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.roughnessMap = t; mat.needsUpdate = true; });
  const hAo = loadKTX2Texture('/assets/textures/rural/aerial_grass_rock_ao_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.aoMap = t; mat.needsUpdate = true; });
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

function createPhotoscannedRuralRoadMaterial(): {
  material: THREE.MeshStandardMaterial;
  dispose: () => void;
} {
  const alphaMap = createRuralRoadEdgeAlphaMap();
  const mat = new THREE.MeshStandardMaterial({
    color: '#c9b497',
    normalScale: new THREE.Vector2(1.85, 1.85),
    roughness: 1.0,
    aoMapIntensity: 0.9,
    metalness: 0.02,
    alphaMap,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const opts = { repeatX: 3, repeatY: 150, anisotropy: 12 };
  const hDiff = loadKTX2Texture('/assets/textures/rural/gravel_road_diff_1k.ktx2', '', { ...opts, isColor: true }, (t) => { mat.map = t; mat.needsUpdate = true; });
  const hNor = loadKTX2Texture('/assets/textures/rural/gravel_road_nor_1k.ktx2', '', { ...opts, isColor: false, isNormal: true }, (t) => { mat.normalMap = t; mat.needsUpdate = true; });
  const hRough = loadKTX2Texture('/assets/textures/rural/gravel_road_rough_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.roughnessMap = t; mat.needsUpdate = true; });
  const hAo = loadKTX2Texture('/assets/textures/rural/gravel_road_ao_1k.ktx2', '', { ...opts, isColor: false }, (t) => { mat.aoMap = t; mat.needsUpdate = true; });
  mat.map = hDiff.placeholder;
  mat.normalMap = hNor.placeholder;
  mat.roughnessMap = hRough.placeholder;
  mat.aoMap = hAo.placeholder;
  return {
    material: mat,
    dispose: () => {
      alphaMap.dispose();
      hDiff.dispose();
      hNor.dispose();
      hRough.dispose();
      hAo.dispose();
      mat.dispose();
    },
  };
}

export const RURAL_MAP_CONFIG: MapConfig = {
  id: 'rural',
  name: 'Redwood Valley',
  subtitle: 'Countryside Dirt, Farmland & Mud',
  badge: 'Rural Dirt',
  accentColor: '#4ade80',
  available: true,
  track: {
    controlPoints: RURAL_CONTROL_POINTS,
    roadWidth: 17.5,
    checkpointCount: 12,
    boostPadTs: [0.05, 0.29, 0.55, 0.82],
    terrainSize: 740,
    terrainSegs: 112,
    terrainCenter: [80, 12],
    limits: RURAL_TRACK_LIMITS,
    aiRivals: [
      { id: 'ai-1', name: 'Buck', vehicleId: 'ranch-pickup', t: 0.995, lane: 3.4, speed: 41 },
      { id: 'ai-2', name: 'Rusty', vehicleId: 'retro-hatch', t: 0.977, lane: 3.4, speed: 43 },
      { id: 'ai-3', name: 'Daisy', vehicleId: 'turbo-hatch', t: 0.968, lane: -3.4, speed: 44 },
    ],
    sampleGroundHeight: (x, z, roadY, dist, roadWidth) => {
      // Gentle rolling farmland hills
      const hills =
        Math.sin(x * 0.011 + z * 0.009) * 5.2 +
        Math.cos(x * 0.019 - z * 0.015) * 2.6;
      const halfRoad = roadWidth * 0.55;
      if (dist <= halfRoad) return roadY;
      const blend = THREE.MathUtils.smoothstep(dist, halfRoad, halfRoad + 26);
      const outerHills = Math.max(0, (dist - 130) * 0.09);
      let h = THREE.MathUtils.lerp(roadY, roadY + hills + outerHills, blend);
      // Carve a natural recessed pond basin around (95, -55) so water sits below the grass bank
      const pd = Math.hypot(x - 95, z - -55);
      if (pd < 27) {
        const bowl = 1.0 - THREE.MathUtils.smoothstep(pd, 13, 27);
        h -= bowl * 2.3;
      }
      return h;
    },
    surfaceZones: buildRuralMudZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/meadow_2_1k.hdr',
    backgroundIntensity: 0.92,
    fogColor: '#c8dfd0',
    fogDensity: 0.00058,
    envIntensity: { low: 0.5, medium: 0.58, high: 0.68 },
  },
  lighting: {
    hemiSky: '#dcfce7',
    hemiGround: '#5c4d35',
    hemiIntensity: 0.52,
    sunColor: '#fff3d6',
    sunIntensity: 3.1,
    exposure: 0.96,
    enableLightShafts: true,
    colorGrade: {
      exposure: 1.02,
      contrast: 1.09,
      saturation: 1.14,
      vignette: 0.16,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
      shadowTint: [0.94, 0.99, 0.96],
      highlightTint: [1.05, 1.02, 0.94],
    },
  },
  ground: {
    terrainFriction: 0.96,
    terrainRestitution: 0.04,
    createTerrainMaterial: createPhotoscannedRuralTerrainMaterial,
    createRoadMaterial: createPhotoscannedRuralRoadMaterial,
    tireTrackColor: '#4a3520',
  },
  scenery: {
    build: buildRuralScenery,
  },
  weather: {
    dustColor: '#9c7b56',
    driftColor: '#6d4e31',
    ambientMoteColor: '#fef3c7',
    ambientMoteMode: 'wind',
  },
  grip: {
    roadGripMultiplier: 0.96,
  },
  sounds: {
    surfaceType: 'mud',
    skidBaseFreq: 620,
    skidQ: 1.1,
  },
  cars: {
    allowedVehicleIds: ['ranch-pickup', 'retro-hatch', 'turbo-hatch'],
    defaultVehicleId: 'ranch-pickup',
  },
};

function buildRuralScenery(ctx: MapSceneryContext): MapSceneryResult {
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
    addBoxCollider,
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
  const dummy = new THREE.Object3D();

  // 1. Dark Glossy Wet Mud Patches on the dirt road
  const mudMat = own(new THREE.MeshPhysicalMaterial({
    color: '#3f2814',
    roughness: 0.16,
    metalness: 0.05,
    clearcoat: 0.85,
    clearcoatRoughness: 0.18,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
  }));
  const mudGeo = own(new THREE.CircleGeometry(9.8, 22));
  mudGeo.rotateX(-Math.PI / 2);

  for (const t of MUD_PATCH_TS) {
    const pt = curve.getPointAt(t);
    const mud = new THREE.Mesh(mudGeo, mudMat);
    mud.position.set(pt.x, pt.y + 0.13, pt.z);
    mud.scale.set(0.84, 1, 1.22);
    mud.renderOrder = 1;
    group.add(mud);
  }

  // 2. Realistic Instanced Wooden Farm Fences along outer pastures (strictly outside rockClearanceRadius)
  const fencePostMats: THREE.Matrix4[] = [];
  const fenceSegs = 88;
  for (let i = 0; i < fenceSegs; i++) {
    const t = i / fenceSegs;
    const pt = curve.getPointAt(t);
    const tan = curve.getTangentAt(t).normalize();
    const right = new THREE.Vector3().crossVectors(tan, up).normalize();
    const lim = getTrackLimitsAt(t);
    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    for (const side of [-1, 1]) {
      if ((i + (side > 0 ? 0 : 1)) % 2 !== 0) continue;
      const fp = pt.clone().addScaledVector(right, side * (lim.rockClearanceRadius + 1.2));
      const fy = sampleGroundHeight(fp.x, fp.z);

      dummy.position.set(fp.x, fy - 0.05, fp.z);
      dummy.quaternion.copy(q);
      dummy.scale.set(1.0, 1.0, 1.4);
      dummy.updateMatrix();
      fencePostMats.push(dummy.matrix.clone());
      addBoxCollider(fp.x, fy + 0.75, fp.z, 0.24, 0.78, 2.2, yaw, 'barrier');
    }
  }

  if (fencePostMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/wooden_fence.glb',
      group,
      fencePostMats,
      {
        targetHeight: 1.55,
        castShadow: true,
        receiveShadow: true,
      },
      () => disposed,
      own
    );
  }

  // 3. Instanced Red Farmhouses/Barns, Golden Hay Bales & Green Countryside Trees
  const seededRand = mulberry32(1988);
  const minTrackCorridor =
    roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + 3.0;

  const barnMats: THREE.Matrix4[] = [];
  const hayMats: THREE.Matrix4[] = [];
  const treeMatrices: THREE.Matrix4[] = [];

  // Place 14 realistic old wooden barns around the rolling fields
  for (let i = 0; i < 36; i++) {
    if (barnMats.length >= 14) break;
    const bx = centerX + (seededRand() - 0.5) * 480;
    const bz = centerZ + (seededRand() - 0.5) * 440;
    const { dist } = getClosestSample(bx, bz);
    if (dist < minTrackCorridor + 14.0) continue;

    const by = sampleGroundHeight(bx, bz);
    const yaw = seededRand() * Math.PI * 2;
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    dummy.position.set(bx, by - 0.15, bz);
    dummy.quaternion.copy(q);
    dummy.scale.setScalar(0.95 + seededRand() * 0.25);
    dummy.updateMatrix();
    barnMats.push(dummy.matrix.clone());

    addBoxCollider(bx, by + 3.6, bz, 5.5, 3.6, 7.5, yaw, 'building');
  }

  // Scatter hay bales & leafy countryside trees
  for (let i = 0; i < 190; i++) {
    const rx = centerX + (seededRand() - 0.5) * 520;
    const rz = centerZ + (seededRand() - 0.5) * 480;
    const { dist } = getClosestSample(rx, rz);
    if (dist < minTrackCorridor + 2.2) continue;
    const ry = sampleGroundHeight(rx, rz);

    if (seededRand() < 0.35) {
      // Realistic stacked hay bale cluster (keep wide clearance from road)
      if (dist < minTrackCorridor + 5.2) continue;
      const hs = 0.65 + seededRand() * 0.22;
      dummy.position.set(rx, ry - 0.08, rz);
      dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
      dummy.scale.setScalar(hs);
      dummy.updateMatrix();
      hayMats.push(dummy.matrix.clone());
      addCylinderCollider(rx, ry + 0.9 * hs, rz, 0.9 * hs, 2.4 * hs, 'rock');
    } else {
      // Leafy countryside oak/maple tree
      const s = 0.85 + seededRand() * 0.9;
      dummy.position.set(rx, ry - 0.15, rz);
      dummy.rotation.set(0, seededRand() * Math.PI * 2, 0);
      dummy.scale.setScalar(s);
      dummy.updateMatrix();
      treeMatrices.push(dummy.matrix.clone());
      addCylinderCollider(rx, ry + 3.0 * s, rz, 3.0 * s, 0.52 * s, 'tree');
    }
  }

  // Realistic instanced Old Wooden Barns (Sketchfab CC-BY 4.0)
  if (barnMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/wooden_barn.glb',
      group,
      barnMats,
      {
        targetHeight: 10.5,
        castShadow: true,
        receiveShadow: true,
      },
      () => disposed,
      own
    );
  }

  // Realistic instanced Hay Bale Stacks (Sketchfab CC-BY 4.0, Meshopt + WebP)
  if (hayMats.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/hay_bales.glb',
      group,
      hayMats,
      {
        targetHeight: 1.35,
        castShadow: true,
        receiveShadow: true,
      },
      () => disposed,
      own
    );
  }

  // Realistic instanced Countryside Oak Trees (Sketchfab CC-BY 4.0, merged to 2 draw calls!)
  if (treeMatrices.length > 0) {
    mountInstancedGLBProp(
      '/assets/props/oak_tree.glb',
      group,
      treeMatrices,
      {
        targetHeight: 12.0,
        castShadow: true,
        receiveShadow: true,
        foliageSssColor: '#a3e635',
      },
      () => disposed,
      own
    );
  }

  // 4. Planar Reflection: Recessed Countryside Farm Pond + Pier, Boat, Boulders & Ferns
  const pondX = 95;
  const pondZ = -55;
  const pondY = sampleGroundHeight(pondX + 24, pondZ) - 0.55;
  const pondGeo = own(new THREE.CircleGeometry(21, 32));
  const pondReflector = new Reflector(pondGeo, {
    clipBias: 0.003,
    textureWidth: 256,
    textureHeight: 256,
    color: 0x5b8a78,
  });
  pondReflector.rotation.x = -Math.PI / 2;
  pondReflector.position.set(pondX, pondY, pondZ);
  group.add(pondReflector);
  localDisposables.push({ dispose: () => pondReflector.dispose() });

  const pondFallbackMat = own(new THREE.MeshPhysicalMaterial({
    color: '#3b7a6b',
    roughness: 0.08,
    metalness: 0.12,
    clearcoat: 1.0,
    transparent: true,
    opacity: 0.85,
  }));
  const pondFallback = new THREE.Mesh(pondGeo, pondFallbackMat);
  pondFallback.rotation.x = -Math.PI / 2;
  pondFallback.position.set(pondX, pondY, pondZ);
  pondFallback.visible = false;
  group.add(pondFallback);

  // Animated sunlit countryside pond water caustics overlay
  const pondCausticsMat = own(createWaterCausticsMaterial());
  pondCausticsMat.uniforms.uColor.value.set('#6ee7b7');
  const pondCaustics = new THREE.Mesh(pondGeo, pondCausticsMat);
  pondCaustics.rotation.x = -Math.PI / 2;
  pondCaustics.position.set(pondX, pondY + 0.06, pondZ);
  pondCaustics.renderOrder = 2;
  group.add(pondCaustics);

  mountWaterShoreline(
    group,
    {
      x: pondX,
      z: pondZ,
      waterY: pondY,
      radius: 20.5,
      boulderCount: 16,
      fernCount: 24,
      includePier: true,
      includeBoat: true,
      fernSssColor: '#84cc16',
      seed: 1991,
      sampleGroundHeight,
      addCylinderCollider,
    },
    () => disposed,
    own
  );

  // 5. Volumetric Golden Meadow Sunbeams (5 additive shafts, auto-disabled on Low)
  const lightShafts: THREE.Mesh[] = [];
  const shaftMat = own(createVolumetricShaftMaterial('#fde68a', 0.14));
  const shaftGeo = own(new THREE.CylinderGeometry(4.5, 14.5, 92, 12, 1, true));
  const shaftTs = [0.05, 0.24, 0.46, 0.66, 0.85];
  for (let i = 0; i < shaftTs.length; i++) {
    const pt = curve.getPointAt(shaftTs[i]);
    const shaft = new THREE.Mesh(shaftGeo, shaftMat);
    const side = i % 2 === 0 ? 1 : -1;
    shaft.position.set(pt.x + side * 26, pt.y + 34, pt.z - 18);
    shaft.rotation.z = -0.18;
    shaft.renderOrder = 3;
    group.add(shaft);
    lightShafts.push(shaft);
  }

  return {
    lightShafts,
    setPlanarReflectionsEnabled: (enabled: boolean) => {
      pondReflector.visible = enabled;
      pondFallback.visible = !enabled;
    },
    updateShaders: (timeSec: number) => {
      pondCausticsMat.uniforms.uTime.value = timeSec;
      shaftMat.uniforms.uTime.value = timeSec;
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

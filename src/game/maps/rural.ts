import * as THREE from 'three';
import { buildNormalMapFromHeight, tileableFBM } from '../textures';
import { applySubsurfaceScattering } from '../shaders';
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

function createFarmlandTerrainTexture(): THREE.CanvasTexture {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const patch = tileableFBM(u, v, 4, 3, 313);
      const grass = tileableFBM(u, v, 24, 3, 719);
      // Subtle mowed field stripes
      const stripe = Math.sin(u * Math.PI * 16) * 0.5 + 0.5;
      const isWheat = patch > 0.56;

      let r: number;
      let g: number;
      let b: number;
      if (isWheat) {
        // Sunlit golden wheat field
        r = 166 + grass * 32 + stripe * 14;
        g = 142 + grass * 26 + stripe * 10;
        b = 64 + grass * 16;
      } else {
        // Lush countryside pasture green
        r = 78 + grass * 26 + stripe * 10;
        g = 118 + grass * 32 + stripe * 14;
        b = 52 + grass * 16;
      }

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.min(255, Math.floor(r));
      img.data[idx + 1] = Math.min(255, Math.floor(g));
      img.data[idx + 2] = Math.min(255, Math.floor(b));
      img.data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(28, 28);
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDirtRoadTextures(): { map: THREE.CanvasTexture; normalMap: THREE.CanvasTexture } {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const heights = new Float32Array(size * size);

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const v = y / size;
      const fbm = tileableFBM(u, v, 8, 4, 449);
      const pebbles = tileableFBM(u, v, 32, 3, 661);

      const rutL = Math.exp(-Math.pow((u - 0.29) / 0.085, 2));
      const rutR = Math.exp(-Math.pow((u - 0.71) / 0.085, 2));
      const rut = Math.max(rutL, rutR);
      heights[y * size + x] = 0.58 - rut * 0.34 + (fbm - 0.5) * 0.2 + (pebbles - 0.5) * 0.16;

      // Center grassy crown on rural dirt lane
      const grassCrown = Math.exp(-Math.pow((u - 0.5) / 0.075, 2)) * 0.45 * (fbm > 0.42 ? 1 : 0);

      const edgeNoise = (fbm - 0.5) * 0.07;
      const edgeT = Math.max(0, Math.min(1, Math.min((u + edgeNoise) / 0.15, (1 - u + edgeNoise) / 0.15)));
      const softAlpha = edgeT * edgeT * (3 - 2 * edgeT);

      let r = 118 - rut * 28 + (fbm - 0.5) * 22 + (pebbles - 0.5) * 16;
      let g = 86 - rut * 22 + (fbm - 0.5) * 18 + (pebbles - 0.5) * 12;
      let b = 56 - rut * 16 + (fbm - 0.5) * 12 + (pebbles - 0.5) * 8;

      if (grassCrown > 0.02) {
        r = r * (1 - grassCrown) + 82 * grassCrown;
        g = g * (1 - grassCrown) + 114 * grassCrown;
        b = b * (1 - grassCrown) + 52 * grassCrown;
      }

      const idx = (y * size + x) * 4;
      img.data[idx] = Math.max(0, Math.min(255, Math.floor(r)));
      img.data[idx + 1] = Math.max(0, Math.min(255, Math.floor(g)));
      img.data[idx + 2] = Math.max(0, Math.min(255, Math.floor(b)));
      img.data[idx + 3] = Math.floor(softAlpha * 255);
    }
  }
  ctx.putImageData(img, 0, 0);
  const normalC = buildNormalMapFromHeight(heights, size, 3.8);

  const map = new THREE.CanvasTexture(canvas);
  map.wrapS = THREE.RepeatWrapping;
  map.wrapT = THREE.RepeatWrapping;
  map.repeat.set(1, 120);
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const normalMap = new THREE.CanvasTexture(normalC);
  normalMap.wrapS = THREE.RepeatWrapping;
  normalMap.wrapT = THREE.RepeatWrapping;
  normalMap.repeat.set(1, 120);
  normalMap.anisotropy = 8;
  return { map, normalMap };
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
      return THREE.MathUtils.lerp(roadY, roadY + hills + outerHills, blend);
    },
    surfaceZones: buildRuralMudZones(),
  },
  sky: {
    hdriUrl: '/assets/hdri/meadow_2_1k.hdr',
    backgroundIntensity: 0.95,
    fogColor: '#bfd8c4',
    fogDensity: 0.00095,
    envIntensity: { low: 0.5, medium: 0.58, high: 0.68 },
  },
  lighting: {
    hemiSky: '#dcfce7',
    hemiGround: '#5c4d35',
    hemiIntensity: 0.55,
    sunColor: '#fff3d6',
    sunIntensity: 2.95,
    exposure: 0.94,
    enableLightShafts: false,
    colorGrade: {
      exposure: 1.01,
      contrast: 1.03,
      saturation: 1.12,
      vignette: 0.16,
      heatStrength: { low: 0.0, medium: 0.0, high: 0.0 },
    },
  },
  ground: {
    terrainFriction: 0.96,
    terrainRestitution: 0.04,
    createTerrainMaterial: () => {
      const tex = createFarmlandTerrainTexture();
      const mat = new THREE.MeshStandardMaterial({
        map: tex,
        roughness: 0.9,
        metalness: 0.02,
      });
      return {
        material: mat,
        dispose: () => {
          tex.dispose();
          mat.dispose();
        },
      };
    },
    createRoadMaterial: () => {
      const { map, normalMap } = createDirtRoadTextures();
      const mat = new THREE.MeshStandardMaterial({
        map,
        normalMap,
        normalScale: new THREE.Vector2(1.4, 1.4),
        roughness: 0.88,
        metalness: 0.02,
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
          mat.dispose();
        },
      };
    },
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

  // 2. Instanced Wooden Post-and-Rail Fences along outer pastures (strictly outside rockClearanceRadius)
  const fencePostMats: THREE.Matrix4[] = [];
  const fenceRailMats: THREE.Matrix4[] = [];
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

      dummy.position.set(fp.x, fy + 0.75, fp.z);
      dummy.quaternion.copy(q);
      dummy.scale.set(0.18, 1.5, 0.18);
      dummy.updateMatrix();
      fencePostMats.push(dummy.matrix.clone());

      // Upper & lower horizontal rails
      for (const railY of [0.55, 1.12]) {
        dummy.position.set(fp.x, fy + railY, fp.z);
        dummy.quaternion.copy(q);
        dummy.scale.set(0.1, 0.14, 4.6);
        dummy.updateMatrix();
        fenceRailMats.push(dummy.matrix.clone());
      }
    }
  }

  const unitBox = own(new THREE.BoxGeometry(1, 1, 1));
  const woodMat = own(new THREE.MeshStandardMaterial({ color: '#7c5533', roughness: 0.9 }));
  if (fencePostMats.length > 0) {
    const pInst = new THREE.InstancedMesh(unitBox, woodMat, fencePostMats.length);
    fencePostMats.forEach((m, idx) => pInst.setMatrixAt(idx, m));
    pInst.instanceMatrix.needsUpdate = true;
    const rInst = new THREE.InstancedMesh(unitBox, woodMat, fenceRailMats.length);
    fenceRailMats.forEach((m, idx) => rInst.setMatrixAt(idx, m));
    rInst.instanceMatrix.needsUpdate = true;
    group.add(pInst, rInst);
  }

  // 3. Instanced Red Farmhouses/Barns, Golden Hay Bales & Green Countryside Trees
  const seededRand = mulberry32(1988);
  const minTrackCorridor =
    roadHalfWidth + maxShoulder + limitsConfig.rockClearanceBufferMeters + 3.0;

  const barnWallMats: THREE.Matrix4[] = [];
  const barnRoofMats: THREE.Matrix4[] = [];
  const hayMats: THREE.Matrix4[] = [];
  const treeMatrices: THREE.Matrix4[] = [];

  // Place 14 farmhouses / red barns around the rolling fields
  for (let i = 0; i < 36; i++) {
    if (barnWallMats.length >= 14) break;
    const bx = centerX + (seededRand() - 0.5) * 480;
    const bz = centerZ + (seededRand() - 0.5) * 440;
    const { dist } = getClosestSample(bx, bz);
    if (dist < minTrackCorridor + 14.0) continue;

    const by = sampleGroundHeight(bx, bz);
    const yaw = seededRand() * Math.PI * 2;
    const q = new THREE.Quaternion().setFromAxisAngle(up, yaw);

    dummy.position.set(bx, by + 3.6, bz);
    dummy.quaternion.copy(q);
    dummy.scale.set(11, 7.2, 15);
    dummy.updateMatrix();
    barnWallMats.push(dummy.matrix.clone());

    dummy.position.set(bx, by + 9.2, bz);
    dummy.quaternion.copy(q);
    dummy.scale.set(12.2, 4.2, 16.0);
    dummy.updateMatrix();
    barnRoofMats.push(dummy.matrix.clone());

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
      // Golden cylindrical hay bale
      dummy.position.set(rx, ry + 0.95, rz);
      dummy.rotation.set(Math.PI / 2, seededRand() * Math.PI * 2, 0);
      dummy.scale.setScalar(1.0 + seededRand() * 0.25);
      dummy.updateMatrix();
      hayMats.push(dummy.matrix.clone());
      addCylinderCollider(rx, ry + 0.95, rz, 0.95, 1.1, 'rock');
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

  if (barnWallMats.length > 0) {
    const barnWallMat = own(new THREE.MeshStandardMaterial({ color: '#991b1b', roughness: 0.85 }));
    const roofGeo = own(new THREE.ConeGeometry(0.75, 1.0, 4));
    roofGeo.rotateY(Math.PI / 4);
    const roofMat = own(new THREE.MeshStandardMaterial({ color: '#3f3f46', roughness: 0.78 }));

    const wInst = new THREE.InstancedMesh(unitBox, barnWallMat, barnWallMats.length);
    wInst.castShadow = true;
    wInst.receiveShadow = true;
    barnWallMats.forEach((m, idx) => wInst.setMatrixAt(idx, m));
    wInst.instanceMatrix.needsUpdate = true;

    const rInst = new THREE.InstancedMesh(roofGeo, roofMat, barnRoofMats.length);
    rInst.castShadow = true;
    barnRoofMats.forEach((m, idx) => rInst.setMatrixAt(idx, m));
    rInst.instanceMatrix.needsUpdate = true;
    group.add(wInst, rInst);
  }

  if (hayMats.length > 0) {
    const hayGeo = own(new THREE.CylinderGeometry(0.95, 0.95, 1.7, 10));
    const hayMat = own(new THREE.MeshStandardMaterial({ color: '#d4a338', roughness: 0.95 }));
    const hInst = new THREE.InstancedMesh(hayGeo, hayMat, hayMats.length);
    hInst.castShadow = true;
    hInst.receiveShadow = true;
    hayMats.forEach((m, idx) => hInst.setMatrixAt(idx, m));
    hInst.instanceMatrix.needsUpdate = true;
    group.add(hInst);
  }

  if (treeMatrices.length > 0) {
    const trunkGeo = own(new THREE.CylinderGeometry(0.28, 0.44, 4.0, 7));
    trunkGeo.translate(0, 2.0, 0);
    const trunkMat = own(new THREE.MeshStandardMaterial({ color: '#5c4028', roughness: 0.92 }));

    const canopyGeo = own(new THREE.IcosahedronGeometry(2.8, 1));
    canopyGeo.translate(0, 5.4, 0);
    const canopyMat = own(applySubsurfaceScattering(
      new THREE.MeshStandardMaterial({ color: '#2d6a3e', roughness: 0.86 }),
      '#a3e635',
      0.52,
      0.28
    ));

    const tInst = new THREE.InstancedMesh(trunkGeo, trunkMat, treeMatrices.length);
    const cInst = new THREE.InstancedMesh(canopyGeo, canopyMat, treeMatrices.length);
    tInst.castShadow = true;
    cInst.castShadow = true;
    cInst.receiveShadow = true;
    treeMatrices.forEach((m, idx) => {
      tInst.setMatrixAt(idx, m);
      cInst.setMatrixAt(idx, m);
    });
    tInst.instanceMatrix.needsUpdate = true;
    cInst.instanceMatrix.needsUpdate = true;
    group.add(tInst, cInst);
  }

  return {
    lightShafts: [],
    dispose: () => {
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

import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type RAPIER from '@dimforge/rapier3d-compat';
import { VEHICLE_SPECS, type VehicleId, type VehicleSpec } from './types';
import type { DesertTrack } from './track';
import { applyFresnelEffect, createNitroFlameMaterial } from './shaders';
import { createContactAOTexture } from './textures';

const DETAILED_4X4_GLB_URL = '/assets/cars/off_road_4x4_racer_with_4_different_skins.glb';

const PLAYER_LIVERY_TINTS: Record<VehicleId, string> = {
  'dune-viper': '#f59e0b', // Mojave Gold
  'baja-titan': '#dc2626', // Baja Crimson
  'mirage-gt': '#06b6d4',  // Dakar Cyan
};

const ALL_AI_LIVERY_TINTS = ['#22c55e', '#3b82f6', '#a855f7', '#f97316', '#dc2626', '#f59e0b'];

export function getDistinctAILiveryColors(playerVehicleId: VehicleId): string[] {
  const playerTint = PLAYER_LIVERY_TINTS[playerVehicleId].toLowerCase();
  return ALL_AI_LIVERY_TINTS.filter((c) => c.toLowerCase() !== playerTint);
}

const gltfLoader = new GLTFLoader();
const glbCache = new Map<string, Promise<THREE.Group>>();

function loadCarGLB(url: string): Promise<THREE.Group> {
  let cached = glbCache.get(url);
  if (!cached) {
    cached = gltfLoader.loadAsync(url).then((gltf) => gltf.scene);
    glbCache.set(url, cached);
  }
  return cached.then((scene) => scene.clone(true));
}

let sharedContactAOTex: THREE.CanvasTexture | null = null;
function getContactAOTexture(): THREE.CanvasTexture {
  if (!sharedContactAOTex) {
    sharedContactAOTex = createContactAOTexture();
  }
  return sharedContactAOTex;
}

let sharedWarmGlowTex: THREE.CanvasTexture | null = null;
function getWarmGlowTexture(): THREE.CanvasTexture {
  if (!sharedWarmGlowTex) {
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
    grad.addColorStop(0.0, 'rgba(255, 220, 140, 0.95)');
    grad.addColorStop(0.35, 'rgba(255, 130, 35, 0.65)');
    grad.addColorStop(0.7, 'rgba(235, 72, 12, 0.22)');
    grad.addColorStop(1.0, 'rgba(200, 45, 0, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    sharedWarmGlowTex = new THREE.CanvasTexture(canvas);
    sharedWarmGlowTex.colorSpace = THREE.SRGBColorSpace;
  }
  return sharedWarmGlowTex;
}

/** Builds a realistic 3D helical coilover spring geometry (shared across all cars for 60 FPS) */
let sharedHelixSpringGeo: THREE.TubeGeometry | null = null;
function getHelixSpringGeometry(): THREE.TubeGeometry {
  if (!sharedHelixSpringGeo) {
    const pts: THREE.Vector3[] = [];
    const turns = 5;
    const steps = 48;
    const radius = 0.072;
    const height = 0.42;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const angle = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(angle) * radius, -t * height, Math.sin(angle) * radius));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    sharedHelixSpringGeo = new THREE.TubeGeometry(curve, 44, 0.016, 6, false);
  }
  return sharedHelixSpringGeo;
}

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (right) .. +1 (left)
  handbrake: boolean;
  boost: boolean;
}

export interface SuspensionVisual {
  strutPivot: THREE.Group;
  coilSpring: THREE.Mesh;
  lowerArm: THREE.Mesh;
  upperArm: THREE.Mesh;
  chassisAnchor: THREE.Vector3;
}

export interface WheelVisual {
  pivot: THREE.Group;
  spinGroup: THREE.Group;
  suspension: SuspensionVisual;
}

export interface CarMeshBundle {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  contactShadow: THREE.Mesh;
  wheels: WheelVisual[];
  brakeLights: THREE.MeshStandardMaterial;
  nitroFlames: THREE.Group[];
  nitroFlameMats: THREE.ShaderMaterial[];
  nitroLight: THREE.PointLight;
  nitroGroundGlow: THREE.Mesh;
  exhaustOffsets: THREE.Vector3[];
  dispose: () => void;
}

/**
 * Builds a detailed AAA Off-Road 4x4 Rally Racer using the Sketchfab CC-BY GLB
 * ("Off Road 4X4 racer with 4 different skins" by Duane's Mind), upgraded with
 * distinct per-racer glossy clearcoat paint, matte black tires, metallic trim,
 * spinning/steering extracted GLB wheels, and real animated helical coilover suspension.
 * (+Z is forward, +Y is up, +X is left).
 */
export function buildCarMesh(spec: VehicleSpec, liveryTintHex?: string): CarMeshBundle {
  const root = new THREE.Group();
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const isTruck = spec.id === 'baja-titan';
  const targetLength = isTruck ? 4.65 : spec.id === 'mirage-gt' ? 4.25 : 4.42;
  const paintTint = new THREE.Color(liveryTintHex ?? PLAYER_LIVERY_TINTS[spec.id]);

  let isDisposed = false;
  const ownedGeometries = new Set<THREE.BufferGeometry>();
  const ownedMaterials = new Set<THREE.Material>();
  const trackGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    ownedGeometries.add(g);
    return g;
  };
  const trackMat = <T extends THREE.Material>(m: T): T => {
    ownedMaterials.add(m);
    return m;
  };

  // Shared high-craft PBR materials for accessories & suspension
  const headlightMat = trackMat(new THREE.MeshStandardMaterial({
    color: '#fef9c3',
    emissive: '#fef08a',
    emissiveIntensity: 2.4,
    roughness: 0.18,
  }));
  const brakeLights = trackMat(new THREE.MeshStandardMaterial({
    color: '#991b1b',
    emissive: '#ff2a2a',
    emissiveIntensity: 0.75,
    roughness: 0.28,
  }));
  const armMetalMat = trackMat(new THREE.MeshStandardMaterial({
    color: '#3f3f46',
    roughness: 0.35,
    metalness: 0.85,
  }));
  const chromeMat = trackMat(new THREE.MeshStandardMaterial({
    color: '#e4e4e7',
    roughness: 0.15,
    metalness: 0.95,
  }));
  const springMat = trackMat(new THREE.MeshStandardMaterial({
    color: paintTint,
    roughness: 0.28,
    metalness: 0.55,
  }));

  // Grounded Soft Contact Shadow plane hugging the sand/road directly under the car
  const aoGeo = trackGeo(new THREE.PlaneGeometry(3.2, 5.5));
  aoGeo.rotateX(-Math.PI / 2);
  const aoMat = trackMat(new THREE.MeshBasicMaterial({
    map: getContactAOTexture(),
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -3,
    opacity: 0.9,
  }));
  const contactShadow = new THREE.Mesh(aoGeo, aoMat);
  contactShadow.position.set(0, -0.48, 0);
  contactShadow.renderOrder = 1;
  root.add(contactShadow);

  // Subtle HDR brake-light & headlight emissive lenses aligned to the 4x4 front/rear
  const halfLen = targetLength * 0.48;
  const hlGeo = trackGeo(new THREE.BoxGeometry(0.28, 0.14, 0.08));
  const hlL = new THREE.Mesh(hlGeo, headlightMat);
  hlL.position.set(0.68, 0.62, halfLen);
  const hlR = hlL.clone();
  hlR.position.x = -0.68;
  bodyGroup.add(hlL, hlR);

  const blGeo = trackGeo(new THREE.BoxGeometry(0.32, 0.14, 0.08));
  const blL = new THREE.Mesh(blGeo, brakeLights);
  blL.position.set(0.72, 0.68, -halfLen);
  const blR = blL.clone();
  blR.position.x = -0.72;
  bodyGroup.add(blL, blR);

  // Twin chrome exhausts & procedural flickering nitro flames (blue-white core + orange tips, additive blending)
  const nitroFlames: THREE.Group[] = [];
  const nitroFlameMats: THREE.ShaderMaterial[] = [];
  const exhaustOffsets: THREE.Vector3[] = [];

  const outerFlameMat = trackMat(createNitroFlameMaterial(false));
  const innerCoreMat = trackMat(createNitroFlameMaterial(true));
  nitroFlameMats.push(outerFlameMat, innerCoreMat);

  // Open tapered flame shells oriented along -Z with uv.y = 0 at pipe exit -> 1 at tip
  const makeFlameShellGeo = (baseR: number, tipR: number, length: number, radSegs: number, heightSegs: number) => {
    const g = new THREE.CylinderGeometry(tipR, baseR, length, radSegs, heightSegs, true);
    // CylinderGeometry has +Y as top (uv.y=1) and -Y as bottom (uv.y=0); rotate so +Y points along -Z
    g.rotateX(-Math.PI / 2);
    g.translate(0, 0, -length * 0.5);
    return trackGeo(g);
  };
  const outerGeo = makeFlameShellGeo(0.115, 0.018, 1.38, 14, 8);
  const innerGeo = makeFlameShellGeo(0.068, 0.012, 0.68, 12, 5);

  const pipeGeo = trackGeo(new THREE.CylinderGeometry(0.075, 0.075, 0.34, 8));
  for (const side of [-0.46, 0.46]) {
    const pipe = new THREE.Mesh(pipeGeo, chromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(side, 0.36, -halfLen - 0.05);
    bodyGroup.add(pipe);

    const exitPos = new THREE.Vector3(side, 0.36, -halfLen - 0.21);
    exhaustOffsets.push(exitPos.clone());

    const flameGroup = new THREE.Group();
    flameGroup.position.copy(exitPos);
    const outerMesh = new THREE.Mesh(outerGeo, outerFlameMat);
    const innerMesh = new THREE.Mesh(innerGeo, innerCoreMat);
    outerMesh.renderOrder = 5;
    innerMesh.renderOrder = 6;
    flameGroup.add(outerMesh, innerMesh);
    flameGroup.visible = false;
    bodyGroup.add(flameGroup);
    nitroFlames.push(flameGroup);
  }

  // Warm orange-amber exhaust glow light illuminating rear bodywork and ground beneath car
  const nitroLight = new THREE.PointLight('#ff8a34', 0, 14, 1.8);
  nitroLight.position.set(0, 0.46, -halfLen - 0.55);
  bodyGroup.add(nitroLight);

  // Additive warm ground glow decal beneath exhaust pipes (visible on all quality presets at zero light cost)
  const glowGeo = trackGeo(new THREE.PlaneGeometry(3.4, 3.8));
  glowGeo.rotateX(-Math.PI / 2);
  const glowMat = trackMat(new THREE.MeshBasicMaterial({
    map: getWarmGlowTexture(),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
  }));
  const nitroGroundGlow = new THREE.Mesh(glowGeo, glowMat);
  nitroGroundGlow.position.set(0, -0.44, -halfLen - 0.75);
  nitroGroundGlow.renderOrder = 2;
  nitroGroundGlow.visible = false;
  root.add(nitroGroundGlow);

  // 4 Detached Wheel Visuals + Visible Animated Coilover & A-Arm Suspension
  const wheels: WheelVisual[] = [];
  const fallbackTireMat = trackMat(new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.9 }));
  const fallbackRimMat = trackMat(new THREE.MeshStandardMaterial({ color: '#d4d4d8', roughness: 0.25, metalness: 0.85 }));
  const fallbackTireGeo = trackGeo(new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, spec.wheelWidth, 16));
  const fallbackRimGeo = trackGeo(new THREE.CylinderGeometry(spec.wheelRadius * 0.56, spec.wheelRadius * 0.56, spec.wheelWidth + 0.03, 10));
  const pistonRodGeo = trackGeo(new THREE.CylinderGeometry(0.028, 0.028, 0.64, 8));
  const shockBodyGeo = trackGeo(new THREE.CylinderGeometry(0.044, 0.044, 0.24, 8));
  const lowerArmGeo = trackGeo(new THREE.BoxGeometry(0.72, 0.055, 0.14));
  const upperArmGeo = trackGeo(new THREE.BoxGeometry(0.68, 0.045, 0.1));

  // Wheel offsets matching the 4x4 Racer's proportions
  const trackHalf = isTruck ? 1.08 : 1.01;
  const frontZ = isTruck ? 1.54 : 1.44;
  const rearZ = isTruck ? -1.46 : -1.36;
  const anchors = [
    new THREE.Vector3(trackHalf * 0.42, 0.34, frontZ),
    new THREE.Vector3(-trackHalf * 0.42, 0.34, frontZ),
    new THREE.Vector3(trackHalf * 0.42, 0.34, rearZ),
    new THREE.Vector3(-trackHalf * 0.42, 0.34, rearZ),
  ];

  for (let i = 0; i < 4; i++) {
    const pivot = new THREE.Group();
    const spinGroup = new THREE.Group();

    const fallbackGroup = new THREE.Group();
    fallbackGroup.name = 'fallback-wheel';
    const tire = new THREE.Mesh(fallbackTireGeo, fallbackTireMat);
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;
    const rim = new THREE.Mesh(fallbackRimGeo, fallbackRimMat);
    rim.rotation.z = Math.PI / 2;
    fallbackGroup.add(tire, rim);
    spinGroup.add(fallbackGroup);
    pivot.add(spinGroup);
    root.add(pivot);

    // Visible Suspension Assembly: Real 3D Helical Coilover Shock + Upper & Lower A-arms
    const strutPivot = new THREE.Group();
    const pistonRod = new THREE.Mesh(pistonRodGeo, chromeMat);
    pistonRod.position.y = -0.32;
    const shockBody = new THREE.Mesh(shockBodyGeo, armMetalMat);
    shockBody.position.y = -0.14;
    const coilSpring = new THREE.Mesh(getHelixSpringGeometry(), springMat);
    coilSpring.position.y = -0.06;
    strutPivot.add(pistonRod, shockBody, coilSpring);

    const lowerArm = new THREE.Mesh(lowerArmGeo, armMetalMat);
    const upperArm = new THREE.Mesh(upperArmGeo, armMetalMat);

    root.add(strutPivot, lowerArm, upperArm);

    wheels.push({
      pivot,
      spinGroup,
      suspension: {
        strutPivot,
        coilSpring,
        lowerArm,
        upperArm,
        chassisAnchor: anchors[i],
      },
    });
  }

  // Load the detailed Sketchfab Off Road 4x4 GLB, auto-fit to targetLength, tint per-racer paint,
  // and extract all 4 real wheels into our Rapier-driven spinning & steering pivots!
  loadCarGLB(DETAILED_4X4_GLB_URL)
    .then((glbScene) => {
      // Guard against async race if the car was disposed before GLB resolved
      if (isDisposed) return;

      // Compute natural bounds & scale cleanly to targetLength
      glbScene.updateMatrixWorld(true);
      const rawBox = new THREE.Box3().setFromObject(glbScene);
      const rawSize = rawBox.getSize(new THREE.Vector3());
      const rawCenter = rawBox.getCenter(new THREE.Vector3());
      const scaleFactor = targetLength / Math.max(0.1, rawSize.z);

      glbScene.scale.setScalar(scaleFactor);
      glbScene.position.set(
        -rawCenter.x * scaleFactor,
        -rawBox.min.y * scaleFactor - 0.54,
        -rawCenter.z * scaleFactor
      );
      glbScene.updateMatrixWorld(true);

      // Upgrade materials: distinct glossy clearcoat paint on Exterior/Doors/Fenders,
      // matte black rubber tires, metallic rims/cage/suspension, reflective glass!
      glbScene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.castShadow = true;
          mesh.receiveShadow = true;

          const srcMat = mesh.material as THREE.MeshStandardMaterial;
          if (!srcMat || !srcMat.isMeshStandardMaterial) return;
          const mName = (srcMat.name || '').toLowerCase();

          if (srcMat.map) {
            srcMat.map.colorSpace = THREE.SRGBColorSpace;
            srcMat.map.anisotropy = 4;
          }

          if (mName.includes('exterior') || mName.includes('door_fender')) {
            mesh.material = trackMat(applyFresnelEffect(
              new THREE.MeshPhysicalMaterial({
                map: srcMat.map,
                normalMap: srcMat.normalMap,
                roughnessMap: srcMat.roughnessMap,
                metalnessMap: srcMat.metalnessMap,
                color: paintTint,
                roughness: 0.26,
                metalness: 0.22,
                clearcoat: 0.92,
                clearcoatRoughness: 0.12,
                envMapIntensity: 0.95,
              }),
              '#ffd9a0',
              4.2,
              0.16
            ));
          } else if (mName.includes('tyre') || mName.includes('tire')) {
            mesh.material = trackMat(new THREE.MeshStandardMaterial({
              map: srcMat.map,
              normalMap: srcMat.normalMap,
              color: '#222226',
              roughness: 0.9,
              metalness: 0.08,
              envMapIntensity: 0.35,
            }));
          } else if (mName.includes('rim') || mName.includes('suspension') || mName.includes('engine')) {
            mesh.material = trackMat(new THREE.MeshStandardMaterial({
              map: srcMat.map,
              normalMap: srcMat.normalMap,
              color: '#d4d4d8',
              roughness: 0.32,
              metalness: 0.82,
              envMapIntensity: 1.0,
            }));
          } else if (mName.includes('glass')) {
            mesh.material = trackMat(new THREE.MeshPhysicalMaterial({
              color: '#0a1422',
              roughness: 0.06,
              metalness: 0.15,
              clearcoat: 1.0,
              envMapIntensity: 1.3,
              transparent: true,
              opacity: 0.82,
            }));
          } else {
            srcMat.envMapIntensity = 0.65;
          }
        }
      });

      // Extract clean upright wheel geometry BEFORE attaching glbScene to bodyGroup
      // (prevents root.quaternion or FBX negative-scale mirrored wheel transforms from tilting tyres!)
      const wheelNames = ['L_Front_Wheel', 'R_Front_Wheel', 'L_Back_Wheel', 'R_Back_Wheel'];
      const templateWheel = glbScene.getObjectByName('L_Back_Wheel');
      let cleanWheelTemplate: THREE.Group | null = null;

      if (templateWheel) {
        templateWheel.updateMatrixWorld(true);
        const cloned = templateWheel.clone(true);
        // Apply uniform glbScale directly in local space (zero parent/root rotation!)
        cloned.position.set(0, 0, 0);
        cloned.rotation.set(0, 0, 0);
        cloned.scale.setScalar(scaleFactor * 0.01);

        const wrapper = new THREE.Group();
        wrapper.add(cloned);
        wrapper.updateMatrixWorld(true);
        const box = new THREE.Box3().setFromObject(wrapper);
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        cloned.position.sub(center);

        // Normalize wheel radius to match Rapier physics spec.wheelRadius
        const currentRadius = Math.max(0.05, Math.max(size.y, size.z) * 0.5);
        const radiusAdjust = (spec.wheelRadius * 1.04) / currentRadius;
        wrapper.scale.setScalar(radiusAdjust);
        cleanWheelTemplate = wrapper;
      }

      // Remove all 4 original FBX wheel nodes (which had mirrored/tilted transforms) from glbScene
      for (const name of wheelNames) {
        const node = glbScene.getObjectByName(name);
        if (node) node.parent?.remove(node);
      }

      bodyGroup.add(glbScene);

      // Mount 4 perfectly vertical, symmetrical, axle-centered GLB wheels onto our Rapier pivots
      if (cleanWheelTemplate) {
        for (let idx = 0; idx < 4; idx++) {
          const wheelInstance = cleanWheelTemplate.clone(true);
          // Flip right-side wheels 180 deg around Y so alloy rims face outward on both sides
          if (idx === 1 || idx === 3) {
            wheelInstance.rotation.y = Math.PI;
          }
          const targetSpin = wheels[idx].spinGroup;
          const fb = targetSpin.getObjectByName('fallback-wheel');
          if (fb) targetSpin.remove(fb);
          targetSpin.add(wheelInstance);
        }
      }
    })
    .catch(() => {
      // Fallback wheels remain visible if GLB fails
    });

  // Initial static placement of suspension arms
  for (let i = 0; i < 4; i++) {
    const sideSign = i % 2 === 0 ? 1 : -1;
    const zPos = i < 2 ? frontZ : rearZ;
    updateSuspensionVisual(
      wheels[i].suspension,
      new THREE.Vector3(sideSign * trackHalf, -0.18, zPos),
      spec.suspensionRestLength
    );
  }

  const dispose = () => {
    isDisposed = true;
    for (const geo of ownedGeometries) {
      geo.dispose();
    }
    ownedGeometries.clear();
    for (const mat of ownedMaterials) {
      mat.dispose();
    }
    ownedMaterials.clear();
  };

  return {
    root,
    bodyGroup,
    contactShadow,
    wheels,
    brakeLights,
    nitroFlames,
    nitroFlameMats,
    nitroLight,
    nitroGroundGlow,
    exhaustOffsets,
    dispose,
  };
}

/** Updates visible coilover shock compression & A-arm angle between chassis anchor and wheel hub */
function updateSuspensionVisual(
  susp: SuspensionVisual,
  wheelLocalPos: THREE.Vector3,
  restLength: number
) {
  const anchor = susp.chassisAnchor;
  const hub = wheelLocalPos;

  // 1. Strut & coilover spring spans from upper chassis mount down to wheel hub
  const topMount = new THREE.Vector3(anchor.x * 1.15, anchor.y + 0.24, anchor.z);
  const strutVec = new THREE.Vector3().subVectors(hub, topMount);
  const strutLen = Math.max(0.25, strutVec.length());

  susp.strutPivot.position.copy(topMount);
  const downDir = new THREE.Vector3(0, -1, 0);
  susp.strutPivot.quaternion.setFromUnitVectors(downDir, strutVec.clone().normalize());

  // Compress/stretch coil spring visually with suspension travel
  const compressionRatio = THREE.MathUtils.clamp(strutLen / Math.max(0.35, restLength + 0.34), 0.55, 1.35);
  susp.coilSpring.scale.set(1 + (1 - compressionRatio) * 0.25, compressionRatio, 1 + (1 - compressionRatio) * 0.25);

  // 2. Lower A-arm connects lower chassis rail to wheel hub
  const lowerAnchor = new THREE.Vector3(anchor.x, anchor.y - 0.14, anchor.z);
  const lowerMid = new THREE.Vector3().addVectors(lowerAnchor, hub).multiplyScalar(0.5);
  const lowerDiff = new THREE.Vector3().subVectors(hub, lowerAnchor);
  susp.lowerArm.position.copy(lowerMid);
  susp.lowerArm.scale.x = Math.max(0.4, lowerDiff.length() / 0.72);
  susp.lowerArm.rotation.z = Math.atan2(lowerDiff.y, Math.abs(lowerDiff.x)) * (hub.x >= 0 ? 1 : -1);

  // 3. Upper A-arm connects upper chassis rail to top of wheel knuckle
  const upperAnchor = new THREE.Vector3(anchor.x, anchor.y + 0.08, anchor.z);
  const upperHub = new THREE.Vector3(hub.x, hub.y + 0.18, hub.z);
  const upperMid = new THREE.Vector3().addVectors(upperAnchor, upperHub).multiplyScalar(0.5);
  const upperDiff = new THREE.Vector3().subVectors(upperHub, upperAnchor);
  susp.upperArm.position.copy(upperMid);
  susp.upperArm.scale.x = Math.max(0.4, upperDiff.length() / 0.68);
  susp.upperArm.rotation.z = Math.atan2(upperDiff.y, Math.abs(upperDiff.x)) * (hub.x >= 0 ? 1 : -1);
}

/**
 * Player vehicle powered by Rapier's DynamicRayCastVehicleController
 */
export class PlayerVehicle {
  public spec: VehicleSpec;
  public chassisBody: RAPIER.RigidBody;
  public controller: RAPIER.DynamicRayCastVehicleController;
  public meshBundle: CarMeshBundle;

  public speedKmh = 0;
  public forwardSpeedMs = 0;
  public lateralSpeedMs = 0;
  public rpm = 0.15;
  public gear = 1;
  public boost = 100;
  public isBoosting = false;
  /** Smoothly animated nitro visual envelope (0 = off, ~1 = steady, up to ~1.45 on ignition burst) */
  public nitroVisual = 0;
  /** Short ignition burst envelope (1 -> 0 over ~0.22s when nitro engages) */
  public nitroBurst = 0;
  public isDrifting = false;
  public groundedWheels = 0;
  public currentSteer = 0;

  private wasBoosting = false;
  private nitroTime = 0;
  private wheelSpinAngles = [0, 0, 0, 0];
  private wheelOffsets: THREE.Vector3[];

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    vehicleId: VehicleId,
    spawnPos: THREE.Vector3,
    spawnTangent: THREE.Vector3
  ) {
    this.spec = VEHICLE_SPECS[vehicleId];
    this.meshBundle = buildCarMesh(this.spec);
    scene.add(this.meshBundle.root);

    const flatTan = new THREE.Vector3(spawnTangent.x, 0, spawnTangent.z).normalize();
    const yaw = Math.atan2(flatTan.x, flatTan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    const bodyDesc = rapier.RigidBodyDesc.dynamic()
      .setTranslation(spawnPos.x, spawnPos.y + 1.2, spawnPos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.14)
      .setAngularDamping(0.85)
      .setCcdEnabled(true) // Continuous Collision Detection prevents tunneling at nitro speed!
      .setCanSleep(false);

    this.chassisBody = world.createRigidBody(bodyDesc);

    const halfW = this.spec.id === 'baja-titan' ? 1.0 : 0.92;
    const halfH = 0.36;
    const halfL = this.spec.id === 'baja-titan' ? 2.2 : 2.02;
    const colliderDesc = rapier.ColliderDesc.cuboid(halfW, halfH, halfL)
      .setTranslation(0, 0.32, 0)
      .setMass(this.spec.mass)
      .setFriction(0.35)
      .setRestitution(0.24);
    world.createCollider(colliderDesc, this.chassisBody);

    this.controller = world.createVehicleController(this.chassisBody);
    this.controller.indexUpAxis = 1;

    const isTruck = this.spec.id === 'baja-titan';
    const trackHalf = isTruck ? 1.08 : 1.01;
    const frontZ = isTruck ? 1.54 : 1.44;
    const rearZ = isTruck ? -1.46 : -1.36;
    const attachY = 0.24;

    this.wheelOffsets = [
      new THREE.Vector3(trackHalf, attachY, frontZ),
      new THREE.Vector3(-trackHalf, attachY, frontZ),
      new THREE.Vector3(trackHalf, attachY, rearZ),
      new THREE.Vector3(-trackHalf, attachY, rearZ),
    ];

    const suspensionDir = { x: 0, y: -1, z: 0 };
    const axleDir = { x: -1, y: 0, z: 0 };

    for (let i = 0; i < 4; i++) {
      const p = this.wheelOffsets[i];
      this.controller.addWheel(
        { x: p.x, y: p.y, z: p.z },
        suspensionDir,
        axleDir,
        this.spec.suspensionRestLength,
        this.spec.wheelRadius
      );
      this.controller.setWheelSuspensionStiffness(i, this.spec.suspensionStiffness);
      this.controller.setWheelSuspensionCompression(i, this.spec.suspensionCompression);
      this.controller.setWheelSuspensionRelaxation(i, this.spec.suspensionRelaxation);
      this.controller.setWheelMaxSuspensionTravel(i, 0.36);
      this.controller.setWheelMaxSuspensionForce(i, 28000);
      this.controller.setWheelFrictionSlip(i, this.spec.frictionSlip);
      this.controller.setWheelSideFrictionStiffness(i, 1.15);
    }

    this.syncVisuals(0.016);
  }

  public resetTo(pos: THREE.Vector3, tangent: THREE.Vector3) {
    const flatTan = new THREE.Vector3(tangent.x, 0, tangent.z).normalize();
    const q = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(0, 1, 0),
      Math.atan2(flatTan.x, flatTan.z)
    );

    this.chassisBody.setTranslation({ x: pos.x, y: pos.y + 1.15, z: pos.z }, true);
    this.chassisBody.setRotation({ x: q.x, y: q.y, z: q.z, w: q.w }, true);
    this.chassisBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
    this.currentSteer = 0;
    this.speedKmh = 0;
    this.forwardSpeedMs = 0;
    this.syncVisuals(0.016);
  }

  public applyPadBoost() {
    this.boost = Math.min(100, this.boost + 32);
    const rot = this.chassisBody.rotation();
    const q = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const impulse = forward.multiplyScalar(this.spec.mass * 10.5);
    this.chassisBody.applyImpulse({ x: impulse.x, y: 0, z: impulse.z }, true);
  }

  public stepPhysics(input: VehicleInput, dt: number, allowDrive: boolean, sandDrag = 0) {
    const rot = this.chassisBody.rotation();
    const q = new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w);
    const linvel = this.chassisBody.linvel();
    const velVec = new THREE.Vector3(linvel.x, linvel.y, linvel.z);

    const forwardVec = new THREE.Vector3(0, 0, 1).applyQuaternion(q);
    const rightVec = new THREE.Vector3(-1, 0, 0).applyQuaternion(q);
    const upVec = new THREE.Vector3(0, 1, 0).applyQuaternion(q);

    this.forwardSpeedMs = velVec.dot(forwardVec);
    this.lateralSpeedMs = velVec.dot(rightVec);
    this.speedKmh = Math.abs(this.forwardSpeedMs) * 3.6;

    const speedFactor = THREE.MathUtils.clamp(1 - this.speedKmh / 240, 0.36, 1.0);
    const targetSteer = allowDrive ? input.steer * this.spec.maxSteerAngle * speedFactor : 0;
    const steerLerp = Math.min(1, dt * 11);
    this.currentSteer = THREE.MathUtils.lerp(this.currentSteer, targetSteer, steerLerp);

    this.controller.setWheelSteering(0, this.currentSteer);
    this.controller.setWheelSteering(1, this.currentSteer);

    const wantsBoost = allowDrive && input.boost && this.boost > 1 && input.throttle > 0.1;
    if (wantsBoost && !this.wasBoosting) {
      this.nitroBurst = 1.0; // Trigger short ignition burst on nitro start
    }
    this.wasBoosting = wantsBoost;
    this.isBoosting = wantsBoost;
    if (wantsBoost) {
      this.boost = Math.max(0, this.boost - dt * 28);
    } else {
      const regen = this.isDrifting ? 18 : 5.5;
      this.boost = Math.min(100, this.boost + dt * regen);
    }

    // Smooth ignition burst spike & quick fade-out envelope on release
    this.nitroBurst = Math.max(0, this.nitroBurst - dt * 4.8);
    const targetVisual = wantsBoost ? 1.0 + this.nitroBurst * 0.48 : 0.0;
    const rampSpeed = wantsBoost ? 18.0 : 8.5; // Fast ignition burst, quick smooth fade on release
    this.nitroVisual = THREE.MathUtils.lerp(this.nitroVisual, targetVisual, Math.min(1, dt * rampSpeed));
    if (!wantsBoost && this.nitroVisual < 0.01) this.nitroVisual = 0;

    const maxSpeed = this.isBoosting ? this.spec.maxSpeedKmh * 1.24 : this.spec.maxSpeedKmh;
    let engineForce = 0;
    let brakeForce = 0;

    if (!allowDrive) {
      brakeForce = 120;
    } else if (input.throttle > 0.05) {
      if (this.forwardSpeedMs < -1.5) {
        brakeForce = this.spec.brakeForce;
      } else if (this.speedKmh < maxSpeed) {
        const boostBonus = this.isBoosting ? this.spec.boostForce : 0;
        engineForce = (this.spec.engineForce + boostBonus) * input.throttle;
      }
    } else if (input.brake > 0.05) {
      if (this.forwardSpeedMs > 1.5) {
        brakeForce = this.spec.brakeForce * input.brake;
      } else if (this.speedKmh < 55) {
        engineForce = -this.spec.engineForce * 0.58 * input.brake;
      }
    } else {
      brakeForce = 8;
    }

    const frontForce = engineForce * 0.45;
    const rearForce = engineForce * 0.55;

    this.controller.setWheelEngineForce(0, frontForce);
    this.controller.setWheelEngineForce(1, frontForce);
    this.controller.setWheelEngineForce(2, rearForce);
    this.controller.setWheelEngineForce(3, rearForce);

    const driftingInput = allowDrive && input.handbrake && this.speedKmh > 28;
    const rearFriction = driftingInput ? 0.82 : this.spec.frictionSlip;
    this.controller.setWheelFrictionSlip(2, rearFriction);
    this.controller.setWheelFrictionSlip(3, rearFriction);

    const rearBrake = driftingInput ? this.spec.brakeForce * 0.65 : brakeForce;
    this.controller.setWheelBrake(0, brakeForce);
    this.controller.setWheelBrake(1, brakeForce);
    this.controller.setWheelBrake(2, rearBrake);
    this.controller.setWheelBrake(3, rearBrake);

    if (this.isBoosting && this.groundedWheels >= 2) {
      const f = forwardVec.clone().multiplyScalar(this.spec.boostForce * 1.15 * dt);
      this.chassisBody.applyImpulse({ x: f.x, y: 0, z: f.z }, true);
    }

    // Soft sandy shoulder resistance slows off-road cutting smoothly
    if (sandDrag > 0 && this.groundedWheels >= 2) {
      const dragFactor = Math.max(0, 1 - sandDrag * dt);
      this.chassisBody.setLinvel(
        { x: linvel.x * dragFactor, y: linvel.y, z: linvel.z * dragFactor },
        true
      );
    }

    if (this.speedKmh > 45 && this.groundedWheels >= 2) {
      const downforce = -this.spec.mass * 0.06 * (this.speedKmh / 100) * dt;
      this.chassisBody.applyImpulse({ x: 0, y: downforce, z: 0 }, true);
    }

    if (upVec.y < 0.72) {
      const worldUp = new THREE.Vector3(0, 1, 0);
      const axis = new THREE.Vector3().crossVectors(upVec, worldUp);
      const strength = this.spec.mass * 3.8 * dt;
      this.chassisBody.applyTorqueImpulse({ x: axis.x * strength, y: axis.y * strength, z: axis.z * strength }, true);
    }

    // Prevent car-to-car collisions from launching or flipping the player vehicle
    const postVel = this.chassisBody.linvel();
    if (postVel.y > 5.5) {
      this.chassisBody.setLinvel({ x: postVel.x, y: 5.5, z: postVel.z }, true);
    }
    const postAng = this.chassisBody.angvel();
    const maxPitchRoll = 1.6;
    if (Math.abs(postAng.x) > maxPitchRoll || Math.abs(postAng.z) > maxPitchRoll) {
      this.chassisBody.setAngvel(
        {
          x: THREE.MathUtils.clamp(postAng.x, -maxPitchRoll, maxPitchRoll),
          y: THREE.MathUtils.clamp(postAng.y, -3.2, 3.2),
          z: THREE.MathUtils.clamp(postAng.z, -maxPitchRoll, maxPitchRoll),
        },
        true
      );
    }

    this.controller.updateVehicle(dt);

    let grounded = 0;
    for (let i = 0; i < 4; i++) {
      if (this.controller.wheelIsInContact(i)) grounded++;
    }
    this.groundedWheels = grounded;
    const absLat = Math.abs(this.lateralSpeedMs);
    const absFwd = Math.abs(this.forwardSpeedMs);
    const slipRatio = absLat / Math.max(1, absFwd);
    // Only count as drifting when genuinely moving forward (> 30 km/h) AND sliding sideways
    this.isDrifting =
      allowDrive &&
      grounded >= 2 &&
      this.forwardSpeedMs > 8.3 &&
      absLat > 3.4 &&
      slipRatio > 0.18;

    if (this.forwardSpeedMs < -1.0) {
      this.gear = -1;
      this.rpm = THREE.MathUtils.clamp(0.2 + this.speedKmh / 65, 0.2, 0.92);
    } else {
      const gearSpeeds = [0, 42, 78, 114, 150, 185, 250];
      let g = 1;
      for (let i = 1; i <= 6; i++) {
        if (this.speedKmh >= gearSpeeds[i - 1]) g = i;
      }
      this.gear = g;
      const low = gearSpeeds[g - 1] * 0.72;
      const high = gearSpeeds[g];
      const baseRpm = THREE.MathUtils.clamp((this.speedKmh - low) / Math.max(10, high - low), 0.14, 0.98);
      const throttleBlip = allowDrive && input.throttle > 0.1 ? 0.08 : 0;
      this.rpm = THREE.MathUtils.lerp(this.rpm, Math.min(1, baseRpm + throttleBlip), Math.min(1, dt * 10));
    }

    this.meshBundle.brakeLights.emissiveIntensity = input.brake > 0.1 || input.handbrake ? 2.8 : 0.55;
    this.nitroTime += dt;
    const nv = this.nitroVisual;
    const flameVisible = nv > 0.015;
    for (const mat of this.meshBundle.nitroFlameMats) {
      mat.uniforms.uTime.value = this.nitroTime;
      mat.uniforms.uIntensity.value = nv;
    }
    for (let i = 0; i < this.meshBundle.nitroFlames.length; i++) {
      const flame = this.meshBundle.nitroFlames[i];
      flame.visible = flameVisible;
      if (flameVisible) {
        const flicker = 0.88 + Math.sin(this.nitroTime * 62 + i * 2.1) * 0.1 + Math.random() * 0.14;
        const lenScale = (0.45 + nv * 0.72) * flicker;
        const radScale = (0.78 + nv * 0.24 + this.nitroBurst * 0.18) * (0.94 + Math.random() * 0.12);
        flame.scale.set(radScale, radScale, lenScale);
      }
    }
    const lightFlicker = 0.88 + Math.sin(this.nitroTime * 58) * 0.12 + Math.random() * 0.14;
    this.meshBundle.nitroLight.intensity = flameVisible ? nv * 6.2 * lightFlicker : 0;
    this.meshBundle.nitroGroundGlow.visible = flameVisible;
    if (flameVisible) {
      const glowMat = this.meshBundle.nitroGroundGlow.material as THREE.MeshBasicMaterial;
      glowMat.opacity = Math.min(0.85, nv * 0.52 * lightFlicker);
      const glowScale = 0.85 + nv * 0.35;
      this.meshBundle.nitroGroundGlow.scale.set(glowScale, 1, glowScale);
    }
  }

  public syncVisuals(dt: number) {
    const pos = this.chassisBody.translation();
    const rot = this.chassisBody.rotation();

    this.meshBundle.root.position.set(pos.x, pos.y, pos.z);
    this.meshBundle.root.quaternion.set(rot.x, rot.y, rot.z, rot.w);

    let avgSusp = 0;
    for (let i = 0; i < 4; i++) {
      const wVis = this.meshBundle.wheels[i];
      const conn = this.wheelOffsets[i];
      const suspLen = this.controller.wheelSuspensionLength(i) ?? this.spec.suspensionRestLength;
      const steer = this.controller.wheelSteering(i) ?? 0;
      avgSusp += suspLen;

      const wheelLocalPos = new THREE.Vector3(conn.x, conn.y - suspLen, conn.z);
      wVis.pivot.position.copy(wheelLocalPos);
      wVis.pivot.rotation.y = steer;

      // Spin wheels smoothly proportional to linear speed
      this.wheelSpinAngles[i] += (this.forwardSpeedMs / this.spec.wheelRadius) * dt;
      wVis.spinGroup.rotation.x = this.wheelSpinAngles[i];

      // Animate visible coilover shocks & A-arm control arms in real time!
      updateSuspensionVisual(wVis.suspension, wheelLocalPos, this.spec.suspensionRestLength);
    }

    // Keep soft contact shadow & nitro ground glow hugging the ground plane directly beneath the tires
    avgSusp *= 0.25;
    const groundLocalY = 0.24 - avgSusp - this.spec.wheelRadius + 0.06;
    this.meshBundle.contactShadow.position.y = groundLocalY;
    this.meshBundle.nitroGroundGlow.position.y = groundLocalY + 0.03;
    const shadowMat = this.meshBundle.contactShadow.material as THREE.MeshBasicMaterial;
    shadowMat.opacity = this.groundedWheels > 0 ? 0.9 : 0.38;
  }

  public getPosition(): THREE.Vector3 {
    const p = this.chassisBody.translation();
    return new THREE.Vector3(p.x, p.y, p.z);
  }

  public getForwardVector(): THREE.Vector3 {
    const r = this.chassisBody.rotation();
    return new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(r.x, r.y, r.z, r.w));
  }

  public getHeading(): number {
    const f = this.getForwardVector();
    return Math.atan2(f.x, f.z);
  }

  /** Returns world-space positions of the twin exhaust pipe exits */
  public getExhaustWorldPositions(): THREE.Vector3[] {
    const p = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const origin = new THREE.Vector3(p.x, p.y, p.z);
    return this.meshBundle.exhaustOffsets.map((off) => off.clone().applyQuaternion(q).add(origin));
  }

  /** Returns exact world-space ground contact point and grounded flag for wheel i (0..3) */
  public getWheelContactWorld(i: number): { grounded: boolean; pos: THREE.Vector3 } {
    const grounded = this.controller.wheelIsInContact(i);
    const p = this.chassisBody.translation();
    const r = this.chassisBody.rotation();
    const q = new THREE.Quaternion(r.x, r.y, r.z, r.w);
    const conn = this.wheelOffsets[i];
    const suspLen = this.controller.wheelSuspensionLength(i) ?? this.spec.suspensionRestLength;
    const localContact = new THREE.Vector3(conn.x, conn.y - suspLen - this.spec.wheelRadius * 0.92, conn.z);
    const worldPos = localContact.applyQuaternion(q).add(new THREE.Vector3(p.x, p.y, p.z));
    return { grounded, pos: worldPos };
  }

  public dispose(scene: THREE.Scene, world: RAPIER.World) {
    scene.remove(this.meshBundle.root);
    this.meshBundle.dispose();
    world.removeVehicleController(this.controller);
    world.removeRigidBody(this.chassisBody);
  }
}

/**
 * Physics-backed Competitive AI Desert Rally Opponent:
 * Uses a real Rapier Dynamic RigidBody with CCD, mass, restitution, and yaw-only rotation
 * so Player-vs-AI and AI-vs-AI collisions resolve naturally with momentum transfer,
 * small bounce, zero tunneling at nitro speed, and zero flipping/launching.
 */
export class AIRacer {
  public id: string;
  public name: string;
  public color: string;
  public spec: VehicleSpec;
  public chassisBody: RAPIER.RigidBody;
  public meshBundle: CarMeshBundle;
  public position = new THREE.Vector3();
  public heading = 0;
  public speedMs = 0;
  public lap = 1;
  public splineT = 0;
  public finished = false;
  public finishTimeMs: number | null = null;

  private laneOffset: number;
  private baseMaxSpeed: number;
  private wheelSpin = 0;
  private hasPassedHalfway = false;
  private track: DesertTrack;
  private totalLaps: number;

  constructor(
    scene: THREE.Scene,
    rapier: typeof RAPIER,
    world: RAPIER.World,
    track: DesertTrack,
    id: string,
    name: string,
    vehicleId: VehicleId,
    color: string,
    startT: number,
    laneOffset: number,
    baseMaxSpeed: number,
    totalLaps: number,
    liveryTintHex?: string
  ) {
    this.id = id;
    this.name = name;
    this.color = color;
    this.track = track;
    this.splineT = startT;
    this.laneOffset = laneOffset;
    this.baseMaxSpeed = baseMaxSpeed;
    this.totalLaps = totalLaps;

    this.spec = VEHICLE_SPECS[vehicleId];
    this.meshBundle = buildCarMesh(this.spec, liveryTintHex ?? color);
    scene.add(this.meshBundle.root);

    const isTruck = vehicleId === 'baja-titan';
    const trackHalf = isTruck ? 1.08 : 1.01;
    const frontZ = isTruck ? 1.54 : 1.44;
    const rearZ = isTruck ? -1.46 : -1.36;
    const offsets = [
      new THREE.Vector3(trackHalf, -0.16, frontZ),
      new THREE.Vector3(-trackHalf, -0.16, frontZ),
      new THREE.Vector3(trackHalf, -0.16, rearZ),
      new THREE.Vector3(-trackHalf, -0.16, rearZ),
    ];
    for (let i = 0; i < 4; i++) {
      this.meshBundle.wheels[i].pivot.position.copy(offsets[i]);
      updateSuspensionVisual(this.meshBundle.wheels[i].suspension, offsets[i], this.spec.suspensionRestLength);
    }

    // Spawn real Rapier Dynamic RigidBody with CCD & yaw-only rotation (no flipping/launching!)
    const wrappedT = ((startT % 1) + 1) % 1;
    const pt = this.track.curve.getPointAt(wrappedT);
    const tan = this.track.curve.getTangentAt(wrappedT).normalize();
    const right = new THREE.Vector3().crossVectors(tan, new THREE.Vector3(0, 1, 0)).normalize();
    const spawnPos = pt.clone().addScaledVector(right, laneOffset);
    spawnPos.y = this.track.sampleGroundHeight(spawnPos.x, spawnPos.z) + 0.62;

    const yaw = Math.atan2(tan.x, tan.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);

    const bodyDesc = rapier.RigidBodyDesc.dynamic()
      .setTranslation(spawnPos.x, spawnPos.y, spawnPos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.35)
      .setAngularDamping(3.5)
      .setCcdEnabled(true)
      .enabledRotations(false, true, false)
      .setCanSleep(false);

    this.chassisBody = world.createRigidBody(bodyDesc);

    const halfW = isTruck ? 1.02 : 0.94;
    const halfH = 0.45;
    const halfL = isTruck ? 2.22 : 2.06;
    const colDesc = rapier.ColliderDesc.cuboid(halfW, halfH, halfL)
      .setTranslation(0, 0.34, 0)
      .setMass(this.spec.mass)
      .setFriction(0.28)
      .setRestitution(0.26);
    world.createCollider(colDesc, this.chassisBody);

    this.position.copy(spawnPos);
    this.heading = yaw;
    this.syncVisuals(0.016, 0);
  }

  public getProgress(): number {
    const adjustedT =
      this.lap === 1 && !this.hasPassedHalfway && this.splineT > 0.85
        ? this.splineT - 1
        : this.splineT;
    return (this.lap - 1) + adjustedT;
  }

  /** Applies physics-based steering & drive forces (never teleports position!) before world.step() */
  public stepPhysics(dt: number, allowDrive: boolean, playerProgress: number, raceTimeMs: number) {
    const pos = this.chassisBody.translation();
    this.position.set(pos.x, pos.y, pos.z);

    // Clamp vertical bounce so high-speed car-to-car impacts never launch AI into the air
    const curVel = this.chassisBody.linvel();
    const groundY = this.track.sampleGroundHeight(pos.x, pos.z) + 0.58;
    const heightErr = groundY - pos.y;
    const clampedVy = THREE.MathUtils.clamp(heightErr * 9.0, -6.0, 3.5);

    if (!allowDrive) {
      this.chassisBody.setLinvel({ x: curVel.x * 0.8, y: clampedVy, z: curVel.z * 0.8 }, true);
      this.chassisBody.setAngvel({ x: 0, y: 0, z: 0 }, true);
      this.speedMs = 0;
      return;
    }

    // Track current progress along spline from actual physics body position
    const closest = this.track.getClosestTrackT(this.position);
    const prevT = this.splineT;
    this.splineT = closest.t;

    if (this.splineT > 0.42 && this.splineT < 0.62) {
      this.hasPassedHalfway = true;
    }
    if (this.hasPassedHalfway && prevT > 0.85 && this.splineT < 0.15) {
      this.hasPassedHalfway = false;
      this.lap++;
      if (this.lap > this.totalLaps && !this.finished) {
        this.finished = true;
        this.finishTimeMs = raceTimeMs;
      }
    }

    // Look ahead along the spline for smooth cornering & lane targeting
    const lookAheadT = (this.splineT + 0.028) % 1;
    const farAheadT = (this.splineT + 0.055) % 1;
    const targetPt = this.track.curve.getPointAt(lookAheadT);
    const tanNow = this.track.curve.getTangentAt(this.splineT).normalize();
    const tanFar = this.track.curve.getTangentAt(farAheadT).normalize();
    const right = new THREE.Vector3().crossVectors(tanNow, new THREE.Vector3(0, 1, 0)).normalize();
    targetPt.addScaledVector(right, this.laneOffset);

    const turnSharpness = 1 - Math.max(0, tanNow.dot(tanFar));
    const diff = playerProgress - this.getProgress();
    const rubberBand = THREE.MathUtils.clamp(diff * 8, -5, 7);
    const targetSpeed = Math.max(
      18,
      (this.baseMaxSpeed + rubberBand) * (1 - turnSharpness * 1.4)
    );

    const toTarget = new THREE.Vector3(targetPt.x - pos.x, 0, targetPt.z - pos.z);
    const distToTarget = Math.max(0.01, toTarget.length());
    toTarget.divideScalar(distToTarget);

    // Smoothly steer horizontal velocity via force-like acceleration (preserving Rapier collision impulses!)
    const desiredVx = toTarget.x * targetSpeed;
    const desiredVz = toTarget.z * targetSpeed;
    const blend = Math.min(1, dt * 3.2);
    const nextVx = THREE.MathUtils.lerp(curVel.x, desiredVx, blend);
    const nextVz = THREE.MathUtils.lerp(curVel.z, desiredVz, blend);
    this.chassisBody.setLinvel({ x: nextVx, y: clampedVy, z: nextVz }, true);

    // Align AI yaw smoothly toward travel direction via angular velocity
    const rot = this.chassisBody.rotation();
    const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(new THREE.Quaternion(rot.x, rot.y, rot.z, rot.w));
    const curYaw = Math.atan2(fwd.x, fwd.z);
    const desiredYaw = Math.atan2(toTarget.x, toTarget.z);
    let yawErr = desiredYaw - curYaw;
    while (yawErr > Math.PI) yawErr -= Math.PI * 2;
    while (yawErr < -Math.PI) yawErr += Math.PI * 2;
    this.chassisBody.setAngvel({ x: 0, y: THREE.MathUtils.clamp(yawErr * 5.5, -3.5, 3.5), z: 0 }, true);

    this.speedMs = Math.hypot(nextVx, nextVz);
    this.heading = curYaw;
  }

  public syncVisuals(dt: number, steerHint?: number) {
    const pos = this.chassisBody.translation();
    const rot = this.chassisBody.rotation();
    this.position.set(pos.x, pos.y, pos.z);

    this.meshBundle.root.position.set(pos.x, pos.y, pos.z);
    this.meshBundle.root.quaternion.set(rot.x, rot.y, rot.z, rot.w);

    this.wheelSpin += (this.speedMs / 0.46) * dt;
    const steer = steerHint ?? THREE.MathUtils.clamp(this.chassisBody.angvel().y * 0.14, -0.35, 0.35);
    for (let i = 0; i < 4; i++) {
      this.meshBundle.wheels[i].spinGroup.rotation.x = this.wheelSpin;
      if (i < 2) this.meshBundle.wheels[i].pivot.rotation.y = steer;
    }
  }

  public dispose(scene: THREE.Scene, world: RAPIER.World) {
    scene.remove(this.meshBundle.root);
    this.meshBundle.dispose();
    world.removeRigidBody(this.chassisBody);
  }
}

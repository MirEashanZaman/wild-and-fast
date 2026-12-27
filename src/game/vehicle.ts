import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier3d-compat';
import { VEHICLE_SPECS, type VehicleId, type VehicleSpec } from './types';
import type { DesertTrack } from './track';
import { applyFresnelEffect } from './shaders';
import { createContactAOTexture } from './textures';

let sharedContactAOTex: THREE.CanvasTexture | null = null;
function getContactAOTexture(): THREE.CanvasTexture {
  if (!sharedContactAOTex) {
    sharedContactAOTex = createContactAOTexture();
  }
  return sharedContactAOTex;
}

export interface VehicleInput {
  throttle: number; // 0..1
  brake: number;    // 0..1
  steer: number;    // -1 (right) .. +1 (left)
  handbrake: boolean;
  boost: boolean;
}

export interface WheelVisual {
  pivot: THREE.Group;
  spinGroup: THREE.Group;
}

export interface CarMeshBundle {
  root: THREE.Group;
  wheels: WheelVisual[];
  brakeLights: THREE.MeshStandardMaterial;
  nitroFlames: THREE.Mesh[];
}

/**
 * Builds stylized Kenney/Quaternius-inspired 3D desert rally vehicles
 * (+Z is forward, +Y is up, +X is left).
 */
export function buildCarMesh(spec: VehicleSpec, customBodyColor?: string): CarMeshBundle {
  const root = new THREE.Group();
  const bodyColor = customBodyColor ?? spec.bodyColor;

  const paintMat = applyFresnelEffect(
    new THREE.MeshPhysicalMaterial({
      color: bodyColor,
      roughness: 0.28,
      metalness: 0.38,
      clearcoat: 0.85,
      clearcoatRoughness: 0.14,
    }),
    '#ffe0a8',
    3.6,
    0.48
  );
  const trimMat = new THREE.MeshStandardMaterial({
    color: spec.secondaryColor,
    roughness: 0.65,
    metalness: 0.25,
  });
  const accentMat = new THREE.MeshStandardMaterial({
    color: spec.accentColor,
    roughness: 0.35,
    metalness: 0.25,
  });
  const glassMat = applyFresnelEffect(
    new THREE.MeshPhysicalMaterial({
      color: '#0f172a',
      roughness: 0.08,
      metalness: 0.85,
      clearcoat: 1.0,
      clearcoatRoughness: 0.06,
    }),
    '#fde68a',
    2.6,
    0.75
  );
  const headlightMat = new THREE.MeshStandardMaterial({
    color: '#fef9c3',
    emissive: '#fef08a',
    emissiveIntensity: 2.6,
    roughness: 0.2,
  });
  const brakeLights = new THREE.MeshStandardMaterial({
    color: '#991b1b',
    emissive: '#ff2a2a',
    emissiveIntensity: 0.75,
    roughness: 0.3,
  });
  const metalMat = new THREE.MeshStandardMaterial({
    color: '#71717a',
    roughness: 0.35,
    metalness: 0.8,
  });

  const isTruck = spec.id === 'baja-titan';
  const isCoupe = spec.id === 'mirage-gt';

  const bodyW = isTruck ? 2.15 : 1.92;
  const bodyH = isTruck ? 0.78 : isCoupe ? 0.58 : 0.66;
  const bodyL = isTruck ? 4.65 : 4.25;

  // Lower armored skid-plate / chassis tub
  const tub = new THREE.Mesh(new THREE.BoxGeometry(bodyW, bodyH, bodyL), paintMat);
  tub.position.set(0, 0.38, 0);
  tub.castShadow = true;
  tub.receiveShadow = true;
  root.add(tub);

  // Racing livery side stripe
  const stripe = new THREE.Mesh(new THREE.BoxGeometry(bodyW + 0.04, 0.14, bodyL * 0.88), accentMat);
  stripe.position.set(0, 0.42, 0);
  root.add(stripe);

  // Front bullbar / rally bumper (+Z is front)
  const frontBumper = new THREE.Mesh(new THREE.BoxGeometry(bodyW * 0.96, 0.28, 0.32), trimMat);
  frontBumper.position.set(0, 0.22, bodyL * 0.5 + 0.08);
  frontBumper.castShadow = true;
  root.add(frontBumper);

  // Rear bumper & diffuser (-Z is rear)
  const rearBumper = new THREE.Mesh(new THREE.BoxGeometry(bodyW * 0.94, 0.26, 0.26), trimMat);
  rearBumper.position.set(0, 0.22, -bodyL * 0.5 - 0.04);
  root.add(rearBumper);

  // Cabin / greenhouse
  const cabinW = bodyW * (isTruck ? 0.84 : 0.78);
  const cabinH = isTruck ? 0.72 : isCoupe ? 0.52 : 0.6;
  const cabinL = isTruck ? 1.85 : isCoupe ? 1.95 : 1.7;
  const cabinZ = isTruck ? 0.25 : -0.15;

  const cabin = new THREE.Mesh(new THREE.BoxGeometry(cabinW, cabinH, cabinL), trimMat);
  cabin.position.set(0, 0.38 + bodyH * 0.5 + cabinH * 0.42, cabinZ);
  cabin.castShadow = true;
  root.add(cabin);

  // Windshield (angled)
  const windshield = new THREE.Mesh(new THREE.BoxGeometry(cabinW - 0.12, cabinH * 0.82, 0.12), glassMat);
  windshield.position.set(0, 0.38 + bodyH * 0.5 + cabinH * 0.4, cabinZ + cabinL * 0.5 + 0.06);
  windshield.rotation.x = -0.35;
  root.add(windshield);

  // Roof LED rally lightbar
  const lightBar = new THREE.Mesh(new THREE.BoxGeometry(cabinW * 0.78, 0.11, 0.14), headlightMat);
  lightBar.position.set(0, 0.38 + bodyH * 0.5 + cabinH * 0.88, cabinZ + cabinL * 0.35);
  root.add(lightBar);

  // Model-specific silhouettes
  if (isTruck) {
    // Trophy truck rear roll-cage & spare tire
    const rackL = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.5, 6), metalMat);
    rackL.position.set(cabinW * 0.42, 0.98, -1.25);
    rackL.rotation.x = 0.55;
    const rackR = rackL.clone();
    rackR.position.x = -cabinW * 0.42;
    root.add(rackL, rackR);

    const spare = new THREE.Mesh(new THREE.CylinderGeometry(0.46, 0.46, 0.32, 14), trimMat);
    spare.rotation.z = Math.PI / 2;
    spare.rotation.y = Math.PI / 2;
    spare.rotation.x = 0.4;
    spare.position.set(0, 0.85, -1.48);
    spare.castShadow = true;
    root.add(spare);
  } else if (isCoupe) {
    // Dakar coupe rear wing & hood scoop
    const wing = new THREE.Mesh(new THREE.BoxGeometry(bodyW * 0.96, 0.08, 0.42), accentMat);
    wing.position.set(0, 1.15, -bodyL * 0.45);
    wing.castShadow = true;
    const strutL = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 0.24), trimMat);
    strutL.position.set(0.62, 0.92, -bodyL * 0.45);
    const strutR = strutL.clone();
    strutR.position.x = -0.62;
    const scoop = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.14, 0.85), trimMat);
    scoop.position.set(0, 0.74, 1.05);
    root.add(wing, strutL, strutR, scoop);
  } else {
    // Dune Viper buggy: angled spare tire & rear aero spoiler
    const spare = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.26, 14), trimMat);
    spare.rotation.x = 0.75;
    spare.position.set(0, 0.82, -1.45);
    spare.castShadow = true;
    const spoiler = new THREE.Mesh(new THREE.BoxGeometry(bodyW * 0.84, 0.07, 0.32), accentMat);
    spoiler.position.set(0, 1.08, -1.85);
    root.add(spare, spoiler);
  }

  // Headlights (+Z front)
  const hlGeo = new THREE.BoxGeometry(0.38, 0.16, 0.1);
  const hlLeft = new THREE.Mesh(hlGeo, headlightMat);
  hlLeft.position.set(bodyW * 0.32, 0.44, bodyL * 0.5 + 0.02);
  const hlRight = hlLeft.clone();
  hlRight.position.x = -bodyW * 0.32;
  root.add(hlLeft, hlRight);

  // Brake / tail lights (-Z rear)
  const blGeo = new THREE.BoxGeometry(0.42, 0.15, 0.1);
  const blLeft = new THREE.Mesh(blGeo, brakeLights);
  blLeft.position.set(bodyW * 0.32, 0.48, -bodyL * 0.5 - 0.01);
  const blRight = blLeft.clone();
  blRight.position.x = -bodyW * 0.32;
  root.add(blLeft, blRight);

  // Grounded Ambient Occlusion Contact Shadow beneath chassis
  const aoGeo = new THREE.PlaneGeometry(bodyW * 1.45, bodyL * 1.28);
  aoGeo.rotateX(-Math.PI / 2);
  const aoMat = new THREE.MeshBasicMaterial({
    map: getContactAOTexture(),
    transparent: true,
    depthWrite: false,
    opacity: 0.82,
  });
  const contactAO = new THREE.Mesh(aoGeo, aoMat);
  contactAO.position.set(0, -0.34, 0);
  root.add(contactAO);

  // Twin exhausts & HDR nitro flame cones (triggers Emissive Bloom)
  const nitroFlames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color('#38bdf8').multiplyScalar(2.4),
    transparent: true,
    opacity: 0.92,
  });
  const flameGeo = new THREE.ConeGeometry(0.14, 0.95, 8);
  flameGeo.rotateX(-Math.PI / 2);

  for (const side of [-0.42, 0.42]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.35, 8), metalMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(side, 0.22, -bodyL * 0.5 - 0.12);
    root.add(pipe);

    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(side, 0.22, -bodyL * 0.5 - 0.65);
    flame.visible = false;
    root.add(flame);
    nitroFlames.push(flame);
  }

  // 4 Detached Wheel Visuals (positioned in world/chassis space every frame from Rapier suspension)
  const wheels: WheelVisual[] = [];
  const tireMat = new THREE.MeshStandardMaterial({ color: '#18181b', roughness: 0.92, metalness: 0.05 });
  const rimMat = new THREE.MeshStandardMaterial({ color: '#d4d4d8', roughness: 0.3, metalness: 0.8 });
  const hubMat = new THREE.MeshStandardMaterial({ color: spec.accentColor, roughness: 0.35, metalness: 0.5 });

  for (let i = 0; i < 4; i++) {
    const pivot = new THREE.Group();
    const spinGroup = new THREE.Group();

    const tire = new THREE.Mesh(
      new THREE.CylinderGeometry(spec.wheelRadius, spec.wheelRadius, spec.wheelWidth, 18),
      tireMat
    );
    tire.rotation.z = Math.PI / 2;
    tire.castShadow = true;

    const rim = new THREE.Mesh(
      new THREE.CylinderGeometry(spec.wheelRadius * 0.58, spec.wheelRadius * 0.58, spec.wheelWidth + 0.03, 10),
      rimMat
    );
    rim.rotation.z = Math.PI / 2;

    // Cross spokes so wheel spin is unmistakably visible
    const spoke = new THREE.Mesh(
      new THREE.BoxGeometry(spec.wheelWidth + 0.05, spec.wheelRadius * 1.05, 0.09),
      hubMat
    );
    const spoke2 = new THREE.Mesh(
      new THREE.BoxGeometry(spec.wheelWidth + 0.05, 0.09, spec.wheelRadius * 1.05),
      hubMat
    );

    spinGroup.add(tire, rim, spoke, spoke2);
    pivot.add(spinGroup);
    root.add(pivot);
    wheels.push({ pivot, spinGroup });
  }

  return { root, wheels, brakeLights, nitroFlames };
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
  public isDrifting = false;
  public groundedWheels = 0;
  public currentSteer = 0;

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

    // Align chassis +Z with spawnTangent
    const forward = new THREE.Vector3(0, 0, 1);
    const flatTan = new THREE.Vector3(spawnTangent.x, 0, spawnTangent.z).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(forward, flatTan);

    const bodyDesc = rapier.RigidBodyDesc.dynamic()
      .setTranslation(spawnPos.x, spawnPos.y + 1.2, spawnPos.z)
      .setRotation({ x: q.x, y: q.y, z: q.z, w: q.w })
      .setLinearDamping(0.14)
      .setAngularDamping(0.85)
      .setCanSleep(false);

    this.chassisBody = world.createRigidBody(bodyDesc);

    // Low center-of-mass collider for responsive, stable offroad rally handling
    const halfW = this.spec.id === 'baja-titan' ? 1.0 : 0.92;
    const halfH = 0.36;
    const halfL = this.spec.id === 'baja-titan' ? 2.2 : 2.02;
    const colliderDesc = rapier.ColliderDesc.cuboid(halfW, halfH, halfL)
      .setTranslation(0, 0.32, 0)
      .setMass(this.spec.mass)
      .setFriction(0.5)
      .setRestitution(0.08);
    world.createCollider(colliderDesc, this.chassisBody);

    // Initialize Rapier Built-in Vehicle Controller!
    this.controller = world.createVehicleController(this.chassisBody);
    this.controller.indexUpAxis = 1;

    const trackHalf = this.spec.id === 'baja-titan' ? 1.12 : 1.02;
    const frontZ = this.spec.id === 'baja-titan' ? 1.48 : 1.36;
    const rearZ = this.spec.id === 'baja-titan' ? -1.48 : -1.36;
    const attachY = 0.24;

    // 0: FL (+X, +Z), 1: FR (-X, +Z), 2: RL (+X, -Z), 3: RR (-X, -Z)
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
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), flatTan);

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

  public stepPhysics(input: VehicleInput, dt: number, allowDrive: boolean) {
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

    // Speed-sensitive steering smoothing
    const speedFactor = THREE.MathUtils.clamp(1 - this.speedKmh / 240, 0.36, 1.0);
    const targetSteer = allowDrive ? input.steer * this.spec.maxSteerAngle * speedFactor : 0;
    const steerLerp = Math.min(1, dt * 11);
    this.currentSteer = THREE.MathUtils.lerp(this.currentSteer, targetSteer, steerLerp);

    this.controller.setWheelSteering(0, this.currentSteer);
    this.controller.setWheelSteering(1, this.currentSteer);

    // Nitro boost logic
    const wantsBoost = allowDrive && input.boost && this.boost > 1 && input.throttle > 0.1;
    this.isBoosting = wantsBoost;
    if (wantsBoost) {
      this.boost = Math.max(0, this.boost - dt * 28);
    } else {
      // Passive recharge + faster recharge while drifting
      const regen = this.isDrifting ? 18 : 5.5;
      this.boost = Math.min(100, this.boost + dt * regen);
    }

    // Engine & braking forces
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
      // Gentle natural engine braking
      brakeForce = 8;
    }

    // AWD torque split (45% front, 55% rear)
    const frontForce = engineForce * 0.45;
    const rearForce = engineForce * 0.55;

    this.controller.setWheelEngineForce(0, frontForce);
    this.controller.setWheelEngineForce(1, frontForce);
    this.controller.setWheelEngineForce(2, rearForce);
    this.controller.setWheelEngineForce(3, rearForce);

    // Handbrake drift tuning
    const driftingInput = allowDrive && input.handbrake && this.speedKmh > 28;
    const rearFriction = driftingInput ? 0.82 : this.spec.frictionSlip;
    this.controller.setWheelFrictionSlip(2, rearFriction);
    this.controller.setWheelFrictionSlip(3, rearFriction);

    const rearBrake = driftingInput ? this.spec.brakeForce * 0.65 : brakeForce;
    this.controller.setWheelBrake(0, brakeForce);
    this.controller.setWheelBrake(1, brakeForce);
    this.controller.setWheelBrake(2, rearBrake);
    this.controller.setWheelBrake(3, rearBrake);

    // Extra forward push during nitro boost for punchy feel
    if (this.isBoosting && this.groundedWheels >= 2) {
      const f = forwardVec.clone().multiplyScalar(this.spec.boostForce * 1.15 * dt);
      this.chassisBody.applyImpulse({ x: f.x, y: 0, z: f.z }, true);
    }

    // Subtle downforce & upright anti-roll stabilization so high-speed desert jumps feel heroic
    if (this.speedKmh > 45 && this.groundedWheels >= 2) {
      const downforce = -this.spec.mass * 0.06 * (this.speedKmh / 100) * dt;
      this.chassisBody.applyImpulse({ x: 0, y: downforce, z: 0 }, true);
    }

    // Gentle upright torque if car tilts excessively
    if (upVec.y < 0.72) {
      const worldUp = new THREE.Vector3(0, 1, 0);
      const axis = new THREE.Vector3().crossVectors(upVec, worldUp);
      const strength = this.spec.mass * 3.8 * dt;
      this.chassisBody.applyTorqueImpulse({ x: axis.x * strength, y: axis.y * strength, z: axis.z * strength }, true);
    }

    // Update Rapier Vehicle Controller!
    this.controller.updateVehicle(dt);

    // Grounded wheel count & drift detection
    let grounded = 0;
    for (let i = 0; i < 4; i++) {
      if (this.controller.wheelIsInContact(i)) grounded++;
    }
    this.groundedWheels = grounded;
    this.isDrifting =
      grounded >= 2 &&
      this.speedKmh > 35 &&
      (Math.abs(this.lateralSpeedMs) > 4.2 || (driftingInput && Math.abs(this.currentSteer) > 0.08));

    // Compute realistic 6-speed gearbox & normalized RPM (0..1)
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

    // Visual brake lights & nitro flames
    this.meshBundle.brakeLights.emissiveIntensity = input.brake > 0.1 || input.handbrake ? 2.6 : 0.45;
    for (const flame of this.meshBundle.nitroFlames) {
      flame.visible = this.isBoosting;
      if (this.isBoosting) {
        const flicker = 0.8 + Math.random() * 0.55;
        flame.scale.set(1, 1, flicker);
      }
    }
  }

  public syncVisuals(dt: number) {
    const pos = this.chassisBody.translation();
    const rot = this.chassisBody.rotation();

    this.meshBundle.root.position.set(pos.x, pos.y, pos.z);
    this.meshBundle.root.quaternion.set(rot.x, rot.y, rot.z, rot.w);

    for (let i = 0; i < 4; i++) {
      const wVis = this.meshBundle.wheels[i];
      const conn = this.wheelOffsets[i];
      const suspLen = this.controller.wheelSuspensionLength(i) ?? this.spec.suspensionRestLength;
      const steer = this.controller.wheelSteering(i) ?? 0;

      wVis.pivot.position.set(conn.x, conn.y - suspLen, conn.z);
      wVis.pivot.rotation.y = steer;

      // Smooth visual tire spin proportional to linear speed
      this.wheelSpinAngles[i] += (this.forwardSpeedMs / this.spec.wheelRadius) * dt;
      wVis.spinGroup.rotation.x = this.wheelSpinAngles[i];
    }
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

  public dispose(scene: THREE.Scene, world: RAPIER.World) {
    scene.remove(this.meshBundle.root);
    world.removeVehicleController(this.controller);
    world.removeRigidBody(this.chassisBody);
  }
}

/**
 * Competitive AI Desert Rally Opponent following the circuit spline
 * with lane offsets, corner braking, dust emission hooks, and subtle rubber-banding.
 */
export class AIRacer {
  public id: string;
  public name: string;
  public color: string;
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
  private track: DesertTrack;
  private totalLaps: number;

  constructor(
    scene: THREE.Scene,
    track: DesertTrack,
    id: string,
    name: string,
    vehicleId: VehicleId,
    color: string,
    startT: number,
    laneOffset: number,
    baseMaxSpeed: number,
    totalLaps: number
  ) {
    this.id = id;
    this.name = name;
    this.color = color;
    this.track = track;
    this.splineT = startT;
    this.laneOffset = laneOffset;
    this.baseMaxSpeed = baseMaxSpeed;
    this.totalLaps = totalLaps;

    const spec = VEHICLE_SPECS[vehicleId];
    this.meshBundle = buildCarMesh(spec, color);
    scene.add(this.meshBundle.root);

    // Position wheels statically in chassis frame for AI
    const trackHalf = vehicleId === 'baja-titan' ? 1.12 : 1.02;
    const frontZ = vehicleId === 'baja-titan' ? 1.48 : 1.36;
    const offsets = [
      [trackHalf, -0.1, frontZ],
      [-trackHalf, -0.1, frontZ],
      [trackHalf, -0.1, -frontZ],
      [-trackHalf, -0.1, -frontZ],
    ];
    for (let i = 0; i < 4; i++) {
      this.meshBundle.wheels[i].pivot.position.set(offsets[i][0], offsets[i][1], offsets[i][2]);
    }

    this.placeOnSpline(startT);
  }

  private placeOnSpline(t: number) {
    const wrappedT = ((t % 1) + 1) % 1;
    const pt = this.track.curve.getPointAt(wrappedT);
    const tan = this.track.curve.getTangentAt(wrappedT).normalize();
    const right = new THREE.Vector3().crossVectors(tan, new THREE.Vector3(0, 1, 0)).normalize();

    this.position.copy(pt).addScaledVector(right, this.laneOffset);
    this.position.y = this.track.sampleGroundHeight(this.position.x, this.position.z) + 0.52;
    this.heading = Math.atan2(tan.x, tan.z);

    this.meshBundle.root.position.copy(this.position);
    this.meshBundle.root.lookAt(
      this.position.x + tan.x,
      this.position.y + tan.y * 0.4,
      this.position.z + tan.z
    );
  }

  public getProgress(): number {
    return (this.lap - 1) + this.splineT;
  }

  public update(dt: number, allowDrive: boolean, playerProgress: number, raceTimeMs: number) {
    if (!allowDrive) {
      this.speedMs = 0;
      return;
    }

    // Look ahead for corner curvature so AI brakes realistically into turns
    const tNow = this.splineT;
    const tAhead = (tNow + 0.035) % 1;
    const tanNow = this.track.curve.getTangentAt(tNow).normalize();
    const tanAhead = this.track.curve.getTangentAt(tAhead).normalize();
    const turnSharpness = 1 - Math.max(0, tanNow.dot(tanAhead));

    // Gentle rubber-banding keeps races exciting without feeling unfair
    const diff = playerProgress - this.getProgress();
    const rubberBand = THREE.MathUtils.clamp(diff * 8, -5, 7);

    const targetSpeed = Math.max(
      20,
      (this.baseMaxSpeed + rubberBand) * (1 - turnSharpness * 1.45)
    );

    const accel = this.speedMs < targetSpeed ? 14 : 20;
    this.speedMs = THREE.MathUtils.lerp(this.speedMs, targetSpeed, Math.min(1, dt * (accel / 10)));

    const approxTrackLen = this.track.curve.getLength();
    const deltaT = (this.speedMs * dt) / approxTrackLen;
    const prevT = this.splineT;
    this.splineT = (this.splineT + deltaT) % 1;

    if (prevT > 0.85 && this.splineT < 0.15) {
      this.lap++;
      if (this.lap > this.totalLaps && !this.finished) {
        this.finished = true;
        this.finishTimeMs = raceTimeMs;
      }
    }

    this.placeOnSpline(this.splineT);

    // Spin wheels visually
    this.wheelSpin += (this.speedMs / 0.46) * dt;
    for (const w of this.meshBundle.wheels) {
      w.spinGroup.rotation.x = this.wheelSpin;
    }
  }

  public dispose(scene: THREE.Scene) {
    scene.remove(this.meshBundle.root);
  }
}

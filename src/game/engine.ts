import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import RAPIER from '@dimforge/rapier3d-compat';
import { createDesertSkyDome } from './textures';
import {
  createColorGradePass,
  createDesertHDRIEnvironment,
  createMotionBlurPass,
} from './shaders';
import { buildDesertTrack, type DesertTrack } from './track';
import { AIRacer, PlayerVehicle, type VehicleInput } from './vehicle';
import { DesertParticleSystem } from './particles';
import { DesertAudioEngine } from './audio';
import type {
  BestTimeEntry,
  CameraMode,
  GamePhase,
  MinimapPoint,
  RaceConfig,
  RacerMarker,
  TelemetrySnapshot,
  VehicleId,
} from './types';

const STORAGE_KEY = 'wild_and_fast_best_times_v1';

export function loadBestTimes(): BestTimeEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveBestTime(entry: BestTimeEntry): boolean {
  const existing = loadBestTimes();
  const prevBestForMode = existing.find(
    (e) => e.mode === entry.mode && e.totalLaps === entry.totalLaps
  );
  const isNewRecord = !prevBestForMode || entry.totalTimeMs < prevBestForMode.totalTimeMs;

  existing.push(entry);
  existing.sort((a, b) => a.totalTimeMs - b.totalTimeMs);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(existing.slice(0, 12)));
  return isNewRecord;
}

export class DesertRacingEngine {
  private container: HTMLElement;
  private onTelemetry: (snap: TelemetrySnapshot) => void;

  private renderer!: THREE.WebGLRenderer;
  private composer!: EffectComposer;
  private bloomPass!: UnrealBloomPass;
  private motionBlurPass!: ShaderPass;
  private colorGradePass!: ShaderPass;
  private disposeHDRI: (() => void) | null = null;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private sunLight!: THREE.DirectionalLight;
  private shaderTime = 0;

  private rapier!: typeof RAPIER;
  private world!: RAPIER.World;
  private track!: DesertTrack;
  private player!: PlayerVehicle;
  private aiRacers: AIRacer[] = [];
  private particles!: DesertParticleSystem;
  public audio = new DesertAudioEngine();

  private phase: GamePhase = 'menu';
  private config: RaceConfig = {
    vehicleId: 'dune-viper',
    totalLaps: 3,
    mode: 'race',
  };

  private cameraMode: CameraMode = 'chase';
  private camPos = new THREE.Vector3();
  private camTarget = new THREE.Vector3();
  private menuOrbitAngle = 0.7;

  // Race state
  private countdownTimer = 3.2;
  private lastCountdownInt = 4;
  private raceTimeMs = 0;
  private lapStartMs = 0;
  private lap = 1;
  private nextCheckpoint = 1;
  private lapTimesMs: number[] = [];
  private bestLapMs: number | null = null;
  private newRecord = false;
  private driftScore = 0;
  private totalDriftScore = 0;
  private boostPadCooldown = 0;
  private eventCounter = 0;
  private lastEvent: TelemetrySnapshot['lastEvent'] = null;

  // Controls
  private keys = new Set<string>();
  private touchInput: Partial<VehicleInput> = {};

  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private telemetryTimer = 0;
  private dustTimer = 0;
  private disposed = false;

  constructor(container: HTMLElement, onTelemetry: (snap: TelemetrySnapshot) => void) {
    this.container = container;
    this.onTelemetry = onTelemetry;
  }

  public async init(): Promise<MinimapPoint[]> {
    await RAPIER.init();
    this.rapier = RAPIER;

    // 1. Three.js Renderer + ACES Filmic Tone Mapping + Soft Directional Shadows
    this.renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.06;
    this.container.appendChild(this.renderer.domElement);

    // 2. Scene, HDRI Sky IBL Environment & Volumetric Desert Haze Atmosphere
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2('#e4b078', 0.0022);
    this.scene.add(createDesertSkyDome());

    const hdri = createDesertHDRIEnvironment(this.renderer);
    this.scene.environment = hdri.envMap;
    this.scene.environmentIntensity = 0.85;
    this.disposeHDRI = hdri.dispose;

    this.camera = new THREE.PerspectiveCamera(
      64,
      this.container.clientWidth / Math.max(1, this.container.clientHeight),
      0.2,
      1400
    );

    const hemi = new THREE.HemisphereLight('#ffe9c4', '#9a5b32', 0.95);
    this.scene.add(hemi);

    // Soft Directional Shadows with penumbra smoothing & normal bias
    this.sunLight = new THREE.DirectionalLight('#fff2d6', 2.45);
    this.sunLight.position.set(80, 75, -90);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 10;
    this.sunLight.shadow.camera.far = 260;
    const d = 58;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.radius = 4;
    this.sunLight.shadow.bias = -0.0003;
    this.sunLight.shadow.normalBias = 0.035;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Post-Processing Pipeline:
    // RenderPass -> Emissive UnrealBloomPass -> Velocity MotionBlurPass -> Desert ColorGradePass -> ACES Filmic OutputPass
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.38, 0.55, 0.88);
    this.composer.addPass(this.bloomPass);
    this.motionBlurPass = createMotionBlurPass();
    this.composer.addPass(this.motionBlurPass);
    this.colorGradePass = createColorGradePass();
    this.composer.addPass(this.colorGradePass);
    this.composer.addPass(new OutputPass());

    // 3. Rapier Physics World
    this.world = new this.rapier.World({ x: 0, y: -15.5, z: 0 });

    // 4. Track & Particles
    this.track = buildDesertTrack(this.scene, this.rapier, this.world);
    this.particles = new DesertParticleSystem(this.scene);

    // 5. Spawn Initial Preview Vehicle on the Starting Grid
    this.spawnRacers(this.config);

    // Listeners
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);

    this.lastTime = performance.now();
    this.emitTelemetry();
    this.loop(this.lastTime);

    return this.track.minimapPoints;
  }

  public setPreviewVehicle(vehicleId: VehicleId) {
    if (this.config.vehicleId === vehicleId && this.player) return;
    this.config.vehicleId = vehicleId;
    this.spawnRacers(this.config);
  }

  public startRace(config: RaceConfig) {
    this.audio.unlock();
    this.config = { ...config };
    this.spawnRacers(this.config);

    this.phase = 'countdown';
    this.countdownTimer = 3.2;
    this.lastCountdownInt = 4;
    this.raceTimeMs = 0;
    this.lapStartMs = 0;
    this.lap = 1;
    this.nextCheckpoint = 1;
    this.lapTimesMs = [];
    this.bestLapMs = null;
    this.newRecord = false;
    this.driftScore = 0;
    this.totalDriftScore = 0;
    this.lastEvent = null;
    this.track.setActiveCheckpoint(1);

    // Snap chase camera cleanly behind car
    const pos = this.player.getPosition();
    const fwd = this.player.getForwardVector();
    this.camPos.copy(pos).addScaledVector(fwd, -10).add(new THREE.Vector3(0, 4.5, 0));
    this.camTarget.copy(pos).addScaledVector(fwd, 5);

    this.emitTelemetry();
  }

  public restartRace() {
    this.startRace(this.config);
  }

  public returnToMenu() {
    this.phase = 'menu';
    this.spawnRacers(this.config);
    this.audio.update(0, 0, false, false, false);
    this.emitTelemetry();
  }

  public togglePause() {
    if (this.phase === 'racing') {
      this.phase = 'paused';
      this.audio.update(0, 0, false, false, false);
      this.emitTelemetry();
    } else if (this.phase === 'paused') {
      this.phase = 'racing';
      this.lastTime = performance.now();
      this.emitTelemetry();
    }
  }

  public cycleCamera() {
    const order: CameraMode[] = ['chase', 'far', 'hood'];
    const idx = order.indexOf(this.cameraMode);
    this.cameraMode = order[(idx + 1) % order.length];
    this.emitTelemetry();
  }

  public toggleMute() {
    this.audio.unlock();
    this.audio.setMuted(!this.audio.muted);
    this.emitTelemetry();
  }

  public resetVehicleOnTrack() {
    if (this.phase !== 'racing') return;
    const closest = this.track.getClosestTrackT(this.player.getPosition());
    this.player.resetTo(closest.point, closest.tangent);
  }

  public setTouchInput(partial: Partial<VehicleInput>) {
    this.audio.unlock();
    this.touchInput = { ...this.touchInput, ...partial };
  }

  private spawnRacers(cfg: RaceConfig) {
    if (this.player) {
      this.player.dispose(this.scene, this.world);
    }
    for (const ai of this.aiRacers) {
      ai.dispose(this.scene);
    }
    this.aiRacers = [];

    const startT = 0.992;
    const startPt = this.track.curve.getPointAt(startT);
    const startTan = this.track.curve.getTangentAt(startT).normalize();
    const right = new THREE.Vector3().crossVectors(startTan, new THREE.Vector3(0, 1, 0)).normalize();

    const playerPos = startPt.clone().addScaledVector(right, cfg.mode === 'race' ? -2.8 : 0);
    this.player = new PlayerVehicle(
      this.scene,
      this.rapier,
      this.world,
      cfg.vehicleId,
      playerPos,
      startTan
    );

    if (cfg.mode === 'race') {
      const rivalSpecs: { id: string; name: string; vId: VehicleId; color: string; t: number; lane: number; speed: number }[] = [
        { id: 'ai-1', name: 'Scorpion', vId: 'mirage-gt', color: '#0284c7', t: 0.996, lane: 2.9, speed: 45 },
        { id: 'ai-2', name: 'Sandstorm', vId: 'baja-titan', color: '#dc2626', t: 0.986, lane: 2.9, speed: 42 },
        { id: 'ai-3', name: 'Sidewinder', vId: 'dune-viper', color: '#16a34a', t: 0.982, lane: -2.8, speed: 39 },
      ];
      for (const r of rivalSpecs) {
        this.aiRacers.push(
          new AIRacer(
            this.scene,
            this.track,
            r.id,
            r.name,
            r.vId,
            r.color,
            r.t,
            r.lane,
            r.speed,
            cfg.totalLaps
          )
        );
      }
    }
  }

  private readInput(): VehicleInput {
    const throttle =
      this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : (this.touchInput.throttle ?? 0);
    const brake =
      this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : (this.touchInput.brake ?? 0);

    let steer = this.touchInput.steer ?? 0;
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) steer += 1;
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) steer -= 1;
    steer = THREE.MathUtils.clamp(steer, -1, 1);

    const handbrake = this.keys.has('Space') || Boolean(this.touchInput.handbrake);
    const boost =
      this.keys.has('ShiftLeft') || this.keys.has('ShiftRight') || Boolean(this.touchInput.boost);

    return { throttle, brake, steer, handbrake, boost };
  }

  private pushEvent(type: NonNullable<TelemetrySnapshot['lastEvent']>['type'], text: string) {
    this.eventCounter++;
    this.lastEvent = { id: this.eventCounter, type, text };
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawDt = Math.min(0.05, (now - this.lastTime) / 1000);
    this.lastTime = now;

    if (this.phase !== 'paused') {
      this.shaderTime += rawDt;
      this.track.updateShaders(this.shaderTime);
      this.updateSimulation(rawDt);
    }

    this.composer.render();
  };

  private updateSimulation(dt: number) {
    const fixedStep = 1 / 60;

    // Handle countdown state
    if (this.phase === 'countdown') {
      this.countdownTimer -= dt;
      const curInt = Math.ceil(this.countdownTimer);
      if (curInt < this.lastCountdownInt && curInt >= 1 && curInt <= 3) {
        this.lastCountdownInt = curInt;
        this.audio.playCountdownBeep(false);
        this.emitTelemetry();
      }
      if (this.countdownTimer <= 0) {
        this.phase = 'racing';
        this.audio.playCountdownBeep(true);
        this.emitTelemetry();
      }
    }

    const allowDrive = this.phase === 'racing';
    const input = this.readInput();

    // Fixed-timestep Rapier physics loop
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= fixedStep && steps < 4) {
      this.player.stepPhysics(input, fixedStep, allowDrive);
      this.world.step();
      this.accumulator -= fixedStep;
      steps++;
    }

    this.player.syncVisuals(dt);

    // Update race timers, checkpoints, drift score, boost pads, and AI
    const playerPos = this.player.getPosition();
    const closest = this.track.getClosestTrackT(playerPos);
    const playerProgress = (this.lap - 1) + closest.t;

    if (this.phase === 'racing') {
      this.raceTimeMs += dt * 1000;

      // Drift scoring
      if (this.player.isDrifting) {
        this.driftScore += dt * (45 + this.player.speedKmh * 0.9);
      } else if (this.driftScore > 80) {
        const banked = Math.round(this.driftScore);
        this.totalDriftScore += banked;
        this.pushEvent('drift', `DRIFT +${banked}`);
        this.driftScore = 0;
      } else {
        this.driftScore = 0;
      }

      // Boost pad collision
      this.boostPadCooldown = Math.max(0, this.boostPadCooldown - dt);
      if (this.boostPadCooldown <= 0) {
        for (const pad of this.track.boostPads) {
          if (playerPos.distanceTo(pad.position) < pad.radius) {
            this.player.applyPadBoost();
            this.audio.playBoostPad();
            this.boostPadCooldown = 1.4;
            this.pushEvent('boost', 'TURBO PAD!');
            break;
          }
        }
      }

      // Checkpoint check
      const targetCp = this.track.checkpoints[this.nextCheckpoint];
      if (targetCp && playerPos.distanceTo(targetCp.position) < 16.5) {
        if (this.nextCheckpoint === 0) {
          // Completed a lap!
          const lapDuration = this.raceTimeMs - this.lapStartMs;
          this.lapTimesMs.push(lapDuration);
          if (this.bestLapMs === null || lapDuration < this.bestLapMs) {
            this.bestLapMs = lapDuration;
          }
          this.lapStartMs = this.raceTimeMs;

          if (this.lap >= this.config.totalLaps) {
            this.phase = 'finished';
            this.audio.playLapFanfare(true);
            this.newRecord = saveBestTime({
              vehicleId: this.config.vehicleId,
              mode: this.config.mode,
              totalLaps: this.config.totalLaps,
              totalTimeMs: this.raceTimeMs,
              bestLapMs: this.bestLapMs ?? lapDuration,
              dateIso: new Date().toISOString(),
            });
            this.emitTelemetry();
          } else {
            this.lap++;
            this.nextCheckpoint = 1;
            this.track.setActiveCheckpoint(1);
            this.audio.playLapFanfare(false);
            this.pushEvent('lap', `LAP ${this.lap} / ${this.config.totalLaps}`);
          }
        } else {
          this.audio.playCheckpoint();
          this.nextCheckpoint = (this.nextCheckpoint + 1) % this.track.checkpoints.length;
          this.track.setActiveCheckpoint(this.nextCheckpoint);
        }
      }
    }

    // Update AI Racers
    for (const ai of this.aiRacers) {
      ai.update(dt, this.phase === 'racing' || this.phase === 'finished', playerProgress, this.raceTimeMs);
    }

    // Emit desert dust & nitro particles
    this.dustTimer += dt;
    if (this.dustTimer > 0.032) {
      this.dustTimer = 0;
      if (this.player.speedKmh > 18 && this.player.groundedWheels >= 2) {
        const fwd = this.player.getForwardVector();
        const right = new THREE.Vector3().crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize();
        const rearL = playerPos.clone().addScaledVector(fwd, -1.7).addScaledVector(right, -0.95);
        const rearR = playerPos.clone().addScaledVector(fwd, -1.7).addScaledVector(right, 0.95);
        rearL.y -= 0.15;
        rearR.y -= 0.15;
        this.particles.emitDust(rearL, this.player.isDrifting);
        this.particles.emitDust(rearR, this.player.isDrifting);
        if (this.player.isBoosting) {
          const exhaust = playerPos.clone().addScaledVector(fwd, -2.35);
          this.particles.emitNitro(exhaust, fwd.clone().negate());
        }
      }
      // Subtle AI dust trails
      for (const ai of this.aiRacers) {
        if (ai.speedMs > 12) {
          this.particles.emitDust(ai.position.clone().add(new THREE.Vector3(0, -0.25, 0)), false);
        }
      }
    }
    this.particles.update(dt, playerPos);

    // Drive radial velocity Motion Blur from player speed & nitro boost
    const targetBlur =
      this.phase === 'racing'
        ? THREE.MathUtils.clamp((this.player.speedKmh - 75) / 145, 0, 1) * 0.65 +
          (this.player.isBoosting ? 0.42 : 0)
        : 0;
    this.motionBlurPass.uniforms.uStrength.value = THREE.MathUtils.lerp(
      this.motionBlurPass.uniforms.uStrength.value,
      targetBlur,
      Math.min(1, dt * 8)
    );

    // Move directional sun shadow frustum with the player for razor-sharp shadows everywhere
    this.sunLight.position.set(playerPos.x + 55, playerPos.y + 68, playerPos.z - 65);
    this.sunLight.target.position.copy(playerPos);
    this.sunLight.target.updateMatrixWorld();

    // Update audio engine
    this.audio.update(
      this.player.rpm,
      this.player.speedKmh,
      this.player.isDrifting,
      this.player.isBoosting,
      this.phase === 'racing' || this.phase === 'countdown'
    );

    // Update Camera
    this.updateCamera(dt, playerPos);

    // Throttled HUD telemetry (~25Hz for silky-smooth React gauges with tiny overhead)
    this.telemetryTimer += dt;
    if (this.telemetryTimer >= 0.04) {
      this.telemetryTimer = 0;
      this.emitTelemetry();
    }
  }

  private updateCamera(dt: number, playerPos: THREE.Vector3) {
    if (this.phase === 'menu' || this.phase === 'finished') {
      this.menuOrbitAngle += dt * 0.32;
      const radius = 8.6;
      const desired = new THREE.Vector3(
        playerPos.x + Math.sin(this.menuOrbitAngle) * radius,
        playerPos.y + 3.2,
        playerPos.z + Math.cos(this.menuOrbitAngle) * radius
      );
      this.camera.position.lerp(desired, Math.min(1, dt * 4));
      this.camera.lookAt(playerPos.x, playerPos.y + 0.9, playerPos.z);
      this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, 54, Math.min(1, dt * 4));
      this.camera.updateProjectionMatrix();
      return;
    }

    const fwd = this.player.getForwardVector();
    let desiredPos: THREE.Vector3;
    let desiredTarget: THREE.Vector3;

    if (this.cameraMode === 'hood') {
      desiredPos = playerPos.clone().addScaledVector(fwd, 0.9).add(new THREE.Vector3(0, 1.38, 0));
      desiredTarget = playerPos.clone().addScaledVector(fwd, 18).add(new THREE.Vector3(0, 1.0, 0));
      this.camPos.copy(desiredPos);
      this.camTarget.copy(desiredTarget);
    } else {
      const dist = this.cameraMode === 'far' ? 11.2 : 8.2;
      const height = this.cameraMode === 'far' ? 4.8 : 3.35;
      desiredPos = playerPos
        .clone()
        .addScaledVector(fwd, -dist)
        .add(new THREE.Vector3(0, height, 0));
      // Prevent camera dipping under desert dunes
      const groundAtCam = this.track.sampleGroundHeight(desiredPos.x, desiredPos.z);
      desiredPos.y = Math.max(desiredPos.y, groundAtCam + 1.4);

      desiredTarget = playerPos.clone().addScaledVector(fwd, 5.5).add(new THREE.Vector3(0, 1.15, 0));
      this.camPos.lerp(desiredPos, Math.min(1, dt * 8.5));
      this.camTarget.lerp(desiredTarget, Math.min(1, dt * 12));
    }

    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camTarget);

    // Dynamic FOV rush with speed & nitro boost
    const speedFov = 62 + (this.player.speedKmh / 210) * 14 + (this.player.isBoosting ? 8 : 0);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, speedFov, Math.min(1, dt * 6));
    this.camera.updateProjectionMatrix();
  }

  private emitTelemetry() {
    const pos = this.player.getPosition();
    const fwd = this.player.getForwardVector();
    const closest = this.track.getClosestTrackT(pos);
    const wrongWay =
      this.phase === 'racing' &&
      this.player.speedKmh > 12 &&
      fwd.dot(closest.tangent) < -0.35;

    const playerProgress = (this.lap - 1) + closest.t;
    const racers: RacerMarker[] = [
      {
        id: 'player',
        name: 'YOU',
        x: pos.x,
        z: pos.z,
        heading: this.player.getHeading(),
        color: this.player.spec.accentColor,
        isPlayer: true,
        progress: playerProgress,
        finished: this.phase === 'finished',
        finishTimeMs: this.phase === 'finished' ? this.raceTimeMs : null,
      },
      ...this.aiRacers.map((ai) => ({
        id: ai.id,
        name: ai.name,
        x: ai.position.x,
        z: ai.position.z,
        heading: ai.heading,
        color: ai.color,
        isPlayer: false,
        progress: ai.getProgress(),
        finished: ai.finished,
        finishTimeMs: ai.finishTimeMs,
      })),
    ];

    racers.sort((a, b) => b.progress - a.progress);
    const position = Math.max(1, racers.findIndex((r) => r.isPlayer) + 1);
    const cp = this.track.checkpoints[this.nextCheckpoint] ?? this.track.checkpoints[0];

    this.onTelemetry({
      phase: this.phase,
      countdown: Math.max(0, Math.ceil(this.countdownTimer)),
      speedKmh: Math.round(this.player.speedKmh),
      rpm: this.player.rpm,
      gear: this.player.gear,
      boost: Math.round(this.player.boost),
      isBoosting: this.player.isBoosting,
      isDrifting: this.player.isDrifting,
      driftScore: Math.round(this.driftScore),
      totalDriftScore: this.totalDriftScore,
      lap: this.lap,
      totalLaps: this.config.totalLaps,
      checkpoint: this.nextCheckpoint === 0 ? this.track.checkpoints.length : this.nextCheckpoint,
      totalCheckpoints: this.track.checkpoints.length,
      raceTimeMs: this.raceTimeMs,
      currentLapMs: this.raceTimeMs - this.lapStartMs,
      lapTimesMs: [...this.lapTimesMs],
      bestLapMs: this.bestLapMs,
      position,
      totalRacers: racers.length,
      wrongWay,
      cameraMode: this.cameraMode,
      muted: this.audio.muted,
      racers,
      nextCheckpointPos: { x: cp.position.x, z: cp.position.z },
      newRecord: this.newRecord,
      lastEvent: this.lastEvent,
    });
  }

  private handleResize = () => {
    if (!this.renderer || !this.camera) return;
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
    this.composer?.setSize(w, h);
    this.bloomPass?.setSize(w, h);
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    this.keys.add(e.code);

    if (e.code === 'KeyC' && (this.phase === 'racing' || this.phase === 'countdown')) {
      this.cycleCamera();
    } else if (e.code === 'KeyR' && this.phase === 'racing') {
      this.resetVehicleOnTrack();
    } else if (e.code === 'KeyM') {
      this.toggleMute();
    } else if (e.code === 'Escape' && (this.phase === 'racing' || this.phase === 'paused')) {
      this.togglePause();
    }
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code);
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    this.audio.dispose();
    this.particles?.dispose(this.scene);
    this.disposeHDRI?.();
    this.renderer?.dispose();
    if (this.renderer?.domElement && this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

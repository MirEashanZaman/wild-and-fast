import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import type { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { initJolt, JoltPhysicsWorld } from './physics';
import { createAlpineSkyDome, createDesertSkyDome, createNightCitySkyDome } from './textures';
import { disposeKTX2Loader, initKTX2Loader } from './ktx2';
import {
  createCelestialBody,
  createColorGradePass,
  createDesertHDRIEnvironment,
  createMotionBlurPass,
  DESERT_SUN_DIR,
  loadPolyHavenHDRI,
} from './shaders';
import { buildTrack, type DesertTrack } from './track';
import { DEFAULT_MAP_ID, getMapConfig, type MapConfig, type MapId } from './maps';
import {
  AIRacer,
  getDistinctAILiveryColors,
  PlayerVehicle,
  STEERING_CONFIG,
  type VehicleInput,
} from './vehicle';
import { DesertParticleSystem } from './particles';
import { DesertTireTracks } from './tireTracks';
import { DesertAudioEngine } from './audio';
import { SPEED_AND_LENS_CONFIG } from './speedFxConfig';
import type {
  BestTimeEntry,
  CameraMode,
  GamePhase,
  MinimapPoint,
  QualityPreset,
  RaceConfig,
  RacerMarker,
  TelemetrySnapshot,
  VehicleId,
} from './types';

const STORAGE_KEY = 'wild_and_fast_best_times_v1';
const QUALITY_STORAGE_KEY = 'wild_and_fast_quality_v1';
const MOTION_BLUR_STORAGE_KEY = 'wild_and_fast_motion_blur_v1';
const CAMERA_SHAKE_STORAGE_KEY = 'wild_and_fast_camera_shake_v1';
const LENS_DROPS_STORAGE_KEY = 'wild_and_fast_lens_drops_v1';

export function loadSavedQuality(): QualityPreset {
  try {
    const saved = localStorage.getItem(QUALITY_STORAGE_KEY);
    if (saved === 'low' || saved === 'medium' || saved === 'high') return saved;
  } catch {
    // ignore storage errors
  }
  return 'medium';
}

export function loadSavedMotionBlur(): boolean {
  try {
    const saved = localStorage.getItem(MOTION_BLUR_STORAGE_KEY);
    if (saved === 'false') return false;
    if (saved === 'true') return true;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function loadSavedCameraShake(): boolean {
  try {
    const saved = localStorage.getItem(CAMERA_SHAKE_STORAGE_KEY);
    if (saved === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

export function loadSavedLensDrops(): boolean {
  try {
    const saved = localStorage.getItem(LENS_DROPS_STORAGE_KEY);
    if (saved === 'false') return false;
  } catch {
    // ignore storage errors
  }
  return true;
}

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
  const entryMap = entry.mapId ?? DEFAULT_MAP_ID;
  const prevBestForMode = existing.find(
    (e) =>
      (e.mapId ?? DEFAULT_MAP_ID) === entryMap &&
      e.mode === entry.mode &&
      e.totalLaps === entry.totalLaps
  );
  const isNewRecord = !prevBestForMode || entry.totalTimeMs < prevBestForMode.totalTimeMs;

  existing.push({ ...entry, mapId: entryMap });
  existing.sort((a, b) => a.totalTimeMs - b.totalTimeMs);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(existing.slice(0, 24)));
  return isNewRecord;
}

export interface LoadProgressState {
  percent: number;
  label: string;
  active: boolean;
}

export class DesertRacingEngine {
  private container: HTMLElement;
  private onTelemetry: (snap: TelemetrySnapshot) => void;
  private onLoadProgress?: (progress: LoadProgressState) => void;

  private renderer!: THREE.WebGLRenderer;
  private composer!: EffectComposer;
  private bloomPass!: UnrealBloomPass;
  private motionBlurPass!: ShaderPass;
  private colorGradePass!: ShaderPass;
  private disposeHDRI: (() => void) | null = null;
  private fallbackSkyDome: THREE.Mesh | null = null;
  private celestialMesh: THREE.Mesh | null = null;
  private sunDirection = DESERT_SUN_DIR.clone();
  private quality: QualityPreset = loadSavedQuality();
  private motionBlurEnabled: boolean = loadSavedMotionBlur();
  private cameraShakeEnabled: boolean = loadSavedCameraShake();
  private lensDropsEnabled: boolean = loadSavedLensDrops();
  private readonly profileOverlayEnabled =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('profile') === '1';
  private readonly lapBenchEnabled =
    typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('bench') === 'lap';
  private profileHudEl: HTMLPreElement | null = null;
  private profileFrameMsSum = 0;
  private profileFrameCount = 0;
  private profileWorstMs = 0;
  private profileLastUiUpdate = 0;
  private lapBenchStarted = false;
  private lapBenchActive = false;
  private lapBenchDone = false;
  private lapBenchT = 0;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private hemiLight!: THREE.HemisphereLight;
  private sunLight!: THREE.DirectionalLight;
  private activeMap: MapConfig = getMapConfig(DEFAULT_MAP_ID);
  private mapLoadGeneration = 0;
  private shaderTime = 0;

  private world!: JoltPhysicsWorld;
  private track!: DesertTrack;
  private player!: PlayerVehicle;
  private aiRacers: AIRacer[] = [];
  private particles!: DesertParticleSystem;
  private tireTracks!: DesertTireTracks;
  public audio = new DesertAudioEngine();

  private phase: GamePhase = 'menu';
  private config: RaceConfig = {
    mapId: DEFAULT_MAP_ID,
    vehicleId: 'dune-viper',
    totalLaps: 3,
    mode: 'race',
  };

  private cameraMode: CameraMode = 'chase';
  private camPos = new THREE.Vector3();
  private camTarget = new THREE.Vector3();
  private camForward = new THREE.Vector3(0, 0, -1);
  private menuOrbitAngle = 0.7;
  private cameraShake = 0;
  private wasAirborne = false;
  private wasPlayerBoosting = false;

  // Race state
  private countdownTimer = 3.2;
  private lastCountdownInt = 4;
  private raceTimeMs = 0;
  private lapStartMs = 0;
  private lap = 1;
  private nextCheckpoint = 1;
  private checkpointsPassed = 0;
  private lapTimesMs: number[] = [];
  private bestLapMs: number | null = null;
  private newRecord = false;
  private driftScore = 0;
  private totalDriftScore = 0;
  private boostPadCooldown = 0;
  private onShoulder = false;
  private offTrack = false;
  private offTrackTimer = 0;
  private surfaceHazard: 'ice' | 'mud' | 'wet' | null = null;
  private stuckTimer = 0;
  private lastValidTrackPos = new THREE.Vector3();
  private lastValidTrackTan = new THREE.Vector3(0, 0, -1);
  private eventCounter = 0;
  private eventTimer = 0;
  private lastEvent: TelemetrySnapshot['lastEvent'] = null;

  // Controls
  private keys = new Set<string>();
  private touchInput: Partial<VehicleInput> = {};

  private rafId = 0;
  private lastTime = 0;
  private accumulator = 0;
  private telemetryTimer = 0;
  private dustTimer = 0;
  private fpsSmoothed = 60;
  private disposed = false;

  constructor(
    container: HTMLElement,
    onTelemetry: (snap: TelemetrySnapshot) => void,
    onLoadProgress?: (progress: LoadProgressState) => void
  ) {
    this.container = container;
    this.onTelemetry = onTelemetry;
    this.onLoadProgress = onLoadProgress;
  }

  private reportProgress(percent: number, label: string, active = true) {
    this.onLoadProgress?.({
      percent: Math.max(0, Math.min(100, Math.round(percent))),
      label,
      active,
    });
  }

  public async init(): Promise<MinimapPoint[]> {
    this.reportProgress(8, 'Loading JoltPhysics WASM engine...', true);

    // Track real asset downloads (GLBs, KTX2 textures, HDRIs) via Three.js DefaultLoadingManager
    const mgr = THREE.DefaultLoadingManager;
    mgr.onStart = (url, loaded, total) => {
      const name = url.split('/').pop()?.split('?')[0] || 'asset';
      const pct = total > 0 ? 30 + (loaded / total) * 68 : 35;
      this.reportProgress(pct, `Loading ${name}...`, true);
    };
    mgr.onProgress = (url, loaded, total) => {
      const name = url.split('/').pop()?.split('?')[0] || 'asset';
      const pct = total > 0 ? 30 + (loaded / total) * 68 : 50;
      this.reportProgress(pct, `Loading ${name} (${loaded}/${total})`, true);
    };
    mgr.onLoad = () => {
      this.reportProgress(100, 'Ready', false);
    };

    const jolt = await initJolt();
    if (this.disposed) return [];
    this.reportProgress(28, `Building ${this.activeMap.name} circuit...`, true);

    // 1. Three.js Renderer + Correct sRGB Output + ACES Filmic Tone Mapping + Soft Directional Shadows
    THREE.ColorManagement.enabled = true;
    this.renderer = new THREE.WebGLRenderer({
      antialias: this.quality !== 'low',
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.94;
    initKTX2Loader(this.renderer);

    // Ensure canvas always fills container, stays behind UI, and never intercepts UI clicks
    this.container.innerHTML = '';
    const canvas = this.renderer.domElement;
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.style.zIndex = '0';
    canvas.style.pointerEvents = 'none';
    this.container.appendChild(canvas);

    // 2. Scene, Lights & Post-Processing Pipeline (configured dynamically per active MapConfig)
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.FogExp2(this.activeMap.sky.fogColor, this.activeMap.sky.fogDensity);

    this.camera = new THREE.PerspectiveCamera(
      64,
      this.container.clientWidth / Math.max(1, this.container.clientHeight),
      0.2,
      1400
    );

    this.hemiLight = new THREE.HemisphereLight(
      this.activeMap.lighting.hemiSky,
      this.activeMap.lighting.hemiGround,
      this.activeMap.lighting.hemiIntensity
    );
    this.scene.add(this.hemiLight);

    // Directional Sun with Tight, Crisp Soft Shadows
    this.sunLight = new THREE.DirectionalLight(
      this.activeMap.lighting.sunColor,
      this.activeMap.lighting.sunIntensity
    );
    this.sunLight.position.copy(this.sunDirection).multiplyScalar(95);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 15;
    this.sunLight.shadow.camera.far = 210;
    const d = 34;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.camera.updateProjectionMatrix();
    this.sunLight.shadow.radius = 2.8;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.024;
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Post-Processing Pipeline:
    // RenderPass -> Subtle Emissive UnrealBloomPass -> Velocity MotionBlurPass -> ColorGradePass -> ACES Filmic sRGB OutputPass
    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.composer = new EffectComposer(this.renderer);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(w, h), 0.18, 0.38, 1.0);
    this.composer.addPass(this.bloomPass);
    this.motionBlurPass = createMotionBlurPass();
    this.composer.addPass(this.motionBlurPass);
    this.colorGradePass = createColorGradePass();
    this.composer.addPass(this.colorGradePass);
    this.composer.addPass(new OutputPass());

    // 3. JoltPhysics World & Shared Effects (strong -17.5 m/s^2 gravity keeps cars planted)
    this.world = new JoltPhysicsWorld(jolt, -17.5);
    this.tireTracks = new DesertTireTracks(this.scene);
    this.particles = new DesertParticleSystem(this.scene);

    // 4. Load Active Map Config (sky, lighting, terrain, scenery, weather, audio, racers)
    this.loadMap(this.config.mapId ?? DEFAULT_MAP_ID);
    this.applyQualityPreset(this.quality);

    // Listeners
    window.addEventListener('resize', this.handleResize);
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);

    // Guarantee strictly one animation loop is running
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    this.lastTime = performance.now();
    this.emitTelemetry();
    this.loop(this.lastTime);

    return this.track.minimapPoints;
  }

  /**
   * Loads a MapConfig lazily and disposes the previous map's track, HDRI, textures,
   * scenery meshes, and Jolt static bodies before mounting the new map.
   */
  public loadMap(mapId: MapId): MinimapPoint[] {
    const mapCfg = getMapConfig(mapId);
    this.activeMap = mapCfg;
    this.config.mapId = mapCfg.id;
    const loadGen = ++this.mapLoadGeneration;

    // 1. Dispose previous map's vehicles, track meshes/textures/Jolt static bodies, and HDRI
    if (this.player) {
      this.player.dispose(this.scene);
    }
    for (const ai of this.aiRacers) {
      ai.dispose(this.scene);
    }
    this.aiRacers = [];
    this.track?.dispose(this.scene, this.world);
    this.tireTracks?.reset();

    if (this.fallbackSkyDome) {
      this.scene.remove(this.fallbackSkyDome);
      this.fallbackSkyDome.geometry.dispose();
      (this.fallbackSkyDome.material as THREE.Material).dispose();
      this.fallbackSkyDome = null;
    }
    if (this.celestialMesh) {
      this.scene.remove(this.celestialMesh);
      this.celestialMesh.geometry.dispose();
      (this.celestialMesh.material as THREE.Material).dispose();
      this.celestialMesh = null;
    }
    this.disposeHDRI?.();
    this.disposeHDRI = null;
    this.scene.background = null;

    // 2. Apply Sky, Fog & Lighting from MapConfig
    this.scene.fog = new THREE.FogExp2(mapCfg.sky.fogColor, mapCfg.sky.fogDensity);
    this.fallbackSkyDome =
      mapCfg.id === 'snow'
        ? createAlpineSkyDome()
        : mapCfg.id === 'city'
          ? createNightCitySkyDome()
          : createDesertSkyDome();
    this.fallbackSkyDome.renderOrder = -2;
    this.scene.add(this.fallbackSkyDome);

    // Realistic HDR Sun for daytime maps; soft, small moon for night city (replaces huge HDRI sky glow)
    const isNightMap = mapCfg.id === 'city';
    if (isNightMap) {
      this.sunDirection.set(0.22, 0.19, -0.96).normalize();
    }
    this.celestialMesh = createCelestialBody(
      isNightMap,
      isNightMap ? '#9ab0c8' : mapCfg.lighting.sunColor
    );
    this.scene.add(this.celestialMesh);

    const fallbackHdri = createDesertHDRIEnvironment(this.renderer);
    this.scene.environment = fallbackHdri.envMap;
    this.scene.environmentIntensity = mapCfg.sky.envIntensity[this.quality];
    this.disposeHDRI = fallbackHdri.dispose;

    this.hemiLight.color.set(mapCfg.lighting.hemiSky);
    this.hemiLight.groundColor.set(mapCfg.lighting.hemiGround);
    this.hemiLight.intensity = mapCfg.lighting.hemiIntensity;
    this.sunLight.color.set(mapCfg.lighting.sunColor);
    this.sunLight.intensity = mapCfg.lighting.sunIntensity;
    this.renderer.toneMappingExposure = mapCfg.lighting.exposure;

    if (this.colorGradePass) {
      this.colorGradePass.uniforms.uExposure.value = mapCfg.lighting.colorGrade.exposure;
      this.colorGradePass.uniforms.uContrast.value = mapCfg.lighting.colorGrade.contrast;
      this.colorGradePass.uniforms.uSaturation.value = mapCfg.lighting.colorGrade.saturation;
      this.colorGradePass.uniforms.uVignette.value = mapCfg.lighting.colorGrade.vignette;
      this.colorGradePass.uniforms.uHeatStrength.value =
        mapCfg.lighting.colorGrade.heatStrength[this.quality];
      this.colorGradePass.uniforms.uFogColor.value.set(mapCfg.sky.fogColor);
      this.colorGradePass.uniforms.uSunGlowColor.value.set(mapCfg.lighting.sunColor);
      const st = mapCfg.lighting.colorGrade.shadowTint ?? [0.95, 0.96, 1.03];
      const ht = mapCfg.lighting.colorGrade.highlightTint ?? [1.05, 1.00, 0.92];
      this.colorGradePass.uniforms.uShadowTint.value.set(st[0], st[1], st[2]);
      this.colorGradePass.uniforms.uHighlightTint.value.set(ht[0], ht[1], ht[2]);
      const isNight = mapCfg.id === 'city';
      this.colorGradePass.uniforms.uVolumetricFogStrength.value =
        this.quality === 'low' || isNight
          ? 0.0
          : this.quality === 'medium'
            ? 0.22
            : 0.32;
    }

    if (mapCfg.sky.hdriUrl) {
      loadPolyHavenHDRI(this.renderer, mapCfg.sky.hdriUrl)
        .then((loaded) => {
          if (this.disposed || this.mapLoadGeneration !== loadGen) {
            loaded.dispose();
            return;
          }
          this.disposeHDRI?.();
          this.disposeHDRI = loaded.dispose;
          this.scene.environment = loaded.envMap;
          this.scene.environmentIntensity = mapCfg.sky.envIntensity[this.quality];
          this.sunDirection.copy(loaded.sunDirection);
          this.track?.setLightShaftsSunDirection(this.sunDirection);
          // On night city, keep the clean dark night sky dome + soft small moon instead of the huge HDRI sky glow
          if (mapCfg.id !== 'city') {
            this.scene.background = loaded.background;
            this.scene.backgroundBlurriness = 0.0;
            this.scene.backgroundIntensity = mapCfg.sky.backgroundIntensity;
            if (this.fallbackSkyDome) {
              this.scene.remove(this.fallbackSkyDome);
              this.fallbackSkyDome.geometry.dispose();
              (this.fallbackSkyDome.material as THREE.Material).dispose();
              this.fallbackSkyDome = null;
            }
          } else {
            // Place the soft small moon cleanly in the open night sky above the skyline
            this.sunDirection.set(0.22, 0.19, -0.96).normalize();
          }
        })
        .catch(() => {
          // Fallback procedural HDRI remains active cleanly
        });
    }

    // 3. Apply Weather, Tire Track Color & Surface Audio from MapConfig
    this.particles.applyMapWeather(mapCfg.weather);
    this.particles.setQuality(this.quality, this.renderer.getPixelRatio());
    this.tireTracks.setTrackColor(mapCfg.ground.tireTrackColor);
    this.audio.applyMapSounds(mapCfg.sounds);

    // 4. Build Track & Scenery from MapConfig and Spawn Racers
    this.track = buildTrack(this.scene, this.world, mapCfg);
    this.track.setLightShaftsSunDirection(this.sunDirection);
    this.track.setLightShaftsVisible(this.quality !== 'low');
    this.track.setPlanarReflectionsEnabled(this.quality !== 'low');
    this.spawnRacers(this.config);

    return this.track.minimapPoints;
  }

  public setPreviewVehicle(vehicleId: VehicleId) {
    if (this.config.vehicleId === vehicleId && this.player) return;
    this.config.vehicleId = vehicleId;
    this.spawnRacers(this.config);
  }

  /** Switches the active map in menu preview, freeing previous map resources and returning new minimap points */
  public selectMap(mapId: MapId, vehicleId?: VehicleId): MinimapPoint[] {
    if (vehicleId) {
      this.config.vehicleId = vehicleId;
    }
    const pts = this.loadMap(mapId);
    this.emitTelemetry();
    return pts;
  }

  public startRace(config: RaceConfig) {
    // Release focus from any clicked UI button so Space/Enter never re-trigger menu clicks
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    this.keys.clear();
    this.audio.unlock();
    const targetMapId = config.mapId ?? this.activeMap.id;
    this.config = { ...config, mapId: targetMapId };
    this.tireTracks?.reset();
    this.phase = 'countdown';
    this.countdownTimer = 3.2;
    this.lastCountdownInt = 4;
    if (targetMapId !== this.activeMap.id) {
      this.loadMap(targetMapId);
    } else {
      this.spawnRacers(this.config);
    }
    this.raceTimeMs = 0;
    this.lapStartMs = 0;
    this.lap = 1;
    this.nextCheckpoint = 1;
    this.checkpointsPassed = 0;
    this.lapTimesMs = [];
    this.bestLapMs = null;
    this.newRecord = false;
    this.driftScore = 0;
    this.totalDriftScore = 0;
    this.onShoulder = false;
    this.offTrack = false;
    this.offTrackTimer = 0;
    this.stuckTimer = 0;
    this.wasPlayerBoosting = false;
    this.lastValidTrackPos.copy(this.track.startPosition);
    this.lastValidTrackTan.copy(this.track.startTangent);
    this.lastEvent = null;
    this.track.setActiveCheckpoint(1);

    // Snap chase camera cleanly behind car
    const pos = this.player.getPosition();
    const fwd = this.player.getForwardVector();
    this.camForward.copy(fwd).setY(0).normalize();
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
    this.audio.update(0, 0, false, 0, false);
    this.emitTelemetry();
  }

  public togglePause() {
    if (this.phase === 'racing') {
      this.phase = 'paused';
      this.audio.update(0, 0, false, 0, false);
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

  public setQuality(preset: QualityPreset) {
    this.quality = preset;
    try {
      localStorage.setItem(QUALITY_STORAGE_KEY, preset);
    } catch {
      // ignore storage errors
    }
    this.applyQualityPreset(preset);
    this.emitTelemetry();
  }

  public cycleQuality() {
    const order: QualityPreset[] = ['low', 'medium', 'high'];
    const next = order[(order.indexOf(this.quality) + 1) % order.length];
    this.setQuality(next);
  }

  public setMotionBlur(enabled: boolean) {
    this.motionBlurEnabled = enabled;
    try {
      localStorage.setItem(MOTION_BLUR_STORAGE_KEY, String(enabled));
    } catch {
      // ignore storage errors
    }
    if (this.motionBlurPass) {
      this.motionBlurPass.enabled = enabled && this.quality !== 'low';
      if (!this.motionBlurPass.enabled) {
        this.motionBlurPass.uniforms.uStrength.value = 0;
      }
    }
    this.emitTelemetry();
  }

  public toggleMotionBlur() {
    this.setMotionBlur(!this.motionBlurEnabled);
  }

  public toggleCameraShake() {
    this.cameraShakeEnabled = !this.cameraShakeEnabled;
    try {
      localStorage.setItem(CAMERA_SHAKE_STORAGE_KEY, String(this.cameraShakeEnabled));
    } catch {
      // ignore storage errors
    }
    this.emitTelemetry();
  }

  public toggleLensDrops() {
    this.lensDropsEnabled = !this.lensDropsEnabled;
    try {
      localStorage.setItem(LENS_DROPS_STORAGE_KEY, String(this.lensDropsEnabled));
    } catch {
      // ignore storage errors
    }
    this.emitTelemetry();
  }

  private applyQualityPreset(preset: QualityPreset) {
    if (!this.renderer || !this.sunLight || !this.composer) return;

    // Cap pixel ratio at 1.0 (native viewport resolution, avoids +56% overdraw across post passes)
    const dpr = Math.min(window.devicePixelRatio || 1, 1.0);
    this.renderer.setPixelRatio(dpr);
    this.composer.setPixelRatio(dpr);

    // Tight shadow map & frustum: 512/22m (Low) / 1024/26m (Med & High — sharper texel density & -56% fill cost)
    const shadowRes = preset === 'low' ? 512 : 1024;
    const shadowD = preset === 'low' ? 22 : 26;
    if (this.sunLight.shadow.mapSize.width !== shadowRes) {
      this.sunLight.shadow.mapSize.set(shadowRes, shadowRes);
      this.sunLight.shadow.map?.dispose();
      this.sunLight.shadow.map = null;
    }
    if (this.sunLight.shadow.camera.right !== shadowD) {
      this.sunLight.shadow.camera.left = -shadowD;
      this.sunLight.shadow.camera.right = shadowD;
      this.sunLight.shadow.camera.top = shadowD;
      this.sunLight.shadow.camera.bottom = -shadowD;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }
    this.sunLight.shadow.radius = preset === 'low' ? 1.5 : preset === 'medium' ? 2.0 : 2.4;
    const isNight = this.activeMap.id === 'city';
    for (const ai of this.aiRacers) {
      ai.setCastShadow(preset !== 'low' && !isNight);
    }

    this.bloomPass.enabled = preset !== 'low';
    this.bloomPass.strength = preset === 'high' ? 0.18 : 0.15;
    this.bloomPass.radius = 0.38;
    this.bloomPass.threshold = 1.0;
    this.motionBlurPass.enabled = this.motionBlurEnabled && preset !== 'low';
    if (!this.motionBlurPass.enabled) {
      this.motionBlurPass.uniforms.uStrength.value = 0;
    }
    this.colorGradePass.enabled = preset !== 'low';
    this.colorGradePass.uniforms.uHeatStrength.value =
      this.activeMap.lighting.colorGrade.heatStrength[preset];
    this.colorGradePass.uniforms.uVolumetricFogStrength.value =
      preset === 'low' || isNight
        ? 0.0
        : preset === 'medium'
          ? 0.22
          : 0.32;
    this.scene.environmentIntensity = this.activeMap.sky.envIntensity[preset];

    const w = this.container.clientWidth;
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.composer.setSize(w, h);
    // Quarter-resolution bloom (visually identical soft Gaussian glow, -75% bloom GPU fill cost vs half-res!)
    const bloomScale = 0.25;
    this.bloomPass.setSize(Math.max(1, Math.floor(w * bloomScale)), Math.max(1, Math.floor(h * bloomScale)));
    this.particles?.setQuality(preset, dpr);
    this.track?.setLightShaftsVisible(preset !== 'low');
    this.track?.setPlanarReflectionsEnabled(preset !== 'low');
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
    this.stuckTimer = 0;
    this.offTrack = false;
    this.offTrackTimer = 0;
  }

  public setTouchInput(partial: Partial<VehicleInput>) {
    this.audio.unlock();
    this.touchInput = { ...this.touchInput, ...partial };
  }

  private spawnRacers(cfg: RaceConfig) {
    if (this.player) {
      this.player.dispose(this.scene);
    }
    for (const ai of this.aiRacers) {
      ai.dispose(this.scene);
    }
    this.aiRacers = [];

    // Spacious 2x2 staggered grid: ±3.4m lateral (6.8m apart), ~11m longitudinal between rows
    const startT = 0.986;
    const startPt = this.track.curve.getPointAt(startT);
    const startTan = this.track.curve.getTangentAt(startT).normalize();
    const right = new THREE.Vector3().crossVectors(startTan, new THREE.Vector3(0, 1, 0)).normalize();

    const isNightMap = this.activeMap.id === 'city';
    const playerPos = startPt.clone().addScaledVector(right, cfg.mode === 'race' ? -3.4 : 0);
    this.player = new PlayerVehicle(
      this.scene,
      this.world,
      cfg.vehicleId,
      playerPos,
      startTan
    );
    this.player.setHeadlightsEnabled(isNightMap);

    // Only spawn AI rival GLBs when actively entering a race (keeps initial menu boot to 1 car + 1 map!)
    if (cfg.mode === 'race' && this.phase !== 'menu') {
      const aiColors = getDistinctAILiveryColors(cfg.vehicleId);
      const rivalSpecs = this.activeMap.track.aiRivals;
      rivalSpecs.forEach((r, idx) => {
        const liveryColor = aiColors[idx % aiColors.length];
        const ai = new AIRacer(
          this.scene,
          this.world,
          this.track,
          r.id,
          r.name,
          r.vehicleId,
          liveryColor,
          r.t,
          r.lane,
          r.speed,
          cfg.totalLaps,
          liveryColor
        );
        ai.setHeadlightsEnabled(isNightMap);
        ai.setCastShadow(this.quality !== 'low' && this.activeMap.id !== 'city');
        this.aiRacers.push(ai);
      });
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
    this.eventTimer = 2.0;
    this.lastEvent = { id: this.eventCounter, type, text };
  }

  private loop = (now: number) => {
    if (this.disposed) return;
    this.rafId = requestAnimationFrame(this.loop);

    const rawElapsedMs = Math.max(0.5, now - this.lastTime);
    // Clamp delta time strictly to 1/30s to prevent suspension/collision impulse explosions on frame hitches
    const rawDt = Math.min(1 / 30, rawElapsedMs / 1000);
    this.lastTime = now;
    if (rawDt > 0.0005) {
      const instantFps = Math.min(240, 1 / rawDt);
      this.fpsSmoothed = this.fpsSmoothed * 0.92 + instantFps * 0.08;
    }

    if (this.profileOverlayEnabled) {
      this.renderer.info.autoReset = false;
      this.renderer.info.reset();
    }

    if (this.phase !== 'paused') {
      this.shaderTime += rawDt;
      if (this.lapBenchActive && this.track) {
        const pt = this.track.curve.getPointAt(this.lapBenchT % 1);
        const tan = this.track.curve.getTangentAt(this.lapBenchT % 1).normalize();
        const camPos = pt.clone().addScaledVector(tan, -8.5);
        camPos.y = pt.y + 3.4;
        const lookAt = pt.clone().addScaledVector(tan, 12.0);
        lookAt.y = pt.y + 1.2;
        this.camera.position.copy(camPos);
        this.camera.lookAt(lookAt);
        this.sunLight.target.position.copy(pt);
        this.sunLight.position.copy(pt).addScaledVector(this.sunDirection, 95);
        this.track.updateShaders(this.shaderTime, this.camera.position);
        this.colorGradePass.uniforms.uTime.value = this.shaderTime;
      } else {
        this.track.updateShaders(this.shaderTime, this.camera.position);
        this.colorGradePass.uniforms.uTime.value = this.shaderTime;
        this.updateSimulation(rawDt);
      }
    }

    if (this.quality === 'low') {
      // Bypass EffectComposer completely on Low for maximum laptop FPS
      this.renderer.render(this.scene, this.camera);
    } else {
      try {
        this.composer.render();
      } catch {
        this.renderer.render(this.scene, this.camera);
      }
    }

    if (this.profileOverlayEnabled) {
      this.updateProfileOverlay(now, rawElapsedMs);
    }

    // Expose live renderer metrics (draw calls, triangles, geometries, textures) on window.__WILD_PERF__
    (window as unknown as Record<string, unknown>).__WILD_PERF__ = {
      map: this.activeMap.id,
      quality: this.quality,
      fps: Math.round(this.fpsSmoothed),
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      geometries: this.renderer.info.memory.geometries,
      textures: this.renderer.info.memory.textures,
    };

    // Expose live render stats (draw calls & triangles) for inspection
    (window as unknown as Record<string, unknown>).__WILD_FAST_STATS__ = {
      fps: Math.round(this.fpsSmoothed),
      calls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      quality: this.quality,
    };
  };

  private updateProfileOverlay(now: number, frameMs: number) {
    if (!this.profileHudEl) {
      const el = document.createElement('pre');
      el.id = 'wild-profile-hud';
      el.style.cssText =
        'position:fixed;top:64px;left:16px;z-index:99999;background:rgba(5,8,14,0.90);color:#e2e8f0;padding:10px 12px;border:1px solid #38bdf8;border-radius:8px;font:12px/1.45 monospace;pointer-events:none;white-space:pre;';
      document.body.appendChild(el);
      this.profileHudEl = el;
    }

    if (this.lapBenchEnabled && !this.lapBenchStarted && this.phase === 'racing') {
      this.lapBenchStarted = true;
      void this.runFullLapBenchmark();
    }

    if (this.lapBenchDone) return;

    this.profileFrameMsSum += frameMs;
    this.profileFrameCount++;
    if (frameMs > this.profileWorstMs && this.profileFrameCount > 15) {
      this.profileWorstMs = frameMs;
    }

    if (!this.lapBenchActive && now - this.profileLastUiUpdate >= 250) {
      this.profileLastUiUpdate = now;
      const avgMs = this.profileFrameMsSum / Math.max(1, this.profileFrameCount);
      const curFps = 1000 / Math.max(0.5, frameMs);
      const avgFps = 1000 / Math.max(0.5, avgMs);
      const minFps = this.profileWorstMs > 0 ? 1000 / this.profileWorstMs : curFps;
      const calls = this.renderer.info.render.calls;
      const tris = this.renderer.info.render.triangles;
      const pos = this.player ? this.player.getPosition() : this.camera.position;
      const trackInfo = this.track ? this.track.getClosestTrackT(pos) : null;
      const tStr = trackInfo ? trackInfo.t.toFixed(2) : '0.00';
      const w = this.renderer.domElement.width;
      const h = this.renderer.domElement.height;
      const dpr = this.renderer.getPixelRatio();

      this.profileHudEl.textContent = [
        `PROFILE | ${this.activeMap.id.toUpperCase()} | ${this.quality.toUpperCase()} | ${w}x${h} (dpr ${dpr})`,
        `FPS: ${curFps.toFixed(1)} (avg ${avgFps.toFixed(1)} / min ${minFps.toFixed(1)})`,
        `Frame Time: ${frameMs.toFixed(1)} ms (avg ${avgMs.toFixed(1)} / worst ${this.profileWorstMs.toFixed(1)} ms)`,
        `Calls: ${calls} | Tris: ${tris.toLocaleString()} | Track t: ${tStr} (${Math.round(pos.x)}, ${Math.round(pos.z)})`,
      ].join('\n');
    }
  }

  private async runFullLapBenchmark() {
    if (!this.profileHudEl || !this.track) return;
    this.profileHudEl.textContent = 'Full-lap benchmark: warming up 3.5s...';
    await new Promise((r) => setTimeout(r, 3500));
    if (this.disposed) return;

    this.lapBenchActive = true;
    const segments = 24;
    const results: {
      t: number;
      x: number;
      z: number;
      avgFps: number;
      minFps: number;
      avgMs: number;
      worstMs: number;
      calls: number;
      tris: number;
    }[] = [];

    for (let i = 0; i < segments; i++) {
      if (this.disposed) return;
      const t = i / segments;
      this.lapBenchT = t;
      const pt = this.track.curve.getPointAt(t);
      this.profileHudEl.textContent = `Full-lap benchmark: segment ${i + 1}/${segments} (t=${t.toFixed(2)})...`;

      // Wait 250ms for LOD update to settle at this spot
      await new Promise((r) => setTimeout(r, 260));
      let frames = 0;
      let worstMs = 0;
      let last = performance.now();
      const t0 = last;
      await new Promise<void>((res) => {
        const tick = () => {
          const cur = performance.now();
          const dtMs = cur - last;
          last = cur;
          frames++;
          if (frames > 2 && dtMs > worstMs) worstMs = dtMs;
          if (cur - t0 >= 850) res();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
      const elapsed = performance.now() - t0;
      const avgMs = elapsed / Math.max(1, frames);
      const calls = this.renderer.info.render.calls;
      const tris = this.renderer.info.render.triangles;
      results.push({
        t: +t.toFixed(2),
        x: Math.round(pt.x),
        z: Math.round(pt.z),
        avgFps: +(1000 / Math.max(0.5, avgMs)).toFixed(1),
        minFps: +(1000 / Math.max(0.5, worstMs || avgMs)).toFixed(1),
        avgMs: +avgMs.toFixed(2),
        worstMs: +(worstMs || avgMs).toFixed(2),
        calls,
        tris,
      });
    }

    this.lapBenchActive = false;
    this.lapBenchDone = true;

    const lapAvgMs = results.reduce((s, r) => s + r.avgMs, 0) / results.length;
    const lapAvgFps = 1000 / lapAvgMs;
    const lowestSegFps = Math.min(...results.map((r) => r.avgFps));
    const lowestFrameFps = Math.min(...results.map((r) => r.minFps));
    const maxWorstMs = Math.max(...results.map((r) => r.worstMs));
    const avgCalls = Math.round(results.reduce((s, r) => s + r.calls, 0) / results.length);
    const peakCalls = Math.max(...results.map((r) => r.calls));
    const avgTris = Math.round(results.reduce((s, r) => s + r.tris, 0) / results.length);
    const peakTris = Math.max(...results.map((r) => r.tris));

    const worstSpots = [...results].sort((a, b) => b.avgMs - a.avgMs).slice(0, 5);
    const w = this.renderer.domElement.width;
    const h = this.renderer.domElement.height;

    const lines = [
      `LAP BENCH DONE | ${this.activeMap.id.toUpperCase()} | ${this.quality.toUpperCase()} | ${w}x${h}`,
      `Avg FPS: ${lapAvgFps.toFixed(1)} (${lapAvgMs.toFixed(1)} ms) | Lowest Spot: ${lowestSegFps.toFixed(1)} FPS (min frame ${lowestFrameFps.toFixed(1)} FPS / ${maxWorstMs.toFixed(1)} ms)`,
      `Calls: avg ${avgCalls} / peak ${peakCalls} | Tris: avg ${avgTris.toLocaleString()} / peak ${peakTris.toLocaleString()}`,
      'Top 5 Worst Spots on Track:',
      '  t   |   pos (x, z)  |  FPS  |   ms  | Calls |     Tris',
      '------+---------------+-------+-------+-------+----------',
      ...worstSpots.map(
        (r) =>
          `${r.t.toFixed(2).padStart(5)} | (${String(r.x).padStart(4)}, ${String(r.z).padStart(4)}) | ${String(r.avgFps).padStart(5)} | ${String(r.avgMs).padStart(5)} | ${String(r.calls).padStart(5)} | ${String(r.tris).padStart(9)}`
      ),
    ];
    this.profileHudEl.textContent = lines.join('\n');
    console.log('[LAP_BENCH]', JSON.stringify({ lapAvgFps, lapAvgMs, lowestSegFps, lowestFrameFps, avgCalls, peakCalls, avgTris, peakTris, worstSpots, results }));
  }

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

    // Compute sandy shoulder drag from single tunable TRACK_LIMITS_CONFIG:
    // Allowed shoulder (~1.5 car widths, wider on sharp corners) has only a slight slowdown & no warning;
    // beyond that triggers stronger off-track sand drag + countdown reset.
    const prePos = this.player.getPosition();
    const preClosest = this.track.getClosestTrackT(prePos);
    const surface = this.track.getSurfaceAt(prePos.x, prePos.z);
    this.surfaceHazard = surface.type === 'road' ? null : surface.type;
    const { roadHalfWidth, offTrackRadius } = preClosest.limits;
    const limitsCfg = this.track.limitsConfig;
    const offRoadDrag =
      allowDrive && preClosest.distance > roadHalfWidth
        ? preClosest.distance > offTrackRadius
          ? limitsCfg.offTrackDrag
          : limitsCfg.shoulderDrag
        : 0;
    const sandDrag = offRoadDrag + (allowDrive ? surface.extraDrag : 0);

    // Fixed-timestep JoltPhysics loop (Player WheeledVehicleController + AI dynamic bodies collide natively!)
    const preProgress = this.computePlayerProgress(preClosest.t);
    const allowAIDrive = this.phase === 'racing' || this.phase === 'finished';
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= fixedStep && steps < 4) {
      this.player.stepPhysics(input, fixedStep, allowDrive, sandDrag, surface.gripMultiplier);
      const pPos = this.player.getPosition();
      const racerPositions = [
        { id: 'player', x: pPos.x, z: pPos.z },
        ...this.aiRacers.map((a) => ({ id: a.id, x: a.position.x, z: a.position.z })),
      ];
      for (const ai of this.aiRacers) {
        ai.stepPhysics(fixedStep, allowAIDrive, preProgress, this.raceTimeMs, racerPositions);
      }
      this.world.step(fixedStep, 2);
      this.accumulator -= fixedStep;
      steps++;
    }

    // Diagnostic airborne logger: logs car height, ground height, vertical velocity & grounded wheels if car lifts off
    {
      const pPos = this.player.getPosition();
      const gY = this.track.sampleGroundHeight(pPos.x, pPos.z);
      const lift = pPos.y - gY;
      if (lift > 1.45) {
        const vy = this.player.getVerticalVelocity();
        console.warn(
          `[AIRBORNE_DEBUG] map=${this.activeMap.id} carY=${pPos.y.toFixed(2)} groundY=${gY.toFixed(2)} lift=${lift.toFixed(2)} vy=${vy.toFixed(2)} groundedWheels=${this.player.groundedWheels}`
        );
      }
    }

    this.player.syncVisuals(dt);
    for (const ai of this.aiRacers) {
      ai.syncVisuals(dt);
    }

    // Update race timers, checkpoints, drift score, boost pads, and AI
    const playerPos = this.player.getPosition();
    const closest = this.track.getClosestTrackT(playerPos);

    if (this.phase === 'racing') {
      this.raceTimeMs += dt * 1000;

      // Auto-reset if stuck (throttle held while speed stays near 0 for 2 seconds)
      if (input.throttle > 0.25 && this.player.speedKmh < 3.5) {
        this.stuckTimer += dt;
        if (this.stuckTimer >= 2.0) {
          this.resetVehicleOnTrack();
          this.pushEvent('checkpoint', 'UNSTUCK — RESET TO TRACK');
        }
      } else {
        this.stuckTimer = 0;
      }

      // Auto-clear transient HUD event toasts (e.g. DRIFT +93) after 2 seconds
      if (this.eventTimer > 0) {
        this.eventTimer -= dt;
        if (this.eventTimer <= 0) {
          this.lastEvent = null;
        }
      }

      // Drift scoring: only accumulate while genuinely moving & sliding sideways
      if (this.player.isDrifting && this.player.speedKmh > 30 && Math.abs(this.player.lateralSpeedMs) > 3.4) {
        this.driftScore += dt * (45 + this.player.speedKmh * 0.9);
      } else if (this.driftScore > 80 && this.player.speedKmh > 15) {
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
            this.cameraShake = Math.min(1.0, this.cameraShake + 0.55);
            this.pushEvent('boost', 'TURBO PAD!');
            break;
          }
        }
      }

      // Landing impact & off-road rumble camera shake
      const isAirborne = this.player.groundedWheels === 0;
      if (this.wasAirborne && !isAirborne && this.player.speedKmh > 35) {
        this.cameraShake = Math.min(1.0, this.cameraShake + 0.65);
      }
      this.wasAirborne = isAirborne;

      const offroadFactor = closest.distance > this.track.roadWidth * 0.52 ? 1.0 : 0.3;
      const speedRumble =
        THREE.MathUtils.clamp((this.player.speedKmh - 85) / 130, 0, 1) * 0.14 * offroadFactor;
      const boostRumble = this.player.nitroVisual * 0.10 + this.player.nitroBurst * 0.14;
      this.cameraShake = Math.max(
        Math.max(0, this.cameraShake - dt * 2.8),
        speedRumble + boostRumble
      );

      // Play nitro ignition whoosh once when nitro engages
      if (this.player.isBoosting && !this.wasPlayerBoosting) {
        this.audio.playNitroIgnition();
      }
      this.wasPlayerBoosting = this.player.isBoosting;

      // Track limits driven by TRACK_LIMITS_CONFIG:
      // - Up to offTrackRadius (road edge + ~1.5 car widths, wider on sharp corners): slight slowdown only, no warning/reset
      // - Beyond offTrackRadius: "Off track" warning + countdown reset to last valid track position
      const { roadHalfWidth: curRoadHalf, offTrackRadius: curOffTrackLimit } = closest.limits;
      this.onShoulder = closest.distance > curRoadHalf && closest.distance <= curOffTrackLimit;

      if (closest.distance <= curOffTrackLimit) {
        this.lastValidTrackPos.copy(closest.point);
        this.lastValidTrackTan.copy(closest.tangent);
      }

      if (closest.distance > curOffTrackLimit) {
        if (!this.offTrack) {
          this.offTrack = true;
          this.offTrackTimer = limitsCfg.offTrackResetSeconds;
        } else {
          this.offTrackTimer -= dt;
          if (this.offTrackTimer <= 0) {
            this.player.resetTo(this.lastValidTrackPos, this.lastValidTrackTan);
            this.offTrack = false;
            this.offTrackTimer = 0;
            this.pushEvent('checkpoint', 'RETURNED TO TRACK');
          }
        }
      } else {
        this.offTrack = false;
        this.offTrackTimer = 0;
      }

      // Strict sequential checkpoint check (skipping checkpoints never counts toward a lap)
      const targetCp = this.track.checkpoints[this.nextCheckpoint];
      if (targetCp && playerPos.distanceTo(targetCp.position) < 14.5) {
        if (this.nextCheckpoint === 0) {
          // Only count a completed lap if ALL checkpoints 1..N-1 were passed in order!
          if (this.checkpointsPassed >= this.track.checkpoints.length - 1) {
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
                mapId: this.activeMap.id,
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
              this.checkpointsPassed = 0;
              this.track.setActiveCheckpoint(1);
              this.audio.playLapFanfare(false);
              this.pushEvent('lap', `LAP ${this.lap} / ${this.config.totalLaps}`);
            }
          }
        } else {
          this.audio.playCheckpoint();
          this.checkpointsPassed++;
          this.nextCheckpoint = (this.nextCheckpoint + 1) % this.track.checkpoints.length;
          this.track.setActiveCheckpoint(this.nextCheckpoint);
        }
      }
    }

    // AI Racers are stepped inside the Rapier physics loop above!

    // Emit soft speed-, drift-, and nitro-dependent billowing desert dust & exhaust embers
    this.dustTimer += dt;
    const speedNorm = THREE.MathUtils.clamp((this.player.speedKmh - 12) / 150, 0, 1);
    const driftNorm = this.player.isDrifting
      ? THREE.MathUtils.clamp(Math.abs(this.player.lateralSpeedMs) / 10, 0.45, 1)
      : 0;
    const nitroNorm = Math.min(1, this.player.nitroVisual);
    const emitInterval = THREE.MathUtils.lerp(0.055, 0.016, Math.max(speedNorm, driftNorm, nitroNorm));

    if (this.dustTimer >= emitInterval) {
      this.dustTimer = 0;
      if ((speedNorm > 0.02 || nitroNorm > 0.15) && this.player.groundedWheels >= 2) {
        const fwd = this.player.getForwardVector();
        const backDir = fwd.clone().negate();

        // Emit directly behind grounded rear wheels (and front wheels during heavy drifts!)
        const wheelIndices = driftNorm > 0.4 ? [0, 1, 2, 3] : [2, 3];
        for (const wi of wheelIndices) {
          const contact = this.player.getWheelContactWorld(wi);
          if (contact.grounded) {
            const wDrift = wi >= 2 ? Math.max(driftNorm, nitroNorm * 0.55) : driftNorm * 0.55;
            this.particles.emitDust(contact.pos, Math.min(1, speedNorm + nitroNorm * 0.35), wDrift, backDir);
            // Extra billowing dust kick-up from rear wheels under nitro thrust
            if (wi >= 2 && nitroNorm > 0.15) {
              this.particles.emitDust(contact.pos, Math.min(1, speedNorm + 0.45), Math.max(0.45, driftNorm), backDir);
            }
          }
        }
        if (nitroNorm > 0.12) {
          for (const exhaustPos of this.player.getExhaustWorldPositions()) {
            this.particles.emitNitro(exhaustPos, backDir);
          }
        }
      }
      // Soft trailing dust behind moving AI rivals
      for (const ai of this.aiRacers) {
        const aiSpeedNorm = THREE.MathUtils.clamp((ai.speedMs * 3.6 - 18) / 150, 0, 0.75);
        if (aiSpeedNorm > 0.05) {
          this.particles.emitDust(ai.position.clone().add(new THREE.Vector3(0, -0.22, 0)), aiSpeedNorm, 0);
        }
      }
    }
    this.particles.update(dt, playerPos, this.player.getLinearVelocity());

    // Stamp realistic persistent knobby tire tracks behind all 4 grounded wheels
    if (this.phase === 'racing' && this.player.speedKmh > 6) {
      const baseIntensity = this.player.isDrifting ? 0.78 : 0.36;
      for (let w = 0; w < 4; w++) {
        const contact = this.player.getWheelContactWorld(w);
        // Clamp Y softly to road/ground surface so tire tracks hug dunes & track cleanly
        const groundY = this.track.sampleGroundHeight(contact.pos.x, contact.pos.z);
        contact.pos.y = Math.max(contact.pos.y, groundY + 0.04);
        const rearBoost = w >= 2 && this.player.isDrifting ? 0.12 : 0;
        this.tireTracks.updateWheel(
          w,
          contact.pos,
          contact.grounded,
          baseIntensity + rearBoost,
          this.player.spec.wheelWidth
        );
      }
    }

    // Drive edge-only radial Motion Blur from speed & nitro (strictly respects MB OFF setting!)
    const targetBlur =
      this.phase === 'racing' && this.motionBlurPass.enabled
        ? THREE.MathUtils.clamp((this.player.speedKmh - 85) / 145, 0, 1) * 0.36 +
          Math.min(1, this.player.nitroVisual) * 0.34
        : 0;
    this.motionBlurPass.uniforms.uStrength.value = THREE.MathUtils.lerp(
      this.motionBlurPass.uniforms.uStrength.value,
      targetBlur,
      Math.min(1, dt * 8)
    );

    // Keep tight directional sun shadow frustum centered on player (slightly ahead along forward)
    const sunFocus = playerPos.clone().addScaledVector(this.player.getForwardVector(), 8);
    this.sunLight.position.copy(sunFocus).addScaledVector(this.sunDirection, 95);
    this.sunLight.target.position.copy(sunFocus);
    this.sunLight.target.updateMatrixWorld();

    // Update audio engine (smooth nitro whoosh tied to nitroVisual envelope)
    this.audio.update(
      this.player.rpm,
      this.player.speedKmh,
      this.player.isDrifting,
      this.player.nitroVisual,
      this.phase === 'racing' || this.phase === 'countdown'
    );

    // Update Camera
    this.updateCamera(dt, playerPos);

    // Keep HDR Sun / Moon locked at sky infinity along sunDirection
    if (this.celestialMesh) {
      this.celestialMesh.position.copy(this.camera.position).addScaledVector(this.sunDirection, 820);
      this.celestialMesh.lookAt(this.camera.position);
    }

    // Project rear exhaust position & sun direction to screen UV for heat distortion + volumetric Mie fog
    if (this.colorGradePass && this.colorGradePass.enabled) {
      const sunWorld = this.camera.position.clone().addScaledVector(this.sunDirection, 400);
      sunWorld.project(this.camera);
      const sunInFront = sunWorld.z < 1.0;
      this.colorGradePass.uniforms.uSunScreenUv.value.set(
        sunInFront ? sunWorld.x * 0.5 + 0.5 : 2.5,
        sunInFront ? sunWorld.y * 0.5 + 0.5 : 2.5
      );

      const nitroHeat = this.phase === 'racing' && this.cameraMode !== 'hood'
        ? Math.min(1, this.player.nitroVisual) * (this.quality === 'high' ? 1.0 : 0.72)
        : 0;
      this.colorGradePass.uniforms.uNitroHeat.value = nitroHeat;
      if (nitroHeat > 0.005) {
        const exhaustWorld = playerPos.clone().addScaledVector(this.player.getForwardVector(), -2.7);
        exhaustWorld.y += 0.38;
        exhaustWorld.project(this.camera);
        this.colorGradePass.uniforms.uNitroUv.value.set(
          exhaustWorld.x * 0.5 + 0.5,
          exhaustWorld.y * 0.5 + 0.5
        );
      }

      // Drive Effect A (Rain on Camera Lens) & Effect B (Faint Outer-Edge Speed Lines) in same single shader pass
      const sCfg = SPEED_AND_LENS_CONFIG.speed;
      const lCfg = SPEED_AND_LENS_CONFIG.lensRain;
      const speedNorm =
        this.phase === 'racing'
          ? THREE.MathUtils.clamp(this.player.speedKmh / sCfg.topSpeedRefKmh, 0, 1)
          : 0;
      this.colorGradePass.uniforms.uSpeedNorm.value = speedNorm;
      const isRainyMap = this.activeMap.weather.ambientMoteMode === 'rain';
      this.colorGradePass.uniforms.uLensRainStrength.value =
        isRainyMap && this.lensDropsEnabled ? lCfg.baseStrength : 0.0;
      this.colorGradePass.uniforms.uLensCenterClear.value = lCfg.centerClearRadius;
      this.colorGradePass.uniforms.uLensRefraction.value = lCfg.refraction;
      this.colorGradePass.uniforms.uLensHighlight.value = lCfg.highlight;

      const highSpeedT = THREE.MathUtils.smoothstep(speedNorm, sCfg.speedLinesStartNorm, 1.0);
      const speedLines =
        this.phase === 'racing'
          ? highSpeedT * sCfg.speedLinesMaxOpacity +
            Math.min(1, this.player.nitroVisual) * sCfg.speedLinesNosBonus
          : 0;
      this.colorGradePass.uniforms.uSpeedLinesStrength.value = speedLines;
    }

    // Throttled HUD telemetry (25Hz while racing, 2Hz on menu so UI buttons never drop clicks)
    this.telemetryTimer += dt;
    const telemetryInterval = this.phase === 'racing' || this.phase === 'countdown' ? 0.04 : 0.5;
    if (this.telemetryTimer >= telemetryInterval) {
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

    const sCfg = SPEED_AND_LENS_CONFIG.speed;
    const speedNorm =
      this.phase === 'racing'
        ? THREE.MathUtils.clamp(this.player.speedKmh / sCfg.topSpeedRefKmh, 0, 1)
        : 0;
    const speedEase = speedNorm * speedNorm;

    if (this.cameraMode === 'hood') {
      desiredPos = playerPos.clone().addScaledVector(fwd, 0.9).add(new THREE.Vector3(0, 1.38, 0));
      desiredTarget = playerPos.clone().addScaledVector(fwd, 18).add(new THREE.Vector3(0, 1.0, 0));
      this.camPos.copy(desiredPos);
      this.camTarget.copy(desiredTarget);
    } else {
      // Camera sits slightly lower and lags slightly behind as speed rises
      const baseDist = this.cameraMode === 'far' ? 11.2 : 8.2;
      const baseHeight = this.cameraMode === 'far' ? 4.8 : 3.35;
      const dist = baseDist + speedEase * sCfg.cameraLagPullbackMax;
      const height = baseHeight - speedEase * sCfg.cameraHeightDropMax;

      // Frame-rate independent smooth heading & position follow driven by STEERING_CONFIG
      const flatFwd = fwd.clone().setY(0);
      if (flatFwd.lengthSq() > 0.0001) flatFwd.normalize();
      else flatFwd.set(0, 0, 1);
      const headingAlpha = 1 - Math.exp(-STEERING_CONFIG.cameraHeadingSmoothRate * dt);
      this.camForward.lerp(flatFwd, headingAlpha).normalize();

      desiredPos = playerPos
        .clone()
        .addScaledVector(this.camForward, -dist)
        .add(new THREE.Vector3(0, height, 0));
      // Prevent camera dipping under desert dunes
      const groundAtCam = this.track.sampleGroundHeight(desiredPos.x, desiredPos.z);
      desiredPos.y = Math.max(desiredPos.y, groundAtCam + 1.4);

      desiredTarget = playerPos
        .clone()
        .addScaledVector(this.camForward, 5.5)
        .add(new THREE.Vector3(0, 1.15 - speedEase * 0.14, 0));
      const posAlpha = 1 - Math.exp(-STEERING_CONFIG.cameraPosSmoothRate * dt);
      const targetAlpha = 1 - Math.exp(-STEERING_CONFIG.cameraTargetSmoothRate * dt);
      this.camPos.lerp(desiredPos, posAlpha);
      this.camTarget.lerp(desiredTarget, targetAlpha);
    }

    this.camera.position.copy(this.camPos);
    if (this.cameraShakeEnabled && this.phase === 'racing') {
      const speedShakeT = THREE.MathUtils.smoothstep(
        this.player.speedKmh,
        sCfg.shakeStartKmh,
        sCfg.topSpeedRefKmh
      );
      const speedAmp = speedShakeT * sCfg.shakeMaxAmplitude * (this.cameraMode === 'hood' ? 0.6 : 1.0);
      const impactAmp = this.cameraShake * (this.cameraMode === 'hood' ? 0.12 : 0.24);
      const amp = speedAmp + impactAmp;
      if (amp > 0.001) {
        const t = this.shaderTime * sCfg.shakeFreq;
        this.camera.position.x += Math.sin(t * 1.13) * amp;
        this.camera.position.y += Math.cos(t * 1.47) * amp * 0.85;
      }
    }
    this.camera.lookAt(this.camTarget);

    // Smooth frame-rate independent dynamic FOV: 60 slow -> 78 top speed + short extra NOS kick
    const baseSpeedFov = THREE.MathUtils.lerp(sCfg.fovSlow, sCfg.fovTopSpeed, speedNorm);
    const nosFov =
      Math.min(1, this.player.nitroVisual) * sCfg.nosFovSustain +
      this.player.nitroBurst * sCfg.nosFovBurstKick;
    const fovAlpha = 1 - Math.exp(-sCfg.fovSmoothRate * dt);
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, baseSpeedFov + nosFov, fovAlpha);
    this.camera.updateProjectionMatrix();
  }

  /** Signed continuous race progress (handles starting grid t ≈ 0.97..0.995 before crossing t = 0 cleanly) */
  private computePlayerProgress(splineT: number): number {
    const adjustedT =
      this.lap === 1 && this.checkpointsPassed === 0 && splineT > 0.85 ? splineT - 1 : splineT;
    return (this.lap - 1) + adjustedT;
  }

  private emitTelemetry() {
    if (this.disposed || !this.player || !this.track) return;
    const pos = this.player.getPosition();
    const fwd = this.player.getForwardVector();
    const closest = this.track.getClosestTrackT(pos);
    const wrongWay =
      this.phase === 'racing' &&
      this.player.speedKmh > 12 &&
      fwd.dot(closest.tangent) < -0.35;

    const playerProgress = this.computePlayerProgress(closest.t);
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
      onShoulder: this.onShoulder,
      offTrack: this.offTrack,
      offTrackSeconds: Math.max(0, Math.ceil(this.offTrackTimer)),
      surfaceHazard: this.surfaceHazard,
      cameraMode: this.cameraMode,
      quality: this.quality,
      motionBlurEnabled: this.motionBlurEnabled,
      cameraShakeEnabled: this.cameraShakeEnabled,
      lensDropsEnabled: this.lensDropsEnabled,
      fps: Math.round(this.fpsSmoothed),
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
    const bloomScale = 0.5;
    this.bloomPass?.setSize(Math.max(1, Math.floor(w * bloomScale)), Math.max(1, Math.floor(h * bloomScale)));
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
      e.preventDefault();
    }
    this.keys.add(e.code);

    if (e.code === 'KeyC' && (this.phase === 'racing' || this.phase === 'countdown')) {
      this.cycleCamera();
    } else if (e.code === 'KeyB') {
      this.track?.toggleDebugOverlay();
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

  private handleWindowBlur = () => {
    this.keys.clear();
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.removeEventListener('resize', this.handleResize);
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    this.audio.dispose();
    if (this.player && this.world) {
      this.player.dispose(this.scene);
    }
    if (this.world) {
      for (const ai of this.aiRacers) {
        ai.dispose(this.scene);
      }
      this.aiRacers = [];
      this.track?.dispose(this.scene, this.world);
      this.world.dispose();
    }
    this.tireTracks?.dispose(this.scene);
    this.particles?.dispose(this.scene);
    this.disposeHDRI?.();
    this.sunLight?.shadow?.map?.dispose();
    this.bloomPass?.dispose();
    this.composer?.dispose();
    disposeKTX2Loader();
    this.renderer?.dispose();
    if (this.profileHudEl && this.profileHudEl.parentNode) {
      this.profileHudEl.parentNode.removeChild(this.profileHudEl);
      this.profileHudEl = null;
    }
    if (this.renderer?.domElement && this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}

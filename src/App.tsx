import { useEffect, useRef, useState } from 'react';
import { AnimatePresence } from 'motion/react';
import { DesertRacingEngine, loadBestTimes, loadSavedMotionBlur, loadSavedQuality } from './game/engine';
import { DEFAULT_MAP_ID, getMapVehicles } from './game/maps';
import type {
  BestTimeEntry,
  MapId,
  MinimapPoint,
  RaceConfig,
  RaceMode,
  TelemetrySnapshot,
  VehicleId,
} from './game/types';
import { MainMenu } from './components/MainMenu';
import { RaceHUD } from './components/RaceHUD';
import { FinishModal, PauseModal } from './components/Overlays';

const INITIAL_TELEMETRY: TelemetrySnapshot = {
  phase: 'menu',
  countdown: 3,
  speedKmh: 0,
  rpm: 0.15,
  gear: 1,
  boost: 100,
  isBoosting: false,
  isDrifting: false,
  driftScore: 0,
  totalDriftScore: 0,
  lap: 1,
  totalLaps: 3,
  checkpoint: 1,
  totalCheckpoints: 12,
  raceTimeMs: 0,
  currentLapMs: 0,
  lapTimesMs: [],
  bestLapMs: null,
  position: 1,
  totalRacers: 4,
  wrongWay: false,
  onShoulder: false,
  offTrack: false,
  offTrackSeconds: 0,
  cameraMode: 'chase',
  quality: loadSavedQuality(),
  motionBlurEnabled: loadSavedMotionBlur(),
  fps: 60,
  muted: false,
  racers: [],
  nextCheckpointPos: { x: 0, z: 0 },
  newRecord: false,
  lastEvent: null,
};

export function App() {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const engineRef = useRef<DesertRacingEngine | null>(null);

  const [ready, setReady] = useState(false);
  const [initError, setInitError] = useState<string | null>(null);
  const [minimapPoints, setMinimapPoints] = useState<MinimapPoint[]>([]);
  const [telemetry, setTelemetry] = useState<TelemetrySnapshot>(INITIAL_TELEMETRY);
  const [bestTimes, setBestTimes] = useState<BestTimeEntry[]>(() => loadBestTimes());
  const [config, setConfig] = useState<RaceConfig>({
    mapId: DEFAULT_MAP_ID,
    vehicleId: 'dune-viper',
    totalLaps: 3,
    mode: 'race',
  });

  useEffect(() => {
    const el = mountRef.current;
    if (!el) return;

    let cancelled = false;
    const engine = new DesertRacingEngine(el, (snap) => {
      if (!cancelled) setTelemetry(snap);
    });
    engineRef.current = engine;

    engine
      .init()
      .then((points) => {
        if (!cancelled) {
          setMinimapPoints(points);
          setReady(true);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          console.error('Engine init failed:', err);
          setInitError(err instanceof Error ? err.message : String(err));
        }
      });

    return () => {
      cancelled = true;
      engine.dispose();
      engineRef.current = null;
    };
  }, []);

  // Refresh leaderboard whenever returning to menu or finishing a race
  useEffect(() => {
    if (telemetry.phase === 'menu' || telemetry.phase === 'finished') {
      setBestTimes(loadBestTimes());
    }
  }, [telemetry.phase]);

  const handleSelectMap = (mapId: MapId) => {
    const { allowedVehicleIds, defaultVehicleId } = getMapVehicles(mapId);
    const nextVehicle = allowedVehicleIds.includes(config.vehicleId)
      ? config.vehicleId
      : defaultVehicleId;
    setConfig((prev) => ({ ...prev, mapId, vehicleId: nextVehicle }));
    const pts = engineRef.current?.selectMap(mapId, nextVehicle);
    if (pts) setMinimapPoints(pts);
  };

  const handleSelectVehicle = (vehicleId: VehicleId) => {
    setConfig((prev) => ({ ...prev, vehicleId }));
    engineRef.current?.setPreviewVehicle(vehicleId);
  };

  const handleChangeMode = (mode: RaceMode) => {
    setConfig((prev) => ({ ...prev, mode }));
  };

  const handleChangeLaps = (totalLaps: number) => {
    setConfig((prev) => ({ ...prev, totalLaps }));
  };

  const handleStartRace = () => {
    engineRef.current?.startRace(config);
  };

  return (
    <div className="relative h-full w-full overflow-hidden bg-[#120c08]">
      {/* Live 3D Three.js + JoltPhysics Canvas */}
      <div ref={mountRef} className="h-full w-full" />

      {/* Initial WASM / World Loading Curtain */}
      {!ready && (
        <div className="fixed inset-0 z-40 flex flex-col items-center justify-center bg-[#120c08] p-6 text-center">
          <div className="font-display text-3xl font-bold tracking-wider text-amber-400">
            WILD &amp; FAST
          </div>
          {initError ? (
            <div className="mt-4 max-w-md rounded-xl border border-red-500/50 bg-red-950/70 p-4 text-xs text-red-200">
              <div className="font-bold uppercase">Startup Error</div>
              <p className="mt-1 font-mono break-all">{initError}</p>
            </div>
          ) : (
            <>
              <div className="mt-3 h-1 w-48 overflow-hidden rounded-full bg-white/10">
                <div className="hud-accent-stripe h-full w-2/3 animate-pulse rounded-full" />
              </div>
              <p className="mt-2 text-xs text-amber-100/60">Initializing JoltPhysics 3D &amp; World Circuit...</p>
            </>
          )}
        </div>
      )}

      {/* UI Overlays */}
      <AnimatePresence>
        {ready && telemetry.phase === 'menu' && (
          <MainMenu
            key="main-menu"
            config={config}
            bestTimes={bestTimes}
            quality={telemetry.quality}
            motionBlurEnabled={telemetry.motionBlurEnabled}
            muted={telemetry.muted}
            onSelectMap={handleSelectMap}
            onSelectVehicle={handleSelectVehicle}
            onChangeMode={handleChangeMode}
            onChangeLaps={handleChangeLaps}
            onChangeQuality={(q) => engineRef.current?.setQuality(q)}
            onToggleMotionBlur={() => engineRef.current?.toggleMotionBlur()}
            onToggleMute={() => engineRef.current?.toggleMute()}
            onStart={handleStartRace}
          />
        )}
      </AnimatePresence>

      {ready && (telemetry.phase === 'countdown' || telemetry.phase === 'racing') && (
        <RaceHUD
          telemetry={telemetry}
          minimapPoints={minimapPoints}
          onCycleCamera={() => engineRef.current?.cycleCamera()}
          onCycleQuality={() => engineRef.current?.cycleQuality()}
          onToggleMotionBlur={() => engineRef.current?.toggleMotionBlur()}
          onResetVehicle={() => engineRef.current?.resetVehicleOnTrack()}
          onToggleMute={() => engineRef.current?.toggleMute()}
          onTogglePause={() => engineRef.current?.togglePause()}
        />
      )}

      <AnimatePresence>
        {telemetry.phase === 'paused' && (
          <PauseModal
            key="pause-modal"
            onResume={() => engineRef.current?.togglePause()}
            onRestart={() => engineRef.current?.restartRace()}
            onMenu={() => engineRef.current?.returnToMenu()}
          />
        )}

        {telemetry.phase === 'finished' && (
          <FinishModal
            key="finish-modal"
            telemetry={telemetry}
            onRestart={() => engineRef.current?.restartRace()}
            onMenu={() => engineRef.current?.returnToMenu()}
          />
        )}
      </AnimatePresence>
    </div>
  );
}
export default App;

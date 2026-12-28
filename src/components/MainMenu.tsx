import { motion } from 'motion/react';
import {
  Flame,
  Flag,
  Gauge,
  Lock,
  MapPin,
  Play,
  SlidersHorizontal,
  Timer,
  Trophy,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { DEFAULT_MAP_ID, getMapVehicles, MAP_CATALOG } from '../game/maps';
import {
  VEHICLE_SPECS,
  type BestTimeEntry,
  type MapId,
  type QualityPreset,
  type RaceConfig,
  type RaceMode,
  type VehicleId,
} from '../game/types';
import { formatRaceTime } from './format';

interface MainMenuProps {
  config: RaceConfig;
  bestTimes: BestTimeEntry[];
  quality: QualityPreset;
  motionBlurEnabled: boolean;
  muted: boolean;
  onSelectMap: (id: MapId) => void;
  onSelectVehicle: (id: VehicleId) => void;
  onChangeMode: (mode: RaceMode) => void;
  onChangeLaps: (laps: number) => void;
  onChangeQuality: (quality: QualityPreset) => void;
  onToggleMotionBlur: () => void;
  onToggleMute: () => void;
  onStart: () => void;
}

export function MainMenu({
  config,
  bestTimes,
  quality,
  motionBlurEnabled,
  muted,
  onSelectMap,
  onSelectVehicle,
  onChangeMode,
  onChangeLaps,
  onChangeQuality,
  onToggleMotionBlur,
  onToggleMute,
  onStart,
}: MainMenuProps) {
  const activeMapId = config.mapId ?? DEFAULT_MAP_ID;
  const activeMapMeta = MAP_CATALOG.find((m) => m.id === activeMapId) ?? MAP_CATALOG[0];
  const { allowedVehicleIds } = getMapVehicles(activeMapId);
  const mapVehicles = allowedVehicleIds.map((id) => VEHICLE_SPECS[id]).filter(Boolean);
  const selected = VEHICLE_SPECS[config.vehicleId] ?? mapVehicles[0];
  const topRecords = bestTimes
    .filter((rec) => (rec.mapId ?? DEFAULT_MAP_ID) === activeMapId)
    .slice(0, 3);

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.25 }}
      className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-5 md:p-8"
    >
      {/* Top Bar: Brand Title + Audio Toggle */}
      <div className="flex items-start justify-between gap-4">
        <motion.div
          initial={{ y: -18, opacity: 0 }}
          animate={{ y: 0, opacity: 1 }}
          transition={{ type: 'spring', stiffness: 260, damping: 24 }}
          className="pointer-events-auto"
        >
          <div className="inline-flex items-center gap-2 rounded-full border border-amber-400/30 bg-black/50 px-3 py-1 text-xs font-semibold tracking-widest text-amber-300 uppercase backdrop-blur-md">
            <Flame className="h-3.5 w-3.5 text-orange-400" />
            {activeMapMeta.name} &bull; {activeMapMeta.surfaceTag}
          </div>
          <h1 className="font-display mt-2 text-4xl font-bold tracking-tight text-amber-50 drop-shadow-[0_4px_24px_rgba(0,0,0,0.65)] md:text-6xl">
            WILD <span className="text-amber-400">&amp;</span> FAST
          </h1>
          <p className="mt-1 text-sm text-amber-100/75">
            Three.js + JoltPhysics 3D Vehicle Simulation &bull; {activeMapMeta.subtitle}
          </p>
        </motion.div>

        <div className="pointer-events-auto flex items-center gap-3">
          {topRecords.length > 0 && (
            <div className="hud-panel hidden rounded-xl px-4 py-2.5 md:block">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-amber-300/90 uppercase">
                <Trophy className="h-3.5 w-3.5 text-amber-400" />
                Track Records
              </div>
              <div className="mt-1.5 space-y-1">
                {topRecords.map((rec, i) => (
                  <div key={`${rec.dateIso}-${i}`} className="flex items-center justify-between gap-4 text-xs">
                    <span className="text-amber-100/80">
                      #{i + 1} {VEHICLE_SPECS[rec.vehicleId]?.name ?? rec.vehicleId} ({rec.totalLaps}L)
                    </span>
                    <span className="font-mono-num font-semibold text-amber-300">
                      {formatRaceTime(rec.totalTimeMs)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button
            onClick={onToggleMute}
            className="hud-panel flex h-11 w-11 cursor-pointer items-center justify-center rounded-xl text-amber-100 transition hover:border-amber-400/60 hover:text-amber-300"
            title={muted ? 'Unmute Audio (M)' : 'Mute Audio (M)'}
          >
            {muted ? <VolumeX className="h-5 w-5" /> : <Volume2 className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Bottom Dock: Vehicle Garage + Race Setup + Launch */}
      <motion.div
        initial={{ y: 24, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ type: 'spring', stiffness: 240, damping: 24, delay: 0.08 }}
        className="pointer-events-auto grid grid-cols-1 gap-4 lg:grid-cols-12"
      >
        {/* Map & Vehicle Selector Panel */}
        <div className="hud-panel flex flex-col gap-3 rounded-2xl p-4 lg:col-span-7">
          {/* Map Selector Strip */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="font-display flex items-center gap-1.5 text-xs font-semibold tracking-widest text-amber-300 uppercase">
                <MapPin className="h-3.5 w-3.5" />
                Select Circuit
              </span>
              <span className="text-[11px] text-amber-100/65">{activeMapMeta.vehicleClassLabel}</span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {MAP_CATALOG.map((m) => {
                const active = m.id === activeMapId;
                return (
                  <button
                    key={m.id}
                    type="button"
                    disabled={!m.available}
                    onClick={() => m.available && onSelectMap(m.id)}
                    className={`relative rounded-xl border px-3 py-2 text-left transition ${
                      active
                        ? 'border-amber-400 bg-amber-500/15 shadow-[0_0_20px_rgba(245,158,11,0.16)]'
                        : m.available
                          ? 'cursor-pointer border-white/10 bg-black/25 hover:border-amber-300/40 hover:bg-black/40'
                          : 'cursor-not-allowed border-white/5 bg-black/20 opacity-55'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span
                        className="h-2 w-2 rounded-full"
                        style={{ backgroundColor: m.accentColor }}
                      />
                      {!m.available && (
                        <span className="inline-flex items-center gap-1 text-[9px] font-bold tracking-wider text-amber-100/60 uppercase">
                          <Lock className="h-2.5 w-2.5" />
                          Soon
                        </span>
                      )}
                    </div>
                    <div className="font-display mt-1 text-sm font-bold text-amber-50">{m.name}</div>
                    <div className="text-[10px] text-amber-100/60">{m.surfaceTag}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Vehicle Selector Cards */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <span className="font-display text-xs font-semibold tracking-widest text-amber-300 uppercase">
                Select Machine
              </span>
              <span className="text-xs text-amber-100/65">{selected.subtitle}</span>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              {mapVehicles.map((v) => {
                const active = v.id === config.vehicleId;
                return (
                  <button
                    key={v.id}
                    onClick={() => onSelectVehicle(v.id)}
                    className={`group relative cursor-pointer rounded-xl border p-3 text-left transition ${
                      active
                        ? 'border-amber-400 bg-amber-500/15 shadow-[0_0_24px_rgba(245,158,11,0.18)]'
                        : 'border-white/10 bg-black/25 hover:border-amber-300/40 hover:bg-black/40'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span
                        className="h-2.5 w-2.5 rounded-full"
                        style={{ backgroundColor: v.accentColor }}
                      />
                      <span className="font-mono-num text-[11px] text-amber-200/70">
                        {v.maxSpeedKmh} KM/H &bull; {v.mass} KG
                      </span>
                    </div>
                    <div className="font-display mt-1.5 text-base font-bold text-amber-50">
                      {v.name}
                    </div>
                    <div className="mt-2 space-y-1.5">
                      <StatBar label="SPD" value={v.stats.topSpeed} color={v.accentColor} />
                      <StatBar label="ACC" value={v.stats.acceleration} color={v.accentColor} />
                      <StatBar label="HND" value={v.stats.handling} color={v.accentColor} />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* Mode, Laps & Launch Panel */}
        <div className="hud-panel flex flex-col justify-between rounded-2xl p-4 lg:col-span-5">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-2">
              <button
                onClick={() => onChangeMode('race')}
                className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  config.mode === 'race'
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-white/10 bg-black/25 text-amber-100/65 hover:border-white/25'
                }`}
              >
                <Flag className="h-3.5 w-3.5" />
                Rally Race (4 Cars)
              </button>
              <button
                onClick={() => onChangeMode('time-trial')}
                className={`flex cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                  config.mode === 'time-trial'
                    ? 'border-amber-400 bg-amber-500/20 text-amber-100'
                    : 'border-white/10 bg-black/25 text-amber-100/65 hover:border-white/25'
                }`}
              >
                <Timer className="h-3.5 w-3.5" />
                Time Trial (Solo)
              </button>
            </div>

            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-black/25 px-3 py-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-amber-100/80">
                <Gauge className="h-3.5 w-3.5 text-amber-400" />
                Race Distance
              </span>
              <div className="flex items-center gap-1.5">
                {[1, 3, 5].map((laps) => (
                  <button
                    key={laps}
                    onClick={() => onChangeLaps(laps)}
                    className={`cursor-pointer rounded-lg px-3 py-1 text-xs font-bold transition ${
                      config.totalLaps === laps
                        ? 'bg-amber-400 text-stone-950'
                        : 'bg-white/5 text-amber-100/75 hover:bg-white/15'
                    }`}
                  >
                    {laps} {laps === 1 ? 'Lap' : 'Laps'}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/25 px-3 py-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-amber-100/80">
                <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" />
                Graphics
              </span>
              <div className="flex items-center gap-1.5">
                {(['low', 'medium', 'high'] as const).map((q) => (
                  <button
                    key={q}
                    onClick={() => onChangeQuality(q)}
                    className={`cursor-pointer rounded-lg px-2.5 py-1 text-xs font-bold uppercase transition ${
                      quality === q
                        ? 'bg-amber-400 text-stone-950'
                        : 'bg-white/5 text-amber-100/75 hover:bg-white/15'
                    }`}
                  >
                    {q === 'medium' ? 'Med' : q}
                  </button>
                ))}
                <button
                  onClick={onToggleMotionBlur}
                  title="Toggle High-Speed Motion Blur"
                  className={`ml-1 cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] font-bold uppercase transition ${
                    motionBlurEnabled && quality !== 'low'
                      ? 'border-amber-400/60 bg-amber-500/20 text-amber-200'
                      : 'border-white/10 bg-white/5 text-amber-100/50 hover:bg-white/10'
                  }`}
                >
                  Blur {motionBlurEnabled && quality !== 'low' ? 'ON' : 'OFF'}
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-amber-100/65">
              <span><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-amber-200">WASD / Arrows</kbd> Drive</span>
              <span><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-amber-200">Space</kbd> Drift</span>
              <span><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-amber-200">Shift</kbd> Nitro</span>
              <span><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-amber-200">C</kbd> Cam</span>
              <span><kbd className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-amber-200">R</kbd> Reset</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onStart}
            className="hud-accent-stripe font-display mt-4 flex w-full cursor-pointer items-center justify-center gap-2.5 rounded-xl py-3.5 text-lg font-bold tracking-wider text-stone-950 uppercase shadow-[0_10px_30px_rgba(234,88,12,0.45)] transition hover:scale-[1.015] hover:brightness-110 active:scale-[0.985]"
          >
            <Play className="h-5 w-5 fill-stone-950" />
            Launch {activeMapMeta.name}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function StatBar({ label, value, color }: { label: string; value: number; color: string }) {
  return (
    <div className="flex items-center gap-2">
      <span className="w-7 text-[10px] font-semibold text-amber-100/60">{label}</span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-white/10">
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{ width: `${value}%`, backgroundColor: color }}
        />
      </div>
    </div>
  );
}

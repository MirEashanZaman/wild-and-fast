import { useMemo } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  Camera,
  Flame,
  Pause,
  RotateCcw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MinimapPoint, TelemetrySnapshot } from '../game/types';
import { formatOrdinal, formatRaceTime } from './format';

interface RaceHUDProps {
  telemetry: TelemetrySnapshot;
  minimapPoints: MinimapPoint[];
  onCycleCamera: () => void;
  onCycleQuality: () => void;
  onToggleMotionBlur: () => void;
  onToggleCameraShake: () => void;
  onToggleLensDrops: () => void;
  onResetVehicle: () => void;
  onToggleMute: () => void;
  onTogglePause: () => void;
}

export function RaceHUD({
  telemetry,
  minimapPoints,
  onCycleCamera,
  onCycleQuality,
  onToggleMotionBlur,
  onToggleCameraShake,
  onToggleLensDrops,
  onResetVehicle,
  onToggleMute,
  onTogglePause,
}: RaceHUDProps) {
  // Precompute SVG bounds for the desert circuit minimap
  const mapGeom = useMemo(() => {
    if (minimapPoints.length === 0) return null;
    let minX = Infinity;
    let maxX = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    for (const p of minimapPoints) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z;
      if (p.z > maxZ) maxZ = p.z;
    }
    const pad = 26;
    const width = Math.max(1, maxX - minX);
    const height = Math.max(1, maxZ - minZ);
    const scale = 128 / Math.max(width, height);
    const offsetX = (156 - width * scale) * 0.5;
    const offsetY = (156 - height * scale) * 0.5;

    const toSvg = (x: number, z: number) => ({
      sx: offsetX + (x - minX) * scale,
      sy: offsetY + (z - minZ) * scale,
    });

    const d =
      minimapPoints
        .map((p, i) => {
          const { sx, sy } = toSvg(p.x, p.z);
          return `${i === 0 ? 'M' : 'L'} ${sx.toFixed(1)} ${sy.toFixed(1)}`;
        })
        .join(' ') + ' Z';

    return { d, toSvg, pad };
  }, [minimapPoints]);

  // SVG Tachometer arc math (220 deg sweep)
  const rpmClamped = Math.max(0, Math.min(1, telemetry.rpm));
  const arcRadius = 62;
  const arcCircumference = 2 * Math.PI * arcRadius;
  const maxSweep = arcCircumference * 0.68;
  const activeSweep = maxSweep * rpmClamped;
  const rpmColor = rpmClamped > 0.85 ? '#ef4444' : rpmClamped > 0.65 ? '#f97316' : '#f59e0b';

  return (
    <div className="pointer-events-none fixed inset-0 z-20 flex flex-col justify-between p-4 md:p-6">
      {/* TOP ROW */}
      <div className="flex items-start justify-between gap-4">
        {/* Top-Left: Position, Lap & Checkpoint Progress */}
        <div className="hud-panel flex items-center gap-4 rounded-2xl px-4 py-3">
          <div className="border-r border-white/10 pr-4">
            <div className="text-[10px] font-semibold tracking-widest text-amber-300/75 uppercase">
              {telemetry.totalRacers > 1 ? 'POS' : 'MODE'}
            </div>
            <div className="font-display text-3xl leading-none font-bold text-amber-400">
              {telemetry.totalRacers > 1 ? (
                <>
                  {formatOrdinal(telemetry.position)}
                  <span className="ml-1 text-sm font-medium text-amber-100/50">
                    /{telemetry.totalRacers}
                  </span>
                </>
              ) : (
                'SOLO'
              )}
            </div>
          </div>

          <div>
            <div className="text-[10px] font-semibold tracking-widest text-amber-300/75 uppercase">
              LAP
            </div>
            <div className="font-display text-3xl leading-none font-bold text-amber-50">
              {telemetry.lap}
              <span className="ml-1 text-sm font-medium text-amber-100/50">
                /{telemetry.totalLaps}
              </span>
            </div>
          </div>

          <div className="hidden border-l border-white/10 pl-4 sm:block">
            <div className="text-[10px] font-semibold tracking-widest text-amber-300/75 uppercase">
              GATE
            </div>
            <div className="font-mono-num text-lg font-bold text-amber-100">
              {telemetry.checkpoint}
              <span className="text-xs text-amber-100/45">/{telemetry.totalCheckpoints}</span>
            </div>
          </div>
        </div>

        {/* Top-Right: Timers & Controls */}
        <div className="flex items-start gap-2.5">
          <div className="hud-panel rounded-2xl px-4 py-2.5 text-right">
            <div className="text-[10px] font-semibold tracking-widest text-amber-300/75 uppercase">
              RACE TIME
            </div>
            <div className="font-mono-num text-2xl leading-tight font-bold text-amber-50">
              {formatRaceTime(telemetry.raceTimeMs)}
            </div>
            <div className="mt-0.5 flex items-center justify-end gap-3 text-[11px] text-amber-100/65">
              <span>LAP {formatRaceTime(telemetry.currentLapMs)}</span>
              {telemetry.bestLapMs !== null && (
                <span className="text-amber-300">BEST {formatRaceTime(telemetry.bestLapMs)}</span>
              )}
            </div>
          </div>

          <div className="pointer-events-auto flex flex-col gap-1.5 sm:flex-row">
            <div
              title="Live Frames Per Second"
              className="hud-panel flex h-10 items-center justify-center rounded-xl px-2.5 font-mono text-[11px] font-bold tracking-wider text-emerald-300"
            >
              {telemetry.fps} FPS
            </div>
            <button
              onClick={onCycleQuality}
              title="Cycle Graphics Quality (Low / Med / High)"
              className="hud-panel flex h-10 cursor-pointer items-center justify-center rounded-xl px-2.5 font-mono text-[11px] font-bold tracking-wider text-amber-300 uppercase transition hover:border-amber-400/60"
            >
              {telemetry.quality === 'medium' ? 'MED' : telemetry.quality.toUpperCase()}
            </button>
            <button
              onClick={onToggleMotionBlur}
              title="Toggle Motion Blur ON/OFF"
              className={`hud-panel flex h-10 cursor-pointer items-center justify-center rounded-xl px-2.5 font-mono text-[10px] font-bold tracking-wider uppercase transition hover:border-amber-400/60 ${
                telemetry.motionBlurEnabled && telemetry.quality !== 'low'
                  ? 'text-amber-200'
                  : 'text-amber-100/45'
              }`}
            >
              MB {telemetry.motionBlurEnabled && telemetry.quality !== 'low' ? 'ON' : 'OFF'}
            </button>
            <button
              onClick={onToggleCameraShake}
              title="Toggle Camera Speed & Impact Shake ON/OFF"
              className={`hud-panel flex h-10 cursor-pointer items-center justify-center rounded-xl px-2 font-mono text-[10px] font-bold tracking-wider uppercase transition hover:border-amber-400/60 ${
                telemetry.cameraShakeEnabled ? 'text-amber-200' : 'text-amber-100/45'
              }`}
            >
              SHK {telemetry.cameraShakeEnabled ? 'ON' : 'OFF'}
            </button>
            <button
              onClick={onToggleLensDrops}
              title="Toggle Rain Lens Drops ON/OFF"
              className={`hud-panel flex h-10 cursor-pointer items-center justify-center rounded-xl px-2 font-mono text-[10px] font-bold tracking-wider uppercase transition hover:border-amber-400/60 ${
                telemetry.lensDropsEnabled && telemetry.quality !== 'low'
                  ? 'text-sky-200'
                  : 'text-amber-100/45'
              }`}
            >
              DRP {telemetry.lensDropsEnabled && telemetry.quality !== 'low' ? 'ON' : 'OFF'}
            </button>
            <IconButton onClick={onCycleCamera} title="Switch Camera (C)">
              <Camera className="h-4 w-4" />
            </IconButton>
            <IconButton onClick={onResetVehicle} title="Reset to Track (R)">
              <RotateCcw className="h-4 w-4" />
            </IconButton>
            <IconButton onClick={onToggleMute} title="Toggle Audio (M)">
              {telemetry.muted ? <VolumeX className="h-4 w-4" /> : <Volume2 className="h-4 w-4" />}
            </IconButton>
            <IconButton onClick={onTogglePause} title="Pause (Esc)">
              <Pause className="h-4 w-4" />
            </IconButton>
          </div>
        </div>
      </div>

      {/* CENTER OVERLAYS: Countdown, Wrong Way, Drift Multiplier, Event Toasts */}
      <div className="pointer-events-none flex flex-col items-center justify-center gap-3">
        <AnimatePresence mode="wait">
          {telemetry.phase === 'countdown' && (
            <motion.div
              key={telemetry.countdown}
              initial={{ scale: 0.55, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 1.35, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 20 }}
              className="font-display text-8xl font-bold text-amber-400 drop-shadow-[0_6px_32px_rgba(245,158,11,0.65)]"
            >
              {telemetry.countdown > 0 ? telemetry.countdown : 'GO!'}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {telemetry.offTrack && (
            <motion.div
              initial={{ y: -12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -12, opacity: 0 }}
              className="flex items-center gap-2 rounded-xl border-2 border-white bg-amber-400 px-6 py-2.5 font-display text-lg font-extrabold tracking-widest text-neutral-950 uppercase shadow-[0_6px_28px_rgba(0,0,0,0.85)]"
            >
              <AlertTriangle className="h-5 w-5 text-neutral-950" />
              Off Track — Resetting in {telemetry.offTrackSeconds}s
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {telemetry.wrongWay && (
            <motion.div
              initial={{ y: -12, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              exit={{ y: -12, opacity: 0 }}
              className="flex items-center gap-2 rounded-xl border border-red-500/70 bg-red-950/85 px-5 py-2 font-display text-lg font-bold tracking-widest text-red-200 uppercase backdrop-blur-md"
            >
              <AlertTriangle className="h-5 w-5 text-red-400" />
              Wrong Way — Turn Around
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {telemetry.surfaceHazard === 'ice' && (
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="rounded-full border border-sky-300/60 bg-sky-950/80 px-4 py-1 font-display text-xs font-bold tracking-widest text-sky-200 uppercase backdrop-blur-md"
            >
              Ice Patch &mdash; Low Grip
            </motion.div>
          )}
          {telemetry.surfaceHazard === 'mud' && (
            <motion.div
              initial={{ scale: 0.9, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.9, opacity: 0 }}
              className="rounded-full border border-amber-500/60 bg-amber-950/80 px-4 py-1 font-display text-xs font-bold tracking-widest text-amber-200 uppercase backdrop-blur-md"
            >
              Deep Mud &mdash; Heavy Drag
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {telemetry.isDrifting && telemetry.driftScore > 25 && (
            <motion.div
              initial={{ scale: 0.85, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
              exit={{ scale: 0.85, opacity: 0 }}
              className="rounded-full border border-orange-400/50 bg-black/65 px-4 py-1 font-display text-base font-bold tracking-wider text-orange-300 backdrop-blur-md"
            >
              DRIFT +{telemetry.driftScore}
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence mode="wait">
          {telemetry.lastEvent && telemetry.phase === 'racing' && (
            <motion.div
              key={telemetry.lastEvent.id}
              initial={{ y: 12, opacity: 0, scale: 0.9 }}
              animate={{ y: 0, opacity: 1, scale: 1 }}
              exit={{ y: -14, opacity: 0 }}
              transition={{ duration: 0.25 }}
              className="rounded-full border border-amber-400/40 bg-black/60 px-4 py-1 font-display text-sm font-bold tracking-widest text-amber-300 uppercase backdrop-blur-md"
            >
              {telemetry.lastEvent.text}
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* BOTTOM ROW: Minimap & Tachometer/Speedometer */}
      <div className="flex items-end justify-between gap-4">
        {/* Bottom-Left: Desert Circuit Minimap */}
        {mapGeom && (
          <div className="hud-panel hidden rounded-2xl p-2.5 sm:block">
            <svg width="156" height="156" viewBox="0 0 156 156" className="overflow-visible">
              <path
                d={mapGeom.d}
                fill="none"
                stroke="rgba(255,255,255,0.14)"
                strokeWidth="7"
                strokeLinejoin="round"
              />
              <path
                d={mapGeom.d}
                fill="none"
                stroke="rgba(251,191,36,0.55)"
                strokeWidth="2.2"
                strokeLinejoin="round"
              />
              {/* Active checkpoint beacon */}
              {(() => {
                const cp = mapGeom.toSvg(telemetry.nextCheckpointPos.x, telemetry.nextCheckpointPos.z);
                return (
                  <circle
                    cx={cp.sx}
                    cy={cp.sy}
                    r="5"
                    fill="#f59e0b"
                    stroke="#fffbeb"
                    strokeWidth="1.5"
                  />
                );
              })()}
              {/* Racers */}
              {telemetry.racers.map((r) => {
                const pt = mapGeom.toSvg(r.x, r.z);
                return r.isPlayer ? (
                  <g key={r.id} transform={`translate(${pt.sx}, ${pt.sy})`}>
                    <circle r="6" fill="#f59e0b" stroke="#120c08" strokeWidth="2" />
                    <circle r="2.2" fill="#fffbeb" />
                  </g>
                ) : (
                  <circle
                    key={r.id}
                    cx={pt.sx}
                    cy={pt.sy}
                    r="3.8"
                    fill={r.color}
                    stroke="#120c08"
                    strokeWidth="1.2"
                  />
                );
              })}
            </svg>
          </div>
        )}

        {/* Bottom-Right: SVG Radial Tachometer, Gear & Nitro Boost */}
        <div className="hud-panel ml-auto flex items-center gap-4 rounded-2xl px-4 py-3">
          {/* Nitro Boost Vertical Bar */}
          <div className="flex flex-col items-center gap-1.5">
            <Flame
              className={`h-4 w-4 transition ${
                telemetry.isBoosting ? 'scale-125 text-sky-400' : 'text-amber-400/75'
              }`}
            />
            <div className="relative h-24 w-3 overflow-hidden rounded-full bg-white/10">
              <div
                className={`absolute right-0 bottom-0 left-0 rounded-full transition-all duration-75 ${
                  telemetry.isBoosting
                    ? 'bg-gradient-to-t from-sky-500 to-cyan-300 shadow-[0_0_12px_#38bdf8]'
                    : 'bg-gradient-to-t from-orange-600 via-amber-400 to-yellow-300'
                }`}
                style={{ height: `${telemetry.boost}%` }}
              />
            </div>
            <span className="text-[9px] font-bold tracking-wider text-amber-200/70">NOS</span>
          </div>

          {/* Radial Tachometer + Digital Speed */}
          <div className="relative flex h-36 w-36 items-center justify-center">
            <svg width="144" height="144" viewBox="0 0 144 144" className="rotate-[148deg]">
              <circle
                cx="72"
                cy="72"
                r={arcRadius}
                fill="none"
                stroke="rgba(255,255,255,0.12)"
                strokeWidth="10"
                strokeDasharray={`${maxSweep} ${arcCircumference}`}
                strokeLinecap="round"
              />
              <circle
                cx="72"
                cy="72"
                r={arcRadius}
                fill="none"
                stroke={telemetry.isBoosting ? '#38bdf8' : rpmColor}
                strokeWidth="10"
                strokeDasharray={`${activeSweep} ${arcCircumference}`}
                strokeLinecap="round"
                style={{ transition: 'stroke-dasharray 50ms linear, stroke 120ms ease' }}
              />
            </svg>

            <div className="absolute inset-0 flex flex-col items-center justify-center pt-2">
              <div className="font-mono-num text-4xl leading-none font-bold text-amber-50">
                {telemetry.speedKmh}
              </div>
              <div className="mt-0.5 text-[10px] font-semibold tracking-widest text-amber-200/60">
                KM/H
              </div>
              <div className="mt-2 flex items-center gap-1.5 rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5">
                <span className="text-[9px] font-semibold text-amber-200/70">GEAR</span>
                <span className="font-display text-sm font-bold text-amber-300">
                  {telemetry.gear === -1 ? 'R' : telemetry.gear}
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function IconButton({
  children,
  onClick,
  title,
}: {
  children: React.ReactNode;
  onClick: () => void;
  title: string;
}) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="hud-panel flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl text-amber-100 transition hover:border-amber-400/60 hover:text-amber-300"
    >
      {children}
    </button>
  );
}

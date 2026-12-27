import { motion } from 'motion/react';
import { Award, Home, Play, RotateCcw, Trophy } from 'lucide-react';
import type { TelemetrySnapshot } from '../game/types';
import { formatOrdinal, formatRaceTime } from './format';

interface PauseModalProps {
  onResume: () => void;
  onRestart: () => void;
  onMenu: () => void;
}

export function PauseModal({ onResume, onRestart, onMenu }: PauseModalProps) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/55 p-4 backdrop-blur-md"
    >
      <motion.div
        initial={{ scale: 0.92, y: 14 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.94, y: 10 }}
        className="hud-panel w-full max-w-sm rounded-2xl p-6 text-center"
      >
        <div className="font-display text-3xl font-bold tracking-wider text-amber-50 uppercase">
          Race Paused
        </div>
        <p className="mt-1 text-xs text-amber-100/65">Press ESC anytime to resume</p>

        <div className="mt-6 space-y-2.5">
          <button
            onClick={onResume}
            className="hud-accent-stripe font-display flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl py-3 text-base font-bold text-stone-950 uppercase transition hover:brightness-110"
          >
            <Play className="h-4 w-4 fill-stone-950" />
            Resume Race
          </button>
          <button
            onClick={onRestart}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 py-3 text-sm font-semibold text-amber-100 transition hover:bg-white/10"
          >
            <RotateCcw className="h-4 w-4" />
            Restart Race
          </button>
          <button
            onClick={onMenu}
            className="flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-white/10 bg-black/30 py-3 text-sm font-semibold text-amber-200/80 transition hover:bg-black/50"
          >
            <Home className="h-4 w-4" />
            Back to Garage
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

interface FinishModalProps {
  telemetry: TelemetrySnapshot;
  onRestart: () => void;
  onMenu: () => void;
}

export function FinishModal({ telemetry, onRestart, onMenu }: FinishModalProps) {
  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      className="fixed inset-0 z-30 flex items-center justify-center bg-black/60 p-4 backdrop-blur-md"
    >
      <motion.div
        initial={{ scale: 0.9, y: 18 }}
        animate={{ scale: 1, y: 0 }}
        className="hud-panel w-full max-w-lg rounded-2xl p-6"
      >
        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center gap-2 text-xs font-semibold tracking-widest text-amber-400 uppercase">
              <Trophy className="h-4 w-4" />
              Checkered Flag
            </div>
            <h2 className="font-display mt-1 text-4xl font-bold text-amber-50">
              {telemetry.totalRacers > 1
                ? `FINISHED ${formatOrdinal(telemetry.position)}`
                : 'TIME TRIAL COMPLETE'}
            </h2>
          </div>

          {telemetry.newRecord && (
            <div className="flex items-center gap-1.5 rounded-full border border-amber-400 bg-amber-400/20 px-3 py-1 text-xs font-bold text-amber-300">
              <Award className="h-4 w-4" />
              NEW RECORD
            </div>
          )}
        </div>

        {/* Key Stats */}
        <div className="mt-5 grid grid-cols-3 gap-2.5">
          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
            <div className="text-[10px] font-semibold tracking-wider text-amber-200/60 uppercase">
              Total Time
            </div>
            <div className="font-mono-num mt-1 text-lg font-bold text-amber-50">
              {formatRaceTime(telemetry.raceTimeMs)}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
            <div className="text-[10px] font-semibold tracking-wider text-amber-200/60 uppercase">
              Best Lap
            </div>
            <div className="font-mono-num mt-1 text-lg font-bold text-amber-300">
              {telemetry.bestLapMs !== null ? formatRaceTime(telemetry.bestLapMs) : '--:--.--'}
            </div>
          </div>
          <div className="rounded-xl border border-white/10 bg-black/30 p-3">
            <div className="text-[10px] font-semibold tracking-wider text-amber-200/60 uppercase">
              Drift Pts
            </div>
            <div className="font-mono-num mt-1 text-lg font-bold text-orange-400">
              {telemetry.totalDriftScore}
            </div>
          </div>
        </div>

        {/* Standings / Lap Breakdown */}
        <div className="mt-4 rounded-xl border border-white/10 bg-black/25 p-3">
          <div className="mb-2 text-[11px] font-semibold tracking-wider text-amber-300/80 uppercase">
            Lap Splits
          </div>
          <div className="space-y-1">
            {telemetry.lapTimesMs.map((t, idx) => (
              <div key={idx} className="flex items-center justify-between text-xs">
                <span className="text-amber-100/70">Lap {idx + 1}</span>
                <span className="font-mono-num font-semibold text-amber-100">
                  {formatRaceTime(t)}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="mt-5 grid grid-cols-2 gap-3">
          <button
            onClick={onRestart}
            className="hud-accent-stripe font-display flex cursor-pointer items-center justify-center gap-2 rounded-xl py-3 text-base font-bold text-stone-950 uppercase transition hover:brightness-110"
          >
            <RotateCcw className="h-4 w-4" />
            Race Again
          </button>
          <button
            onClick={onMenu}
            className="flex cursor-pointer items-center justify-center gap-2 rounded-xl border border-white/15 bg-white/5 py-3 text-sm font-semibold text-amber-100 transition hover:bg-white/10"
          >
            <Home className="h-4 w-4" />
            Garage
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

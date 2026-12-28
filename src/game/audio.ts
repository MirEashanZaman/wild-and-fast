/**
 * Procedural Web Audio API sound engine for WILD & FAST:
 * - Multi-oscillator rally engine whose pitch & filter sweep track RPM & speed
 * - Filtered white-noise desert gravel/sand skid on drift
 * - Turbo / nitro whoosh layer
 * - Countdown, checkpoint, boost pad, lap, and finish SFX
 */
export class DesertAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;

  private engineOsc1: OscillatorNode | null = null;
  private engineOsc2: OscillatorNode | null = null;
  private engineFilter: BiquadFilterNode | null = null;
  private engineGain: GainNode | null = null;

  private skidGain: GainNode | null = null;
  private skidFilter: BiquadFilterNode | null = null;

  private boostOsc: OscillatorNode | null = null;
  private boostGain: GainNode | null = null;
  private nitroWhooshFilter: BiquadFilterNode | null = null;
  private nitroWhooshGain: GainNode | null = null;

  private skidBaseFreq = 750;
  private skidQ = 1.4;

  public muted = false;
  private initialized = false;

  public unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    this.ctx = new AudioCtx();
    this.masterGain = this.ctx.createGain();
    this.masterGain.gain.value = this.muted ? 0 : 0.42;
    this.masterGain.connect(this.ctx.destination);

    // 1. Engine synth (sawtooth + sub-triangle through lowpass)
    this.engineFilter = this.ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 280;
    this.engineFilter.Q.value = 3.2;

    this.engineGain = this.ctx.createGain();
    this.engineGain.gain.value = 0.0;

    this.engineOsc1 = this.ctx.createOscillator();
    this.engineOsc1.type = 'sawtooth';
    this.engineOsc1.frequency.value = 65;

    this.engineOsc2 = this.ctx.createOscillator();
    this.engineOsc2.type = 'triangle';
    this.engineOsc2.frequency.value = 32.5;

    this.engineOsc1.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.masterGain);

    this.engineOsc1.start();
    this.engineOsc2.start();

    // 2. Sand/tire drift skid noise
    const bufferSize = this.ctx.sampleRate * 2;
    const noiseBuffer = this.ctx.createBuffer(1, bufferSize, this.ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const noiseSrc = this.ctx.createBufferSource();
    noiseSrc.buffer = noiseBuffer;
    noiseSrc.loop = true;

    this.skidFilter = this.ctx.createBiquadFilter();
    this.skidFilter.type = 'bandpass';
    this.skidFilter.frequency.value = this.skidBaseFreq;
    this.skidFilter.Q.value = this.skidQ;

    this.skidGain = this.ctx.createGain();
    this.skidGain.gain.value = 0;

    noiseSrc.connect(this.skidFilter);
    this.skidFilter.connect(this.skidGain);
    this.skidGain.connect(this.masterGain);
    noiseSrc.start();

    // 3. Nitro turbine whine + rushing air whoosh layer
    this.boostOsc = this.ctx.createOscillator();
    this.boostOsc.type = 'sine';
    this.boostOsc.frequency.value = 340;
    this.boostGain = this.ctx.createGain();
    this.boostGain.gain.value = 0;
    this.boostOsc.connect(this.boostGain);
    this.boostGain.connect(this.masterGain);
    this.boostOsc.start();

    this.nitroWhooshFilter = this.ctx.createBiquadFilter();
    this.nitroWhooshFilter.type = 'bandpass';
    this.nitroWhooshFilter.frequency.value = 480;
    this.nitroWhooshFilter.Q.value = 0.85;
    this.nitroWhooshGain = this.ctx.createGain();
    this.nitroWhooshGain.gain.value = 0;
    noiseSrc.connect(this.nitroWhooshFilter);
    this.nitroWhooshFilter.connect(this.nitroWhooshGain);
    this.nitroWhooshGain.connect(this.masterGain);

    this.initialized = true;
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.42, this.ctx.currentTime, 0.04);
    }
  }

  /** Applies map-specific tire skid surface timbre (sand / snow / asphalt / mud) */
  public applyMapSounds(sounds: { skidBaseFreq: number; skidQ: number }) {
    this.skidBaseFreq = sounds.skidBaseFreq;
    this.skidQ = sounds.skidQ;
    if (this.skidFilter) {
      this.skidFilter.Q.value = sounds.skidQ;
    }
  }

  public update(
    rpm: number,
    speedKmh: number,
    isDrifting: boolean,
    nitroIntensity: number,
    active: boolean
  ) {
    if (!this.initialized || !this.ctx || !this.engineOsc1 || !this.engineOsc2 || !this.engineFilter || !this.engineGain) {
      return;
    }

    const now = this.ctx.currentTime;
    if (!active) {
      this.engineGain.gain.setTargetAtTime(0, now, 0.08);
      this.skidGain?.gain.setTargetAtTime(0, now, 0.08);
      this.boostGain?.gain.setTargetAtTime(0, now, 0.08);
      this.nitroWhooshGain?.gain.setTargetAtTime(0, now, 0.08);
      return;
    }

    const nitroLevel = Math.max(0, Math.min(1.4, nitroIntensity));

    // Engine pitch & tone tied smoothly to RPM + speed
    const baseFreq = 52 + rpm * 155 + (speedKmh / 220) * 35;
    this.engineOsc1.frequency.setTargetAtTime(baseFreq, now, 0.04);
    this.engineOsc2.frequency.setTargetAtTime(baseFreq * 0.5, now, 0.04);
    this.engineFilter.frequency.setTargetAtTime(240 + rpm * 1100 + nitroLevel * 420, now, 0.05);
    this.engineGain.gain.setTargetAtTime(0.14 + rpm * 0.14, now, 0.05);

    // Surface drift noise (frequency & resonance tailored per map surface)
    const targetSkid = isDrifting ? Math.min(0.24, 0.08 + (speedKmh / 180) * 0.16) : 0;
    this.skidGain?.gain.setTargetAtTime(targetSkid, now, 0.06);
    this.skidFilter?.frequency.setTargetAtTime(this.skidBaseFreq + speedKmh * 4.5, now, 0.06);

    // Nitro turbine + rushing jet whoosh (smooth ramp on start & quick fade on release)
    this.boostGain?.gain.setTargetAtTime(nitroLevel * 0.055, now, 0.06);
    this.boostOsc?.frequency.setTargetAtTime(nitroLevel > 0.02 ? 320 + speedKmh * 2.1 : 240, now, 0.08);
    this.nitroWhooshGain?.gain.setTargetAtTime(Math.min(0.32, nitroLevel * 0.24), now, 0.07);
    this.nitroWhooshFilter?.frequency.setTargetAtTime(380 + speedKmh * 3.4 + nitroLevel * 280, now, 0.06);
  }

  /** Short ignition whoosh burst played once when nitro engages */
  public playNitroIgnition() {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const dur = 0.28;
    const buf = this.ctx.createBuffer(1, Math.floor(this.ctx.sampleRate * dur), this.ctx.sampleRate);
    const ch = buf.getChannelData(0);
    for (let i = 0; i < ch.length; i++) {
      ch[i] = Math.random() * 2 - 1;
    }
    const src = this.ctx.createBufferSource();
    src.buffer = buf;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.1;
    filter.frequency.setValueAtTime(180, now);
    filter.frequency.exponentialRampToValueAtTime(1150, now + 0.11);
    filter.frequency.exponentialRampToValueAtTime(420, now + dur);

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.01, now);
    gain.gain.linearRampToValueAtTime(0.34, now + 0.04);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + dur + 0.02);
  }

  public playCountdownBeep(isGo: boolean) {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = isGo ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(isGo ? 880 : 440, now);
    gain.gain.setValueAtTime(0.28, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + (isGo ? 0.42 : 0.22));
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + (isGo ? 0.44 : 0.24));
  }

  public playCheckpoint() {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(660, now);
    osc.frequency.exponentialRampToValueAtTime(990, now + 0.12);
    gain.gain.setValueAtTime(0.16, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.2);
  }

  public playBoostPad() {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    const gain = this.ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(760, now + 0.26);
    gain.gain.setValueAtTime(0.18, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.32);
  }

  public playLapFanfare(isFinish: boolean) {
    if (!this.initialized || !this.ctx || !this.masterGain || this.muted) return;
    const notes = isFinish ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 659.25, 783.99];
    const now = this.ctx.currentTime;
    notes.forEach((freq, idx) => {
      if (!this.ctx || !this.masterGain) return;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'triangle';
      const t = now + idx * 0.09;
      osc.frequency.setValueAtTime(freq, t);
      gain.gain.setValueAtTime(0.22, t);
      gain.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.onended = () => {
        osc.disconnect();
        gain.disconnect();
      };
      osc.start(t);
      osc.stop(t + 0.38);
    });
  }

  public dispose() {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.initialized = false;
  }
}

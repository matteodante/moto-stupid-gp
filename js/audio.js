// Procedural Web Audio API synthesizer for Moto Stupid GP (zero external files!)

import { getVehicleById } from './constants.js';

class SoundEngine {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.bossMuted = false;

    // Continuous engine nodes
    this.engineRunning = false;
    this.osc1 = null;
    this.osc2 = null;
    this.engineFilter = null;
    this.engineGain = null;

    // Continuous drift screech
    this.driftGain = null;
    this.driftFilter = null;
    this.driftNoise = null;
    this.currentVehicleId = 'motogp';
  }

  ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.isSilenced() ? 0 : 0.38;
      this.master.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  isSilenced() {
    return this.muted || this.bossMuted;
  }

  updateMasterGain() {
    if (!this.master || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.isSilenced() ? 0 : 0.38, now, 0.02);
  }

  setMuted(val) {
    this.muted = !!val;
    this.updateMasterGain();
  }

  setBossMuted(val) {
    this.bossMuted = !!val;
    this.updateMasterGain();
  }

  startEngine(vehicleId) {
    const ctx = this.ensureContext();
    if (!ctx) return;
    this.stopEngine();

    const veh = getVehicleById(vehicleId);
    this.currentVehicleId = veh.id;

    this.osc1 = ctx.createOscillator();
    this.osc2 = ctx.createOscillator();
    this.engineFilter = ctx.createBiquadFilter();
    this.engineGain = ctx.createGain();

    this.osc1.type = veh.engineType || 'sawtooth';
    this.osc2.type = 'triangle';
    this.osc1.frequency.value = veh.engineBaseHz;
    this.osc2.frequency.value = veh.engineBaseHz * 1.5;

    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 340;
    this.engineFilter.Q.value = 3.0;

    this.engineGain.gain.value = 0.001;

    this.osc1.connect(this.engineFilter);
    this.osc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);

    this.osc1.start();
    this.osc2.start();

    // Drift tire noise buffer
    const bufSize = ctx.sampleRate * 1.5;
    const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < bufSize; i++) data[i] = Math.random() * 2 - 1;

    this.driftNoise = ctx.createBufferSource();
    this.driftNoise.buffer = buf;
    this.driftNoise.loop = true;

    this.driftFilter = ctx.createBiquadFilter();
    this.driftFilter.type = 'bandpass';
    this.driftFilter.frequency.value = 1400;
    this.driftFilter.Q.value = 4.5;

    this.driftGain = ctx.createGain();
    this.driftGain.gain.value = 0;

    this.driftNoise.connect(this.driftFilter);
    this.driftFilter.connect(this.driftGain);
    this.driftGain.connect(this.master);
    this.driftNoise.start();

    this.engineRunning = true;
  }

  updateEngine(speed, maxSpeed, drifting, boosting, revMeter = 0) {
    if (!this.engineRunning || !this.ctx) return;
    const veh = getVehicleById(this.currentVehicleId);
    const now = this.ctx.currentTime;

    // Simulate 6 gears so pitch climbs & drops like a real MotoGP bike!
    const norm = Math.max(0, Math.min(1.35, speed / Math.max(1, maxSpeed)));
    let rpm;
    if (speed < 8 && revMeter > 0) {
      rpm = 0.25 + revMeter * 0.95;
    } else {
      const gearFloat = norm * 5.2;
      const gearIdx = Math.min(5, Math.floor(gearFloat));
      const gearFrac = gearFloat - gearIdx;
      rpm = 0.28 + gearIdx * 0.1 + gearFrac * 0.58 + (boosting ? 0.22 : 0);
    }

    const freq = veh.engineBaseHz * (0.75 + rpm * 1.85);
    this.osc1.frequency.setTargetAtTime(freq, now, 0.04);
    this.osc2.frequency.setTargetAtTime(freq * 1.51, now, 0.04);
    this.engineFilter.frequency.setTargetAtTime(280 + rpm * 1100 + (boosting ? 600 : 0), now, 0.05);
    this.engineGain.gain.setTargetAtTime(0.065 + Math.min(0.09, rpm * 0.07), now, 0.05);

    if (this.driftGain) {
      const screech = drifting && speed > 170 ? 0.065 : 0;
      this.driftGain.gain.setTargetAtTime(screech, now, 0.04);
      this.driftFilter.frequency.setTargetAtTime(1250 + norm * 650, now, 0.05);
    }
  }

  stopEngine() {
    if (!this.engineRunning) return;
    try {
      this.osc1?.stop();
      this.osc2?.stop();
      this.driftNoise?.stop();
    } catch {}
    this.osc1 = null;
    this.osc2 = null;
    this.driftNoise = null;
    this.engineRunning = false;
  }

  playTone(freq, duration, type = 'sine', volume = 0.22, freqEnd = null, delay = 0) {
    const ctx = this.ensureContext();
    if (!ctx || this.isSilenced()) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (freqEnd !== null) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(20, freqEnd), now + duration);
    }
    gain.gain.setValueAtTime(volume, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
    osc.connect(gain);
    gain.connect(this.master);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playLightBeep() {
    this.playTone(440, 0.14, 'square', 0.16);
  }

  playGoHorn() {
    this.playTone(880, 0.36, 'sawtooth', 0.22);
    this.playTone(1320, 0.36, 'triangle', 0.16, null, 0.02);
  }

  playBoost(tier = 2) {
    const base = 240 + tier * 90;
    this.playTone(base, 0.32, 'sawtooth', 0.18, base * 2.4);
    this.playTone(base * 1.5, 0.28, 'triangle', 0.14, base * 3.1, 0.03);
  }

  playBump() {
    this.playTone(140, 0.12, 'triangle', 0.28, 48);
  }

  playSpinout() {
    this.playTone(900, 0.22, 'sine', 0.2, 260);
    this.playTone(620, 0.25, 'sine', 0.18, 180, 0.18);
  }

  playItemTick() {
    this.playTone(580 + Math.random() * 260, 0.045, 'square', 0.08);
  }

  playItemReady() {
    this.playTone(660, 0.09, 'triangle', 0.2);
    this.playTone(990, 0.18, 'triangle', 0.22, null, 0.08);
  }

  playLap(isFinal = false) {
    if (isFinal) {
      this.playTone(523, 0.11, 'square', 0.16, null, 0);
      this.playTone(659, 0.11, 'square', 0.16, null, 0.11);
      this.playTone(784, 0.11, 'square', 0.16, null, 0.22);
      this.playTone(1046, 0.32, 'sawtooth', 0.2, null, 0.33);
    } else {
      this.playTone(587, 0.1, 'triangle', 0.18, null, 0);
      this.playTone(880, 0.2, 'triangle', 0.2, null, 0.09);
    }
  }

  playFinishFanfare() {
    const notes = [523, 659, 784, 1046, 784, 1046];
    const times = [0, 0.1, 0.2, 0.3, 0.45, 0.56];
    const durs = [0.09, 0.09, 0.09, 0.14, 0.09, 0.38];
    notes.forEach((n, i) => this.playTone(n, durs[i], 'triangle', 0.22, null, times[i]));
  }

  playTeamsRing() {
    // Classic corporate video-call marimba-ish double ringtone!
    const notes = [523, 659, 784, 659, 880, 784];
    notes.forEach((n, i) => this.playTone(n, 0.11, 'sine', 0.24, null, i * 0.12));
  }

  playMissileWarn() {
    this.playTone(1120, 0.08, 'square', 0.12);
    this.playTone(1480, 0.08, 'square', 0.12, null, 0.1);
  }

  playResetSwoosh() {
    this.playTone(320, 0.18, 'triangle', 0.18, 720);
  }

  playHorn(vehicleId = 'motogp') {
    const veh = getVehicleById(vehicleId);
    const kind = veh.hornType;
    if (kind === 'bell') {
      // Graziella "DRIN DRIN!"
      this.playTone(1850, 0.14, 'sine', 0.22, 1830, 0);
      this.playTone(2350, 0.14, 'sine', 0.14, 2320, 0);
      this.playTone(1850, 0.18, 'sine', 0.22, 1820, 0.14);
      this.playTone(2350, 0.18, 'sine', 0.14, 2310, 0.14);
    } else if (kind === 'vespa') {
      this.playTone(540, 0.12, 'sawtooth', 0.18, 520, 0);
      this.playTone(540, 0.16, 'sawtooth', 0.18, 510, 0.15);
    } else if (kind === 'truck') {
      this.playTone(185, 0.36, 'sawtooth', 0.22, 180, 0);
      this.playTone(233, 0.36, 'sawtooth', 0.19, 228, 0);
    } else if (kind === 'squeak') {
      this.playTone(950, 0.12, 'sine', 0.2, 1550, 0);
      this.playTone(1480, 0.15, 'sine', 0.2, 720, 0.12);
    } else if (kind === 'airhorn') {
      this.playTone(466, 0.26, 'sawtooth', 0.2, 460, 0);
      this.playTone(587, 0.26, 'sawtooth', 0.16, 580, 0);
      this.playTone(466, 0.16, 'sawtooth', 0.18, 458, 0.28);
    } else {
      this.playTone(495, 0.1, 'square', 0.15, null, 0);
      this.playTone(622, 0.14, 'square', 0.16, null, 0.11);
    }
  }
}

export const sound = new SoundEngine();

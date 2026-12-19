// Procedural WebAudio: engine, wind, ring chimes, warnings and the crash.
//
// No audio files are downloaded — every sound is synthesised from oscillators
// and filtered noise, so the game stays a handful of static text files. The
// context is created lazily on the first user gesture (browser autoplay
// policy), and M mutes the master gain.

export class GameAudio {
  constructor() {
    this.ctx = null;
    this.master = null;
    this.muted = false;
    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineGain = null;
    this.engineFilter = null;
    this.windGain = null;
    this.windFilter = null;
    this.started = false;
  }

  /** Create the context and the continuous engine/wind voices. Safe to repeat. */
  ensure() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume();
      return true;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      this.ctx = new AC();
    } catch {
      return false;
    }
    const ctx = this.ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.85;
    this.master.connect(ctx.destination);

    // Engine: a sawtooth fundamental plus a detuned square an octave down,
    // through a low-pass whose cutoff follows the throttle. It reads as a
    // small piston engine rather than a synth pad because the pitch wobbles.
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'lowpass';
    this.engineFilter.frequency.value = 420;
    this.engineFilter.Q.value = 2.2;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc = ctx.createOscillator();
    this.engineOsc.type = 'sawtooth';
    this.engineOsc.frequency.value = 62;
    this.engineOsc2 = ctx.createOscillator();
    this.engineOsc2.type = 'square';
    this.engineOsc2.frequency.value = 31;
    const osc2Gain = ctx.createGain();
    osc2Gain.gain.value = 0.55;
    this.engineOsc.connect(this.engineFilter);
    this.engineOsc2.connect(osc2Gain);
    osc2Gain.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(this.master);
    this.engineOsc.start();
    this.engineOsc2.start();

    // Wind: looping white noise through a band-pass; gain follows airspeed.
    const noise = this.noiseBuffer(2);
    const windSource = ctx.createBufferSource();
    windSource.buffer = noise;
    windSource.loop = true;
    this.windFilter = ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 640;
    this.windFilter.Q.value = 0.55;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    windSource.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.master);
    windSource.start();

    this.started = true;
    return true;
  }

  noiseBuffer(seconds) {
    const ctx = this.ctx;
    const buffer = ctx.createBuffer(1, Math.floor(ctx.sampleRate * seconds), ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < data.length; i++) {
      // Slightly pink-ish noise: less hiss, more weather.
      const white = Math.random() * 2 - 1;
      last = last * 0.72 + white * 0.28;
      data[i] = last * 1.7;
    }
    return buffer;
  }

  setMuted(muted) {
    this.muted = muted;
    if (this.master && this.ctx) {
      this.master.gain.setTargetAtTime(muted ? 0 : 0.85, this.ctx.currentTime, 0.03);
    }
  }

  toggleMute() {
    this.setMuted(!this.muted);
    return this.muted;
  }

  /**
   * Continuous voices from flight state. Called every frame; uses
   * setTargetAtTime so parameter changes glide instead of clicking.
   */
  update({ throttle, speed, boosting, engineOn, stalled, time }) {
    if (!this.ctx || !this.started) return;
    const t = this.ctx.currentTime;
    const rpm = engineOn ? 0.32 + throttle * 0.68 + (boosting ? 0.16 : 0) : 0;
    const wobble = Math.sin(time * 31) * 1.6 + Math.sin(time * 47) * 0.9;
    const freq = 44 + rpm * 118 + wobble;
    this.engineOsc.frequency.setTargetAtTime(freq, t, 0.06);
    this.engineOsc2.frequency.setTargetAtTime(freq / 2, t, 0.06);
    this.engineFilter.frequency.setTargetAtTime(300 + rpm * 1500, t, 0.08);
    this.engineGain.gain.setTargetAtTime(engineOn ? 0.028 + throttle * 0.075 : 0, t, 0.09);

    const wind = Math.min(0.16, Math.max(0, (speed - 24) / 620)) + (boosting ? 0.035 : 0);
    this.windGain.gain.setTargetAtTime(wind, t, 0.12);
    this.windFilter.frequency.setTargetAtTime(420 + speed * 7 + (stalled ? -160 : 0), t, 0.12);
  }

  /** One short enveloped tone — the building block for every jingle. */
  tone(freq, { type = 'sine', gain = 0.16, attack = 0.008, decay = 0.32, delay = 0, slideTo = null } = {}) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const start = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), start + decay);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(gain, start + attack);
    env.gain.exponentialRampToValueAtTime(0.0008, start + decay);
    osc.connect(env);
    env.connect(this.master);
    osc.start(start);
    osc.stop(start + decay + 0.05);
  }

  /** Filtered noise burst — splash, thud, whoosh. */
  noiseBurst({ gain = 0.3, decay = 0.5, freq = 900, type = 'lowpass', delay = 0 } = {}) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const start = ctx.currentTime + delay;
    const source = ctx.createBufferSource();
    source.buffer = this.noiseBuffer(Math.max(0.2, decay + 0.1));
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(freq, start);
    filter.frequency.exponentialRampToValueAtTime(Math.max(60, freq * 0.25), start + decay);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0, start);
    env.gain.linearRampToValueAtTime(gain, start + 0.015);
    env.gain.exponentialRampToValueAtTime(0.0008, start + decay);
    source.connect(filter);
    filter.connect(env);
    env.connect(this.master);
    source.start(start);
    source.stop(start + decay + 0.05);
  }

  /** Golden ring: a bright major arpeggio, higher with each combo step. */
  ring(combo = 1) {
    const base = 659.25 * Math.pow(2, Math.min(combo - 1, 6) / 12);
    this.tone(base, { type: 'triangle', gain: 0.2, decay: 0.4 });
    this.tone(base * 1.25, { type: 'triangle', gain: 0.18, decay: 0.45, delay: 0.07 });
    this.tone(base * 1.5, { type: 'sine', gain: 0.2, decay: 0.6, delay: 0.14 });
    this.tone(base * 2, { type: 'sine', gain: 0.1, decay: 0.7, delay: 0.21 });
  }

  nearMiss() {
    this.noiseBurst({ gain: 0.12, decay: 0.35, freq: 2400, type: 'bandpass' });
    this.tone(880, { type: 'sine', gain: 0.08, decay: 0.3, slideTo: 1320 });
  }

  missed() {
    this.tone(392, { type: 'triangle', gain: 0.12, decay: 0.35, slideTo: 311 });
  }

  stallWarning() {
    this.tone(1174, { type: 'square', gain: 0.045, decay: 0.16 });
    this.tone(1174, { type: 'square', gain: 0.045, decay: 0.16, delay: 0.2 });
  }

  lowFuel() {
    this.tone(784, { type: 'sine', gain: 0.1, decay: 0.25 });
    this.tone(587, { type: 'sine', gain: 0.1, decay: 0.35, delay: 0.18 });
  }

  click() {
    this.tone(1046, { type: 'triangle', gain: 0.08, decay: 0.12 });
  }

  touchdown(smoothness = 0.5) {
    // A soft thump and tyre chirp; smoother landings chirp less.
    this.noiseBurst({ gain: 0.16 + (1 - smoothness) * 0.18, decay: 0.4, freq: 320 });
    this.tone(1560, { type: 'sine', gain: 0.03 + (1 - smoothness) * 0.05, decay: 0.22, slideTo: 990 });
  }

  crash(inWater) {
    this.noiseBurst({ gain: 0.5, decay: 1.1, freq: inWater ? 1400 : 620 });
    this.noiseBurst({ gain: 0.3, decay: 0.7, freq: 240, delay: 0.05 });
    this.tone(96, { type: 'sine', gain: 0.34, decay: 0.9, slideTo: 38 });
    if (inWater) this.noiseBurst({ gain: 0.2, decay: 1.4, freq: 2600, type: 'highpass', delay: 0.12 });
  }

  fanfare() {
    const notes = [523.25, 659.25, 783.99, 1046.5, 783.99, 1046.5];
    notes.forEach((freq, i) => {
      this.tone(freq, { type: 'triangle', gain: 0.17, decay: 0.65, delay: i * 0.14 });
      this.tone(freq / 2, { type: 'sine', gain: 0.09, decay: 0.65, delay: i * 0.14 });
    });
  }

  engineSputter() {
    for (let i = 0; i < 5; i++) {
      this.noiseBurst({ gain: 0.1, decay: 0.09, freq: 500, delay: i * 0.13 });
    }
  }
}

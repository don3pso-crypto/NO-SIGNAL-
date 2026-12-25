/** Everything is synthesised: motors, airflow, forest bed, impacts, analog static */
export class Sound {
  ctx: AudioContext | null = null; out!: GainNode; lp!: BiquadFilterNode; mot: { o: OscillatorNode; g: GainNode }[] = []; vol = 0.8;
  private wind!: { g: GainNode; f: BiquadFilterNode }; private rum!: GainNode; private bed!: GainNode; private leaf!: GainNode; private st!: GainNode; private air!: { g: GainNode; f: BiquadFilterNode }; private nb!: AudioBuffer; private water!: GainNode;
  private bird = 3; private buf = 0;

  start() {
    if (this.ctx) { void this.ctx.resume(); return; }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const c = (this.ctx = new AC());
    const comp = c.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 5; comp.attack.value = 0.004; comp.release.value = 0.18;
    this.out = c.createGain(); this.out.gain.value = 0;
    this.lp = c.createBiquadFilter(); this.lp.type = "lowpass"; this.lp.frequency.value = 9000;
    this.out.connect(this.lp).connect(comp).connect(c.destination);
    this.out.gain.setTargetAtTime(this.vol, c.currentTime, 0.6);
    // noise bank
    const n = (this.nb = c.createBuffer(2, c.sampleRate * 3, c.sampleRate));
    for (let ch = 0; ch < 2; ch++) { const d = n.getChannelData(ch); let b0 = 0, b1 = 0, b2 = 0; for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; b0 = 0.99765 * b0 + w * 0.099; b1 = 0.963 * b1 + w * 0.2965; b2 = 0.57 * b2 + w * 1.0526; d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22; } }
    const src = (rate = 1) => { const s = c.createBufferSource(); s.buffer = n; s.loop = true; s.playbackRate.value = rate; s.start(0, Math.random() * 2); return s; };
    const chain = (type: BiquadFilterType, f: number, q: number, rate = 1) => { const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q; const g = c.createGain(); g.gain.value = 0; src(rate).connect(b).connect(g).connect(this.out); return { f: b, g }; };
    this.wind = chain("bandpass", 420, 0.6);
    this.rum = chain("lowpass", 95, 0.8, 0.6).g;
    this.bed = chain("bandpass", 1500, 0.35, 0.8).g;
    this.leaf = chain("bandpass", 3600, 0.7, 1.3).g;
    this.water = chain("bandpass", 700, 0.5, 0.9).g;
    this.st = chain("highpass", 900, 0.4, 1.7).g;
    this.air = chain("bandpass", 1800, 0.8, 1.1);
    // motors: harmonics of shaft speed, 3-blade pass dominant
    const N = 40, re = new Float32Array(N), im = new Float32Array(N);
    for (let i = 1; i < N; i++) { const bp = i % 3 === 0; im[i] = (bp ? 1.15 : 0.13) / Math.pow(bp ? i / 3 : i, bp ? 0.95 : 0.7); }
    const pw = c.createPeriodicWave(re, im), sh = c.createWaveShaper(), cv = new Float32Array(257);
    for (let i = 0; i < 257; i++) { const x = (i - 128) / 128; cv[i] = Math.tanh(x * 2.1) * 0.7; }
    sh.curve = cv;
    const eq = c.createBiquadFilter(); eq.type = "peaking"; eq.frequency.value = 1150; eq.Q.value = 0.8; eq.gain.value = 5;
    const hs = c.createBiquadFilter(); hs.type = "lowpass"; hs.frequency.value = 5200; hs.Q.value = 0.3;
    const mg = c.createGain(); mg.gain.value = 0.34;
    sh.connect(eq).connect(hs).connect(mg).connect(this.out);
    for (let i = 0; i < 4; i++) { const o = c.createOscillator(); o.setPeriodicWave(pw); o.frequency.value = 100; o.detune.value = [3, -5, 7, -2][i]; const g = c.createGain(); g.gain.value = 0; o.connect(g).connect(sh); o.start(); this.mot.push({ o, g }); }
  }
  setVolume(v: number) { this.vol = v; if (this.ctx) this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.1); }
  mute(m: boolean) { if (this.ctx) this.out.gain.setTargetAtTime(m ? 0 : this.vol, this.ctx.currentTime, 0.12); }

  update(dt: number, s: { mot: number[]; speed: number; agl: number; leaves: number; crashed: boolean; stat: number; wash: number; inside: number; wet: number; wind: number; vy: number }) {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime, T = 0.025;
    this.mot.forEach((m, i) => { const r = Math.sqrt(Math.max(0, s.mot[i])); m.o.frequency.setTargetAtTime(38 + r * 395 + (Math.random() - 0.5) * 3, t, T); m.g.gain.setTargetAtTime(s.crashed && s.mot[i] < 0.02 ? 0 : 0.03 + r * r * 0.34, t, T); });
    const v = s.speed;
    this.buf += (Math.random() - 0.5 - this.buf) * Math.min(1, dt * 9);
    this.wind.f.frequency.setTargetAtTime(260 + v * 27, t, 0.08);
    this.wind.g.gain.setTargetAtTime(Math.min(0.75, v * v * 0.00085) * (1 + this.buf), t, 0.05);
    this.rum.gain.setTargetAtTime(Math.min(1.3, v * v * 0.0016) * (1 + this.buf * 1.7) + s.wash * 0.7, t, 0.04);
    this.air.f.frequency.setTargetAtTime(1300 + Math.sqrt(s.mot[0]) * 1600, t, 0.05);
    this.air.g.gain.setTargetAtTime(0.03 + (s.mot[0] + s.mot[3]) * 0.11 + s.wash * 0.12 * Math.random(), t, 0.03);
    this.bed.gain.setTargetAtTime(0.022 * s.wind * (1 - s.inside), t, 0.5);
    this.leaf.gain.setTargetAtTime(Math.min(0.6, s.leaves * (0.06 + v * 0.045)), t, 0.03);
    this.water.gain.setTargetAtTime(s.wet * 0.09, t, 0.3);
    this.st.gain.setTargetAtTime(s.stat * 0.32, t, 0.02);
    this.lp.frequency.setTargetAtTime(s.stat > 0.9 ? 2600 : 9500 - s.inside * 3500, t, 0.1);
    this.bird -= dt;
    if (this.bird < 0) { this.bird = 1.8 + Math.random() * 6.5; if (s.inside < 0.4 && s.stat < 0.1) this.chirp(Math.max(0.12, 1 - v / 24)); }
  }
  private chirp(k: number) {
    const c = this.ctx!, n = 2 + Math.floor(Math.random() * 5), f = 2600 + Math.random() * 2300, pan = c.createStereoPanner();
    pan.pan.value = Math.random() * 1.7 - 0.85;
    pan.connect(this.out);
    let t = c.currentTime + 0.02;
    const a = 0.028 * k * (0.4 + Math.random() * 0.6), st = 0.09 + Math.random() * 0.12;
    for (let i = 0; i < n; i++) { const o = c.createOscillator(), g = c.createGain(), d = 0.05 + Math.random() * 0.06; o.frequency.setValueAtTime(f * (0.94 + Math.random() * 0.12), t); o.frequency.exponentialRampToValueAtTime(f * (0.75 + Math.random() * 0.6), t + d); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + d * 0.3); g.gain.exponentialRampToValueAtTime(1e-4, t + d); o.connect(g).connect(pan); o.start(t); o.stop(t + d + 0.02); t += st; }
  }
  private burst(f: number, q: number, g0: number, d: number, type: BiquadFilterType = "bandpass") {
    const c = this.ctx!;
    const s = c.createBufferSource(); s.buffer = this.nb;
    const b = c.createBiquadFilter(); b.type = type; b.frequency.value = f; b.Q.value = q;
    const g = c.createGain(); g.gain.setValueAtTime(g0, c.currentTime); g.gain.exponentialRampToValueAtTime(1e-4, c.currentTime + d);
    s.connect(b).connect(g).connect(this.out); s.start(0, Math.random() * 2, d + 0.05);
  }
  shutter() {
    const c = this.ctx;
    if (!c) return;
    const t = c.currentTime;
    const click = (time: number, freq: number, dur: number, vol: number) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = "triangle";
      o.frequency.setValueAtTime(freq, time);
      o.frequency.exponentialRampToValueAtTime(freq * 0.3, time + dur);
      g.gain.setValueAtTime(vol, time);
      g.gain.exponentialRampToValueAtTime(1e-4, time + dur);
      o.connect(g).connect(this.out);
      o.start(time);
      o.stop(time + dur + 0.01);
    };
    // First curtain snap + mechanical friction
    click(t, 2200, 0.012, 0.45);
    this.burst(1800, 2.5, 0.22, 0.018);
    // Solenoid / mirror thump
    const o = c.createOscillator(), g = c.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(260, t + 0.004);
    o.frequency.exponentialRampToValueAtTime(55, t + 0.04);
    g.gain.setValueAtTime(0.28, t + 0.004);
    g.gain.exponentialRampToValueAtTime(1e-4, t + 0.045);
    o.connect(g).connect(this.out);
    o.start(t + 0.004);
    o.stop(t + 0.05);
    // Second curtain catch ~45ms later
    click(t + 0.045, 2800, 0.012, 0.4);
    this.burst(2200, 2.8, 0.18, 0.02);
  }

  hit(k: number, kind: string) {
    const c = this.ctx;
    if (!c) return;
    if (kind === "water") { this.burst(500, 0.5, 1.8 * k, 0.9, "lowpass"); this.burst(2600, 0.6, 0.7 * k, 0.5); return; }
    this.burst(kind === "wall" ? 900 : 380, 0.8, 1.7 * k, 0.16);
    this.burst(3400, 1.6, 0.9 * k, 0.09);
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(kind === "wall" ? 190 : 120, c.currentTime); o.frequency.exponentialRampToValueAtTime(42, c.currentTime + 0.13);
    g.gain.setValueAtTime(0.9 * k, c.currentTime); g.gain.exponentialRampToValueAtTime(1e-4, c.currentTime + 0.2);
    o.connect(g).connect(this.out); o.start(); o.stop(c.currentTime + 0.22);
  }
  beep(f = 1900, d = 0.07, v = 0.05) {
    const c = this.ctx;
    if (!c) return;
    const o = c.createOscillator(), g = c.createGain(); o.type = "square"; o.frequency.value = f;
    g.gain.setValueAtTime(v, c.currentTime); g.gain.setValueAtTime(0, c.currentTime + d);
    o.connect(g).connect(this.out); o.start(); o.stop(c.currentTime + d + 0.02);
  }
  dispose() { void this.ctx?.close(); this.ctx = null; }
}

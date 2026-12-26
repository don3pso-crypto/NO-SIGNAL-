import * as THREE from "three";
import { loadAssets, type Assets } from "./assets";
import { World } from "./world";
import { Pipeline, Shadows, QUALITY, GFX, type Quality, type Gfx, type GfxId } from "./post";
import { Drone, type Mode } from "./drone";
import { Input } from "./input";
import { Sound } from "./audio";
import { envById, type Env, type EnvId, SUN_VEC } from "./env";
import { setSeed, getSeed, corridorSite, roadX, roadH, heightAt, newSmp, sample, SITE } from "./gen";
import type { Uniforms } from "./glsl";
import { makeTreeProtos, bakeTreeImpostors, type TreeProto } from "./treegen";

export type Phase = "loading" | "menu" | "fly" | "pause" | "error";
export type QId = "auto" | "low" | "medium" | "high" | "ultra";
export interface Tele {
  speed: number; agl: number; asl: number; volts: number; mah: number; dist: number; best: number; time: number; roll: number; pitch: number; yaw: number;
  lq: number; g: number; thr: number; crashed: number; auto: boolean; mode: Mode; fps: number; ms: number; res: number; prox: number; stat: number;
}
export interface Opts {
  env: EnvId;
  quality: QId;
  mode: Mode;
  sens: number;
  volume: number;
  lens: number;
  fov: number;
  exposure: number;
  /** PASS 06 rendering preset, per-effect overrides, frame-time counter */
  gfx?: GfxId;
  fx?: Partial<Gfx>;
  fps?: boolean;
}

const v = <T,>(value: T) => ({ value });

export class Game {
  r: THREE.WebGLRenderer; U: Uniforms; A!: Assets; world!: World; pipe!: Pipeline; sh!: Shadows; drone!: Drone; input: Input; sound = new Sound();
  cam = new THREE.PerspectiveCamera(88, 1, 0.1, 5200);
  env: Env; q: Quality; phase: Phase = "loading"; o: Opts; mobile: boolean;
  tele: Tele = { speed: 0, agl: 0, asl: 0, volts: 25.2, mah: 0, dist: 0, best: 0, time: 0, roll: 0, pitch: 0, yaw: 0, lq: 99, g: 1, thr: 0, crashed: 0, auto: true, mode: "cine", fps: 60, ms: 16, res: 1, prox: 9, stat: 0 };
  onPhase: (p: Phase) => void = () => {}; onNote: (s: string) => void = () => {}; onCleanKey: (() => void) | null = null;
  onPhotoSaved: ((info: { filename: string; x: number; y: number; z: number; speed: number; blob?: Blob }) => void) | null = null;
  private last = 0; private raf = 0; private adapt = 1; private ema = 16; private cool = 0; private pq = new THREE.Quaternion(); private wv = new THREE.Vector3();
  lastScene = { calls: 0, triangles: 0 };
  private saveT = 0; private inside = 0; private insT = 0; private gl = 0; private dead = false; private skyTok = 0; private hold = false;
  private photoRT: THREE.WebGLRenderTarget | null = null;
  private photoPixels: Uint8Array | null = null;
  private photoCanvas: HTMLCanvasElement | null = null;
  private takingPhoto = false;

  constructor(public canvas: HTMLCanvasElement, o: Opts) {
    this.o = { ...o, fov: o.fov ?? 88, exposure: o.exposure ?? 0.0 };
    this.mobile = matchMedia("(pointer: coarse)").matches;
    this.r = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: false, stencil: false, powerPreference: "high-performance" });
    this.r.autoClear = false;
    this.r.toneMapping = THREE.NoToneMapping;
    this.r.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.r.shadowMap.enabled = false;
    this.r.info.autoReset = true;
    const gl = this.r.getContext();
    if (!gl.getExtension("EXT_color_buffer_float") && !gl.getExtension("EXT_color_buffer_half_float")) throw new Error("Видеокарта не умеет рендерить в HDR-буфер (EXT_color_buffer_float).");
    gl.getExtension("OES_texture_float_linear");
    this.env = envById(o.env);
    this.q = QUALITY[o.quality === "auto" ? this.guess() : o.quality];
    this.input = new Input(canvas);
    this.input.sens = o.sens;
    const z3 = () => new THREE.Vector3();
    this.U = {
      uCam: v(z3()), uTime: v(0), uFrame: v(0), uSunDir: v(z3()), uSunCol: v(new THREE.Color()), uSH: v(Array.from({ length: 9 }, z3)), uBounce: v(z3()),
      uShadow: v(null), uSM: v([]), uShOn: v(1), uNoise: v(null), uSky: v(null), uWind: v(new THREE.Vector4(0.8, 0.6, 1, 0)), uWet: v(0.5),
      uSkyAmb: v(new THREE.Vector3(0.55, 0.6, 0.68)), uSunAmb: v(new THREE.Vector3(0.2, 0.19, 0.17)), uSkyRot: v(0), uFogLoc: v(1), uShTex: v(new THREE.Vector3(0.022, 0.08, 0.27)),
      uMC: v(null), uMN: v(null), uOC: v(null), uON: v(null), uTC: v(null), uTN: v(null), uCC: v(null), uCN: v(null), uPC: v(null), uPN: v(null), uFC: v(null),
      uTI: v([]), uNear: v(new THREE.Vector2(30, 40)), uFarKeep: v(0.5), uFarR: v(1500), uShadowD: v(null), uPcss: v(0), uPbr: v(0), uGR: v(50), uPU: v([]), uPS: v([]), uProp: v(new THREE.Vector4(0, -99, 0, 0)), uShRange: v(640), uDisc: v(new THREE.Vector4()),
      uRx: v(z3()), uUy: v(z3()), uFw: v(z3()),
    };
  }

  guess(): "low" | "medium" | "high" {
    if (this.mobile) return "low";
    const gl = this.r.getContext(), e = gl.getExtension("WEBGL_debug_renderer_info");
    const s = String(e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)).toLowerCase();
    if (/swiftshader|llvmpipe|software|basic render/.test(s)) return "low";
    if (/rtx|radeon rx [6-9]|rx [6-9]\d{3}|apple m[1-9] (pro|max|ultra)|apple m[3-9]|arc a7|arc b/.test(s)) return "high";
    if (/intel|uhd|iris|vega|adreno|mali|powervr|mx\d{3}|gt \d{3}/.test(s)) return "low";
    return "medium";
  }

  async init(onP: (p: number, s: string) => void) {
    const seed = Number(new URLSearchParams(location.search).get("seed")) || Math.floor(Math.random() * 1e9);
    setSeed(seed);
    this.A = await loadAssets(this.r, this.q.tex, (p) => onP(p * 0.8, "Загружаю фотосканы"));
    const A = this.A, U = this.U;
    U.uMC.value = A.matC; U.uMN.value = A.matN; U.uOC.value = A.objC; U.uON.value = A.objN;
    U.uCC.value = A.cardC; U.uCN.value = A.cardN; U.uPC.value = A.plC; U.uPN.value = A.plN; U.uFC.value = A.fern; U.uNoise.value = A.noise;
    this.sh = new Shadows(this.r, U, this.q.sh);
    U.uShadowD.value = this.sh.rt.texture;
    this.pipe = new Pipeline(this.r, U, this.q, A.water);
    this.applyGfx(this.o.gfx ?? (this.mobile || this.guess() === "low" ? "original" : "high"), this.o.fx);
    this.world = new World(U, A, this.q, this.buildTrees(A));
    this.world.pool.init(seed);
    await this.setEnv(this.env.id);
    this.drone = new Drone(this.world);
    this.drone.best = Number(localStorage.getItem("ptn.best") || 0);
    this.drone.onHit = (k, s) => { this.sound.hit(k, s); this.gl = Math.max(this.gl, k * 0.35); };
    this.drone.onCrash = () => { this.gl = 1; this.save(); };
    this.drone.onRespawn = () => { this.pipe.reset = true; this.gl = 0.5; };
    this.place();
    this.resize();
    this.input.onKey = (c) => this.key(c);
    this.input.onUnlock = () => { if (this.phase === "fly") this.pause(); };
    addEventListener("resize", this.resize);
    document.addEventListener("visibilitychange", this.vis);
    onP(0.82, "Выращиваю лес");
    const t0 = performance.now(), d = this.drone.p;
    let peak = 1;
    for (;;) {
      this.world.update(d.x, d.y, d.z, 30);
      const b = this.world.busy;
      peak = Math.max(peak, b);
      onP(0.82 + 0.18 * (1 - b / peak), "Выращиваю лес");
      if ((b < 12 && this.world.ready > 40) || performance.now() - t0 > 25000) break;
      await new Promise((s) => setTimeout(s, 15));
      if (this.dead) return;
    }
    this.drone.auto = true;
    this.go("menu");
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Conifers for the near LOD; the far impostor atlas is baked from the same meshes, so both LODs are one tree */
  private buildTrees(A: Assets): TreeProto[] {
    const protos = makeTreeProtos(), baked = bakeTreeImpostors(this.r, protos, A.cardC, A.objC);
    this.U.uTC.value = baked.color;
    this.U.uTN.value = baked.normal;
    return protos;
  }

  /** Start on a road, a few hundred metres before the first ruin beside it */
  debugSite(i: number, j: number) { return corridorSite(i, j); }
  hAt = heightAt;
  roadX = roadX; roadH = roadH; roadYaw(i: number, z: number) { return Math.atan2(-(roadX(i, z - 20) - roadX(i, z + 20)), 40); }
  place() {
    const o = newSmp();
    let bestZ: number | null = null, bestScore = 1e9;
    for (let j = -20; j <= 20; j++) {
      const s = corridorSite(0, j);
      if (!s || (s.type !== 0 && s.type !== 1)) continue;
      const lat = Math.hypot(s.x - roadX(0, s.z), 0);
      if (lat > 135) continue;
      const base = s.z + 285;
      for (let d = 0; d <= 180; d += 15) {
        let zz = base + d;
        for (const cand of [base + d, base - d]) {
          zz = cand;
          const xx = roadX(0, zz);
          sample(xx, zz, o);
          if (o.br > 0.001 || Math.abs(o.h - roadH(0, zz)) > 0.7) continue;
          const gap = zz - s.z;
          if (gap < 105 || gap > 230) continue;
          const sc = Math.abs(gap - 150) + d * 0.8 + Math.abs(s.z) * 0.01;
          if (sc < bestScore) { bestScore = sc; bestZ = zz; }
        }
      }
    }
    let z = bestZ ?? 1350;
    if (bestZ === null) {
      for (let d = 0; d < 4000; d += 30) {
        const zz = 1200 + d, xx = roadX(0, zz);
        sample(xx, zz, o);
        if (o.br < 0.001) { z = zz; break; }
      }
    }
    this.drone.spawn(roadX(0, z), roadH(0, z) + 3.6, z, this.roadYaw(0, z));
    // face slightly toward the concrete relic so it looms in the opening frame
    let sBest: { x: number; z: number } | null = null, bd = 1e9;
    for (let j = -12; j <= 12; j++) {
      const s = corridorSite(0, j);
      if (s && (s.type === 0 || s.type === 1)) { const d = Math.hypot(s.x - roadX(0, z), s.z - z); if (d < bd) { bd = d; sBest = s; } }
    }
    if (sBest) {
      // keep the nose aligned with the asphalt so holding W glides down the lane
      this.drone.spawn(this.drone.p.x, this.drone.p.y, this.drone.p.z, this.roadYaw(0, this.drone.p.z));
      this.drone.pitch = -0.02;
    }
    this.drone.dist = 0;
    this.drone.hist.length = 0;
    this.pipe.reset = true;
  }
  newWorld() { setSeed((getSeed() * 48271 + 11) % 2147483647); this.world.restart(); this.place(); }

  go(p: Phase) { this.phase = p; this.onPhase(p); }
  save() { try { localStorage.setItem("ptn.best", String(Math.round(this.drone.best))); } catch { /* private mode */ } }

  async setEnv(id: EnvId) {
    const e = (this.env = envById(id)), U = this.U, s = this.A.meta.sky[id], tok = ++this.skyTok;
    this.o.env = id;
    const t = await this.A.sky(id);
    if (tok !== this.skyTok) return;
    U.uSky.value = t;
    const sd = SUN_VEC;
    U.uSunDir.value.set(sd[0], sd[1], sd[2]).normalize();
    U.uSunCol.value.setRGB(...e.sun);
    // Rotate HDRI lookup so its bright cloud break aligns with directional sun
    const origAz = Math.atan2(s.sun[2], s.sun[0]);
    const newAz = Math.atan2(sd[2], sd[0]);
    U.uSkyRot.value = origAz - newAz;
    // Ambient sky from measured HDRI SH: zenith radiance (mean linear E/PI on up-facing normals)
    const L0 = [s.sh[0][0], s.sh[0][1], s.sh[0][2]];
    const kA = 0.105 * e.amb; // sky ambient scaled from measured HDRI (sky stays well below direct sun)
    const skyAmb = [L0[0] * kA * 0.9, L0[1] * kA * 1.0, L0[2] * kA * 1.16];
    U.uSkyAmb.value.set(skyAmb[0], skyAmb[1], skyAmb[2]);
    U.uSH.value.forEach((v: THREE.Vector3) => v.set(0, 0, 0));
    // Warm earth / moss bounce for down-facing surfaces (dark forest floor)
    U.uBounce.value.set(L0[0] * 0.055, L0[1] * 0.045, L0[2] * 0.028);
    // Subtle directional lobe from the bright cloud bank (soft diffuse sun halo)
    U.uSunAmb.value.set(e.sun[0] * 0.055, e.sun[1] * 0.055, e.sun[2] * 0.055);
    U.uShOn.value = 1;
    U.uWet.value = e.wet;
    U.uWind.value.z = e.wind;
    U.uDisc.value.set(...e.disc);
    const P = this.pipe.own;
    P.uFog.value.set(...e.fog);
    U.uFogLoc.value = 1;
    P.uFogSun.value.setRGB(e.sun[0] * e.fogSun, e.sun[1] * e.fogSun, e.sun[2] * e.fogSun);
    P.uFogTint.value.setRGB(...e.tint);
    P.uHG.value = e.hg;
    P.uKey.value = e.key * Math.pow(2, this.o.exposure ?? 0.0);
    P.uGr.value.set(e.sat, e.pow, e.lift, 0);
    P.uShT.value.setRGB(...e.sh);
    P.uHiT.value.setRGB(...e.hi);
    if (this.drone) this.drone.windK = e.wind;
    this.sh.valid = false;
    this.pipe.reset = true;
  }

  resize = () => {
    if (!this.pipe) return;
    const b = this.canvas.parentElement!.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, this.q.scale > 1 ? 2 : 1.5);
    const w = Math.max(2, Math.round(b.width * d)), h = Math.max(2, Math.round(b.height * d));
    const cap = Math.min(1, 2560 / Math.max(w, h));
    this.pipe.setSize(Math.round(w * cap), Math.round(h * cap), Math.min(1.2, (this.q.scale / Math.max(1, d * cap)) * this.adapt * (d * cap > 1 ? 1.15 : 1)));
    this.cam.aspect = w / h;
    const baseFov = w / h < 1 ? (this.o.fov + 16) : this.o.fov;
    this.cam.fov = baseFov;
    const t = Math.tan((this.cam.fov * Math.PI) / 360);
    this.pipe.own.uLens.value.x = Math.atan(t * Math.hypot(this.cam.aspect, 1));
    this.pipe.own.uLens.value.y = this.o.lens;
    this.canvas.style.width = "100%"; this.canvas.style.height = "100%";
  };
  private vis = () => { if (document.hidden && this.phase === "fly") this.pause(); };

  key(c: string) {
    if (c === "KeyH" && (this.phase === "fly" || this.phase === "pause")) { this.onCleanKey?.(); return; }
    if (c === "KeyF" && (this.phase === "fly" || this.phase === "menu")) { this.takePhoto(); return; }
    if (c === "KeyG" && this.phase !== "loading" && this.phase !== "error") { this.applyGfx(this.o.gfx === "original" ? "cinematic" : "original"); this.onNote(this.o.gfx === "original" ? "Рендер: ORIGINAL" : "Рендер: CINEMATIC"); this.onGfx?.(); return; }
    if (this.phase === "fly") {
      if (c === "Escape") this.pause();
      else if (c === "KeyR") { this.drone.respawn(); }
      else if (c === "KeyP") { this.drone.auto = !this.drone.auto; if (!this.drone.auto) this.syncLook(); this.onNote(this.drone.auto ? "Автопилот ведёт по дороге" : "Управление у тебя"); }
      else if (c === "KeyM") { const m: Mode[] = ["cine", "angle", "acro"]; this.setMode(m[(m.indexOf(this.drone.mode) + 1) % 3]); }
      else if (c === "KeyH") this.hold = !this.hold;
    } else if (this.phase === "pause" && (c === "Escape" || c === "Enter")) this.fly();
  }
  get cruise() { return this.hold; }
  syncLook() { const f = new THREE.Vector3(0, 0, -1).applyQuaternion(this.drone.camQ); this.drone.yaw = Math.atan2(-f.x, -f.z); this.drone.pitch = Math.asin(f.y); }
  setMode(m: Mode) {
    this.o.mode = this.drone.mode = m;
    if (m === "cine") this.syncLook();
    else this.drone.thr = 0.5;
    this.onNote({ cine: "Кино: камера стабилизирована", angle: "Горизонт: сам выравнивается", acro: "Акро: полный ручной режим" }[m]);
  }
  fly() { this.beginFlight(this.phase === "menu"); }
  beginFlight(reset: boolean) {
    this.sound.start();
    this.sound.mute(false);
    this.sound.setVolume(this.o.volume);
    this.drone.mode = this.o.mode;
    if (reset) { this.drone.auto = false; this.drone.mode = this.o.mode; this.syncLook(); this.drone.dist = 0; this.drone.time = 0; this.drone.crashed = 0; }
    this.drone.thr = Math.max(0.35, Math.min(0.7, this.drone.thr));
    this.input.active = true;
    this.input.k.clear();
    void this.input.lock();
    this.go("fly");
  }
  newRoute() {
    setSeed((getSeed() * 48271 + 11) % 2147483647);
    this.world.restart();
    this.place();
    this.sh.valid = false;
    this.beginFlight(true);
  }
  toMenu() {
    this.input.active = false;
    this.input.unlock();
    this.input.k.clear();
    this.place();
    this.drone.auto = true;
    this.drone.crashed = 0;
    this.sh.valid = false;
    this.pipe.reset = true;
    this.go("menu");
  }
  onGfx: (() => void) | null = null;
  fx: Gfx = { ...GFX.original };
  /** Switch rendering feature set without touching the drone, the world or the weather */
  applyGfx(id: GfxId, over?: Partial<Gfx>) {
    const base = id === "custom" ? this.fx : GFX[id];
    this.fx = { ...base, ...(id === "custom" ? over : {}) };
    this.o.gfx = id;
    if (id !== "custom") this.o.fx = undefined; else this.o.fx = { ...this.fx };
    this.U.uPcss.value = this.fx.pcss ? 1 : 0;
    this.U.uPbr.value = this.fx.pbr ? 1 : 0;
    if (this.pipe) this.pipe.setGfx(this.fx);
  }
  setOpt(p: Partial<Opts>) {
    if (p.gfx !== undefined) this.applyGfx(p.gfx, p.fx);
    else if (p.fx !== undefined) this.applyGfx("custom", p.fx);
    if (p.fps !== undefined) this.o.fps = p.fps;
    Object.assign(this.o, p);
    if (p.sens !== undefined) this.input.sens = p.sens;
    if (p.lens !== undefined && this.pipe) this.pipe.own.uLens.value.y = p.lens;
    if (p.volume !== undefined) { this.sound.setVolume(p.volume); this.sound.start(); }
    if (p.mode !== undefined && this.drone) { this.o.mode = p.mode; this.drone.mode = p.mode; if (p.mode === "cine" || this.drone.auto) this.syncLook(); this.drone.thr = 0.5; }
    if (p.fov !== undefined) {
      this.o.fov = p.fov;
      this.resize();
    }
    if (p.exposure !== undefined) {
      this.o.exposure = p.exposure;
      if (this.pipe) {
        this.pipe.own.uKey.value = this.env.key * Math.pow(2, this.o.exposure);
      }
    }
    if (p.quality !== undefined) this.applyQuality(p.quality);
  }

  async takePhoto(): Promise<{ filename: string; x: number; y: number; z: number; speed: number; blob: Blob | null } | null> {
    if (this.phase !== "fly" && this.phase !== "menu" && this.phase !== "pause") return null;
    if (this.takingPhoto) return null;
    this.takingPhoto = true;
    setTimeout(() => { this.takingPhoto = false; }, 260);

    // Immediate realistic mechanical shutter sound
    this.sound.shutter();

    // Drone flight state is preserved without freeze or interruption
    const d = this.drone;
    const pos = d.p.clone();
    const speedKmh = Math.round(d.speed * 3.6);
    const now = new Date();
    const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");
    const timeStr = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const filename = `NO_SIGNAL_${timeStr}_X${Math.round(pos.x)}_Z${Math.round(pos.z)}.png`;

    const info = {
      filename,
      x: Math.round(pos.x),
      y: Math.round(pos.y),
      z: Math.round(pos.z),
      speed: speedKmh,
    };

    // Unobtrusive in-flight notification
    this.onPhotoSaved?.(info);

    if (!this.photoRT) {
      this.photoRT = new THREE.WebGLRenderTarget(1920, 1080, {
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      });
    }

    // Geometry preservation: crop slightly if screen aspect ratio is not 16:9
    const targetAspect = 1920 / 1080;
    const screenAspect = this.cam.aspect;
    let cropX = 1, cropY = 1;
    if (screenAspect > targetAspect) {
      cropX = targetAspect / screenAspect;
    } else if (screenAspect < targetAspect) {
      cropY = screenAspect / targetAspect;
    }

    const prevCropX = this.pipe.own.uCrop.value.x;
    const prevCropY = this.pipe.own.uCrop.value.y;
    const prevLensZ = this.pipe.own.uLens.value.z;
    const prevResX = this.pipe.own.uRes.value.x;
    const prevResY = this.pipe.own.uRes.value.y;

    this.pipe.own.uCrop.value.set(cropX, cropY);
    this.pipe.own.uLens.value.z = targetAspect;
    this.pipe.own.uRes.value.set(1920, 1080);

    const prevRT = this.r.getRenderTarget();
    const eIdx = this.pipe.frame & 1;
    const expTex = this.pipe.exp[eIdx]?.texture || null;

    this.pipe.pass(this.pipe.m.fin, this.photoRT, {
      tC: this.pipe.mb.texture,
      tE: expTex,
    });

    if (!this.photoPixels) {
      this.photoPixels = new Uint8Array(1920 * 1080 * 4);
    }
    this.r.readRenderTargetPixels(this.photoRT, 0, 0, 1920, 1080, this.photoPixels);

    // Restore render target & pipeline uniforms
    this.pipe.own.uCrop.value.set(prevCropX, prevCropY);
    this.pipe.own.uLens.value.z = prevLensZ;
    this.pipe.own.uRes.value.set(prevResX, prevResY);
    this.r.setRenderTarget(prevRT);

    // Asynchronous PNG encoding through 2D canvas without blocking flight loop
    if (!this.photoCanvas) {
      this.photoCanvas = document.createElement("canvas");
      this.photoCanvas.width = 1920;
      this.photoCanvas.height = 1080;
    }
    const ctx = this.photoCanvas.getContext("2d");
    if (!ctx) return { ...info, blob: null };

    const imgData = ctx.createImageData(1920, 1080);
    const rowBytes = 1920 * 4;
    for (let y = 0; y < 1080; y++) {
      const srcY = 1079 - y;
      imgData.data.set(
        this.photoPixels.subarray(srcY * rowBytes, (srcY + 1) * rowBytes),
        y * rowBytes
      );
    }
    ctx.putImageData(imgData, 0, 0);

    return new Promise((resolve) => {
      this.photoCanvas!.toBlob((blob) => {
        if (blob && typeof document !== "undefined") {
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = filename;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          setTimeout(() => URL.revokeObjectURL(url), 10000);
        }
        resolve({ ...info, blob });
      }, "image/png");
    });
  }
  applyQuality(qid: QId) {
    this.o.quality = qid;
    const eff = qid === "auto" ? this.guess() : qid;
    const base = QUALITY[eff] || QUALITY.medium;
    this.q.grass = base.grass;
    this.q.near = base.near;
    this.q.trees = base.trees;
    if (this.world) {
      const gr = Math.round((qid === "ultra" ? 72 : eff === "high" ? 62 : eff === "medium" ? 50 : 38));
      this.world.GR = gr;
      this.U.uGR.value = gr;
      this.U.uNear.value.set(this.q.near * 0.8, this.q.near);
      this.world.lx = 1e9;
      this.world.nx = 1e9;
      this.world.dirtyO = true;
      this.world.tiles();
      this.resize();
    }
  }
  pause() { this.input.active = false; this.input.unlock(); this.input.k.clear(); this.sound.mute(true); this.save(); this.go("pause"); }

  private loop = (now: number) => {
    if (this.dead) return;
    this.raf = requestAnimationFrame(this.loop);
    const raw = now - this.last;
    if (this.phase === "pause" && raw < 60) return;
    this.last = now;
    this.tick(Math.min(0.05, Math.max(0.001, raw / 1000)));
    this.perf(raw);
  };
  private perf(ms: number) {
    if (ms > 250 || this.phase === "pause") return;
    this.ema += (ms - this.ema) * 0.05;
    this.tele.fps = 1000 / this.ema; this.tele.ms = this.ema;
    if (--this.cool > 0 || this.o.quality !== "auto" && this.o.quality !== "low" && this.o.quality !== "medium" && this.o.quality !== "high") return;
    if (this.ema > 21.5 && this.adapt > 0.5) { this.adapt = Math.max(0.5, this.adapt * (this.ema > 32 ? 0.8 : 0.9)); this.cool = 50; this.resize(); }
    else if (this.ema < 13.2 && this.adapt < 1) { this.adapt = Math.min(1, this.adapt * 1.06); this.cool = 180; this.resize(); }
  }

  tick(dt: number) {
    const d = this.drone, U = this.U, W = this.world, c = this.input.read(dt, d.mode === "cine");
    if (this.hold && d.mode === "cine" && c.fwd === 0) c.fwd = 1;
    else if (c.fwd < 0) this.hold = false;
    if (this.phase !== "fly") { c.fwd = c.side = c.up = c.yaw = c.pitch = c.roll = c.mx = c.my = 0; }
    if (this.phase !== "pause") { d.update(dt, c); U.uTime.value += dt; }
    // world streaming + floating origin
    const s = W.update(d.camP.x, d.camP.y, d.camP.z, this.phase === "menu" ? 6 : 3.2);
    if (s) { this.pipe.rebase(s.dx, s.dz); this.sh.rebase(s.dx, s.dz); }
    const cam = this.cam;
    cam.position.set(d.camP.x - W.ox, Math.max(d.camP.y, 0.12), d.camP.z - W.oz);
    cam.quaternion.copy(d.camQ);
    U.uProp.value.set(d.p.x - W.ox, d.p.y, d.p.z - W.oz, d.crashed ? 0 : Math.max(0, 1 - d.agl / 3.4) * Math.min(1.6, d.mot[0] * 5.5));
    // inside a building?
    this.insT -= dt;
    if (this.insT < 0) { this.insT = 0.12; this.inside += ((this.covered() ? 1 : 0) - this.inside) * 0.5; }
    U.uFogLoc.value += ((1 - this.inside * 0.9) - U.uFogLoc.value) * Math.min(1, dt * 5);
    // link quality & glitches
    this.gl *= Math.exp(-dt * (d.crashed ? 0.5 : 3.2));
    const stat = d.crashed > 1.05 ? Math.min(1, (d.crashed - 1.05) * 5) : 0, burst = this.inside > 0.5 && Math.sin(U.uTime.value * 1.7) * Math.sin(U.uTime.value * 7.1) > 0.82 ? 0.05 : 0;
    const P = this.pipe.own;
    P.uGl.value = Math.min(1, this.gl * (d.crashed ? 0.9 : 0.5) + burst);
    P.uStat.value = stat;
    P.uFade.value = 0;
    // rolling shutter from camera rates
    const dq = this.pq.invert().multiply(d.camQ), w = this.wv.set(dq.x, dq.y, dq.z).multiplyScalar(2 / Math.max(dt, 1e-3) * Math.sign(dq.w || 1)).clampLength(0, 14);
    this.pq.copy(d.camQ);
    const t = Math.tan((cam.fov * Math.PI) / 360), ro = 0.0052, mt = (d.mot[0] + d.mot[1] + d.mot[2] + d.mot[3]) / 4;
    P.uRs.value.set((w.y * ro) / (t * cam.aspect), (w.x * ro) / t, w.z * ro, d.crashed ? 0.2 : 0.25 + mt * 1.1 + d.wash * 2.4 + d.leaves * 2);
    P.uShut.value = Math.min(1.1, Math.max(0.42, 0.0098 / dt));
    const baseFov = cam.aspect < 1 ? (this.o.fov + 16) : this.o.fov;
    const wantFov = baseFov + Math.min(7, d.speed * 0.18) * (d.mode === "acro" ? 1 : 0.6);
    cam.fov += (wantFov - cam.fov) * Math.min(1, dt * 3);
    this.render(dt);
    // telemetry
    const T = this.tele, f = new THREE.Vector3(0, 0, -1).applyQuaternion(d.q), r = new THREE.Vector3(1, 0, 0).applyQuaternion(d.q), u = new THREE.Vector3(0, 1, 0).applyQuaternion(d.q);
    T.speed = d.speed * 3.6; T.agl = Math.max(0, d.agl); T.asl = d.p.y; T.volts = d.volts; T.mah = d.mah; T.dist = d.dist; T.best = d.best; T.time = d.time;
    T.roll = Math.atan2(-r.y, u.y); T.pitch = Math.asin(Math.max(-1, Math.min(1, f.y))); T.yaw = ((-d.yaw * 57.2958) % 360 + 360) % 360; T.g = d.g; T.thr = mt; T.crashed = d.crashed; T.auto = d.auto; T.mode = d.mode; T.prox = d.near; T.stat = stat;
    T.lq += ((d.crashed ? 4 : 99 - this.inside * 31 - this.gl * 45) - T.lq) * dt * 5; T.res = this.adapt;
    this.saveT = (this.saveT || 0) + dt;
    if (this.saveT > 6) { this.saveT = 0; if (this.phase === "fly") this.save(); }
    this.sound.update(dt, { mot: d.mot, speed: d.speed, agl: d.agl, leaves: d.leaves, crashed: !!d.crashed, stat: Math.max(stat, this.gl * 0.4), wash: d.wash, inside: this.inside, wet: d.ground <= 0.02 ? Math.max(0, 1 - d.agl / 14) : 0, wind: this.env.wind, vy: d.v.y });
  }
  covered() {
    const p = this.drone.p;
    for (const b of this.world.sites.values()) for (const c of b.coll) {
      const dx = p.x - c.x, dz = p.z - c.z;
      if (dx * dx + dz * dz > c.r * c.r) continue;
      const x = dx * c.c - dz * c.s, z = dx * c.s + dz * c.c, y = p.y - c.y, q = c.b;
      if (c.rev && c.rev[3] && Math.hypot(x, z) < 19 && y < c.rev[1]) return true;
      for (let i = 0; i < q.length; i += 6) if (x > q[i] && x < q[i + 3] && z > q[i + 2] && z < q[i + 5] && q[i + 1] > y && q[i + 1] < y + 14) return true;
    }
    return false;
  }

  render(dt: number) {
    const { pipe, world, cam, U } = this, f = pipe.frame;
    pipe.begin(cam);
    U.uShTex.value.set((2 * this.sh.half[0]) / this.sh.size, (2 * this.sh.half[1]) / this.sh.size, (2 * this.sh.half[2]) / this.sh.size);
    if (U.uShOn.value > 0.5) this.sh.update(world.shScene, cam.position, pipe.own.uFwd.value, U.uSunDir.value, f);
    world.cullTrees(cam);
    this.r.setRenderTarget(pipe.scene);
    this.r.clear(true, true, false);
    this.r.render(world.scene, cam);
    this.lastScene = { calls: this.r.info.render.calls, triangles: this.r.info.render.triangles };
    pipe.end(dt);
  }

  /** test hook: fly to a pose, wait for streaming, accumulate frames */
  async shot(p: { x?: number; y?: number; z?: number; yaw?: number; pitch?: number; roll?: number; env?: EnvId; n?: number; agl?: number; speed?: number; w?: number; h?: number; wait?: number }) {
    cancelAnimationFrame(this.raf);
    this.phase = "pause";
    const d = this.drone;
    if (p.env && p.env !== this.env.id) await this.setEnv(p.env);
    const x = p.x ?? d.p.x, z = p.z ?? d.p.z, y = p.agl !== undefined ? Math.max(0, heightAt(x, z)) + p.agl : (p.y ?? d.p.y);
    d.p.set(x, y, z);
    d.camP.set(x, y, z);
    d.camQ.setFromEuler(new THREE.Euler(p.pitch ?? 0, p.yaw ?? 0, p.roll ?? 0, "YXZ"));
    this.pq.copy(d.camQ);
    this.q = { ...this.q, ...QUALITY.high, scale: 1 }; this.adapt = 1; const pw = p.w ?? 1280, ph = p.h ?? 720; this.pipe.setSize(pw, ph, 1); this.cam.aspect = pw / ph; this.sh.valid = false;
    const t0 = performance.now();
    const w = this.world;
    w.cx = x; w.cy = y; w.cz = z; w.lx = 1e9; w.nx = x; w.nz = z;
    w.terrain(); w.tiles(); w.structures();
    const maxWait = p.wait ?? 20000;
    for (let i = 0; ; i++) {
      w.cx = x; w.cy = y; w.cz = z;
      w.update(x, y, z, 80);
      w.tiles();
      if ((w.busy === 0 && i > 10) || performance.now() - t0 > maxWait) break;
      await new Promise((s) => setTimeout(s, 20));
    }
    w.dirtyO = true; w.dirtyT = true;
    w.objects(); w.nearTrees();
    this.sh.valid = true; // shadows drawn per frame below
    this.sh.valid = false;
    this.pipe.reset = true;
    const f = new THREE.Vector3(0, 0, -1).applyQuaternion(d.camQ), n = p.n ?? 4, sp = p.speed ?? 0;
    for (let i = 0; i < n; i++) {
      const k = (i - n + 1) * sp / 60;
      this.U.uTime.value += 1 / 60;
      this.cam.position.set(x - this.world.ox + f.x * k, y + f.y * k, z - this.world.oz + f.z * k);
      this.cam.quaternion.copy(d.camQ);
      this.pipe.own.uRs.value.set(0, 0, 0, 0); this.pipe.own.uShut.value = 0; this.sh.valid = false;
      this.render(i < 2 ? 1 : 1 / 60);
    }
    const gl = this.r.getContext() as WebGL2RenderingContext; const px = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return { px: Array.from(px), x, y, z, info: this.lastScene, seed: getSeed(), sites: [...Array(7)].flatMap((_, j) => [...Array(7)].map(() => corridorSite(Math.round(x / 1500), Math.floor(z / SITE) + j - 3))).filter(Boolean).map((s) => ({ t: s!.type, x: Math.round(s!.x), y: Math.round(s!.y), z: Math.round(s!.z), yaw: +s!.yaw.toFixed(2) })) };
  }
  resume() { this.go("menu"); this.last = performance.now(); this.raf = requestAnimationFrame(this.loop); }

  dispose() {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    removeEventListener("resize", this.resize);
    document.removeEventListener("visibilitychange", this.vis);
    this.input.dispose(); this.sound.dispose(); this.world?.dispose(); this.r.dispose();
  }
}

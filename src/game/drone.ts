/** Rigid-body quadcopter: 4 lagging motors, rate PID, anisotropic drag, propwash, gusts, ground effect, collisions */
import * as THREE from "three";
import type { World } from "./world";
import type { Coll } from "./build";
import { heightAt, roadX, roadH, natural, newSmp, ROAD_STEP, POLE_STEP, poleAt, TREE_TILE, TREE_H, MID_TILE, gn, clamp, lerp, K_CAR, K_POLE, K_BARREL, K_TYRE } from "./gen";

export type Mode = "cine" | "angle" | "acro";
export interface Controls { fwd: number; side: number; up: number; yaw: number; pitch: number; roll: number; thr: number; mx: number; my: number; boost: boolean; analog: boolean; }

const M = 0.68, G = 9.81, TMAX = 42, L = 0.08, IX = 0.0028, IY = 0.0048, IZ = 0.0028, KQ = 0.018, RAD = 0.17;
const HOV = (M * G) / TMAX;
const SP = [1, -1, -1, 1], MX = [1, -1, 1, -1], MZ = [-1, -1, 1, 1]; // FR FL BR BL

const V = () => new THREE.Vector3();
const t1 = V(), t2 = V(), t3 = V(), t4 = V(), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), m1 = new THREE.Matrix4();

export interface Hit { n: THREE.Vector3; d: number; kind: "ground" | "water" | "tree" | "wall"; }

export class Drone {
  p = V(); v = V(); q = new THREE.Quaternion(); w = V(); mot = [0, 0, 0, 0];
  yaw = 0; pitch = -0.1; thr = 0.5; mode: Mode = "cine"; tilt = 0.42;
  camQ = new THREE.Quaternion(); camP = V(); camW = V();
  crashed = 0; time = 0; g = 1; agl = 5; leaves = 0; ground = 0; wash = 0; ceiling = false;
  dist = 0; best = 0; speed = 0; volts = 25.2; mah = 0; near = 9;
  auto = false; hist: { x: number; y: number; z: number; yaw: number }[] = []; hT = 0;
  onHit: (s: number, k: string) => void = () => {};
  onCrash: () => void = () => {};
  onRespawn: () => void = () => {};
  windDir = [0.8, 0.6]; windK = 1;
  private sx = 0; private sy = 0; private pw = V(); private smooth = V(); private stuck = 0;
  constructor(public world: World) {}

  spawn(x: number, y: number, z: number, yaw: number) {
    this.p.set(x, y, z); this.v.set(0, 0, 0); this.w.set(0, 0, 0);
    this.yaw = yaw; this.pitch = -0.08;
    this.q.setFromAxisAngle(t1.set(0, 1, 0), yaw);
    this.mot.fill(HOV); this.thr = 0.5; this.crashed = 0; this.sx = this.sy = 0;
    this.camQ.copy(this.q); this.hist.length = 0; this.smooth.set(0, 0, 0);
  }

  /** closest contact among all colliders; r — sphere radius */
  contacts(p: THREE.Vector3, r: number, out: Hit[]) {
    out.length = 0;
    const W = this.world, h = heightAt(p.x, p.z);
    this.ground = Math.max(h, 0);
    if (Math.abs(p.x - roadX(Math.round(p.x / ROAD_STEP), p.z)) < 14) {
      const ri = Math.round(p.x / ROAD_STEP), H = roadH(ri, p.z), nS = newSmp();
      natural(p.x, p.z, nS);
      if (nS.br > 0.02 && p.y > H - 1.2 && p.y - r < H) {
        out.push({ n: V().set(0, 1, 0), d: H - (p.y - r), kind: "ground" });
      }
    }
    if (p.y - r < h) {
      const e = 0.35, nx = heightAt(p.x - e, p.z) - heightAt(p.x + e, p.z), nz = heightAt(p.x, p.z - e) - heightAt(p.x, p.z + e);
      out.push({ n: V().set(nx, 2 * e, nz).normalize(), d: h - (p.y - r), kind: "ground" });
    } else if (p.y - r * 0.6 < 0) out.push({ n: V().set(0, 1, 0), d: r * 0.6 - p.y, kind: "water" });
    this.near = Math.min(9, Math.max(0, p.y - this.ground));
    // trees
    let lv = 0;
    const tx = Math.floor(p.x / TREE_TILE), tz = Math.floor(p.z / TREE_TILE);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const X = (tx + i) * TREE_TILE, Z = (tz + j) * TREE_TILE;
      if (p.x < X - 6 || p.x > X + TREE_TILE + 6 || p.z < Z - 6 || p.z > Z + TREE_TILE + 6) continue;
      const d = W.trees.get(tx + i + "," + (tz + j))?.d;
      if (!d) continue;
      for (let k = 0; k < d.length; k += 8) {
        const dx = p.x - X - d[k], dz = p.z - Z - d[k + 2], D2 = dx * dx + dz * dz;
        if (D2 > 30) continue;
        const s = d[k + 3], ty = d[k + 5], H = TREE_H[ty] * s, y = p.y - d[k + 1];
        if (y < -0.5 || y > H) continue;
        const D = Math.sqrt(D2), t = y / H, sap = ty > 5, tr = (sap ? 0.07 : 0.17) * s * (1 - t * 0.85) + (y < 0.5 && !sap ? 0.12 : 0);
        this.near = Math.min(this.near, D - tr);
        if (D < tr + r) out.push({ n: V().set(dx / (D || 1), 0, dz / (D || 1)), d: tr + r - D, kind: "tree" });
        const c0 = sap ? 0.08 : 0.36, R = (sap ? 2.1 : 2.7) * s * Math.min(1, (t - c0) * 7) * (1 - (t - c0) / (1 - c0)) ** 0.75;
        if (t > c0 && D < R) lv = Math.max(lv, 1 - (D / R) ** 2);
      }
    }
    this.leaves = lv;
    // rocks & props
    const ax = Math.floor(p.x / MID_TILE), az = Math.floor(p.z / MID_TILE);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const X = (ax + i) * MID_TILE, Z = (az + j) * MID_TILE;
      if (p.x < X - 5 || p.x > X + MID_TILE + 5 || p.z < Z - 5 || p.z > Z + MID_TILE + 5) continue;
      const d = W.mids.get(ax + i + "," + (az + j))?.d;
      if (!d) continue;
      for (let k = 0; k < d.length; k += 10) {
        const kd = d[k], dx = p.x - X - d[k + 1], dz = p.z - Z - d[k + 3], s = d[k + 4], y = p.y - d[k + 2];
        if (dx * dx + dz * dz > 40) continue;
        if (kd === K_POLE) { const D = Math.hypot(dx, dz); if (y < 8.4 && D < 0.1 + r) out.push({ n: V().set(dx / (D || 1), 0, dz / (D || 1)), d: 0.1 + r - D, kind: "wall" }); continue; }
        const [rx, ry] = kd < 13 ? [1.15 * s, 0.78 * s] : kd === K_CAR ? [1.35, 1.35] : kd === K_BARREL ? [0.4, 0.95] : kd === K_TYRE ? [0.35, 0.18] : [0.75 * s, 0.6 * s];
        const e = Math.sqrt((dx * dx + dz * dz) / (rx * rx) + (y * y) / (ry * ry));
        if (e < 1 + r / rx && y > -0.2) out.push({ n: V().set(dx / (rx * rx), Math.max(y, 0.05) / (ry * ry), dz / (rx * rx)).normalize(), d: (1 + r / rx - e) * Math.min(rx, ry) * 0.5, kind: "wall" });
      }
    }
    for (const m of [W.sites, W.bridges, W.extra]) for (const b of m.values()) for (const c of b.coll) this.box(c, p, r, out);
    if (Math.abs(p.x - roadX(Math.round(p.x / ROAD_STEP), p.z)) < 20) {
      const ri = Math.round(p.x / ROAD_STEP), n0 = Math.round(p.z / POLE_STEP);
      for (let n = n0 - 1; n <= n0 + 1; n++) {
        const pl = poleAt(ri, n), dx = p.x - pl.x, dz = p.z - pl.z, D = Math.hypot(dx, dz), yy = p.y - pl.y;
        if (yy > -0.5 && yy < 10.6) {
          this.near = Math.min(this.near, D - 0.14);
          if (D < 0.14 + r) out.push({ n: V().set(dx / (D || 1), 0, dz / (D || 1)), d: 0.14 + r - D, kind: "wall" });
        }
      }
    }
    for (const c of W.pylons) { const dx = p.x - c.x, dz = p.z - c.z; if (dx * dx + dz * dz > 40) continue; const y = p.y - c.y; if (y > 36 || y < 0) continue; const w = y < 23 ? lerp(3.6, 1.05, y / 23) : 1; const lx = Math.abs(dx), lz = Math.abs(dz); if (y > 20 && Math.max(lx, lz) < w + r) out.push({ n: V().set(dx, 0, dz).normalize(), d: 0.05, kind: "wall" }); }
  }
  box(c: Coll, p: THREE.Vector3, r: number, out: Hit[]) {
    const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
    if (dx * dx + dy * dy + dz * dz > (c.r + 1) ** 2) return;
    const lx = dx * c.c - dz * c.s, lz = dx * c.s + dz * c.c, b = c.b;
    const push = (nx: number, ny: number, nz: number, d: number) => out.push({ n: V().set(nx * c.c + nz * c.s, ny, -nx * c.s + nz * c.c), d, kind: "wall" });
    for (let i = 0; i < b.length; i += 6) {
      const qx = clamp(lx, b[i], b[i + 3]), qy = clamp(dy, b[i + 1], b[i + 4]), qz = clamp(lz, b[i + 2], b[i + 5]);
      const ex = lx - qx, ey = dy - qy, ez = lz - qz, d2 = ex * ex + ey * ey + ez * ez;
      if (d2 > 4) continue;
      const d = Math.sqrt(d2);
      this.near = Math.min(this.near, d);
      if (d > r) continue;
      if (d > 1e-5) push(ex / d, ey / d, ez / d, r - d);
      else {
        const a = [lx - b[i], b[i + 3] - lx, dy - b[i + 1], b[i + 4] - dy, lz - b[i + 2], b[i + 5] - lz];
        let k = 0;
        for (let q = 1; q < 6; q++) if (a[q] < a[k]) k = q;
        push(k === 0 ? -1 : k === 1 ? 1 : 0, k === 2 ? -1 : k === 3 ? 1 : 0, k === 4 ? -1 : k === 5 ? 1 : 0, a[k] + r);
      }
    }
    if (c.rev) {
      const [y0, y1, th, legs, legY] = c.rev, n = c.rev.length - 5, D = Math.hypot(lx, lz) || 1;
      if (dy > y0 - r && dy < y1 + r) {
        const t = clamp((dy - y0) / (y1 - y0), 0, 1) * (n - 1), k = Math.min(n - 2, Math.floor(t)), R = lerp(c.rev[5 + k], c.rev[6 + k], t - k), e = D - R;
        this.near = Math.min(this.near, Math.abs(e) - th / 2);
        if (Math.abs(e) < th / 2 + r) { const s = e > 0 ? 1 : -1; push((s * lx) / D, 0, (s * lz) / D, th / 2 + r - Math.abs(e)); }
      }
      if (legs && dy < legY && dy > 0) {
        const f = dy / legY, R = lerp(c.rev[5] + 1.9, c.rev[5], f);
        if (Math.abs(D - R) < 0.3 + r) {
          const a = Math.atan2(lz, lx), st = 6.28319 / legs, h = (st / 2) * f;
          for (const s of [-1, 1]) { let u = (a - s * h) / st; u = (u - Math.round(u)) * st * R; if (Math.abs(u) < 0.28 + r) { const g = u > 0 ? 1 : -1; push((-g * lz) / D, 0, (g * lx) / D, 0.28 + r - Math.abs(u)); break; } }
        }
      }
    }
  }

  private hits: Hit[] = [];
  update(dt: number, c: Controls) {
    this.time += dt;
    const n = Math.max(1, Math.ceil(dt / 0.0042)), h = dt / n;
    if (!this.crashed) this.steer(dt, c);
    for (let i = 0; i < n; i++) {
      this.step(h, c);
      if (i % 2 === 1 || i === n - 1) this.collide(i === n - 1 && n % 2 === 0 ? h : h * 2);
    }
    this.speed = this.v.length();
    this.agl = this.p.y - this.ground;
    if (this.crashed) { this.crashed += dt; if (this.crashed > 2.15) this.respawn(); }
    else {
      const s = Math.hypot(this.v.x, this.v.z) * dt;
      this.dist += s;
      this.best = Math.max(this.best, this.dist);
      this.hT += dt;
      if (this.hT > 0.4 && this.near > 0.8) { this.hT = 0; this.hist.push({ x: this.p.x, y: this.p.y, z: this.p.z, yaw: this.yaw }); if (this.hist.length > 24) this.hist.shift(); }
      const I = this.mot.reduce((a, b) => a + b ** 1.5, 0) / 4;
      this.mah += (I * 118 * dt) / 3.6;
      this.volts += (25.0 - ((this.mah / 9000) % 1) * 2.6 - I * 3.1 - this.volts) * Math.min(1, dt * 6);
    }
    this.camera(dt);
  }

  private steer(dt: number, c: Controls) {
    if (this.auto) { this.autopilot(dt); return; }
    if (this.mode === "cine") {
      this.yaw -= c.mx + c.yaw * 2.1 * dt;
      this.pitch = clamp(this.pitch - c.my + (c.analog ? (-0.08 - this.pitch) * dt * 0.8 : 0), -1.25, 0.95);
    } else {
      this.sx = clamp(this.sx * Math.exp(-dt * 6.5) + c.mx * 1.5, -1, 1);
      this.sy = clamp(this.sy * Math.exp(-dt * 6.5) + c.my * 1.5, -1, 1);
      if (!c.analog) this.thr = clamp(this.thr + c.fwd * dt * 0.75, 0, 1);
      else this.thr = clamp(c.thr, 0, 1);
    }
  }

  private s0 = newSmp();
  private autopilot(dt: number) {
    const i = Math.round(this.p.x / ROAD_STEP), off = this.p.x - roadX(i, this.p.z), far = Math.abs(off) > 14;
    const za = this.p.z - (far ? 60 : 30), tx = roadX(i, za) + 1.6 * Math.sin(this.time * 0.13), ty = roadH(i, za);
    const want = Math.atan2(-(tx - this.p.x), -(za - this.p.z));
    let d = want - this.yaw;
    d -= Math.round(d / 6.28319) * 6.28319;
    this.yaw += clamp(d, -1, 1) * dt * 1.5;
    natural(tx, za, this.s0);
    const gh = Math.max(heightAt(this.p.x - Math.sin(this.yaw) * 30, this.p.z - Math.cos(this.yaw) * 30), natural(tx, za, this.s0).h);
    const alt = far ? Math.max(ty, gh) + 30 : Math.max(ty, gh) + 4.2 + 1.2 * Math.sin(this.time * 0.21);
    const sp = 12.5 + 3 * Math.sin(this.time * 0.17);
    this.smooth.set(-Math.sin(this.yaw) * sp, clamp((alt - this.p.y) * 0.9, -6, 6), -Math.cos(this.yaw) * sp);
    this.pitch += (clamp((ty + 2.6 - this.p.y) / 40, -0.5, 0.3) - 0.03 - this.pitch) * dt * 1.6;
  }

  private step(h: number, c: Controls) {
    const { q, v, w } = this, up = t1.set(0, 1, 0).applyQuaternion(q), iq = q1.copy(q).invert();
    // air
    const T = this.time, k = this.windK * (0.55 + 0.1 * Math.min(6, Math.max(0, this.agl) ** 0.5));
    const gx = this.windDir[0] * (2.1 + 1.7 * gn(T * 0.31, 3.3)) + 0.9 * gn(T * 1.3, 9.1), gz = this.windDir[1] * (2.1 + 1.7 * gn(T * 0.29, 17.3)) + 0.9 * gn(T * 1.2, 29.1), gy = 0.7 * gn(T * 0.9, 41.7);
    const rel = t2.set(v.x - gx * k, v.y - gy * k, v.z - gz * k).applyQuaternion(iq); // body-frame airspeed
    let coll = 0;
    const wd = t3.set(0, 0, 0);
    if (!this.crashed) {
      if (this.mode === "cine" || this.auto) {
        const vd = t4;
        if (this.auto) vd.copy(this.smooth);
        else {
          const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch), sy = Math.sin(this.yaw), cy = Math.cos(this.yaw);
          const s = c.fwd > 0 ? c.fwd * (c.boost ? 38 : 19.5) : c.fwd * 8.5, lat = c.side * (c.boost ? 17 : 10);
          vd.set(-sy * cp * s + cy * lat, sp * s + c.up * (c.boost ? 10 : 6), -cy * cp * s - sy * lat);
        }
        // velocity loop -> force
        const e = vd.sub(v), el = e.length(), lim = 15;
        const kv = 1.75;
        e.multiplyScalar(kv * Math.min(1, lim / (el * kv + 1e-6)));
        const dr = this.drag(rel, q2).multiplyScalar(-1 / M);
        const F = e.add(dr);
        F.y += G;
        F.y = Math.max(F.y, 1.2);
        const hz = Math.hypot(F.x, F.z), mh = F.y * 1.95;
        if (hz > mh) { F.x *= mh / hz; F.z *= mh / hz; }
        coll = (F.dot(up) * M) / TMAX;
        // attitude target
        F.normalize();
        const fx = -Math.sin(this.yaw), fz = -Math.cos(this.yaw);
        const rx = V().set(-fz * F.y, fz * F.x - fx * F.z, fx * F.y).normalize(); // f x up
        const bk = V().crossVectors(rx, F);
        m1.makeBasis(rx, F, bk);
        q2.setFromRotationMatrix(m1).premultiply(iq);
        const sg = q2.w < 0 ? -2 : 2;
        wd.set(q2.x * sg * 11, q2.y * sg * 7, q2.z * sg * 11);
        wd.clampLength(0, 11);
      } else {
        const ex = (x: number, a: number) => x * (a * x * x + 1 - a);
        const roll = clamp(c.roll + this.sx, -1, 1), pit = clamp(c.pitch + this.sy, -1, 1), yw = clamp(c.yaw, -1, 1);
        if (this.mode === "acro") wd.set(-ex(pit, 0.45) * 12.5, -ex(yw, 0.4) * 7, -ex(roll, 0.45) * 12.5);
        else {
          const f = t4.set(0, 0, -1).applyQuaternion(q), rt = V().set(1, 0, 0).applyQuaternion(q);
          const cp = Math.asin(clamp(f.y, -1, 1)), cr = Math.atan2(-rt.y, up.y);
          wd.set((-pit * 1.0 - cp) * 8, 0, -(roll * 1.0 - cr) * 8);
          const yr = -ex(yw, 0.3) * 3.6;
          wd.x += yr * 0; wd.add(V().set(0, yr, 0).applyQuaternion(iq));
        }
        const t = this.thr;
        coll = t < 0.5 ? 2 * t * HOV : HOV + (1 - HOV) * ((t - 0.5) * 2) ** 1.35;
      }
      // propwash: descending into own wake
      const sink = Math.max(0, -rel.y - 1.2), cross = Math.hypot(rel.x, rel.z);
      this.wash += ((sink > 0 ? Math.min(1, sink / 5) * Math.max(0, 1 - cross / 9) : 0) - this.wash) * h * 5;
      const nz = 95 * this.wash + 5 + 26 * this.leaves * Math.min(1, this.speed / 5);
      this.pw.set(gn(T * 17, 1.5) * nz, gn(T * 11, 5.5) * nz * 0.3, gn(T * 16, 8.5) * nz);
      // rate loop + mixer
      const uP = ((wd.x - w.x) * 30 * IX) / (TMAX * L), uR = ((wd.z - w.z) * 30 * IZ) / (TMAX * L), uY = ((wd.y - w.y) * 16 * IY) / (TMAX * KQ);
      coll = clamp(coll, 0.025, 1);
      for (let i = 0; i < 4; i++) {
        const u = clamp(coll - MZ[i] * uP + MX[i] * uR + SP[i] * clamp(uY, -0.25, 0.25), 0.015, 1);
        this.mot[i] += (u - this.mot[i]) * (1 - Math.exp(-h / (u > this.mot[i] ? 0.03 : 0.045)));
      }
    } else {
      for (let i = 0; i < 4; i++) this.mot[i] *= Math.exp(-h * 9);
      this.pw.set(0, 0, 0);
    }
    // thrust, torque
    const ge = this.agl < 0.8 && this.agl > 0 ? 1 + 0.28 * (1 - this.agl / 0.8) ** 2 : 1, infl = 1 - 0.3 * clamp(rel.y / 38, -0.25, 1);
    let Ts = 0, tx = 0, ty = 0, tz = 0;
    for (let i = 0; i < 4; i++) { const f = (this.mot[i] * TMAX) / 4; Ts += f; tx -= MZ[i] * f * L; tz += MX[i] * f * L; ty += SP[i] * f * KQ; }
    Ts *= ge * infl;
    const Fd = this.drag(rel, q2);
    const ax = (up.x * Ts + Fd.x) / M, ay = (up.y * Ts + Fd.y) / M - G, az = (up.z * Ts + Fd.z) / M;
    const lf = this.crashed ? 0 : this.leaves * (1.1 + 0.05 * this.speed);
    v.x += (ax - v.x * lf) * h; v.y += (ay - v.y * lf) * h; v.z += (az - v.z * lf) * h;
    this.g += (Math.hypot(ax, ay + G, az) / G - this.g) * h * 12;
    const dm = this.crashed ? 0.8 : 0.35;
    w.x += (tx / IX + this.pw.x + ((IY - IZ) * w.y * w.z) / IX - w.x * dm) * h;
    w.y += (ty / IY + this.pw.y + ((IZ - IX) * w.z * w.x) / IY - w.y * dm) * h;
    w.z += (tz / IZ + this.pw.z + ((IX - IY) * w.x * w.y) / IZ - w.z * dm) * h;
    this.p.addScaledVector(v, h);
    const wl = w.length();
    if (wl > 1e-6) q.multiply(q2.setFromAxisAngle(t4.copy(w).multiplyScalar(1 / wl), wl * h)).normalize();
  }
  private fd = V();
  private drag(r: THREE.Vector3, tmp: THREE.Quaternion) {
    tmp.copy(this.q);
    const f = (x: number, a: number, b: number) => -(a * x + b * Math.abs(x) * x);
    return this.fd.set(f(r.x, 0.06, 0.0112), f(r.y, 0.1, 0.034), f(r.z, 0.06, 0.0112)).applyQuaternion(tmp);
  }

  private collide(h: number) {
    const { p, v } = this;
    this.contacts(p, RAD, this.hits);
    let touching = false;
    for (const c of this.hits) {
      p.addScaledVector(c.n, c.d + 0.001);
      const vn = v.dot(c.n);
      if (vn >= 0) continue;
      const s = -vn;
      touching = true;
      if (!this.crashed) {
        const upY = t1.set(0, 1, 0).applyQuaternion(this.q).y;
        const lim = c.kind === "water" ? 0.4 : c.kind === "ground" ? (this.mode === "cine" ? 7.5 : 5) : c.kind === "tree" ? 4.4 : 5.2;
        if (s > lim || (c.kind === "ground" && upY < 0.2 && this.mode !== "cine")) { this.crash(s, c.kind); }
        else if (s > 0.5) this.onHit(Math.min(1, s / 6), c.kind);
      } else if (s > 1) this.onHit(Math.min(1, s / 9), c.kind);
      const e = this.crashed ? 0.36 : 0.3, t = t2.copy(v).addScaledVector(c.n, -vn);
      v.copy(t.multiplyScalar(this.crashed ? 0.78 : 0.965)).addScaledVector(c.n, s * e);
      const k = this.crashed ? 5 : 0.7;
      this.w.add(t3.set((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, (Math.random() - 0.5) * s).multiplyScalar(k * 0.35)).clampLength(0, 26);
      if (c.kind === "water" && this.crashed) { v.multiplyScalar(0.5); }
    }
    // pinned against geometry for too long
    this.stuck = touching && this.speed < 0.6 && !this.crashed && this.hits.length > 2 ? this.stuck + h : 0;
    if (this.stuck > 3) this.crash(2, "wall");
  }

  crash(s: number, k: string) {
    if (this.crashed) return;
    this.crashed = 0.0001;
    this.w.add(t1.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(10 + s));
    this.onHit(1, k);
    this.onCrash();
  }
  respawn() {
    const k = this.hist[Math.max(0, this.hist.length - 6)] ?? { x: this.p.x, y: this.p.y + 6, z: this.p.z, yaw: this.yaw };
    const p = V().set(k.x, k.y + 1.2, k.z), h: Hit[] = [];
    for (let i = 0; i < 40; i++) { this.contacts(p, 0.9, h); if (!h.length) break; p.y += 1.6; }
    this.spawn(p.x, p.y, p.z, k.yaw);
    this.dist = 0;
    this.onRespawn();
  }

  /** FPV camera: rigid in acro/angle, pitch-stabilised gimbal in cine */
  private camera(dt: number) {
    const b = this.q;
    if ((this.mode === "cine" || this.auto) && !this.crashed) {
      const f = t1.set(0, 0, -1).applyQuaternion(b), r = t2.set(1, 0, 0).applyQuaternion(b), u = t3.set(0, 1, 0).applyQuaternion(b);
      const roll = Math.atan2(-r.y, Math.max(0.15, u.y)), bp = Math.asin(clamp(f.y, -1, 1));
      const yaw = this.yaw + (Math.atan2(-f.x, -f.z) - this.yaw - Math.round((Math.atan2(-f.x, -f.z) - this.yaw) / 6.28319) * 6.28319) * 0.85;
      q1.setFromEuler(new THREE.Euler(this.pitch + bp * 0.07, yaw, -roll * 0.72, "YXZ"));
      this.camQ.slerp(q1, 1 - Math.exp(-dt * 24));
    } else {
      q1.setFromAxisAngle(t1.set(1, 0, 0), this.tilt * (this.mode === "acro" ? 1 : 0.8));
      q2.copy(b).multiply(q1);
      this.camQ.slerp(q2, this.crashed ? 1 : 1 - Math.exp(-dt * 60));
    }
    this.camP.set(0, 0.045, -0.06).applyQuaternion(b).add(this.p);
  }
}

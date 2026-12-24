/**
 * Детерминированное описание бесконечного мира «Вариант А».
 * Чистые функции от (x, z, seed): общие для воркеров (меши, деревья, руины)
 * и главного потока (физика, столкновения).
 */

let SEED = 20417;
const roadCache = new Map<number, number>();
const roadSiteCache = new Map<number, Site | null>();
const bucket = new Map<number, Site[]>();

export const getSeed = () => SEED;
export function setSeed(s: number) {
  SEED = s | 0;
  roadCache.clear();
  roadSiteCache.clear();
  bucket.clear();
}

export function hash(ix: number, iy: number, s: number): number {
  let h = Math.imul(ix | 0, 0x27d4eb2d) ^ Math.imul(iy | 0, 0x165667b1) ^ Math.imul((s + SEED) | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}
export const rnd = (ix: number, iy: number, s: number) => hash(ix, iy, s) / 4294967296;

export function rng(seed: number) {
  let a = seed | 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GR = new Float64Array(128);
for (let i = 0; i < 64; i++) {
  GR[i * 2] = Math.cos((i / 64) * Math.PI * 2);
  GR[i * 2 + 1] = Math.sin((i / 64) * Math.PI * 2);
}

export function gn(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = (hash(ix, iy, 0) & 63) << 1, b = (hash(ix + 1, iy, 0) & 63) << 1;
  const c = (hash(ix, iy + 1, 0) & 63) << 1, d = (hash(ix + 1, iy + 1, 0) & 63) << 1;
  const n00 = GR[a] * fx + GR[a + 1] * fy;
  const n10 = GR[b] * (fx - 1) + GR[b + 1] * fy;
  const n01 = GR[c] * fx + GR[c + 1] * (fy - 1);
  const n11 = GR[d] * (fx - 1) + GR[d + 1] * (fy - 1);
  const m = n00 + (n10 - n00) * u;
  return (m + (n01 + (n11 - n01) * u - m) * v) * 1.5;
}

export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
export function ss(a: number, b: number, x: number) {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/* ------------------------------------------------------------------ relief */

function low(x: number, z: number): [number, number, number] {
  const wx = gn(x / 640 + 5.2, z / 640 - 1.3) * 130;
  const wz = gn(x / 640 - 8.7, z / 640 + 2.8) * 130;
  const X = x + wx, Z = z + wz;
  const c = gn(X / 1700, Z / 1700);
  const hl = gn(X / 540 + 3.3, Z / 540 + 7.1);
  let r = 1 - Math.abs(gn(X / 820 + 19.1, Z / 820 - 14.7));
  r *= r;
  let h = 25 + c * 20 + hl * 16 + r * r * 48 * ss(-0.35, 0.5, c + hl * 0.4);
  const tm = ss(0.12, 0.42, gn(x / 780 - 50.5, z / 780 + 20.2)) * 0.85;
  if (tm > 0) {
    const k = h / 15 + gn(x / 120, z / 120) * 0.22, f = k - Math.floor(k);
    h = lerp(h, (Math.floor(k) + ss(0.34, 0.62, f)) * 15, tm);
  }
  return [h, wx, wz];
}
function carve(h: number, rv: number, x: number, z: number) {
  if (rv > 0.27) return h;
  const floor = 2.6 + 2.6 * gn(x / 95 + 3.1, z / 95);
  let r = lerp(floor, h, ss(0.022, 0.27, rv));
  r = lerp(-3.9, r, ss(0.008, 0.032, rv));
  return r;
}

/* ------------------------------------------------------------------ roads */

export const ROAD_STEP = 1500;
export function roadX(i: number, z: number) {
  return i * ROAD_STEP + 330 * gn(z / 1050 + i * 13.7, i * 5.1 + 0.5) + 66 * gn(z / 340 - i * 3.3, i * 9.7 + 0.5);
}
function roadK(i: number, k: number) {
  const key = (i + 4096) * 16777216 + (k + 8388608);
  let v = roadCache.get(key);
  if (v === undefined) {
    let s = 0, w = 0;
    for (let j = -6; j <= 6; j++) {
      const z = (k + j * 1.7) * 8, x = roadX(i, z);
      const [l] = low(x, z);
      const q = 7 - Math.abs(j);
      s += l * q;
      w += q;
    }
    v = Math.max(9, s / w);
    if (roadCache.size > 60000) roadCache.clear();
    roadCache.set(key, v);
  }
  return v;
}
export function roadH(i: number, z: number) {
  const q = z / 8, k = Math.floor(q), f = q - k;
  const a = roadK(i, k - 1), b = roadK(i, k), c = roadK(i, k + 1), d = roadK(i, k + 2);
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}

/* ------------------------------------------------------------------ power */

const PA = 0.883, PB = 0.469;
export const PL_STEP = 2300, PL_SPAN = 230;
export const plU = (x: number, z: number) => x * PA + z * PB;
export const plV = (x: number, z: number) => -x * PB + z * PA;
export const plPos = (u: number, v: number): [number, number] => [u * PA - v * PB, u * PB + v * PA];
export const plLine = (k: number) => k * PL_STEP + 640;
export const plNear = (u: number) => Math.round((u - 640) / PL_STEP);
export const PL_YAW = Math.atan2(-PB, PA);

/* ------------------------------------------------------------------ sample */

export interface Smp {
  h: number; rd: number; ra: number; f: number; pad: number; rv: number; br: number;
}
export const newSmp = (): Smp => ({ h: 0, rd: 999, ra: 0, f: 0, pad: 0, rv: 1, br: 0 });

export function natural(x: number, z: number, o: Smp): Smp {
  let h = low(x, z)[0];
  const [, wx, wz] = [0, 0, 0];
  void wx; void wz;
  const wx2 = gn(x / 640 + 5.2, z / 640 - 1.3) * 130, wz2 = gn(x / 640 - 8.7, z / 640 + 2.8) * 130;
  const rv = Math.abs(gn((x + wx2 * 0.6) / 1900 + 77.7, (z + wz2 * 0.6) / 1900 - 31.4));
  const rough = 0.4 + 0.6 * ss(8, 55, h);
  h += gn(x / 165 + 1.7, z / 165) * 6 * rough;
  h = carve(h, rv, x, z);
  h += gn(x / 53, z / 53 + 4.4) * 1.9 * rough + gn(x / 17.3, z / 17.3) * 0.5 + gn(x / 5.7, z / 5.7) * 0.14;
  o.rv = rv;
  const i = Math.round(x / ROAD_STEP), rx = roadX(i, z);
  let rd = x - rx;
  o.br = 0;
  o.ra = z;
  if (Math.abs(rd) < 130) {
    const s = (roadX(i, z + 3) - roadX(i, z - 3)) / 6;
    rd /= Math.sqrt(1 + s * s);
    const H = roadH(i, z), dh = H - h, a = Math.abs(rd);
    const br = ss(4.2, 7.5, dh);
    o.br = br;
    const w = (1 - ss(4.6, 11 + Math.abs(dh) * 1.8, a)) * (1 - br);
    h = lerp(h, H - 0.012 * Math.min(a, 6), w);
  }
  o.rd = rd;
  o.h = h;
  o.pad = 0;
  return o;
}

/* ------------------------------------------------------------------- sites */

export interface Site {
  ix: number; iz: number;
  x: number; y: number; z: number;
  yaw: number; c: number; s: number;
  type: number;
  hx: number; hz: number;
  seed: number;
}
export const SITE = 560;
const FOOT: [number, number][] = [[21, 13], [16, 39], [34, 10], [25, 25]];
const ts = newSmp();

/** Monument slot along road `ri` around z = (j+0.5)*SITE */
export function corridorSite(ri: number, j: number): Site | null {
  const key = (ri + 32768) * 67108864 + (j + 33554432);
  const cached = roadSiteCache.get(key);
  if (cached !== undefined) return cached;
  let res: Site | null = null;
  if (rnd(ri, j, 101) < 0.84) {
    const t = rnd(ri, j, 102);
    const type = t < 0.36 ? 0 : t < 0.62 ? 1 : t < 0.88 ? 2 : 3;
    const [hx, hz] = FOOT[type];
    for (let k = 0; k < 10 && !res; k++) {
      const side = rnd(ri, j, 110 + k) < 0.5 ? -1 : 1;
      const off = hx + 14 + rnd(ri, j, 120 + k) * 30;
      const zc = (j + 0.5) * SITE + (rnd(ri, j, 130 + k) - 0.5) * 220;
      const dx = roadX(ri, zc + 5) - roadX(ri, zc - 5), l = Math.hypot(dx, 10);
      const tx = dx / l, tz = 10 / l;
      const dir = Math.atan2(tx, tz);
      const yaw = dir + (rnd(ri, j, 140 + k) - 0.5) * 0.22;
      const x = roadX(ri, zc) + side * off * tz, z = zc - side * off * tx;
      const co = Math.cos(yaw), si = Math.sin(yaw);
      natural(x, z, ts);
      const u = plU(x, z);
      if (Math.abs(u - plLine(plNear(u))) < 58 || ts.rv < 0.045 || ts.h < 1.5 || ts.br > 0.001 || Math.abs(ts.rd) < hx + 11) continue;
      let mn = ts.h, mx = ts.h, sum = ts.h, ok = true;
      const pts: [number, number][] = [[-hx, -hz], [hx, -hz], [-hx, hz], [hx, hz], [0, 0], [0, -hz], [0, hz]];
      for (const [lx, lz] of pts) {
        const wx = x + lx * co + lz * si, wz = z - lx * si + lz * co;
        const road = Math.abs(wx - roadX(Math.round(wx / ROAD_STEP), wz));
        if (road < hx + 3.5) { ok = false; break; }
        natural(wx, wz, ts);
        mn = Math.min(mn, ts.h); mx = Math.max(mx, ts.h); sum += ts.h;
      }
      if (!ok || mx - mn > 13) continue;
      res = { ix: ri, iz: j, x, y: sum / 8, z, yaw, c: co, s: si, type, hx, hz, seed: hash(ri, j, 140 + type * 7) };
    }
  }
  if (roadSiteCache.size > 16000) roadSiteCache.clear();
  roadSiteCache.set(key, res);
  return res;
}
export const site = corridorSite;

function sitesAt(x: number, z: number): Site[] {
  const B = 512, bx = Math.floor(x / B), bz = Math.floor(z / B), k = (bx + 1048576) * 4194304 + (bz + 1048576);
  const got = bucket.get(k);
  if (got) return got;
  const list: Site[] = [], m = 240, lx0 = bx * B - m, lx1 = (bx + 1) * B + m, lz0 = bz * B - m, lz1 = (bz + 1) * B + m;
  const ri0 = Math.floor((lx0 - 500) / ROAD_STEP), ri1 = Math.ceil((lx1 + 500) / ROAD_STEP);
  for (let ri = ri0; ri <= ri1; ri++) {
    const j0 = Math.floor((lz0 - 250) / SITE), j1 = Math.ceil((lz1 + 250) / SITE);
    for (let j = j0; j <= j1; j++) {
      const s = corridorSite(ri, j);
      if (!s || s.x < lx0 || s.x > lx1 || s.z < lz0 || s.z > lz1) continue;
      list.push(s);
    }
  }
  bucket.set(k, list);
  return list;
}

export function sample(x: number, z: number, o: Smp): Smp {
  natural(x, z, o);
  let sd = 999;
  const list = sitesAt(x, z);
  for (let i = 0; i < list.length; i++) {
    const s = list[i], dx = x - s.x, dz = z - s.z;
    if (dx * dx + dz * dz > 22500) continue;
    const lx = Math.abs(dx * s.c - dz * s.s) - s.hx, lz = Math.abs(dx * s.s + dz * s.c) - s.hz;
    const d0 = Math.hypot(Math.max(lx, 0), Math.max(lz, 0));
    if (d0 < sd) sd = d0;
    const w = 1 - ss(2.5, 24, d0);
    if (w > 0.001) o.h = lerp(o.h, s.y + gn(x / 6, z / 6) * 0.08, w);
  }
  o.pad = 1 - ss(3, 17, sd + gn(x / 9, z / 9) * 5);
  let f = 0.6 + 0.62 * gn(x / 330 + 41.3, z / 330 - 9.9) + 0.26 * gn(x / 88 - 5.5, z / 88 + 71.2);
  const u = plU(x, z);
  f *= ss(15, 23, Math.abs(u - plLine(plNear(u))) + gn(x / 21, z / 21) * 3);
  f *= ss(7, 14, Math.abs(o.rd) + gn(x / 14, z / 14) * 2);
  f *= ss(11, 30, sd);
  f *= ss(0.7, 2.6, o.h);
  o.f = clamp(f, 0, 1);
  return o;
}
const hs = newSmp();
export const heightAt = (x: number, z: number) => sample(x, z, hs).h;

/* ------------------------------------------------------------------- trees */

export const TREE_TILE = 128, TREE_N = 23;
export const TREE_R = [3.58, 3.27, 3.6, 4.7, 4.11, 4.4, 2.99, 2.43];
export const TREE_H = [18.9, 14.0, 14.5, 20.3, 14.9, 17.5, 8.8, 7.8];

export function treeTile(tx: number, tz: number): Float32Array {
  const sp = TREE_TILE / TREE_N, o = newSmp(), out: number[] = [];
  for (let j = 0; j < TREE_N; j++)
    for (let i = 0; i < TREE_N; i++) {
      const gi = tx * TREE_N + i, gj = tz * TREE_N + j;
      const x = (gi + 0.5 + (rnd(gi, gj, 1) - 0.5) * 0.88) * sp;
      const z = (gj + 0.5 + (rnd(gi, gj, 2) - 0.5) * 0.88) * sp;
      const keep = rnd(gi, gj, 3);
      if (keep > 0.93) continue;
      sample(x, z, o);
      if (keep > o.f * 1.06 || o.h < 1) continue;
      const h = o.h, f = o.f;
      const gx = heightAt(x + 1.6, z) - h, gz = heightAt(x, z + 1.6) - h;
      if (gx * gx + gz * gz > 2.8) continue;
      const pf = 0.5 + 0.95 * gn(x / 410 + 7.7, z / 410 - 3.1);
      const r2 = rnd(gi, gj, 4), r3 = rnd(gi, gj, 5), r4 = rnd(gi, gj, 6), r5 = rnd(gi, gj, 7);
      let type: number, sc: number;
      if (r2 < (f < 0.42 ? 0.55 : 0.14)) {
        type = r4 < 0.55 ? 6 : 7;
        sc = 0.45 + r5 * 0.7;
      } else if (r3 < pf) {
        type = r4 < 0.42 ? 3 : r4 < 0.72 ? 5 : 4;
        sc = 0.86 + r5 * 0.4;
      } else {
        type = r4 < 0.52 ? 0 : r4 < 0.86 ? 1 : 2;
        sc = 0.92 + r5 * 0.45;
      }
      out.push(x - tx * TREE_TILE, h - 0.12, z - tz * TREE_TILE, sc, rnd(gi, gj, 8) * 6.2832, type, rnd(gi, gj, 9), rnd(gi, gj, 10));
    }
  return new Float32Array(out);
}

/* ---------------------------------------------------------- rocks & props */

export const MID_TILE = 64;
export const K_LOG = 13, K_STUMP = 14, K_BARRIER = 15, K_CAR = 16, K_BARREL = 17, K_TYRE = 18, K_POLE = 19, K_FERN = 20;
export const POLE_STEP = 46;

export function poleAt(ri: number, n: number): { x: number; z: number; y: number; dir: number } {
  const z0 = n * POLE_STEP, off = 8.6, dx = roadX(ri, z0 + 4) - roadX(ri, z0 - 4), l = Math.hypot(dx, 8);
  const x = roadX(ri, z0) + (off * 8) / l, zz = z0 - (off * dx) / l;
  return { x, z: zz, y: heightAt(x, zz) - 0.1, dir: Math.atan2(dx, 8) };
}

export function orient(nx: number, ny: number, nz: number, yaw: number): [number, number, number, number] {
  let ax = nz, ay = 0, az = -nx, aw = 1 + ny;
  const l = Math.hypot(ax, ay, az, aw) || 1;
  ax /= l; ay /= l; az /= l; aw /= l;
  const s = Math.sin(yaw / 2), c = Math.cos(yaw / 2);
  return [ax * c - az * s, aw * s + ay * c, az * c + ax * s, aw * c - ay * s];
}

export function midTile(tx: number, tz: number): Float32Array {
  const R = rng(hash(tx, tz, 300)), o = newSmp(), out: number[] = [];
  const X0 = tx * MID_TILE, Z0 = tz * MID_TILE;
  const put = (k: number, x: number, z: number, sc: number, sink: number, tilt: number, yaw: number, y?: number) => {
    const h = y ?? heightAt(x, z);
    let nx = 0, ny = 1, nz = 0;
    if (tilt > 0) {
      const e = 0.8 * Math.max(0.5, sc);
      nx = -(heightAt(x + e, z) - heightAt(x - e, z)) * tilt;
      nz = -(heightAt(x, z + e) - heightAt(x, z - e)) * tilt;
      ny = 2 * e;
      const l = Math.hypot(nx, ny, nz);
      nx /= l; ny /= l; nz /= l;
    }
    const q = orient(nx, ny, nz, yaw);
    out.push(k, x - X0, h - sink, z - Z0, sc, q[0], q[1], q[2], q[3], R());
  };
  for (let i = 0; i < 22; i++) {
    const x = X0 + R() * MID_TILE, z = Z0 + R() * MID_TILE, a = R(), b = R(), y = R() * 6.28;
    sample(x, z, o);
    if (Math.abs(o.rd) < 5.2 || o.br > 0.5) continue;
    const gx = heightAt(x + 2, z) - o.h, gz = heightAt(x, z + 2) - o.h, sl = Math.hypot(gx, gz) / 2;
    const rk = 0.12 + 0.55 * ss(0.05, 0.55, gn(x / 190 + 3.3, z / 190 - 8.8)) + 0.9 * ss(0.35, 1, sl) + 0.5 * (1 - ss(0.4, 3, Math.abs(o.h - 0.3)));
    if (a > rk || o.h < -1.5) continue;
    const k = Math.floor(R() * 13);
    const sc = b < 0.6 ? 0.22 + b * 0.7 : b < 0.94 ? 0.7 + (b - 0.6) * 2.4 : 1.9 + (b - 0.94) * 26;
    put(k, x, z, sc, sc * 0.32, 0.9, y);
  }
  for (let i = 0; i < 6; i++) {
    const x = X0 + R() * MID_TILE, z = Z0 + R() * MID_TILE, a = R(), y = R() * 6.28, s = R();
    sample(x, z, o);
    if (o.f < 0.3 || o.h < 1.2 || a > o.f * 0.85) continue;
    if (i < 4) put(K_LOG, x, z, 0.85 + s * 0.9, 0.04, 1, y);
    else put(K_STUMP, x, z, 0.8 + s * 0.5, 0.06, 0.8, y);
  }
  const ri = Math.round((X0 + MID_TILE / 2) / ROAD_STEP);
  for (let q = Math.ceil(Z0 / 16); q * 16 < Z0 + MID_TILE; q++) {
    const z = q * 16, rx = roadX(ri, z);
    const dir = Math.atan2(roadX(ri, z + 3) - roadX(ri, z - 3), 6), cs = Math.cos(dir);
    const at = (off: number): [number, number] => [rx + off * cs, z - off * Math.sin(dir)];
    const inside = (x: number, zz: number) => x >= X0 && x < X0 + MID_TILE && zz >= Z0 && zz < Z0 + MID_TILE;
    sample(rx, z, o);
    if (o.br > 0.05) continue;
    const h0 = o.h, r = rnd(ri, q, 210);
    if (r < 0.045) {
      const [x, zz] = at((rnd(ri, q, 211) < 0.5 ? -1 : 1) * (1.9 + rnd(ri, q, 212) * 3.2));
      if (inside(x, zz)) put(K_CAR, x, zz, 1.05, 0.0, 0.7, dir + (rnd(ri, q, 213) - 0.5) * 0.9);
    } else if (r < 0.082) {
      for (let b = 0; b < 4; b++) {
        const [x, zz] = at(-3.2 + b * 2.1 + (rnd(ri, q * 7 + b, 214) - 0.5) * 0.5);
        if (inside(x, zz) && rnd(ri, q * 7 + b, 216) > 0.25) put(K_BARRIER, x, zz, 1.15, 0.03, 0.5, dir + (rnd(ri, q * 7 + b, 215) - 0.5) * 0.5, h0);
      }
    } else if (r < 0.13) {
      const n = 1 + Math.floor(rnd(ri, q, 217) * 3);
      for (let b = 0; b < n; b++) {
        const [x, zz] = at((r < 0.1 ? -1 : 1) * (4.8 + b * 0.8));
        if (inside(x, zz)) put(rnd(ri, q * 5 + b, 218) < 0.5 ? K_BARREL : K_TYRE, x, zz + b * 0.35, 1, 0.02, 0.8, b * 1.7 + r * 40);
      }
    }
  }
  // debris on construction pads near the road
  const ri0 = Math.round(X0 / ROAD_STEP), j0 = Math.floor(Z0 / SITE);
  for (let j = j0 - 1; j <= j0 + 1; j++) {
    const s = corridorSite(ri0, j);
    if (!s) continue;
    const r2 = rng(s.seed + 5);
    for (let i = 0; i < 24; i++) {
      const e = r2(), side = r2(), d = 1.5 + r2() * 9, t = (e - 0.5) * 2, w = r2(), y = r2() * 6.28, sc = r2();
      const lx = side < 0.5 ? t * (s.hx + 6) : (side < 0.75 ? 1 : -1) * (s.hx + d);
      const lz = side < 0.5 ? (side < 0.25 ? 1 : -1) * (s.hz + d) : t * (s.hz + 6);
      const x = s.x + lx * s.c + lz * s.s, z = s.z - lx * s.s + lz * s.c;
      if (x < X0 || x >= X0 + MID_TILE || z < Z0 || z >= Z0 + MID_TILE) continue;
      if (w < 0.5) put(6 + Math.floor(sc * 6.99), x, z, 0.35 + sc * 0.8, 0.08, 0.8, y);
      else if (w < 0.66) put(K_BARRIER, x, z, 1.1, 0.04, 0.8, y);
      else if (w < 0.8) put(K_BARREL, x, z, 1, 0.02, 0.8, y);
      else if (w < 0.92) put(K_TYRE, x, z, 1.05, 0.01, 1, y);
      else put(K_CAR, x, z, 1.05, 0, 0.8, y);
    }
  }
  return new Float32Array(out);
}

/* ------------------------------------------------------------ near plants */

export const NEAR_TILE = 16;
export function nearTile(tx: number, tz: number, density: number): { g: Float32Array; m: Float32Array } {
  const R = rng(hash(tx, tz, 500)), o = newSmp(), g: number[] = [], m: number[] = [];
  const X0 = tx * NEAR_TILE, Z0 = tz * NEAR_TILE;
  const n = Math.round(NEAR_TILE * NEAR_TILE * 6.8 * density);
  const L = new Float32Array(25);
  for (let j = 0; j < 5; j++) for (let i = 0; i < 5; i++) L[j * 5 + i] = heightAt(X0 + i * 4, Z0 + j * 4);
  for (let i = 0; i < n; i++) {
    const lx = R() * NEAR_TILE, lz = R() * NEAR_TILE, a = R(), b = R(), c = R(), d = R(), e = R();
    const x = X0 + lx, z = Z0 + lz;
    const ci = Math.min(3, lx >> 2), cj = Math.min(3, lz >> 2);
    const sx = (L[cj * 5 + ci + 1] - L[cj * 5 + ci]) / 4, sz = (L[cj * 5 + 5 + ci] - L[cj * 5 + ci]) / 4, sl = Math.hypot(sx, sz);
    if (sl > 1.05) continue;
    sample(x, z, o);
    if (o.h < 0.08) continue;
    const ar = Math.abs(o.rd), edge = ar + gn(x / 2.6, z / 2.6) * 1.4;
    if (o.br < 0.5 && edge < 3.25) continue;
    const shoulder = o.br > 0.5 ? 1 : ss(3.2, 7.2, edge);
    const patch = gn(x / 8.5 + 9.1, z / 8.5), patch2 = gn(x / 3.1 - 4.2, z / 3.1 + 7.7);
    const wet = gn(x / 31 - 4, z / 31 + 8);
    let type = 0, sc = 1, keep = 0.5;
    if (o.f > 0.25) {
      // Taiga floor: mostly moss & duff with clumped sedge islands and real ferns
      keep = 0.2 + 0.38 * ss(-0.28, 0.42, patch) * (1 - 0.35 * o.f);
      const sel = c;
      if (sel < 0.13) { type = 4; sc = 0.78 + d * 0.55; keep = Math.min(1, keep * 1.45); }
      else if (sel < 0.42) { type = 1; sc = 0.85 + d * 0.5; }
      else if (sel < 0.72) { type = 0; sc = 0.8 + d * 0.45; }
      else if (sel < 0.86) { type = 6; sc = 0.8 + d * 0.4; }
      else { type = 3; sc = 0.8 + d * 0.5; }
      if (e < 0.13 && patch > -0.22) {
        const q = orient(-sx, 1, -sz, b * 6.28), k = K_FERN + (e < 0.055 ? 0 : e < 0.095 ? 3 : e < 0.115 ? 2 : 1);
        m.push(k, lx, o.h - 0.03, lz, 0.6 + c * 0.55, q[0], q[1], q[2], q[3], a);
      }
    } else {
      // Verge grass along road and forest clearings in soft drifts
      const verge = 1 - ss(5.5, 16, edge);
      keep = 0.28 + 0.48 * ss(-0.35, 0.4, patch * 0.7 + verge * 0.45 + (patch2 - 0) * 0.25);
      if (o.h < 1.2 || edge < 4.1) keep *= 0.4;
      const dry = ss(-0.2, 0.45, wet);
      if (edge > 4.0 && edge < 11 && c < 0.58 - dry * 0.25) { type = 2; sc = 0.85 + d * 0.55; }
      else if (c < 0.4) { type = 1; sc = 0.85 + d * 0.5; }
      else if (c < 0.68) { type = 0; sc = 0.85 + d * 0.4; }
      else if (c < 0.84) { type = 6; sc = 0.8 + d * 0.4; }
      else { type = 3; sc = 0.85 + d * 0.45; }
    }
    if (o.pad > 0.55) {
      // Inside concrete relics: only tiny tufts in cracks (5% sparse tiny weeds)
      if (c > 0.07 || a > 0.18) continue;
      type = 3; sc = 0.35 + d * 0.35;
    } else if (o.pad > 0.14) {
      keep *= 0.3; type = 3; sc *= 0.7;
    }
    if (o.h < 0.7) continue;
    sc *= 0.62 + 0.38 * shoulder;
    g.push(lx, o.h - 0.035, lz, sc, b * 6.2832, type, d, e);
  }
  return { g: new Float32Array(g), m: new Float32Array(m) };
}

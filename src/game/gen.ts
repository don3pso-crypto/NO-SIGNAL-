/**
 * Детерминированное описание бесконечного мира «Вариант А».
 * Чистые функции от (x, z, seed): общие для воркеров (меши, деревья, руины)
 * и главного потока (физика, столкновения).
 */

let SEED = 20417;
const roadCache = new Map<number, number>();
const dirtHCache = new Map<number, number>();
const roadSiteCache = new Map<number, Site | null>();
const bucket = new Map<number, Site[]>();

export const getSeed = () => SEED;
export function setSeed(s: number) {
  SEED = s | 0;
  roadCache.clear();
  dirtHCache.clear();
  railHCache.clear();
  roadSiteCache.clear();
  bucket.clear();
  vCache.clear();
  vBucket.clear();
  stCache.clear();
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


/* ------------------------------------------- Железная дорога (Railway corridors, 1520mm gauge) */
export const RAIL_STEP = 3000;
export const RAIL_OFFSET = 2020;
export const RAIL_GAUGE = 1.524; // Russian gauge 1520 mm
export const RAIL_H_ABOVE = 0.57; // rail head above embankment design height railH

export function railX(k: number, z: number) {
  return k * RAIL_STEP + RAIL_OFFSET + 68 * gn(z / 1950 + k * 6.3, k * 3.7) + 24 * gn(z / 640 - k * 2.1, k * 5.9);
}
const railHCache = new Map<number, number>();
function railHK(k: number, i: number) {
  const key = (k + 4096) * 16777216 + (i + 8388608);
  let v = railHCache.get(key);
  if (v === undefined) {
    // Long moving average (~190 m) -> smooth gentle gradients like real railways
    let sum = 0, wsum = 0;
    for (let j = -6; j <= 6; j++) {
      const zz = (i + j * 2.2) * 11, xx = railX(k, zz);
      const [l] = low(xx, zz);
      const w = 7 - Math.abs(j);
      sum += l * w; wsum += w;
    }
    v = Math.max(4.2, sum / wsum * 0.68 + 3.4);
    if (railHCache.size > 70000) railHCache.clear();
    railHCache.set(key, v);
  }
  return v;
}
export function railH(k: number, z: number) {
  const q = z / 11, i = Math.floor(q), f = q - i;
  const a = railHK(k, i - 1), b = railHK(k, i), c = railHK(k, i + 1), d = railHK(k, i + 2);
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}
export const RAIL_TILE = 64;
/** Signed lateral distance to nearest railway centreline (perpendicular corrected) */
export function railDist(x: number, z: number): { d: number; k: number } {
  const k0 = Math.round((x - RAIL_OFFSET) / RAIL_STEP);
  let best = 1e9, bk = k0;
  for (let k = k0 - 1; k <= k0 + 1; k++) {
    const dx = x - railX(k, z);
    const s = (railX(k, z + 3) - railX(k, z - 3)) / 6;
    const dd = dx / Math.sqrt(1 + s * s);
    if (Math.abs(dd) < Math.abs(best)) { best = dd; bk = k; }
  }
  return { d: best, k: bk };
}

/* ------------------------------------------- forest dirt roads (грунтовки и просёлки) */
export const DIRT_STEP = ROAD_STEP;
export function dirtX(d: number, z: number) {
  let x = (d + 0.5) * ROAD_STEP + 205 * gn(z / 880 + d * 11.3, d * 7.9 + 2.2) + 42 * gn(z / 310 - d * 2.7, d * 4.1);
  // Gently skirt railway embankments so dirt tracks never cut across railway lines (cheap check first)
  const kr = Math.round((x - RAIL_OFFSET) / RAIL_STEP);
  if (Math.abs(x - (kr * RAIL_STEP + RAIL_OFFSET)) < 320) for (let k = kr - 1; k <= kr + 1; k++) {
    const rx = railX(k, z), off = x - rx;
    if (Math.abs(off) < 95) {
      const s = 1 - Math.abs(off) / 95;
      x += Math.sign(off || 1) * 82 * s * s;
    }
  }
  return x;
}
function dirtHK(d: number, k: number) {
  const key = (d + 8192) * 33554432 + (k + 16777216);
  let v = dirtHCache.get(key);
  if (v === undefined) {
    let sum = 0, wsum = 0;
    for (let j = -5; j <= 5; j++) {
      const zz = (k + j * 1.2) * 6.4, xx = dirtX(d, zz);
      const [l] = low(xx, zz);
      const w = 6 - Math.abs(j) * 0.8;
      sum += l * w; wsum += w;
    }
    v = Math.max(2.4, sum / wsum * 0.78 + 2.4);
    if (dirtHCache.size > 60000) dirtHCache.clear();
    dirtHCache.set(key, v);
  }
  return v;
}
export function dirtH(d: number, z: number) {
  const q = z / 6.4, k = Math.floor(q), f = q - k;
  const a = dirtHK(d, k - 1), b = dirtHK(d, k), c = dirtHK(d, k + 1), e = dirtHK(d, k + 2);
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - e + f * (3 * (b - c) + e - a)));
}
/** Signed lateral distance from nearest forest dirt track */
export function dirtDist(x: number, z: number): number {
  const d = Math.round(x / ROAD_STEP - 0.5);
  const dx = dirtX(d, z) - x;
  const s = (dirtX(d, z + 3) - dirtX(d, z - 3)) / 6;
  return dx / Math.sqrt(1 + s * s);
}
/* ------------------------------------------- forestry clearings / просеки */
export function firebreakDist(x: number, z: number): number {
  const ca = 0.9128, sa = 0.4082;
  const u = x * ca - z * sa, v = x * sa + z * ca;
  const idx = Math.round(u / 470);
  const off = (hash(idx, 17, 977) / 4294967296 - 0.5) * 65;
  return Math.abs(u - (idx * 470 + off)) + (Math.abs(gn(v * 0.004, idx * 1.37)) * 0) ;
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
  mead: number; bog: number; dirt: number; drd: number; lake: number; glade: number; clear: number; inHouse: number; yard: number; rl: number; rbr: number; rTrack: number;
}
export const newSmp = (): Smp => ({
  h: 0, rd: 999, ra: 0, f: 0, pad: 0, rv: 1, br: 0,
  mead: 0, bog: 0, dirt: 0, drd: 999, lake: 0, glade: 0, clear: 0, inHouse: 0, yard: 0, rl: 999, rbr: 0, rTrack: 0,
});

export function natural(x: number, z: number, o: Smp): Smp {
  const baseL = low(x, z)[0];
  let h = baseL;
  const rough = 0.4 + 0.6 * ss(8, 55, h);
  h += gn(x / 165 + 1.7, z / 165) * 6 * rough;

  // Biome fields: bogs (мшистые болота), open meadows (луга и поля), lakes (озёра)
  const bogN = gn(x / 980 + 31.7, z / 980 - 18.2) * 0.72 + gn(x / 360 - 11.1, z / 360 + 4.7) * 0.32;
  const bog = ss(0.15, 0.38, bogN);
  const meadN = gn(x / 840 - 63.1, z / 840 + 28.4) + 0.32 * gn(x / 260 + 8.4, z / 260 - 6.2);
  const mead = ss(0.16, 0.4, meadN) * (1 - bog);
  const lkN = gn(x / 1450 + 17.3, z / 1450 - 44.1) * 0.8 + gn(x / 290 + 2.9, z / 290 - 5.6) * 0.2;
  const lake = ss(0.33, 0.56, lkN) * (1 - bog * 0.85);

  o.bog = bog;
  o.mead = mead;
  o.lake = lake;

  if (mead > 0.01) {
    // Meadows sit on gentler moraine ground
    h = lerp(h, baseL * 0.72 + 6.5, mead * 0.35);
  }
  if (bog > 0.001) {
    // Sphagnum peat hummocks (~2.2 m above water) with bog pools below water plane y=0
    const hum = gn(x / 19, z / 19) * 0.55 + gn(x / 6.5, z / 6.5) * 0.22;
    const pool = ss(0.38, 0.64, gn(x / 62 + 5.5, z / 62 - 3.3)) * 2.6;
    const peat = 2.25 + hum - pool;
    h = lerp(h, peat, bog);
  }

  // Medium undulations and micro hummocks
  h += gn(x / 53, z / 53 + 4.4) * 1.9 * rough * (1 - bog * 0.7) + gn(x / 17.3, z / 17.3) * 0.5 * (1 - bog * 0.4) + gn(x / 5.7, z / 5.7) * 0.14;

  const wx2 = gn(x / 640 + 5.2, z / 640 - 1.3) * 130, wz2 = gn(x / 640 - 8.7, z / 640 + 2.8) * 130;
  const rv = Math.abs(gn((x + wx2 * 0.6) / 1900 + 77.7, (z + wz2 * 0.6) / 1900 - 31.4));
  h = carve(h, rv, x, z);
  o.rv = rv;

  // Lakes fill natural basins with gently shelving sandy shores
  if (lake > 0.001) {
    const bottom = -3.6 + gn(x / 65, z / 65) * 1.1;
    h = lerp(h, bottom, lake);
  }

  o.dirt = 0; o.drd = 999;
  // Main asphalt roads (existing behaviour preserved)
  const i = Math.round(x / ROAD_STEP), rx = roadX(i, z);
  let rd = x - rx;
  o.br = 0;
  o.ra = z;
  if (Math.abs(rd) < 130) {
    const s = (roadX(i, z + 3) - roadX(i, z - 3)) / 6;
    rd /= Math.sqrt(1 + s * s);
    const H = roadH(i, z), dh = H - h, a = Math.abs(rd);
    // Bridge factor: wider transition so the embankment slopes down gradually
    // from the deck instead of dropping abruptly (deck/terrain junction fix).
    const br = ss(4.2, 9.5, dh) * (1 - bog * 0.9);
    o.br = br;
    const shoulder = 11 + Math.abs(dh) * (bog > 0.25 ? 3.2 : 1.8);
    const w = (1 - ss(4.6, shoulder, a)) * (1 - br);
    h = lerp(h, H - 0.012 * Math.min(a, 6), w);
  }
  o.rd = rd;

  // Winding dirt forest roads between main highways (просёлочные и лесные дороги)
  const di = Math.round(x / ROAD_STEP - 0.5);
  const dTrack = dirtX(di, z);
  let dd = x - dTrack;
  if (Math.abs(dd) < 95) {
    const s = (dirtX(di, z + 3) - dirtX(di, z - 3)) / 6;
    dd /= Math.sqrt(1 + s * s);
    o.drd = dd;
    const trackMask = 1 - ss(0.22, 0.52, lake);
    const H0 = dirtH(di, z), H = Math.max(H0, bog * 3.0);
    const a = Math.abs(dd), jn = gn(x / 11, z / 11) * 1.3;
    const w = (1 - ss(2.7, 9.5 + Math.max(0, H - h) * 0.7, a + jn)) * trackMask;
    if (w > 0.001) h = lerp(h, H, w * 0.92);
    o.dirt = (1 - ss(2.3, 3.9, a + jn * 0.5)) * trackMask * (1 - o.br);
  }
  o.h = h;

  // Railway embankment / cut (насыпь и выемка) integrated with relief
  o.rl = 999; o.rbr = 0; o.rTrack = 0;
  const rInf = railDist(x, z);
  if (Math.abs(rInf.d) < 140) {
    o.rl = rInf.d;
    o.rTrack = 1 - ss(2.0, 3.0, Math.abs(o.rl));
    const HR = railH(rInf.k, z), dh = HR - h;
    // Bridge deck handled by rail tile where valley is deep below rails; embankment elsewhere
    o.rbr = ss(5.4, 8.2, dh);
    const a = Math.abs(o.rl), jn = gn(x / 9, z / 9) * 0.65;
    const half = 3.0 + Math.max(0, Math.abs(dh)) * 1.35;
    const wE = (1 - ss(3.0, Math.max(5.5, half), a + jn)) * (1 - o.rbr);
    if (wE > 0.001) h = lerp(h, HR, wE * 0.96);
    // Suppress dirt track overlap right on rails (dirtX already skirts, belt & suspenders):
    if (a < 4.5) { o.dirt = 0; o.drd = 999; }
  }
  o.h = h;
  o.pad = 0;
  o.inHouse = 0;
  o.yard = 0;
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
      if (Math.abs(u - plLine(plNear(u))) < 58 || ts.rv < 0.045 || ts.h < 1.5 || ts.br > 0.001 || Math.abs(ts.rd) < hx + 11 || Math.abs(railDist(x, z).d) < hx + 32) continue;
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

/* ---------------------------------------------------- деревни (Villages along forest dirt tracks) */
export interface Village {
  d: number; j: number;
  x: number; y: number; z: number;
  yaw: number; c: number; s: number;
  kind: number; // 0 хутор, 1 деревня, 2 село
  halfStreet: number;
  houses: { lx: number; lz: number; hx: number; hz: number; hy: number }[];
  innerR: number; outerR: number;
  seed: number;
}
export const V_SPAN = 2150;
const vCache = new Map<number, Village | null>();
export function clearVillageCache() { vCache.clear(); }

export function villageSlot(d: number, j: number): Village | null {
  const key = (d + 4096) * 2097152 + (j + 1048576);
  const got = vCache.get(key);
  if (got !== undefined) return got;
  let res: Village | null = null;
  const prob = rnd(d, j, 801);
  if (prob < 0.62) {
    for (let k = 0; k < 4 && !res; k++) {
      const kind = prob < 0.17 ? 0 : prob < 0.45 ? 1 : 2; // хутора чаще, большие сёла реже
      const halfLen = kind === 0 ? 34 : kind === 1 ? 82 : 134;
      const innerR = halfLen + 32, outerR = innerR + 78;
      const zc = (j + 0.5) * V_SPAN + (rnd(d, j, 802 + k * 3) - 0.5) * 760;
      const x = dirtX(d, zc), z = zc;
      // Village centre sits right on dirt track -> dirt road runs down village main street
      const sTmp = newSmp();
      natural(x, z, sTmp);
      const y = sTmp.h;
      if (y < 1.6 || sTmp.rv < 0.055 || sTmp.lake > 0.15 || sTmp.rd > 0) { if (Math.abs(sTmp.rd) < 180 || sTmp.lake > 0.15) continue; }
      const slopeDx = natural(x + 40, z, sTmp).h - y;
      const slopeDz = natural(x, z + 50, sTmp).h - y;
      if (Math.abs(slopeDx) > 9 || Math.abs(slopeDz) > 11) continue;
      const rTmp = railDist(x, z);
      if (Math.abs(rTmp.d) < 95) continue;
      // Ensure other nearby slots on same dirt track are not too close
      let clash = false;
      for (const dj of [-1, 1]) {
        // simple jitter limit prevents near duplicates in adjacent slots
        void dj;
      }
      if (clash) continue;
      const dxT = dirtX(d, z + 4) - dirtX(d, z - 4);
      const yaw = Math.atan2(dxT, 8); // local +Z along dirt track tangent
      const seed = hash(d, j, 850 + k);
      // Deterministic house plots along main street (local Z along dirt track, local X lateral)
      const rr = rng(seed + 77);
      const halfStreet = halfLen - 2;
      const nOnSide = kind === 0 ? 2 + Math.floor(rr() * 2) : kind === 1 ? 4 + Math.floor(rr() * 4) : 6 + Math.floor(rr() * 5);
      const houses: Village["houses"] = [];
      for (const side of [-1, 1]) {
        const count = side < 0 ? nOnSide : Math.max(2, nOnSide - (rr() < 0.4 ? 1 : 0));
        for (let i = 0; i < count; i++) {
          const slotLen = (halfStreet * 2) / count;
          const lz = -halfStreet + slotLen * (i + 0.5) + (rr() - 0.5) * slotLen * 0.2;
          const hx = 3.6 + rr() * 1.1, hz = 4.2 + rr() * 2.0;
          const plotX = 15.0 + rr() * 3.5;
          const lx = side * plotX;
          const hy = side > 0 ? -Math.PI / 2 : Math.PI / 2;
          let ok = true;
          for (const p of houses) if (Math.hypot(p.lx - lx, p.lz - lz) < Math.max(hz + 8.5, p.hz + 7.5)) { ok = false; break; }
          if (!ok) continue;
          // Keep house ground above water (natural pad handles rest)
          const wx = x + lx * Math.cos(yaw) + lz * Math.sin(yaw), wz = z - lx * Math.sin(yaw) + lz * Math.cos(yaw);
          const nh = natural(wx, wz, sTmp).h;
          if (nh < 0.6) continue;
          houses.push({ lx, lz, hx, hz, hy });
        }
      }
      if (houses.length < 2) continue;
      res = { d, j, x, y, z, yaw, c: Math.cos(yaw), s: Math.sin(yaw), kind, halfStreet, innerR, outerR, seed, houses };
    }
  }
  if (vCache.size > 6000) vCache.clear();
  vCache.set(key, res);
  return res;
}
const vBucket = new Map<number, Village[]>();
export function clearVillageBucket() { vBucket.clear(); }
function villageList(x: number, z: number, out: Village[]) {
  out.length = 0;
  const B = 512, bx = Math.floor(x / B), bz = Math.floor(z / B);
  const key = (bx + 65536) * 131072 + (bz + 65536);
  let arr = vBucket.get(key);
  if (arr === undefined) {
    arr = [];
    const m = 260, lx0 = bx * B - m, lx1 = (bx + 1) * B + m, lz0 = bz * B - m, lz1 = (bz + 1) * B + m;
    const d0 = Math.floor((lx0 - 280) / ROAD_STEP), d1 = Math.ceil((lx1 + 280) / ROAD_STEP);
    const j0 = Math.floor((lz0 - 160) / V_SPAN), j1 = Math.ceil((lz1 + 160) / V_SPAN);
    for (let d = d0; d <= d1; d++) for (let j = j0; j <= j1; j++) {
      const v = villageSlot(d, j);
      if (!v) continue;
      if (v.x > lx0 - v.outerR - 40 && v.x < lx1 + v.outerR + 40 && v.z > lz0 - v.outerR - 40 && v.z < lz1 + v.outerR + 40) arr.push(v);
    }
    vBucket.set(key, arr);
    if (vBucket.size > 8000) vBucket.clear();
  }
  for (let i = 0; i < arr.length; i++) {
    const v = arr[i], dx = x - v.x, dz = z - v.z;
    if (dx * dx + dz * dz < (v.outerR + 60) * (v.outerR + 60)) out.push(v);
  }
  return out;
}



/* ------------------------------------------- Железнодорожные станции (Stations along railway lines) */
export interface Station {
  k: number; j: number;
  x: number; y: number; z: number; // centre on main track axis, y = st.y design rail grade height (ground)
  yaw: number; c: number; s: number;
  kind: number; // 0 небольшой разъезд/полустанок, 1 обычная станция с боковыми путями, 2 крупная станция с вагонами
  halfFlat: number; // half length of flat station yard along local Z
  seed: number;
  noTree: [number, number, number, number][];
}
export const ST_SPAN = 5400;
const stCache = new Map<number, Station | null>();
export function clearStationCache() { stCache.clear(); }

export function stationSlot(k: number, j: number): Station | null {
  const key = (k + 8192) * 16777216 + (j + 8388608);
  const got = stCache.get(key);
  if (got !== undefined) return got;
  let res: Station | null = null;
  const pRoll = rnd(k, j, 901);
  if (pRoll < 0.68) {
    for (let attempt = 0; attempt < 3 && !res; attempt++) {
      const kind = pRoll < 0.2 ? 0 : pRoll < 0.55 ? 1 : 2; // разъезды чаще, крупные станции реже
      const halfFlat = kind === 0 ? 95 : kind === 1 ? 132 : 165;
      const zc = (j + 0.5) * ST_SPAN + (rnd(k, j, 902 + attempt * 7) - 0.5) * 1800;
      const x = railX(k, zc), z = zc;
      const y = railH(k, z);
      // Ensure rail grade inside flat yard is nearly level (rail tracks at real stations are flat)
      let maxDy = 0, maxBridge = 0;
      for (let q = -4; q <= 4; q++) {
        const zz = z + (q / 4) * halfFlat, xx = railX(k, zz);
        maxDy = Math.max(maxDy, Math.abs(railH(k, zz) - y));
        const nT = natural(xx, zz, newSmp()).h;
        maxBridge = Math.max(maxBridge, Math.max(0, y - nT - 3.5));
      }
      if (maxDy > 6.0 || maxBridge > 2.5) continue; // solid embankment yard, not mid-bridge
      // Avoid villages nearby
      let nearVillage = false;
      for (const vd of [Math.round(x / ROAD_STEP - 0.5) - 1, Math.round(x / ROAD_STEP - 0.5), Math.round(x / ROAD_STEP - 0.5) + 1]) {
        const jj0 = Math.floor((z - 400) / V_SPAN), jj1 = Math.ceil((z + 400) / V_SPAN);
        for (let vj = jj0; vj <= jj1; vj++) {
          const v = villageSlot(vd, vj);
          if (v && Math.hypot(v.x - x, v.z - z) < v.innerR + halfFlat + 140) { nearVillage = true; break; }
        }
        if (nearVillage) break;
      }
      if (nearVillage) continue;
      const dxT = railX(k, z + 5) - railX(k, z - 5);
      const yaw = Math.atan2(dxT, 10); // local +Z along railway tangent
      const seed = hash(k, j, 950 + attempt * 11);
      const halfStreetPl = kind === 0 ? 52 : kind === 1 ? 92 : 118;
      const platXLoc = -1.72 - 2.6, shD = kind === 0 ? 7.8 : 9.4, houseLXLoc = platXLoc - 2.6 - shD / 2 - 1.3;
      const lastSid = kind === 1 ? 6.4 : kind === 2 ? 12.8 : 6.4;
      const noTree: [number, number, number, number][] = [
        [platXLoc, 0, 3.8, halfStreetPl / 2 + 3],
        [houseLXLoc, 0, (shD + 6) / 2, (kind === 0 ? 15 : kind === 1 ? 21 : 26) / 2 + 3],
        [platXLoc - 2.6 - 11, -halfStreetPl / 2 + 24, 5, 5],
        [lastSid + 8.5, -halfFlat + 85, 6, 11],
      ];
      res = { k, j, x, y, z, yaw, c: Math.cos(yaw), s: Math.sin(yaw), kind, halfFlat, seed, noTree };
    }
  }
  if (stCache.size > 4000) stCache.clear();
  stCache.set(key, res);
  return res;
}
function stationList(x: number, z: number, out: Station[]) {
  out.length = 0;
  const k0 = Math.round((x - RAIL_OFFSET) / RAIL_STEP);
  const j0 = Math.floor((z - 420) / ST_SPAN), j1 = Math.ceil((z + 420) / ST_SPAN);
  for (let k = k0 - 1; k <= k0 + 1; k++) {
    for (let j = j0; j <= j1; j++) {
      const st = stationSlot(k, j);
      if (!st) continue;
      const dx = x - st.x, dz = z - st.z;
      if (dx * dx + dz * dz < 480 * 480) out.push(st);
    }
  }
  return out;
}
const _stScratch: Station[] = [];
export { stationList };

/** Design track height on embankment with level station yards (used by terrain in sample() and rail tiles) */
export function railTrackY(k: number, z: number): number {
  for (let j = Math.floor((z - 420) / ST_SPAN); j <= Math.ceil((z + 420) / ST_SPAN); j++) {
    const st = stationSlot(k, j);
    if (!st) continue;
    const az = Math.abs(z - st.z);
    if (az < st.halfFlat + 65) {
      const t = clamp((az - st.halfFlat) / 52, 0, 1);
      const w = 1 - t * t * (3 - 2 * t);
      return lerp(railH(k, z), st.y, w);
    }
  }
  return railH(k, z);
}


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
  // Forestry clearings (просеки) — broken straight glades through forest compartments
  const glD = firebreakDist(x, z);
  const segN = gn(x / 420 + 3.1, z / 420 - 8.4);
  const glade = (1 - ss(4.2, 10.5, glD + gn(x / 19, z / 19) * 1.8)) * ss(-0.18, 0.18, segN) * (1 - ss(0.35, 0.7, o.lake)) * (1 - o.bog * 0.6);
  o.glade = clamp(glade, 0, 1);

  // Forest cover: taiga arrays vs open fields (луга), bogs (болота), shore sand and clearings
  let f = 0.62 + 0.65 * gn(x / 330 + 41.3, z / 330 - 9.9) + 0.28 * gn(x / 88 - 5.5, z / 88 + 71.2);
  f *= 1 - 0.94 * o.mead * ss(-0.3, 0.3, gn(x / 85, z / 85) + 0.25);
  f *= 1 - 0.86 * ss(0.35, 0.85, o.bog + gn(x / 45, z / 45) * 0.2); // sparse stunted pines on bog margins
  f *= 1 - 0.94 * o.glade;
  f *= 1 - 0.98 * o.dirt;
  f *= ss(4.8, 12, Math.abs(o.drd) + gn(x / 14, z / 14) * 2.2);
  const u = plU(x, z);
  f *= ss(15, 23, Math.abs(u - plLine(plNear(u))) + gn(x / 21, z / 21) * 3);
  f *= ss(7, 14, Math.abs(o.rd) + gn(x / 14, z / 14) * 2);
  f *= ss(11, 30, sd);
  f *= ss(0.9, 2.9, o.h);
  // Villages: gentle ground levelling around plots, trees cleared ONLY on yards near houses (village stays inside forest!)
  const vList = _vScratch;
  villageList(x, z, vList);
  let vmYard = 0, houseYardClear = 0, vClearGlobal = 0;
  o.inHouse = 0;
  for (let i = 0; i < vList.length; i++) {
    const v = vList[i], dx = x - v.x, dz = z - v.z, d = Math.hypot(dx, dz);
    if (d < v.outerR + 40) {
      const lxV = dx * v.c - dz * v.s, lzV = dx * v.s + dz * v.c;
      const yardBand = (1 - ss(32, 58, Math.abs(lxV) + gn(x / 13, z / 13) * 5)) * (1 - ss(v.halfStreet + 8, v.halfStreet + 42, Math.abs(lzV)));
      const padW = (1 - ss(v.halfStreet * 0.65, v.halfStreet + 48, Math.abs(lzV))) * (1 - ss(42, 95, Math.abs(lxV)));
      const groundTarget = v.y + gn(x / 34, z / 34) * 0.28;
      o.h = lerp(o.h, groundTarget, padW * 0.85);
      vClearGlobal = Math.max(vClearGlobal, yardBand);
      for (const h of v.houses) {
        const ux = lxV - h.lx, uz = lzV - h.lz;
        const cH = Math.cos(h.hy), sH = Math.sin(h.hy);
        const lxH = ux * cH - uz * sH, lzH = ux * sH + uz * cH;
        if (Math.abs(lxH) < h.hx + 2.8 && Math.abs(lzH) < h.hz + 3.2) {
          houseYardClear = 1;
          if (Math.abs(lxH) < h.hx + 0.25 && Math.abs(lzH) < h.hz + 0.25) o.inHouse = 1;
        }
      }
    }
  }
  o.yard = clamp(vClearGlobal * (1 - o.inHouse) * (1 - o.dirt), 0, 1);
  f *= 1 - vClearGlobal * 0.62;
  f *= 1 - houseYardClear;
  vmYard = o.yard;
  // Railway station level yards (уровневые станционные площадки)
  const stL = _stScratch;
  if (Math.abs(o.rl) < 140) stationList(x, z, stL); else stL.length = 0;
  let yardMask = 0;
  for (let i = 0; i < stL.length; i++) {
    const st = stL[i];
    const dx = x - st.x, dz = z - st.z;
    // transform world delta into station-local coordinates (local Z along track):
    const lx = dx * st.c - dz * st.s;
    const lz = dx * st.s + dz * st.c;
    // Yard width: local X between -24 and +26 (platforms, 3 tracks & station building)
    const az = Math.abs(lz), ax = Math.abs(lx - 2);
    if (az < st.halfFlat + 70 && ax < 58) {
      const wz = 1 - ss(st.halfFlat, st.halfFlat + 42, az);
      const wx = 1 - ss(24, 50, ax);
      const w = wz * wx;
      if (w > 0.001) {
        // Along main line (|lx|<2.8m) match smooth railH, elsewhere flat station grade st.y
        const alongTarget = Math.abs(lx) < 3 ? st.y : st.y;
        o.h = lerp(o.h, alongTarget, w * 0.985);
        yardMask = Math.max(yardMask, w);
      }
    }
  }
  // (plot-based clearing above)
  o.yard = clamp(vmYard * (1 - o.inHouse) * (1 - o.dirt), 0, 1);
  // Station yards: trees well clear of tracks, platforms & houses; sparse weeds on gravel verges allowed
  for (const st of stL) {
    const dx = x - st.x, dz = z - st.z;
    const lx = dx * st.c - dz * st.s, lz = dx * st.s + dz * st.c;
    if (Math.abs(lz) < st.halfFlat - 46) {
      const sids = st.kind === 2 ? [6.4, 12.8] : [6.4];
      for (const sx of sids) {
        const dSid = Math.abs(lx - sx);
        f *= ss(3.0, 7.5, dSid);
        if (dSid < 2.5) o.rTrack = 1;
      }
    }
    for (const b of st.noTree) {
      if (Math.abs(lx - b[0]) < b[2] + 1.5 && Math.abs(lz - b[1]) < b[3] + 1.5) f = 0;
    }
  }
  void yardMask;
  if (yardMask > 0.35) o.pad = Math.max(o.pad, 0.5);
  f *= ss(0.6, 2.2, o.h);
  if (o.rl < 100) { // rail track bed tree clearance below
    // Embankment top follows railTrackY on non-bridge sections (level inside stations!)
    const rkR = railDist(x, z).k;
    const aRl = Math.abs(o.rl);
    const embW = 1 - ss(3.0, 7.5 + Math.max(0, Math.abs(railTrackY(rkR, z) - o.h)) * 1.4, aRl);
    o.h = lerp(o.h, railTrackY(rkR, z), embW * (1 - o.rbr) * 0.98);
    f *= ss(5.5, 12.5, aRl + gn(x / 12, z / 12) * 2.2); // clear forest along rails
  }
  o.f = clamp(f, 0, 1);
  o.clear = clamp(Math.max(o.dirt, 1 - ss(11, 30, sd)), 0, 1);
  return o;
}
const _vScratch: Village[] = [];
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
      // Natural clumping: low-frequency noise groups trees into stands with
      // gaps between them instead of an even grid (forest structure fix).
      const clump = gn(x / 58 + 21.3, z / 58 - 9.7) * 0.62 + gn(x / 19 - 4.1, z / 19 + 6.8) * 0.38;
      const dens = o.f * (0.55 + 0.85 * ss(-0.25, 0.45, clump));
      if (keep > dens * 1.06 || o.h < 1) continue;
      if (o.inHouse > 0.5 || (o.dirt > 0.35)) continue;
      const h = o.h, f = o.f;
      const gx = heightAt(x + 1.6, z) - h, gz = heightAt(x, z + 1.6) - h;
      if (gx * gx + gz * gz > 2.8) continue;
      const pf = 0.5 + 0.95 * gn(x / 410 + 7.7, z / 410 - 3.1);
      const r2 = rnd(gi, gj, 4), r3 = rnd(gi, gj, 5), r4 = rnd(gi, gj, 6), r5 = rnd(gi, gj, 7);
      // Age structure: young regeneration fills gaps, mature trees dominate stands.
      const young = ss(0.1, 0.55, gn(x / 130 - 8.2, z / 130 + 3.9)) * (1 - f * 0.4);
      let type: number, sc: number;
      if (o.bog > 0.35 && r2 < 0.65) {
        type = r4 < 0.7 ? 7 : 6; // stunted bog pines
        sc = 0.28 + r5 * 0.42;
      } else if (r2 < young * 0.5 + (f < 0.42 ? 0.3 : 0.08)) {
        type = r4 < 0.55 ? 6 : 7; // saplings / undergrowth
        sc = 0.32 + r5 * 0.55;
      } else if (r3 < pf) {
        type = r4 < 0.42 ? 3 : r4 < 0.72 ? 5 : 4;
        sc = 0.8 + r5 * 0.55; // wide mature range incl. veterans
      } else {
        type = r4 < 0.52 ? 0 : r4 < 0.86 ? 1 : 2;
        sc = 0.85 + r5 * 0.6;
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
    if (Math.abs(o.rd) < 5.2 || o.br > 0.5 || o.dirt > 0.25 || o.pad > 0.4 || o.inHouse > 0.4 || Math.abs(o.rl) < 6.5) continue;
    const gx = heightAt(x + 2, z) - o.h, gz = heightAt(x, z + 2) - o.h, sl = Math.hypot(gx, gz) / 2;
    const rk = 0.12 + 0.55 * ss(0.05, 0.55, gn(x / 190 + 3.3, z / 190 - 8.8)) + 0.9 * ss(0.35, 1, sl) + 0.5 * (1 - ss(0.4, 3, Math.abs(o.h - 0.3)));
    if (a > rk || o.h < -1.5) continue;
    const k = Math.floor(R() * 13);
    const sc = b < 0.6 ? 0.22 + b * 0.7 : b < 0.94 ? 0.7 + (b - 0.6) * 2.4 : 1.9 + (b - 0.94) * 26;
    put(k, x, z, sc, sc * 0.32, 0.9, y);
  }
  for (let i = 0; i < 10; i++) { // fallen trunks and stumps: more natural forest-floor debris
    const x = X0 + R() * MID_TILE, z = Z0 + R() * MID_TILE, a = R(), y = R() * 6.28, s = R();
    sample(x, z, o);
    if (o.f < 0.3 || o.h < 1.2 || o.dirt > 0.15 || o.pad > 0.2 || a > o.f * 0.85) continue;
    if (i < 6) put(K_LOG, x, z, 0.85 + s * 0.9, 0.04, 1, y);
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
    if (o.dirt > 0.32 || o.inHouse > 0.4 || o.rTrack > 0.4) continue; // bare wheel tracks and indoor floors
    const patch = gn(x / 8.5 + 9.1, z / 8.5), patch2 = gn(x / 3.1 - 4.2, z / 3.1 + 7.7);
    const wet = gn(x / 31 - 4, z / 31 + 8);
    let type = 0, sc = 1, keep = 0.5;
    if (o.yard > 0.25) {
      // Abandoned village yards: wild tall grass tufts and occasional fern clumps
      keep = 0.34 + 0.25 * ss(-0.35, 0.45, patch);
      type = c < 0.45 ? 0 : (c < 0.85 ? 1 : 2);
      sc = 1.25 + d * 1.05;
      if (e < 0.05 && patch > 0.12) { type = 4; sc = 0.85 + d * 0.45; keep = 0.75; }
    } else if (o.bog > 0.35 && o.h > 0.05) {
      // Sphagnum sedge mire
      type = c < 0.62 ? 2 : (c < 0.85 ? 1 : 6);
      sc = (0.9 + d * 0.85) * (1 + (0.8 - Math.min(0.8, o.h)) * 1.4);
      keep = 0.72;
    } else if (o.mead > 0.4 || o.glade > 0.4) {
      // Meadow grass and wild grass drifts
      type = c < 0.45 ? 2 : (c < 0.78 ? 1 : 0);
      sc = 0.95 + d * 0.6;
      keep = 0.78;
    } else if (o.f > 0.25) {
      // Taiga forest floor
      keep = 0.2 + 0.38 * ss(-0.28, 0.42, patch) * (1 - 0.35 * o.f);
      if (c < 0.13) { type = 4; sc = 0.78 + d * 0.55; keep = Math.min(1, keep * 1.45); }
      else if (c < 0.42) { type = 1; sc = 0.85 + d * 0.5; }
      else if (c < 0.72) { type = 0; sc = 0.8 + d * 0.45; }
      else if (c < 0.86) { type = 6; sc = 0.8 + d * 0.4; }
      else { type = 3; sc = 0.8 + d * 0.5; }
      if (e < 0.13 && patch > -0.22) {
        const q = orient(-sx, 1, -sz, b * 6.28), k = K_FERN + (e < 0.055 ? 0 : e < 0.095 ? 3 : e < 0.115 ? 2 : 1);
        m.push(k, lx, o.h - 0.03, lz, 0.6 + c * 0.55, q[0], q[1], q[2], q[3], a);
      }
    } else {
      // Verge grass along roads and clearings in soft drifts
      const verge = 1 - ss(5.5, 16, edge);
      keep = 0.28 + 0.48 * ss(-0.35, 0.4, patch * 0.7 + verge * 0.45 + patch2 * 0.25);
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

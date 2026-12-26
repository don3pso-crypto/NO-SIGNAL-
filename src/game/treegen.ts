/**
 * Conifers of the taiga: Norway spruce (Picea abies) and Scots pine (Pinus sylvestris).
 *
 * A tree is grown as a skeleton (trunk -> whorls -> laterals) and dressed with whole BOUGHS from
 * foliage_c/_n.webp: dense sprays whose needles were rendered from real 3D shoots, coloured from the
 * Poly Haven twig scans. Boughs are bent along their branch and folded like a roof, so a crown has
 * thickness from the side and from above.
 *
 * Every vertex then gets sky visibility measured through a voxel grid of the tree's own foliage: that is
 * what makes a crown dark inside and light on the outside.
 *
 * The far LOD is baked from these same meshes (albedo + frame-space normal + AO + depth).
 */
import * as THREE from "three";
import { TREE_ALBEDO } from "./glsl";

export interface TreeProto { name: string; geo: THREE.BufferGeometry; R: number; Rb: number; y0: number; y1: number; }
type V3 = [number, number, number];

/* ------------------------------------------------------------------ atlas */
/** uv rect [u0, v0, u1, v1] (v0 = tip, v1 = base) with real size in metres; `cx` is where the stem starts */
interface Spr { uv: [number, number, number, number]; w: number; h: number; }
const px = (x: number, y: number, w: number, h: number, mw: number, mh: number): Spr => ({ uv: [(x + 3) / 2048, (y + 3) / 2048, (x + w - 3) / 2048, (y + h - 3) / 2048], w: mw, h: mh });
const BOUGH = [px(0, 0, 640, 1024, 1.25, 2), px(640, 0, 640, 1024, 1.25, 2)];
const CURTAIN = [px(1280, 0, 768, 512, 1.5, 1), px(1280, 512, 768, 512, 1.5, 1)];
const PINE = [px(0, 1024, 560, 680, 0.95, 1.153), px(560, 1024, 560, 680, 0.95, 1.153), px(1120, 1024, 560, 680, 0.95, 1.153)];
const DEAD = px(1680, 1024, 368, 1024, 0.575, 1.6);
const LEADER = px(0, 1704, 400, 344, 0.7, 0.602);
const ROSE = [px(400, 1704, 344, 344, 0.72, 0.72), px(744, 1704, 344, 344, 0.72, 0.72)];

/* bark layers of the object array that really tile; layers 1 and 2 are UV-unwrapped trunk scans */
const BARK_SPRUCE = 0, BARK_PINE = 3, FOLIAGE = 255;

/* -------------------------------------------------------------- vector kit */
const TAU = Math.PI * 2;
const add = (a: V3, b: V3, k = 1): V3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
const scl = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const mixv = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const sat = (x: number) => Math.max(0, Math.min(1, x));
const UP: V3 = [0, 1, 0];

/** xorshift32, deterministic per prototype */
function rng(seed: number) {
  let s = (Math.imul(seed, 2654435761) >>> 0) || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

/** point and tangent on a polyline, t in 0..1 (extrapolates past the end) */
function along(p: V3[], t: number): [V3, V3] {
  const s = t * (p.length - 1), i = Math.max(0, Math.min(p.length - 2, Math.floor(s)));
  const d = add(p[i + 1], p[i], -1);
  return [add(p[i], d, s - i), norm(d)];
}

/** Growable buffers in the layout of TREE_V: position, normal.xyz + flex, uv, aux(ao, material, phase, tone) */
class MB {
  p: number[] = []; n: number[] = []; uv: number[] = []; ax: number[] = []; ix: number[] = [];
  /** foliage samples for the density grid: x, y, z, area */
  fol: number[] = [];
  get count() { return this.p.length / 3; }
  v(p: V3, n: V3, flex: number, u: number, w: number, ao: number, mat: number, ph: number, tone: number) {
    this.p.push(p[0], p[1], p[2]); this.n.push(n[0], n[1], n[2], flex); this.uv.push(u, w); this.ax.push(ao, mat / 255, ph, tone);
  }
}

interface TubeOpt { sides: number; mat: number; f0: number; f1: number; ph: number; tone?: (y: number) => number; rep?: number; }
/** Tapered bark tube with a transported frame (no twisting on crooked trunks) */
function tube(m: MB, pts: V3[], rad: (i: number, a: number) => number, o: TubeOpt) {
  const base = m.count, n = pts.length;
  let acc = 0, side: V3 | null = null;
  for (let i = 0; i < n; i++) {
    if (i) acc += Math.hypot(...add(pts[i], pts[i - 1], -1));
    const t = norm(add(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)], -1));
    if (!side) side = norm(cross(t, Math.abs(t[1]) < 0.9 ? UP : [1, 0, 0]));
    side = norm(add(side, t, -dot(side, t)));
    const s2 = cross(side, t), k01 = i / (n - 1);
    for (let k = 0; k <= o.sides; k++) {
      const a = (k / o.sides) * TAU, c = Math.cos(a), w = Math.sin(a);
      const d: V3 = [side[0] * c + s2[0] * w, side[1] * c + s2[1] * w, side[2] * c + s2[2] * w];
      m.v(add(pts[i], d, rad(i, k === o.sides ? 0 : a)), d, o.f0 + (o.f1 - o.f0) * k01, (k / o.sides) * (o.rep ?? 1), acc * 0.6, 1, o.mat, o.ph, o.tone ? o.tone(pts[i][1]) : 0);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < o.sides; k++) {
    const a = base + i * (o.sides + 1) + k, b = a + o.sides + 1;
    m.ix.push(a, b, a + 1, a + 1, b, b + 1);
  }
}

interface BoughOpt {
  spr: Spr; W: number; seg: number; fold: number; flip: boolean; f0: number; f1: number; ph: number; tone: number;
  /** crown-outward direction at a point: gives neighbouring boughs one coherent, soft volume shading */
  out: (p: V3) => V3; puff: number; up?: V3; mass?: number;
}
/** A spray bent along `path`, its edges lowered by `fold` so the cross-section is a shallow roof */
function bough(m: MB, path: V3[], o: BoughOpt) {
  const base = m.count, [u0, v0, u1, v1] = o.spr.uv, n = o.seg;
  let len = 0;
  for (let i = 1; i < path.length; i++) len += Math.hypot(...add(path[i], path[i - 1], -1));
  for (let i = 0; i <= n; i++) {
    const s = i / n, [p, t] = along(path, s);
    let side = cross(t, o.up ?? UP);
    if (Math.hypot(...side) < 0.05) side = cross(t, [1, 0, 0]);
    side = norm(side);
    const nn = norm(cross(side, t));
    for (let k = -1; k <= 1; k++) {
      const q = add(add(p, side, k * o.W * 0.5), nn, -Math.abs(k) * o.fold * o.W * 0.5);
      const card = norm(add(nn, side, k * (0.25 + o.fold)));
      const N = norm(mixv(card, o.out(q), o.puff));
      const kk = o.flip ? -k : k;
      m.v(q, N, o.f0 + (o.f1 - o.f0) * s, u0 + (u1 - u0) * (kk + 1) / 2, v1 + (v0 - v1) * s, 1, FOLIAGE, o.ph, o.tone);
    }
  }
  for (let i = 0; i < n; i++) for (let k = 0; k < 2; k++) {
    const a = base + i * 3 + k, b = a + 3;
    m.ix.push(a, b, a + 1, a + 1, b, b + 1);
  }
  const mass = (o.mass ?? 0.4) * len * o.W / 9;
  for (let i = 0; i < 3; i++) { const [p, t] = along(path, (i + 0.5) / 3), sd = norm(cross(t, o.up ?? [0.01, 1, 0])); for (let k = -1; k <= 1; k++) m.fol.push(...add(p, sd, k * o.W * 0.3), mass); }
}

/** Branchlets hanging below a branch: the "comb" of a mature Norway spruce */
function curtain(m: MB, path: V3[], s0: number, s1: number, H: number, spr: Spr, lean: number, o: Pick<BoughOpt, "ph" | "tone" | "out" | "f1" | "flip">) {
  const base = m.count, [u0, v0, u1, v1] = spr.uv, n = 2;
  for (let i = 0; i <= n; i++) {
    const s = i / n, [p, t] = along(path, s0 + (s1 - s0) * s), side = norm(cross(t, UP));
    for (let k = 0; k < 2; k++) {
      const q = add(add(p, [0, 0.03 - k * H, 0]), side, k * lean * H);
      const N = norm(add(add(scl(o.out(q), 0.8), UP, 0.25 - 0.25 * k), side, 0.3 * Math.sign(lean || 1)));
      m.v(q, N, o.f1 * (0.35 + 0.45 * k + 0.2 * s), o.flip ? u1 + (u0 - u1) * s : u0 + (u1 - u0) * s, k ? v1 : v0, 1, FOLIAGE, o.ph, o.tone);
    }
  }
  for (let i = 0; i < n; i++) { const a = base + i * 2; m.ix.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  for (const s of [0.25, 0.75]) { const [p] = along(path, s0 + (s1 - s0) * s); m.fol.push(p[0], p[1] - H * 0.4, p[2], 0.12 * H * 1.2); }
}

/* ------------------------------------------------------------- prototypes */
// Heights and radii match TREE_H / TREE_R in gen.ts (drone collision and tile clearance rely on them).
interface Spruce { t: "spruce"; name: string; seed: number; H: number; R: number; base: number; trunkR: number; gap: number; whorl: number; shape: number; hang: number; dead: number; sway: number; }
interface Pine { t: "pine"; name: string; seed: number; H: number; R: number; base: number; trunkR: number; n: number; flat: number; crook: number; fork: number; dead: number; orange: number; clump: number; }
const SPECS: (Spruce | Pine)[] = [
  { t: "spruce", name: "spruce_tall", seed: 1101, H: 18.9, R: 3.2, base: 0.09, trunkR: 0.19, gap: 0.08, whorl: 0.36, shape: 0.86, hang: 1, dead: 5, sway: 0.1 },
  { t: "spruce", name: "spruce_broad", seed: 2207, H: 14.0, R: 3.1, base: 0.03, trunkR: 0.165, gap: 0.05, whorl: 0.34, shape: 0.78, hang: 0.85, dead: 0, sway: 0.08 },
  { t: "spruce", name: "spruce_ragged", seed: 3313, H: 14.5, R: 3.3, base: 0.2, trunkR: 0.17, gap: 0.24, whorl: 0.4, shape: 0.62, hang: 1.1, dead: 12, sway: 0.2 },
  { t: "pine", name: "pine_tall", seed: 4421, H: 20.3, R: 4.2, base: 0.56, trunkR: 0.2, n: 52, flat: 0.75, crook: 0.22, fork: 0, dead: 9, orange: 1, clump: 0.84 },
  { t: "pine", name: "pine_mid", seed: 5501, H: 14.9, R: 3.7, base: 0.34, trunkR: 0.16, n: 56, flat: 0.3, crook: 0.12, fork: 0, dead: 8, orange: 0.8, clump: 0.8 },
  { t: "pine", name: "pine_old", seed: 6637, H: 17.5, R: 4.1, base: 0.46, trunkR: 0.2, n: 46, flat: 0.95, crook: 0.5, fork: 1, dead: 7, orange: 1, clump: 0.88 },
  { t: "spruce", name: "spruce_young", seed: 7741, H: 8.8, R: 2.35, base: 0.02, trunkR: 0.09, gap: 0.05, whorl: 0.3, shape: 0.92, hang: 0.35, dead: 0, sway: 0.06 },
  { t: "pine", name: "pine_young", seed: 8821, H: 7.8, R: 2.05, base: 0.12, trunkR: 0.085, n: 36, flat: 0.1, crook: 0.14, fork: 0, dead: 3, orange: 0.45, clump: 0.68 },
];

/** Trunk with a flared, lobed foot and surface roots that sink into the litter */
function trunk(m: MB, pts: V3[], r0: number, mat: number, ph: number, tone: (y: number) => number, rnd: () => number, topR: number, roots: number) {
  const n = pts.length - 1, a0 = rnd() * TAU, y0 = pts[0][1], H = pts[n][1] - y0;
  const lob = (a: number) => 0.55 + 0.45 * Math.cos(a * roots + a0);
  tube(m, pts, (i, a) => {
    const y = pts[i][1] - y0, t = y / H;
    const foot = Math.exp(-y / 0.34);
    return Math.max(topR, r0 * (1 - 0.72 * t - 0.26 * t * t) * (1 + foot * (0.35 + 0.75 * lob(a))) * (1 + 0.05 * Math.sin(a * 3 + y * 1.7)));
  }, { sides: 9, mat, f0: 0, f1: 0.05, ph, tone, rep: r0 > 0.12 ? 1 : 0.5 });
  for (let k = 0; k < roots; k++) {
    const a = (k * TAU - a0) / roots + (rnd() - 0.5) * 0.3, L = r0 * (3 + 2.6 * rnd()), c = Math.cos(a), s = Math.sin(a), b = (rnd() - 0.5) * 0.9;
    const P = (d: number, y: number): V3 => [Math.cos(a + b * d / L) * d, y, Math.sin(a + b * d / L) * d];
    void c; void s;
    tube(m, [P(r0 * 0.55, 0.2), P(L * 0.42, 0.03), P(L * 0.7, -0.05), P(L, -0.2)], (i) => r0 * [0.5, 0.4, 0.28, 0.12][i], { sides: 5, mat, f0: 0, f1: 0, ph, tone: () => 0, rep: 0.6 });
  }
}

function growSpruce(m: MB, sp: Spruce) {
  const rnd = rng(sp.seed), J = (a: number) => (rnd() * 2 - 1) * a, { H, R } = sp;
  const wx = J(sp.sway), wz = J(sp.sway), wp = rnd() * TAU;
  const axis = (y: number): V3 => { const t = Math.max(0, y / H); return [wx * Math.sin(t * 4.1 + wp) * t, y, wz * Math.sin(t * 3.3 + wp * 2) * t]; };
  const ys = [-0.3, -0.05, 0.15, 0.4, 0.8, 1.5];
  for (let y = 2.8; y < H - 0.5; y += 1.7) ys.push(y);
  ys.push(H - 0.25);
  trunk(m, ys.map(axis), sp.trunkR, BARK_SPRUCE, rnd(), () => 0, rnd, 0.012, 5);
  const out = (p: V3): V3 => { const a = axis(p[1]); return norm([p[0] - a[0], 0.55, p[2] - a[2]]); };

  // lopsided crown: neighbours, wind and snow never let a spruce be a cone
  const l1 = rnd() * TAU, l2 = rnd() * TAU, l3 = rnd() * TAU;
  const lop = (az: number, f: number) => 1 + 0.13 * Math.sin(az + l1 + f * 2.2) + 0.1 * Math.sin(az * 2 + l2 - f * 5) + 0.1 * Math.sin(f * 21 + l3 + az);
  const y0 = sp.base * H, span = H - 0.55 - y0;
  let y = y0, w = 0, az0 = rnd() * TAU;
  while (y < H - 0.6) {
    const f = (y - y0) / span, major = w % 2 === 0;
    az0 += 2.1 + J(0.5);
    const nb = major ? 5 + (rnd() < 0.45 ? 1 : 0) : 5;
    for (let b = 0; b < nb; b++) {
      if (rnd() < sp.gap * (1.25 - f)) continue;
      const az = az0 + (b / nb) * TAU + J(0.3), yb = y + J(0.16);
      const ramp = 0.72 + 0.28 * sat(f / 0.14);
      const L = Math.max(0.3, R * (0.05 + 0.95 * Math.pow(1 - f, sp.shape)) * ramp * lop(az, f) * (major ? 0.9 + rnd() * 0.2 : 0.55 + rnd() * 0.25));
      branch(az, yb, L, f);
    }
    y += sp.whorl * (0.72 + 0.28 * (1 - f)) * (0.82 + rnd() * 0.36);
    w++;
  }
  function branch(az: number, yb: number, L: number, f: number) {
    // young branches reach up, old ones sag and lift their tips again
    const e = -0.38 + 1.15 * Math.pow(f, 1.35) + J(0.1), sag = (0.24 * (1 - f) + 0.06) * (0.6 + 0.8 * rnd()), tip = (0.2 * (1 - f) + 0.05) * (0.5 + rnd()), bend = J(0.3);
    const o = axis(yb), P = (s: number): V3 => {
      const a = az + bend * s, r = L * s * Math.cos(Math.atan(e) * 0.8);
      return [o[0] + Math.cos(a) * r, Math.max(0.3 + 0.1 * s, yb + L * (e * s - sag * s * s + tip * s * s * s)), o[2] + Math.sin(a) * r];
    };
    const path = [0, 0.2, 0.4, 0.6, 0.8, 1].map(P), ph = rnd(), rb = 0.008 + 0.0085 * L, inner = L > 1.3 ? 0.12 - 0.06 * f : 0.05;
    if (L > 0.9) tube(m, [P(0), P(0.35), P(0.8)], (i) => rb * [1, 0.7, 0.25][i], { sides: 3, mat: BARK_SPRUCE, f0: 0.02, f1: 0.5, ph });
    const spr = BOUGH[rnd() < (sp.gap > 0.15 ? 0.3 : 0.55) ? 0 : 1], tone = rnd(), flip = rnd() < 0.5;
    const main = [0, 0.25, 0.5, 0.75, 1].map((s) => P(inner + (1.04 - inner) * s));
    const common = { ph, tone, out, flip };
    const wMain = Math.min(1.05, 0.32 + L * 0.36);
    bough(m, main, { ...common, spr, W: wMain, seg: L > 1.6 ? 3 : 2, fold: 0.34, f0: 0.12, f1: 0.55 + 0.12 * L, puff: 0.5 });
    // laterals: long branches are flat fans of several sprays, not a single feather
    if (L > 1.15) {
      const k = Math.min(7, Math.round(L * 1.95));
      for (let i = 0; i < k; i++) {
        const s = 0.24 + 0.58 * (i + 0.4 + rnd() * 0.4) / k, [q, t] = along(path, s), sd = i & 1 ? 1 : -1, side = norm(cross(t, UP));
        const a = 0.78 + J(0.2), ll = Math.min(1.7, (1 - s) * L * 0.62 + 0.42) * (0.8 + rnd() * 0.4);
        const d = norm([t[0] * Math.cos(a) + side[0] * sd * Math.sin(a), t[1] * 0.6 - 0.12 - 0.14 * (1 - f) + J(0.1), t[2] * Math.cos(a) + side[2] * sd * Math.sin(a)]);
        const q2 = add(add(q, d, ll * 0.55), [0, -0.02, 0]), q3 = add(add(q, d, ll), [0, -0.13 * ll * (1.2 - f), 0]);
        bough(m, [q, q2, q3], { ...common, flip: rnd() < 0.5, spr: BOUGH[rnd() < 0.5 ? 0 : 1], W: ll * 0.62, seg: ll > 0.9 ? 2 : 1, fold: 0.28, f0: 0.2 + 0.3 * s, f1: 0.75, puff: 0.5, tone: sat(tone + J(0.2)) });
      }
    }
    if (sp.hang > 0.3 && f < 0.82 && L > 0.8) {
      const h = Math.min(0.95, (0.3 + 0.2 * L) * sp.hang) * (0.8 + rnd() * 0.4) * (1 - 0.35 * f);
      curtain(m, path, inner, 0.98, Math.min(h, Math.max(0.15, yb - 0.3 * L)), CURTAIN[rnd() < 0.5 ? 0 : 1], J(0.25), { ...common, f1: 0.6 });
    }
  }
  // leader with this year's shoots
  const top = axis(H - 0.62);
  for (let k = 0; k < 3; k++) { const a = k * 1.047 + az0; bough(m, [top, add(top, [0, 0.31, 0]), add(top, [0, 0.62, 0])], { spr: LEADER, W: 0.6, seg: 1, fold: 0, flip: k === 1, f0: 0.3, f1: 0.5, ph: 0.2, tone: 0.7, out: () => UP, puff: 0.6, up: [Math.cos(a), 0, Math.sin(a)] }); }
  // shaded-out lower branches: bare, lichen-grey
  for (let k = 0; k < sp.dead; k++) deadBranch(m, axis(H * (0.06 + (sp.base + 0.06) * rnd()) + 0.6), rnd() * TAU, 0.9 + rnd() * 1.4, -0.25 + J(0.2), BARK_SPRUCE, rnd);
}

function deadBranch(m: MB, o: V3, az: number, L: number, e: number, mat: number, rnd: () => number) {
  const c = Math.cos(az), s = Math.sin(az), ph = rnd();
  const p: V3[] = [o, [o[0] + c * L * 0.5, o[1] + L * 0.5 * e, o[2] + s * L * 0.5], [o[0] + c * L, o[1] + L * (e - 0.12), o[2] + s * L]];
  tube(m, p, (i) => (0.008 + 0.006 * L) * [1, 0.7, 0.2][i], { sides: 3, mat, f0: 0, f1: 0.2, ph });
  if (L > 0.7) for (const r of [0, 1]) bough(m, [along(p, 0.15)[0], p[1], p[2]], { spr: DEAD, W: L * 0.36, seg: 1, fold: 0, flip: rnd() < 0.5, f0: 0.05, f1: 0.25, ph, tone: 0.5, out: () => UP, puff: 0.2, mass: 0.08, up: r ? [-s, 0.3, c] : UP });
}

function growPine(m: MB, sp: Pine) {
  const rnd = rng(sp.seed), J = (a: number) => (rnd() * 2 - 1) * a, { H, R } = sp;
  const c1 = rnd() * TAU, c2 = rnd() * TAU, lean = J(0.25) * sp.crook;
  const wander = (t: number): [number, number] => [sp.crook * (Math.sin(t * 5.2 + c1) - Math.sin(c1)) * t * 1.3 + lean * t, sp.crook * (Math.sin(t * 4.1 + c2) - Math.sin(c2)) * t * 1.3];
  const axis = (y: number): V3 => { const t = Math.max(0, y / H), q = wander(t); return [q[0], y, q[1]]; };
  // grey plated bark below, thin flaky orange bark above: the signature of Scots pine
  const tone = (y: number) => sp.orange * sat((y / H - 0.26) / 0.26);
  const ys = [-0.3, -0.05, 0.15, 0.4, 0.8, 1.5], topY = H - 0.9 * sp.clump;
  for (let y = 2.6; y < topY - 0.5; y += 1.15) ys.push(y);
  ys.push(topY);
  trunk(m, ys.map(axis), sp.trunkR, BARK_PINE, rnd(), tone, rnd, 0.022, 4);

  const y0 = sp.base * H, span = topY - y0, l1 = rnd() * TAU, l2 = rnd() * TAU;
  let az = rnd() * TAU;
  for (let i = 0; i < sp.n; i++) {
    const f = Math.pow((i + 0.5 + J(0.35)) / sp.n, 0.92);
    az += 2.39996 + J(0.45);
    // conical youth -> rounded maturity -> flat veteran crown
    const cone = Math.pow(1 - f, 0.75) * 0.92 + 0.08, dome = 0.5 + 0.5 * Math.sin(Math.PI * Math.min(1, 0.18 + f * 0.72));
    const lop = 1 + 0.2 * Math.sin(az + l1) + 0.14 * Math.sin(2 * az + l2 + f * 6);
    const L = Math.max(0.45, (R - 0.55 * sp.clump) * (cone + (dome - cone) * sp.flat) * lop * (0.6 + 0.42 * rnd()));
    const e = -0.06 + 0.2 * f + 0.55 * Math.pow(f, 2.5) + J(0.14);
    limb(axis(y0 + span * f), az, L, e, f);
  }
  if (sp.fork) { const o = axis(H * 0.6); limb(o, 0.8, R * 0.62, 1.1, 0.75); limb(axis(H * 0.68), 3.9, R * 0.55, 0.95, 0.8); }
  for (let k = 0; k < 4; k++) clump(axis(topY - 0.2 * k), norm([J(0.7), 1, J(0.7)]), sp.clump * 0.95, axis(topY - 1.2), 0.85);
  for (let k = 0; k < sp.dead; k++) deadBranch(m, axis(H * sp.base * (0.4 + 0.62 * rnd())), rnd() * TAU, 0.3 + rnd() * rnd() * 1.8, J(0.25), BARK_PINE, rnd);

  /** crooked limb that forks into a few laterals, each carrying cushions of needles */
  function limb(o: V3, a0: number, L: number, e: number, f: number) {
    const p: V3[] = [o], N = 6, ph = rnd();
    let a = a0, el = e;
    for (let i = 0; i < N; i++) {
      a += J(0.3); el += J(0.16) + (i > 2 ? 0.1 : -0.035);
      const ce = Math.cos(el);
      p.push(add(p[i], [Math.cos(a) * ce, Math.sin(el), Math.sin(a) * ce], L / N));
    }
    const rb = 0.012 + 0.0125 * L, tn = () => sp.orange * 0.8;
    tube(m, [p[0], p[1], p[2], p[4], p[6]], (i) => rb * [1.15, 0.85, 0.66, 0.38, 0.14][i], { sides: 5, mat: BARK_PINE, f0: 0, f1: 0.45, ph, tone: tn });
    const core = add(along(p, 0.6)[0], [0, -0.45, 0]);
    const k = Math.max(2, Math.round(L * 1.9));
    for (let i = 0; i < k; i++) {
      const s = 0.3 + 0.62 * (i + 0.2 + rnd() * 0.6) / k, [q, t] = along(p, s), sd = i & 1 ? 1 : -1, side = norm(cross(t, UP));
      const an = 0.72 + J(0.3), ll = (0.3 + (1 - s) * L * 0.42) * (0.75 + rnd() * 0.5);
      const d = norm([t[0] * Math.cos(an) + side[0] * sd * Math.sin(an), t[1] * 0.5 + 0.2 + J(0.2), t[2] * Math.cos(an) + side[2] * sd * Math.sin(an)]);
      const q2 = add(q, d, ll);
      if (ll > 0.35) tube(m, [q, add(add(q, d, ll * 0.5), [0, -0.03, 0]), q2], (j) => rb * 0.45 * [1, 0.7, 0.35][j], { sides: 3, mat: BARK_PINE, f0: 0.2, f1: 0.5, ph, tone: tn });
      clump(add(q2, d, -0.3 * sp.clump), norm(add(d, UP, 0.35)), sp.clump * (0.82 + rnd() * 0.3), core, f);
      if (ll > 0.75) clump(along([q, q2], 0.35)[0], norm(add(scl(d, 0.6), [J(0.6), 0.7, J(0.6)])), sp.clump * 0.75, core, f);
    }
    const [e1, t1] = along(p, 0.94);
    clump(add(e1, t1, -0.35), norm(add(t1, UP, 0.3)), sp.clump * (0.95 + rnd() * 0.2), core, f);
    clump(e1, norm(add(t1, [J(0.7), 0.8, J(0.7)])), sp.clump * 0.8, core, f);
  }
  /** cushion of shoots: two crossed sprays plus a rosette facing the light, shaded as one soft body */
  function clump(o: V3, d: V3, size: number, core: V3, f: number) {
    const ph = rnd(), tone = rnd(), L = size * 1.08, c = add(o, d, L * 0.35), roll = rnd() * Math.PI;
    const out = (p: V3): V3 => norm(add(add(norm(add(p, c, -0.9)), norm(add(p, core, -1)), 0.9), UP, 0.35));
    const sx = norm(cross(d, Math.abs(d[1]) < 0.95 ? UP : [1, 0, 0])), sy = cross(sx, d);
    const tip = add(add(o, d, L), [0, 0.06 * size, 0]);
    for (let k = 0; k < 2; k++) {
      const a = (k ? 1.35 : 0) + (k ? J(0.35) : (roll - 1.57) * 0.35), up: V3 = add(scl(sy, Math.cos(a)), sx, Math.sin(a));
      bough(m, [o, add(o, d, L * 0.52), tip], { spr: PINE[(rnd() * 3) | 0], W: L * 0.7, seg: 1, fold: k ? 0.1 : 0.3, flip: rnd() < 0.5, f0: 0.3, f1: 0.65 + 0.2 * f, ph, tone, out, puff: 0.68, up, mass: 0.34 });
    }
    const rn = norm(add(add(d, UP, 0.75), [J(0.35), 0, J(0.35)])), ra = norm(cross(rn, [Math.cos(roll), 0.2, Math.sin(roll)])), rs = size * 0.5, rc = add(o, d, L * (0.5 + 0.2 * rnd()));
    bough(m, [add(rc, ra, -rs), rc, add(rc, ra, rs)], { spr: ROSE[rnd() < 0.5 ? 0 : 1], W: rs * 2, seg: 1, fold: 0.12, flip: rnd() < 0.5, f0: 0.6, f1: 0.6, ph, tone, out, puff: 0.68, up: rn, mass: 0.25 });
  }
}

/** Sky visibility through the crown's own foliage, written to aux.x */
function skyVisibility(m: MB, H: number, pine: boolean) {
  const C = 0.42, Rm = 6, nx = Math.ceil(2 * Rm / C), ny = Math.ceil((H + 2) / C), g = new Float32Array(nx * nx * ny);
  const at = (x: number, y: number, z: number) => { const i = Math.floor((x + Rm) / C), j = Math.floor((y + 0.5) / C), k = Math.floor((z + Rm) / C); return i < 0 || k < 0 || i >= nx || k >= nx || j < 0 || j >= ny ? -1 : (j * nx + k) * nx + i; };
  for (let i = 0; i < m.fol.length; i += 4) { const q = at(m.fol[i], m.fol[i + 1], m.fol[i + 2]); if (q >= 0) g[q] += m.fol[i + 3] / (C * C * C); }
  const dirs: [V3, number][] = [[UP, 1.5]];
  for (let k = 0; k < 6; k++) dirs.push([norm([Math.cos(k * 1.047), 1.1, Math.sin(k * 1.047)]), 1.1]);
  for (let k = 0; k < 6; k++) dirs.push([norm([Math.cos(k * 1.047 + 0.5), 0.18, Math.sin(k * 1.047 + 0.5)]), 0.75]);
  let W = 0;
  for (const d of dirs) W += d[1];
  const n = m.count, kExt = pine ? 0.4 : 0.36;
  for (let v = 0; v < n; v++) {
    const x = m.p[v * 3], y = m.p[v * 3 + 1], z = m.p[v * 3 + 2], bark = m.ax[v * 4 + 1] < 0.9;
    let s = 0;
    for (const [d, w] of dirs) {
      let od = 0;
      for (let t = 0.35; t < 5; t += C) { const q = at(x + d[0] * t, y + d[1] * t, z + d[2] * t); if (q >= 0) od += g[q]; }
      s += w * Math.exp(-od * C * kExt);
    }
    const a = s / W;
    m.ax[v * 4] = bark ? Math.max(0.12, a * (0.55 + 0.45 * sat((y + 0.1) / 0.9))) : Math.max(0.1, Math.pow(a, 0.85));
  }
}

function build(sp: Spruce | Pine): TreeProto {
  const m = new MB();
  if (sp.t === "spruce") growSpruce(m, sp); else growPine(m, sp);
  skyVisibility(m, sp.H, sp.t === "pine");
  let R2 = 0, Rb = 0, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < m.p.length; i += 3) {
    const x = m.p[i], y = m.p[i + 1], z = m.p[i + 2];
    R2 = Math.max(R2, x * x + z * z); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const R = Math.sqrt(R2) * 1.03; // margin keeps neighbouring impostor frames from bleeding in the mips
  Rb = Math.hypot(R, (y1 - y0) / 2);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(m.p, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(m.n, 4));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(m.uv, 2));
  geo.setAttribute("aux", new THREE.Float32BufferAttribute(m.ax, 4));
  geo.setIndex(m.ix);
  geo.computeBoundingSphere();
  return { name: sp.name, geo, R, Rb, y0: y0 - 0.12, y1: y1 + 0.12 };
}

/** Builds the eight prototypes (index = tree type used by treeTile in gen.ts) */
export const makeTreeProtos = (): TreeProto[] => SPECS.map(build);

/* ------------------------------------------------------------ impostor bake */

const GRID = 8, FW = 128, FH = 256, SS = 2; // 8x8 view directions per type, 128x256 texels each, supersampled
const BAKE_V = /* glsl */ `precision highp float;
uniform vec3 uCe,uRi,uUi,uDd; uniform float uR,uHi,uDp;
in vec3 position; in vec4 normal; in vec2 uv; in vec4 aux;
out vec2 vU; out vec4 vX; out vec3 vN,vQ; out float vD;
void main(){
  vec3 p=position-uCe;float d=dot(p,uDd);
  gl_Position=vec4(dot(p,uRi)/uR,-dot(p,uUi)*2./uHi,-d/uDp,1.);
  vU=uv;vX=aux;vN=normal.xyz;vQ=p;vD=d;
}`;
/** pass 0: albedo + coverage. pass 1: frame-space normal.xy, sky visibility, depth (0 = empty) */
const BAKE_F = /* glsl */ `precision highp float; precision highp int; precision highp sampler2D; precision highp sampler2DArray;
uniform sampler2D uCC; uniform sampler2DArray uOC; uniform vec3 uRi,uUi,uDd,uCe; uniform float uRb,uH; uniform int uPass;
in vec2 vU; in vec4 vX; in vec3 vN,vQ; in float vD; out vec4 o; ${TREE_ALBEDO}
void main(){
  float L=floor(vX.y*255.+.5);vec3 al,gn=normalize(cross(dFdx(vQ),dFdy(vQ)));
  if(L>200.){vec4 t=texture(uCC,vU);if(needleA(t.a,vU,gn,uDd)<.42)discard;al=needleC(t.rgb,vX.w);}
  else al=barkC(texture(uOC,vec3(vU,L)).rgb,vX.w,clamp((vQ.y+uCe.y)/uH,0.,1.));
  if(uPass==0){o=vec4(pow(max(al,vec3(0.)),vec3(.4545)),1.);return;}
  vec3 n=normalize(vN);n=normalize(n-uDd*min(0.,dot(n,uDd)));
  o=vec4(dot(n,uRi)*.5+.5,dot(n,uUi)*.5+.5,vX.x,clamp(vD/(2.*uRb)+.5,.02,1.));
}`;
const RESOLVE_V = /* glsl */ `precision highp float; in vec3 position; void main(){gl_Position=vec4(position.xy,0.,1.);}`;
/** Coverage-weighted downsample. Empty texels borrow from their surroundings so filtering never pulls in a halo */
const RESOLVE_F = /* glsl */ `precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uS; uniform int uK,uPass; uniform ivec2 uFr; out vec4 o;
void main(){
  ivec2 p=ivec2(gl_FragCoord.xy)*uK,c0=(p/uFr)*uFr,c1=c0+uFr-1;vec4 s=vec4(0.);float n=0.;
  for(int y=0;y<uK;y++)for(int x=0;x<uK;x++){vec4 t=texelFetch(uS,p+ivec2(x,y),0);if(t.a>.004){s+=uPass==0?vec4(pow(t.rgb,vec3(2.2)),1.):t;n+=1.;}}
  float cov=n/float(uK*uK);
  for(int r=1;r<5&&n<.5;r++)for(int y=-2;y<=2;y++)for(int x=-2;x<=2;x++){vec4 t=texelFetch(uS,clamp(p+ivec2(x,y)*r*3,c0,c1),0);if(t.a>.004){s+=uPass==0?vec4(pow(t.rgb,vec3(2.2)),1.):t;n+=1.;}}
  if(uPass==0)o=n>.5?vec4(pow(s.rgb/n,vec3(.4545)),cov):vec4(.24,.29,.2,0.);
  else o=n>.5?s/n:vec4(.5,.5,.8,.5);
}`;

/**
 * Renders every prototype from 64 directions into an albedo atlas and a normal/AO/depth atlas.
 * Frame mapping is the hemi-octahedral one used by IMP_V in glsl.ts.
 */
export function bakeTreeImpostors(r: THREE.WebGLRenderer, protos: TreeProto[], foliage: THREE.Texture, bark: THREE.Texture): { color: THREE.DataArrayTexture; normal: THREE.DataArrayTexture } {
  const N = protos.length, CW = FW * GRID, CH = FH * GRID, NW = CW / 2, NH = CH / 2;
  const colorAll = new Uint8Array(CW * CH * 4 * N), normAll = new Uint8Array(NW * NH * 4 * N);
  const mkRT = (w: number, h: number, depth: boolean) => new THREE.WebGLRenderTarget(w, h, { depthBuffer: depth, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const big = mkRT(CW * SS, CH * SS, true), outC = mkRT(CW, CH, false), outN = mkRT(NW, NH, false);
  const v3 = () => ({ value: new THREE.Vector3() });
  const uni = {
    uCe: v3(), uRi: v3(), uUi: v3(), uDd: v3(), uR: { value: 1 }, uHi: { value: 1 }, uDp: { value: 40 }, uRb: { value: 1 }, uH: { value: 1 },
    uPass: { value: 0 }, uCC: { value: foliage }, uOC: { value: bark },
  };
  const mat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: BAKE_V, fragmentShader: BAKE_F, uniforms: uni, side: THREE.DoubleSide });
  const ru = { uS: { value: big.texture }, uK: { value: SS }, uPass: { value: 0 }, uFr: { value: new THREE.Vector2(FW * SS, FH * SS) } };
  const rmat = new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: RESOLVE_V, fragmentShader: RESOLVE_F, uniforms: ru, depthTest: false, depthWrite: false });
  const tri = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const mesh = new THREE.Mesh(protos[0].geo, mat), full = new THREE.Mesh(tri, rmat);
  mesh.frustumCulled = full.frustumCulled = false;
  const scene = new THREE.Scene(), post = new THREE.Scene();
  scene.add(mesh); post.add(full);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
  r.setClearColor(0x000000, 0);

  for (let t = 0; t < N; t++) {
    const p = protos[t], H = p.y1 - p.y0;
    mesh.geometry = p.geo;
    uni.uCe.value.set(0, (p.y0 + p.y1) / 2, 0);
    uni.uR.value = p.R; uni.uRb.value = p.Rb; uni.uH.value = p.y1;
    for (let pass = 0; pass < 2; pass++) {
      uni.uPass.value = pass;
      big.scissorTest = false;
      big.viewport.set(0, 0, big.width, big.height);
      r.setRenderTarget(big);
      r.clear(true, true, false);
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        const ex = (i / 7) * 2 - 1, ey = (j / 7) * 2 - 1, qx = (ex + ey) * 0.5, qy = (ex - ey) * 0.5;
        const d = norm([qx, 1 - Math.abs(qx) - Math.abs(qy), qy]), ri = norm([d[2], 0, -d[0]]), ui = cross(d, ri);
        uni.uRi.value.set(...ri); uni.uUi.value.set(...ui); uni.uDd.value.set(...d);
        uni.uHi.value = H * Math.sqrt(Math.max(0, 1 - d[1] * d[1])) + 2 * p.R * d[1];
        big.viewport.set(i * FW * SS, j * FH * SS, FW * SS, FH * SS);
        big.scissor.copy(big.viewport);
        big.scissorTest = true;
        r.setRenderTarget(big);
        r.render(scene, cam);
      }
      const o = pass ? outN : outC, n4 = o.width * o.height * 4;
      ru.uPass.value = pass; ru.uK.value = pass ? SS * 2 : SS;
      r.setRenderTarget(o);
      r.render(post, cam);
      r.readRenderTargetPixels(o, 0, 0, o.width, o.height, (pass ? normAll : colorAll).subarray(t * n4, (t + 1) * n4));
    }
  }
  r.setRenderTarget(null);
  r.setClearColor(prevClear, prevAlpha);
  r.setScissorTest(false);
  big.dispose(); outC.dispose(); outN.dispose(); mat.dispose(); rmat.dispose(); tri.dispose();

  const mkArr = (data: Uint8Array, w: number, h: number) => {
    const tx = new THREE.DataArrayTexture(data, w, h, N);
    tx.format = THREE.RGBAFormat; tx.type = THREE.UnsignedByteType;
    tx.wrapS = tx.wrapT = THREE.ClampToEdgeWrapping;
    tx.minFilter = THREE.LinearMipmapLinearFilter; tx.magFilter = THREE.LinearFilter;
    tx.generateMipmaps = true; tx.anisotropy = 4; tx.needsUpdate = true;
    return tx;
  };
  return { color: mkArr(colorAll, CW, CH), normal: mkArr(normAll, NW, NH) };
}

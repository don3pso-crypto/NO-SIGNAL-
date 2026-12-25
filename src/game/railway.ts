/**
 * Железнодорожная инфраструктура NO SIGNAL (пути, мосты, станции, платформы, вокзалы, вагоны, сигналы, тех. сооружения).
 * Колея 1520 мм (1.524 м), габариты вагонов близки к реальным (плацкарт 20.6×3.0 м, пол высотой ~1.2 м над ребордами).
 * Материалы STR_F: 48 зелёный пассажирский вагон, 49 красный вагон (пасс. бордовый), 56 рельс, 57 щебень, 58 шпалы,
 * 59 вагон ржаво-красный крытый, 60 ржавое железо, 61 обшивка салона, 62 тёмно-синий вагон, 63 мостовая балка, 64 жёлтая линия,
 * 65 кремовая масляная краска стен, 66 багровый/жёлтый щит.
 */
import { B, type Mesh, type Coll } from "./build";
import {
  railX, railH, railTrackY, natural, newSmp, heightAt, rng, lerp, clamp,
  stationSlot, ST_SPAN, RAIL_GAUGE, RAIL_H_ABOVE, type Station,
} from "./gen";

const M_PLANK = 32, M_PAINT_BLUE = 34, M_PAINT_GREEN = 35, M_TRIM = 37;
const M_DARK_WOOD = 44, M_IRON_RUST = 54, M_PLASTER = 12, M_BRICK = 13, M_CONC = 9, M_CONC_WALL = 10, M_FLOOR = 14, M_IRON_CORR = 15;
const M_COACH_GREEN = 48, M_RAIL = 56, M_BALLAST = 57, M_SLEEPER = 58, M_BOX_RED = 59, M_BOX_BLUE = 62, M_GONDOLA_RUST = 60, M_COACH_IN = 61, M_GIRDER = 63, M_YEL = 64, M_CREAM = 65;

type Pt3 = number[]; // [x, y, z]

function q(b: B, p0: Pt3, p1: Pt3, p2: Pt3, p3: Pt3, mat: number, ao = 220, nrm?: number[]) {
  let nx: number, ny: number, nz: number;
  if (nrm) { nx = nrm[0]; ny = nrm[1]; nz = nrm[2]; }
  else {
    const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
    const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
    nx = uy * vz - uz * vy; ny = uz * vx - ux * vz; nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  }
  b.quad(p0, [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]], [p3[0] - p0[0], p3[1] - p0[1], p3[2] - p0[2]], 1, 1, [nx, ny, nz], mat, ao);
  void p2;
}

function wBox(b: B, isZ: boolean, fixed: number, t: number, u0: number, u1: number, y0: number, y1: number, mat: number, fl = 3, topMat = mat) {
  if (u1 - u0 < 0.03 || y1 - y0 < 0.03) return;
  if (isZ) b.box(u0, y0, fixed - t / 2, u1, y1, fixed + t / 2, mat, fl, topMat, 6);
  else b.box(fixed - t / 2, y0, u0, fixed + t / 2, y1, u1, mat, fl, topMat, 6);
}

/** openWall along interval [u0, u1] with wall vertical span [wallY0, wallY1]; openings use absolute local y in same frame */
function openWallY(b: B, isZ: boolean, fixed: number, t: number, u0: number, u1: number, wallY0: number, wallY1: number, ops: { a: number; b: number; y0: number; y1: number }[], mat: number, fl = 3) {
  const sorted = [...ops].sort((p, r) => p.a - r.a);
  let cur = u0;
  for (const o of sorted) {
    const a = Math.max(u0, o.a), bb = Math.min(u1, o.b);
    if (bb <= a) continue;
    if (a > cur) wBox(b, isZ, fixed, t, cur, a, wallY0, wallY1, mat, fl);
    if (o.y0 > wallY0 + 0.02) wBox(b, isZ, fixed, t, a, bb, wallY0, Math.min(wallY1, o.y0), mat, fl);
    if (o.y1 < wallY1 - 0.02) wBox(b, isZ, fixed, t, a, bb, Math.max(wallY0, o.y1), wallY1, mat, fl);
    cur = Math.max(cur, bb);
  }
  if (u1 > cur) wBox(b, isZ, fixed, t, cur, u1, wallY0, wallY1, mat, fl);
}

/** Oriented rectangular prism emitted in WORLD coordinates (centre wx,wz at yBottom..yBottom+h) */
function boxW(b: B, wx: number, yBottom: number, wz: number, sizeU: number, h: number, sizeV: number, yaw: number, mat: number, flCol?: { coll: Coll[]; minYOff: number; maxYOff: number }) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  // Three.js rotation.y maps local (u, n) to world (u*c + n*s, -u*s + n*c)
  const P = (u: number, v: number, n: number): Pt3 => [wx + u * c + n * s, yBottom + v, wz - u * s + n * c];
  const hu = sizeU / 2, hv = sizeV / 2;
  const nU = [c, 0, -s], nN = [s, 0, c];
  q(b, P(-hu, 0, -hv), P(hu, 0, -hv), P(hu, h, -hv), P(-hu, h, -hv), mat, 212, [-nN[0], 0, -nN[2]]);
  q(b, P(hu, 0, hv), P(-hu, 0, hv), P(-hu, h, hv), P(hu, h, hv), mat, 215, nN);
  q(b, P(-hu, 0, hv), P(-hu, 0, -hv), P(-hu, h, -hv), P(-hu, h, hv), mat, 210, [-nU[0], 0, -nU[2]]);
  q(b, P(hu, 0, -hv), P(hu, 0, hv), P(hu, h, hv), P(hu, h, -hv), mat, 210, nU);
  q(b, P(-hu, h, hv), P(-hu, h, -hv), P(hu, h, -hv), P(hu, h, hv), mat, 228, [0, 1, 0]);
  if (flCol) flCol.coll.push({ x: wx, y: yBottom, z: wz, c, s, r: Math.hypot(sizeU, sizeV, h) + 1, b: new Float32Array([-hu, 0, -hv, hu, h, hv]) });
}

/** Merge sub-builder in piece-local frame into dst in piece WORLD frame (wx, wy, wz, worldYaw) */
function mergeWorld(dst: B, src: B, wx: number, wy: number, wz: number, yaw: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw), v0 = dst.p.length / 3, np = src.p.length / 3;
  for (let i = 0; i < np; i++) {
    const lx = src.p[i * 3], ly = src.p[i * 3 + 1], lz = src.p[i * 3 + 2];
    dst.p.push(wx + lx * c + lz * s, wy + ly, wz - lx * s + lz * c);
    const nx = src.n[i * 4] / 127, ny = src.n[i * 4 + 1] / 127, nz = src.n[i * 4 + 2] / 127;
    dst.n.push(Math.round((nx * c + nz * s) * 127), Math.round(ny * 127), Math.round((-nx * s + nz * c) * 127), 0);
    dst.a.push(src.a[i * 4], src.a[i * 4 + 1], src.a[i * 4 + 2], src.a[i * 4 + 3]);
  }
  for (let k = 0; k < src.i.length; k++) dst.i.push(src.i[k] + v0);
}

function pieceColl(srcB: B, wx: number, wy: number, wz: number, worldYaw: number, extraR = 3): Coll | null {
  if (!srcB.col.length) return null;
  let r = extraR;
  const b = srcB.col;
  for (let i = 0; i < b.length; i += 6) r = Math.max(r, Math.hypot(Math.max(-b[i], b[i + 3]), Math.max(-b[i + 1], b[i + 4]), Math.max(-b[i + 2], b[i + 5])));
  return { x: wx, y: wy, z: wz, c: Math.cos(worldYaw), s: Math.sin(worldYaw), r, b: new Float32Array(b) };
}

function rotBoxLocal(b: B, cx: number, yb: number, cz: number, w: number, h: number, d: number, yaw: number, mat: number) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const P = (u: number, v: number, n: number): Pt3 => [cx + u * c + n * s, yb + v, cz - u * s + n * c];
  const hu = w / 2, hv = d / 2;
  q(b, P(-hu, 0, -hv), P(hu, 0, -hv), P(hu, h, -hv), P(-hu, h, -hv), mat, 210);
  q(b, P(hu, 0, hv), P(-hu, 0, hv), P(-hu, h, hv), P(hu, h, hv), mat, 215);
  q(b, P(-hu, 0, hv), P(-hu, 0, -hv), P(-hu, h, -hv), P(-hu, h, hv), mat, 210);
  q(b, P(hu, 0, -hv), P(hu, 0, hv), P(hu, h, hv), P(hu, h, -hv), mat, 210);
  q(b, P(-hu, h, hv), P(-hu, h, -hv), P(hu, h, -hv), P(hu, h, hv), mat, 220);
}

/* =================================================== TRACK DRAWING (works in world coords on b, shifted later) */

function trackSegment(b: B, p0: number[], p1: number[], ballastBottomLocalOffset = -0.2, ballastTopOffset = 0.26, sleeperTopOffset = 0.44, railCenterOffset = 0.505) {
  const dx = p1[0] - p0[0], dz = p1[2] - p0[2], L = Math.hypot(dx, dz);
  if (L < 1e-3) return;
  const px = dz / L, pz = -dx / L; // lateral unit perpendicular to track
  const y0 = p0[1], y1 = p1[1];
  // Rails (two parallel rails 1.524 m gauge, top at +0.57 above yBase)
  const halfG = RAIL_GAUGE / 2;
  for (const sg of [-1, 1]) {
    const ax = p0[0] + px * sg * halfG, az = p0[2] + pz * sg * halfG;
    const bx = p1[0] + px * sg * halfG, bz = p1[2] + pz * sg * halfG;
    b.beam(ax, y0 + railCenterOffset, az, bx, y1 + railCenterOffset, bz, 0.07, M_RAIL, 0.13, 215);
  }
  // Sleeper quad strip top along segment handled by drawSleepers per whole run for uniform spacing
  void ballastBottomLocalOffset; void ballastTopOffset; void sleeperTopOffset;
}

function ballastRun(b: B, pts: number[][]) {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], c = pts[i + 1];
    const dx = c[0] - a[0], dz = c[2] - a[2], L = Math.hypot(dx, dz);
    if (L < 1e-3) continue;
    const px = dz / L, pz = -dx / L, y0 = a[1], y1 = c[1];
    const bAL = [a[0] - px * 2.15, y0 - 0.25, a[2] - pz * 2.15], bAR = [a[0] + px * 2.15, y0 - 0.25, a[2] + pz * 2.15];
    const bBL = [c[0] - px * 2.15, y1 - 0.25, c[2] - pz * 2.15], bBR = [c[0] + px * 2.15, y1 - 0.25, c[2] + pz * 2.15];
    const tAL = [a[0] - px * 1.62, y0 + 0.26, a[2] - pz * 1.62], tAR = [a[0] + px * 1.62, y0 + 0.26, a[2] + pz * 1.62];
    const tBL = [c[0] - px * 1.62, y1 + 0.26, c[2] - pz * 1.62], tBR = [c[0] + px * 1.62, y1 + 0.26, c[2] + pz * 1.62];
    q(b, tAL, tBL, tBR, tAR, M_BALLAST, 226);
    q(b, bAL, bBL, tBL, tAL, M_BALLAST, 205);
    q(b, tAR, tBR, bBR, bAR, M_BALLAST, 205);
  }
}

function sleepersRun(b: B, pts: number[][], step = 0.63, offsetY = 0.36, carryInit = 0.3) {
  let carry = carryInit;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], c = pts[i + 1];
    const dx = c[0] - a[0], dz = c[2] - a[2], segL = Math.hypot(dx, dz);
    if (segL < 1e-4) continue;
    const px = dz / segL, pz = -dx / segL;
    let dist = carry;
    while (dist < segL) {
      const t = dist / segL;
      const x = lerp(a[0], c[0], t), z = lerp(a[2], c[2], t), y = lerp(a[1], c[1], t) + offsetY;
      b.beam(x - px * 1.28, y, z - pz * 1.28, x + px * 1.28, y, z + pz * 1.28, 0.23, M_SLEEPER, 0.16, 210);
      dist += step;
    }
    carry = dist - segL;
  }
}

function trackRun(b: B, pts: number[][], withBallast = true) {
  if (pts.length < 2) return;
  if (withBallast) ballastRun(b, pts);
  sleepersRun(b, pts, 0.63, 0.36, 0.28);
  for (let i = 0; i < pts.length - 1; i++) trackSegment(b, pts[i], pts[i + 1]);
}

function trackColliders(coll: Coll[], pts: number[][]) {
  for (let i = 0; i < pts.length - 1; i += 3) {
    const a = pts[i], c = pts[Math.min(pts.length - 1, i + 3)];
    const mx = (a[0] + c[0]) * 0.5, mz = (a[2] + c[2]) * 0.5, my = (a[1] + c[1]) * 0.5;
    const yw = Math.atan2(c[0] - a[0], c[2] - a[2]);
    const l2 = Math.hypot(c[0] - a[0], c[2] - a[2]) * 0.55 + 0.6;
    coll.push({ x: mx, y: my, z: mz, c: Math.cos(yw), s: Math.sin(yw), r: l2 + 5, b: new Float32Array([-2.15, -5.0, -l2, 2.15, 0.46, l2]) });
  }
}

/* =================================================== RAIL TILE (tracks on embankment + bridges + signals) */

export function buildRailTile(k: number, t: number): { mesh: Mesh; coll: Coll[]; x: number; y: number; z: number; yaw: number } | null {
  const Z0 = t * 64, zMid = Z0 + 32;
  const stL = stationsOnLine(k, Z0, Z0 + 64);
  const nSmp = newSmp();

  const bWorld = new B(), coll: Coll[] = [];
  const inYard = (wx: number, wz: number) => {
    for (const st of stL) {
      const dx = wx - st.x, dz = wz - st.z, lz = dx * st.s + dz * st.c;
      if (Math.abs(lz) < st.halfFlat) return true;
    }
    return false;
  };

  // Build continuous non-null runs of points along track (world coords)
  let run: number[][] = [];
  const runs: number[][][] = [];
  for (let wz = Z0 - 2; wz <= Z0 + 66.001; wz += 2) {
    const wx = railX(k, wz);
    if (inYard(wx, wz)) { if (run.length > 1) runs.push(run); run = []; continue; }
    run.push([wx, 0, wz]);
  }
  if (run.length > 1) runs.push(run);

  // Separate bridge runs (design railH well above ground) from normal embankment runs
  for (const r of runs) {
    let eRun: number[][] = [], bRun: number[][] = [];
    const flush = () => {
      if (eRun.length > 1) { trackRun(bWorld, eRun, true); trackColliders(coll, eRun); }
      if (bRun.length > 1) buildBridgeTrack(bWorld, coll, bRun, k);
      eRun = []; bRun = [];
    };
    for (const p of r) {
      const wx = p[0], wz = p[2], dY = railTrackY(k, wz);
      const natH = natural(wx, wz, nSmp).h;
      const isBr = (dY - natH) > 5.1;
      p[1] = isBr ? dY : dY; // embankment top grade height = railH (terrain leveled to railH on non-bridge!)
      if (isBr) { if (eRun.length > 1) { trackRun(bWorld, eRun, true); trackColliders(coll, eRun); eRun = []; } bRun.push(p); }
      else { if (bRun.length > 1) { buildBridgeTrack(bWorld, coll, bRun, k); bRun = []; } eRun.push(p); }
    }
    flush();
  }

  // Signal posts every ~128 m along rails (on embankment outside tracks) and concrete kilometre posts every ~100 m
  const qSig0 = Math.ceil(Z0 / 128), qSig1 = Math.floor((Z0 + 64) / 128);
  for (let qs = qSig0; qs <= qSig1; qs++) {
    const wz = qs * 128 + 17;
    const wx = railX(k, wz), nS = natural(wx, wz, nSmp);
    if (nS.rbr > 0.05 || inYard(wx, wz)) continue;
    const s = (railX(k, wz + 3) - railX(k, wz - 3)) / 6, len = Math.sqrt(1 + s * s), px = 1 / len, pz = -s / len;
    const side = qs % 2 === 0 ? 1 : -1;
    const pxW = wx + px * side * 4.8, pzW = wz + pz * side * 4.8;
    const gy = heightAt(pxW, pzW);
    const sb = new B();
    sb.box(-0.35, -1.5, -0.35, 0.35, 0.45, 0.35, M_PLASTER, 3, M_CONC, 4); // concrete footing
    sb.beam(0, 0.3, 0, 0, 7.4, 0, 0.22, M_IRON_RUST, 0.22, 205); // signal mast
    sb.box(-0.26, 5.5, -0.2, 0.26, 7.15, 0.24, M_IRON_RUST, 0, M_IRON_RUST); // signal head housing
    sb.box(-0.13, 6.45, -0.24, 0.13, 6.72, -0.2, M_BOX_RED, 0); // red lens (unlit rusty glass)
    sb.box(-0.13, 5.8, -0.24, 0.13, 6.07, -0.2, M_DARK_WOOD, 0); // lower lens dark
    // small ladder rungs on mast side
    for (let r = 0; r < 14; r++) sb.beam(0.12, 0.6 + r * 0.45, 0.2, 0.12, 0.6 + r * 0.45, 0.5, 0.03, M_IRON_RUST, 0.03, 200);
    mergeWorld(bWorld, sb, pxW, gy, pzW, Math.atan2(px * side, pz * side));
    coll.push({ x: pxW, y: gy, z: pzW, c: 1, s: 0, r: 9.5, b: new Float32Array([-0.3, 0, -0.3, 0.3, 7.4, 0.3]) });
  }
  const qKm0 = Math.ceil(Z0 / 100), qKm1 = Math.floor((Z0 + 64) / 100);
  for (let qm = qKm0; qm <= qKm1; qm++) {
    const wz = qm * 100 + 4.5, wx = railX(k, wz);
    if (inYard(wx, wz)) continue;
    const s = (railX(k, wz + 3) - railX(k, wz - 3)) / 6, len = Math.sqrt(1 + s * s), px = 1 / len, pz = -s / len;
    const pxW = wx - px * 4.4, pzW = wz - pz * 4.4;
    const gy = heightAt(pxW, pzW);
    boxW(bWorld, pxW, gy - 0.3, pzW, 0.2, 1.25, 0.2, 0, M_PLASTER);
  }

  // Shift world-built geometry into tile-local coordinates around (originX, originY, originZ)
  const originX = railX(k, zMid), originY = railTrackY(k, zMid), originZ = zMid;
  for (let i = 0; i < bWorld.p.length; i += 3) { bWorld.p[i] -= originX; bWorld.p[i + 1] -= originY; bWorld.p[i + 2] -= originZ; }
  return { mesh: bWorld.mesh(), coll, x: originX, y: originY, z: originZ, yaw: 0 };
}

function buildBridgeTrack(b: B, coll: Coll[], pts: number[][], k: number) {
  // pts are [wx, designY, wz] at 2 m steps; bridge deck sits at designY (rail base grade above ballast):
  // Draw thick bridge sleepers directly on girder-supported timber deck at local y=designY so rail top = designY + 0.57
  const n = pts.length;
  for (let i = 0; i < n - 1; i++) {
    const a = pts[i], c = pts[i + 1];
    const dx = c[0] - a[0], dz = c[2] - a[2], L = Math.hypot(dx, dz) || 1;
    const px = dz / L, pz = -dx / L;
    // Timber bridge deck planks (y from designY+0.02 to designY+0.28 — bridges carry sleepers on timber guard deck!)
    const tL = [a[0] - px * 2.35, a[1] + 0.24, a[2] - pz * 2.35], tR = [a[0] + px * 2.35, a[1] + 0.24, a[2] + pz * 2.35];
    const uL = [c[0] - px * 2.35, c[1] + 0.24, c[2] - pz * 2.35], uR = [c[0] + px * 2.35, c[1] + 0.24, c[2] + pz * 2.35];
    q(b, tL, uL, uR, tR, M_DARK_WOOD, 220);
    const dL = [a[0] - px * 2.35, a[1] - 0.05, a[2] - pz * 2.35], dR = [a[0] + px * 2.35, a[1] - 0.05, a[2] + pz * 2.35];
    const eL = [c[0] - px * 2.35, c[1] - 0.05, c[2] - pz * 2.35], eR = [c[0] + px * 2.35, c[1] + 0.24 * 0 - 0.05, c[2] + pz * 2.35];
    void dL; void dR; void eL; void eR;
    // Two heavy riveted steel plate girders along sides at ±2.05 m (depth 1.5 m)
    for (const s of [-1, 1]) {
      const g0x = a[0] + px * s * 2.08, g0z = a[2] + pz * s * 2.08, g1x = c[0] + px * s * 2.08, g1z = c[2] + pz * s * 2.08;
      b.beam(g0x, a[1] - 0.62, g0z, g1x, c[1] - 0.62, g1z, 0.14, M_GIRDER, 1.5, 195);
      // Top & bottom flanges
      b.beam(g0x, a[1] + 0.1, g0z, g1x, c[1] + 0.1, g1z, 0.44, M_GIRDER, 0.12, 200);
      b.beam(g0x, a[1] - 1.38, g0z, g1x, c[1] - 1.38, g1z, 0.44, M_GIRDER, 0.12, 170);
      // Walkway handrails outside girders
      const rx0 = g0x + px * s * 0.45, rz0 = g0z + pz * s * 0.45, rx1 = g1x + px * s * 0.45, rz1 = g1z + pz * s * 0.45;
      b.beam(rx0, a[1] + 1.25, rz0, rx1, c[1] + 1.25, rz1, 0.06, M_IRON_RUST, 0.06, 205);
      if (i % 2 === 0) b.beam(rx0, a[1] + 0.15, rz0, rx0, a[1] + 1.28, rz0, 0.08, M_IRON_RUST, 0.08, 205);
    }
  }
  // Bridge sleepers at exact height so rail centre = designY + 0.505 -> sleepers centre = designY + 0.36 on deck? Sleepers sit on deck at +0.28..+0.44:
  sleepersRun(b, pts, 0.62, 0.36, 0.2);
  for (let i = 0; i < n - 1; i++) trackSegment(b, pts[i], pts[i + 1]);
  trackColliders(coll, pts);
  // Concrete piers every ~24 m along bridge run down to valley ground (natural terrain WITHOUT embankment)
  const total = runLen(pts);
  const nS = newSmp();
  for (let d = 10; d < total - 5; d += 24) {
    const p = pointAlong(pts, d), p2 = pointAlong(pts, Math.min(total, d + 2));
    const wx = p[0], wz = p[2], topY = railH(k, wz) - 1.2;
    natural(wx, wz, nS);
    const groundY = nS.h; // natural without embankment -> riverbed / valley bottom
    const botY = Math.min(groundY, topY - 6) - 2.5;
    const h = topY - botY;
    if (h <= 0.5) continue;
    const yw = Math.atan2(p2[0] - wx, p2[2] - wz);
    boxW(b, wx, botY, wz, 3.6, h, 1.7, yw, M_CONC);
    boxW(b, wx, topY - 0.65, wz, 5.4, 0.7, 2.2, yw, M_CONC_WALL); // pier cap
    coll.push({ x: wx, y: botY, z: wz, c: Math.cos(yw), s: Math.sin(yw), r: h * 0.6 + 3, b: new Float32Array([-1.7, 0, -0.8, 1.7, h, 0.8]) });
  }
}
function runLen(pts: number[][]) { let L = 0; for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][2] - pts[i - 1][2]); return L; }
function pointAlong(pts: number[][], d: number): number[] {
  for (let i = 0; i < pts.length - 1; i++) {
    const l = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][2] - pts[i][2]);
    if (d <= l) { const t = l > 1e-5 ? d / l : 0; return [lerp(pts[i][0], pts[i + 1][0], t), 0, lerp(pts[i][2], pts[i + 1][2], t)]; }
    d -= l;
  }
  return pts[pts.length - 1];
}
function stationsOnLine(k: number, z0: number, z1: number): Station[] {
  const out: Station[] = [];
  for (let j = Math.floor((z0 - 450) / ST_SPAN) - 1; j <= Math.ceil((z1 + 450) / ST_SPAN) + 1; j++) {
    const st = stationSlot(k, j);
    if (st) out.push(st);
  }
  return out;
}

/* =================================================== ROLLING STOCK (in local piece frame, y=0 at rail top!) */

function steelWheel(b: B, cx: number, cy: number, cz: number, rad: number, w: number) {
  const seg = 10;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const y0 = Math.sin(a0) * rad, z0 = Math.cos(a0) * rad, y1 = Math.sin(a1) * rad, z1 = Math.cos(a1) * rad;
    const my = (y0 + y1) * 0.5, mz = (z0 + z1) * 0.5, ml = Math.hypot(my, mz) || 1;
    q(b, [cx + w / 2, cy + y0, cz + z0], [cx + w / 2, cy + y1, cz + z1], [cx - w / 2, cy + y1, cz + z1], [cx - w / 2, cy + y0, cz + z0], M_RAIL, 205, [0, my / ml, mz / ml]);
    q(b, [cx + w / 2, cy + y0 * 0.25, cz + z0 * 0.25], [cx + w / 2, cy + y0, cz + z0], [cx + w / 2, cy + y1, cz + z1], [cx + w / 2, cy + y1 * 0.25, cz + z1 * 0.25], M_IRON_RUST, 195, [1, 0, 0]);
    q(b, [cx - w / 2, cy + y0 * 0.25, cz + z0 * 0.25], [cx - w / 2, cy + y1 * 0.25, cz + z1 * 0.25], [cx - w / 2, cy + y1, cz + z1], [cx - w / 2, cy + y0, cz + z0], M_IRON_RUST, 195, [-1, 0, 0]);
  }
}

function wagonBogies(b: B, halfLen: number) {
  // Two bogies ("тележки") near wagon ends: each 2 wheelsets -> 8 wheels total
  const bogZ = halfLen * 0.72;
  const wheelR = 0.475;
  for (const s of [-1, 1]) {
    const bz = s * bogZ;
    for (const az of [bz - 0.85, bz + 0.85]) {
      // Axle beam
      b.beam(-1.05, wheelR, az, 1.05, wheelR, az, 0.1, M_IRON_RUST, 0.1, 180);
      // Two wheels on rails at ±RAIL_GAUGE/2
      steelWheel(b, -RAIL_GAUGE / 2, wheelR, az, wheelR, 0.13);
      steelWheel(b, RAIL_GAUGE / 2, wheelR, az, wheelR, 0.13);
    }
    // Bogie side frames & bolster
    b.box(-1.12, 0.34, bz - 1.1, -0.94, 0.72, bz + 1.1, M_IRON_RUST, 0, M_IRON_RUST, 2);
    b.box(0.94, 0.34, bz - 1.1, 1.12, 0.72, bz + 1.1, M_IRON_RUST, 0, M_IRON_RUST, 2);
    b.box(-1.15, 0.72, bz - 0.55, 1.15, 1.02, bz + 0.55, M_IRON_RUST, 0, M_IRON_RUST, 2);
  }
  // Central underframe longitudinal beams
  b.box(-1.3, 0.96, -halfLen, -1.0, 1.14, halfLen, M_IRON_RUST, 0, M_IRON_RUST, 3);
  b.box(1.0, 0.96, -halfLen, 1.3, 1.14, halfLen, M_IRON_RUST, 0, M_IRON_RUST, 3);
  b.box(-1.35, 1.0, -0.9, 1.35, 1.2, 0.9, M_IRON_RUST, 0);
  // Couplers & buffers at ends (автосцепка и буфера)
  for (const s of [-1, 1]) {
    const ze = s * halfLen;
    b.beam(0, 1.04, ze, 0, 1.04, ze + s * 0.38, 0.24, M_IRON_RUST, 0.2, 170);
    b.box(-0.16, 0.95, ze + s * 0.34 - 0.1, 0.16, 1.2, ze + s * 0.34 + 0.1, M_IRON_RUST, 0);
  }
}

/** Classic Soviet Platzkart ("плацкартный вагон"): body y=fy..fy+H, side corridor along -X, open berths */
function buildPlatzkart(seed: number, livery: number): B {
  const R = rng(seed), b = new B();
  const L = 20.6, hl = L / 2, W = 2.98, hw = W / 2, fy = 1.24, hWall = 2.62, topY = fy + hWall;
  wagonBogies(b, hl - 0.3);
  // Body floor slab (wooden floor top for passengers, metal chassis below)
  b.box(-hw - 0.04, fy - 0.22, -hl, hw + 0.04, fy, hl, M_IRON_RUST, 3, M_PLANK, 3);
  b.box(-hw + 0.04, fy - 0.03, -hl + 0.1, hw - 0.04, fy + 0.01, hl - 0.1, M_PLANK, 0, M_PLANK, 3);

  // Windows along both sides: 9 windows width 1.12 m spaced 2.0 m, with side doors at ends
  const winW = 1.14, wy0 = fy + 0.92, wy1 = wy0 + 1.02;
  const sideOps: { a: number; b: number; y0: number; y1: number }[] = [];
  for (let i = 0; i < 8; i++) {
    const zc = -hl + 3.4 + i * 2.02;
    sideOps.push({ a: zc - winW / 2, b: zc + winW / 2, y0: wy0, y1: wy1 });
  }
  // Side boarding doors near both ends (z around ±8.4, width 1.1 m)
  sideOps.push({ a: -hl + 0.95, b: -hl + 2.05, y0: fy, y1: fy + 2.02 });
  sideOps.push({ a: hl - 2.05, b: hl - 0.95, y0: fy, y1: fy + 2.02 });

  for (const s of [-1, 1]) {
    const xPos = s * (hw - 0.05);
    // Exterior wall in body livery, local along u = z
    openWallY(b, false, xPos, 0.09, -hl + 0.05, hl - 0.05, fy, topY, sideOps, livery, 3);
    // Inner lining in warm Soviet cream/green paint (thin panel, fl=0 no extra colliders)
    openWallY(b, false, xPos - s * 0.08, 0.03, -hl + 0.08, hl - 0.08, fy, topY - 0.05, sideOps, M_COACH_IN, 0);
    // Window frames dark trim around openings (corners/mullions partial)
    for (const op of sideOps) {
      if (op.y0 < fy + 0.2) continue;
      const xF = xPos + s * 0.06;
      b.box(xF - 0.04, op.y0 - 0.05, op.a - 0.06, xF + 0.04, op.y0 + 0.02, op.b + 0.06, M_DARK_WOOD, 0);
      b.box(xF - 0.04, op.y1 - 0.02, op.a - 0.04, xF + 0.04, op.y1 + 0.04, op.b + 0.04, M_DARK_WOOD, 0);
      // small open vent bar (форточка) only narrow strip leaving large window opening free!
      b.box(xF - 0.025, op.y1 - 0.22, op.a + 0.05, xF + 0.025, op.y1 - 0.18, op.b - 0.05, M_DARK_WOOD, 0);
    }
    // Livery belt stripe ("полоса") above windows — classic cream stripe on green cars
    const stX0 = s > 0 ? hw + 0.005 : -hw - 0.03;
    // Solid side belt boxes avoid overlapping window holes: put stripe below window sills (skirting band)
    b.box(s > 0 ? hw - 0.01 : -hw - 0.03, fy + 0.28, -hl + 0.2, s > 0 ? hw + 0.03 : -hw + 0.01, fy + 0.36, hl - 0.2, M_TRIM, 0);
    void stX0;
    // Open side doors (door leaves opened outwards flat-ish against side skin so doorway stays completely clear!)
    for (const doo of [{ a: -hl + 0.95, b: -hl + 2.05 }, { a: hl - 2.05, b: hl - 0.95 }]) {
      // Door leaf on the outside offset laterally beside doorway, swung outward
      const hingeZ = doo.a + 0.05, openAng = s * 1.25; // swing outward
      const cxD = xPos + s * 0.55, czD = hingeZ + (R() - 0.5) * 0.2;
      rotBoxLocal(b, cxD, fy + 0.02, czD + s * 0.2, 0.95, 1.98, 0.05, openAng, livery);
      // Steps ("подножки") hanging below door to body frame (not floating, attached to underframe)
      b.box(xPos - 0.1, fy - 0.48, doo.a + 0.08, xPos + s * 0.22, fy - 0.36, doo.a + 1.02, M_IRON_RUST, 0);
      b.col.push(Math.min(xPos, xPos + s * 0.22), fy - 0.52, doo.a, Math.max(xPos, xPos + s * 0.22), fy, doo.b);
    }
  }

  // End vestibule walls with open end doorways (aligned with side corridor x ≈ -0.75)
  const endOps = [{ a: -1.22, b: -0.2, y0: fy, y1: fy + 2.05 }];
  for (const sz of [-1, 1]) {
    const zE = sz * (hl - 0.05);
    openWallY(b, true, zE, 0.1, -hw, hw, fy, topY, endOps, livery, 3);
    openWallY(b, true, zE - sz * 0.07, 0.02, -hw + 0.05, hw - 0.05, fy, topY - 0.05, endOps, M_COACH_IN, 0);
  }

  // Curved-ish roof in 5 strips across width (light grey dusty roof material M_PLASTER / M_CREAM via topMat!)
  const roofStrips = 6;
  for (let i = 0; i < roofStrips; i++) {
    const x0 = -hw - 0.12 + (W + 0.24) * (i / roofStrips), x1 = -hw - 0.12 + (W + 0.24) * ((i + 1) / roofStrips) + 0.02;
    const mid = (x0 + x1) / 2 / hw;
    const yH = topY + 0.28 * Math.max(0, 1 - mid * mid);
    b.box(x0, yH - 0.12, -hl - 0.12, x1, yH, hl + 0.12, M_IRON_RUST, 3, M_CREAM, 3);
  }
  // End roof fascia
  b.box(-hw, topY, -hl, hw, topY + 0.22, -hl + 0.2, livery, 0);
  b.box(-hw, topY, hl - 0.2, hw, topY + 0.22, hl, livery, 0);

  // Interior platzkart layout: side corridor along -X (x from -hw+0.15 to -0.38, 0.95 m wide free lane)
  // Compartment berths on +X side with 5 open bays separated by partial partitions (x from -0.2 to +hw) so drone flies easily
  const bays = 5, bStart = -hl + 3.2, bSpan = (hl * 2 - 6.4) / bays;
  for (let i = 0; i <= bays; i++) {
    const zPart = bStart + i * bSpan;
    if (zPart > hl - 2.6) continue;
    // Partial partition from x = -0.25 to hw (corridor along -X stays 100% open!)
    b.box(-0.25, fy, zPart - 0.04, hw - 0.12, topY - 0.05, zPart + 0.04, M_COACH_IN, 3, M_COACH_IN);
  }
  for (let i = 0; i < bays; i++) {
    const zA = bStart + i * bSpan + 0.15, zB = bStart + (i + 1) * bSpan - 0.15;
    if (zB < -hl + 2.6 || zA > hl - 2.6) continue;
    const Lb = zB - zA;
    // Lower longitudinal berth along outer wall +X
    b.box(0.48, fy, zA, hw - 0.12, fy + 0.42, zB, M_PLANK, 3, M_PLANK, 1.8);
    b.box(0.5, fy + 0.42, zA + 0.02, hw - 0.14, fy + 0.58, zB - 0.02, M_IRON_RUST, 0, M_PLANK); // dark mattress? Use fabric tint via M_PLANK
    // Side berth (боковая полка) folded along corridor-side parapet below window level (x from -0.3 to 0.4)
    b.box(-0.35, fy + 0.45, zA, 0.42, fy + 0.5, zB * 0.65 + zA * 0.35, M_PLANK, 0);
    // Upper berth shelf (верхняя полка) along wall at fy + 1.52
    b.box(0.5, fy + 1.52, zA + 0.08, hw - 0.14, fy + 1.6, zB - 0.08, M_PLANK, 0);
    // Baggage rack bars near ceiling ("багажные полки") above side berths
    b.beam(-0.2, topY - 0.42, zA + 0.2, -0.2, topY - 0.42, zB - 0.2, 0.04, M_IRON_RUST, 0.04, 180);
    void Lb;
  }

  // Warm interior AO for smooth light in car
  for (let i = 0; i < b.p.length / 3; i++) {
    const y = b.p[i * 3 + 1], ly = b.a[i * 4];
    if (y > fy - 0.02 && y < topY + 0.1) {
      const k = clamp((y - fy) / hWall, 0, 1);
      b.a[i * 4] = Math.round(clamp((0.45 + 0.45 * Math.sin(k * Math.PI)) * ly * 0.01 + (0.42 + 0.5 * k) * 40, 40, 245));
    }
  }
  b.col = b.col; // keep collider list of floor/walls/partitions/beds
  return b;
}

/** Freight boxcar ("крытый вагон") with external ribs, half-open sliding doors and wooden interior */
function buildBoxcar(seed: number): B {
  const R = rng(seed), b = new B();
  const L = 13.8, hl = L / 2, W = 3.08, hw = W / 2, fy = 1.12, hWall = 3.05, topY = fy + hWall;
  wagonBogies(b, hl - 0.4);
  b.box(-hw - 0.04, fy - 0.2, -hl, hw + 0.04, fy, hl, M_IRON_RUST, 3, M_PLANK, 3);
  b.box(-hw + 0.04, fy, -hl + 0.08, hw - 0.04, fy + 0.02, hl - 0.08, M_PLANK, 0, M_PLANK, 3);

  const doorZ0 = -1.2, doorW = 2.55, doorH = 2.45; // huge 2.55×2.45 m doorway -> drone flies right in!
  const sideOps = [{ a: doorZ0 - doorW / 2, b: doorZ0 + doorW / 2, y0: fy, y1: fy + doorH }];
  for (const s of [-1, 1]) {
    const xP = s * (hw - 0.06);
    openWallY(b, false, xP, 0.1, -hl + 0.08, hl - 0.08, fy, topY, sideOps, M_BOX_RED, 3);
    // Interior wooden lining ("внутренняя обшивка досками")
    openWallY(b, false, xP - s * 0.1, 0.04, -hl + 0.12, hl - 0.12, fy, topY - 0.08, sideOps, M_PLANK, 0);
    // External vertical stiffener ribs ("рёбра жёсткости") every ~0.92 m outside door zone!
    for (let k = 0; k < 16; k++) {
      const zr = -hl + 0.45 + k * 0.86;
      if (zr > sideOps[0].a - 0.2 && zr < sideOps[0].b + 0.2) continue;
      b.box(xP + (s > 0 ? 0.02 : -0.1), fy, zr - 0.045, xP + (s > 0 ? 0.1 : -0.02), topY, zr + 0.045, M_BOX_RED, 0, M_BOX_RED, 4);
    }
    // Sliding door half-open on outer rail track (leaving ~1.75 m of doorway wide open!)
    const slidU = R() < 0.5 ? sideOps[0].a - 0.4 : sideOps[0].b - 0.85;
    const dx0 = s > 0 ? hw + 0.1 : -hw - 0.2;
    b.box(dx0, fy, slidU, dx0 + 0.1, fy + doorH, slidU + 1.7, M_BOX_RED, 0, M_BOX_RED, 3);
    // Door runner rail ("дверная направляющая")
    b.beam(s * (hw + 0.16), fy + doorH + 0.16, -hl * 0.55, s * (hw + 0.16), fy + doorH + 0.16, hl * 0.55, 0.07, M_IRON_RUST, 0.07, 200);
  }
  // End walls solid (closed ends) with inner wooden lining
  openWallY(b, true, hl - 0.08, 0.12, -hw, hw, fy, topY, [], M_BOX_RED, 3);
  openWallY(b, true, -hl + 0.08, 0.12, -hw, hw, fy, topY, [], M_BOX_RED, 3);
  b.box(-hw + 0.14, fy, -hl + 0.18, hw - 0.14, topY - 0.05, -hl + 0.22, M_PLANK, 0);
  b.box(-hw + 0.14, fy, hl - 0.22, hw - 0.14, topY - 0.05, hl - 0.18, M_PLANK, 0);

  // Arched roof strips with light weathered top
  for (let i = 0; i < 5; i++) {
    const x0 = -hw - 0.1 + (W + 0.2) * (i / 5), x1 = -hw - 0.1 + (W + 0.2) * ((i + 1) / 5) + 0.03;
    const m = ((x0 + x1) * 0.5) / hw;
    const yH = topY + 0.22 * Math.max(0, 1 - m * m);
    b.box(x0, yH - 0.12, -hl - 0.08, x1, yH, hl + 0.08, M_BOX_RED, 3, M_IRON_RUST, 3);
  }

  // Cargo wooden pallets & crates near far corners (center aisle open from door to door!)
  const crateCol = (x0: number, z0: number, w: number, d: number, h: number) => {
    b.box(x0, fy, z0, x0 + w, fy + h, z0 + d, M_PLANK, 3, M_WOOD_FLOOR_M(), 2);
  };
  crateCol(-hw + 0.3, hl - 2.6, 1.2, 1.3, 0.9);
  crateCol(hw - 1.5, hl - 2.4, 1.2, 1.2, 0.65);
  if (R() < 0.6) crateCol(-hw + 0.3, -hl + 0.6, 1.1, 1.2, 0.8);

  for (let i = 0; i < b.a.length; i += 4) if (b.a[i] > 240) b.a[i] = 190;
  return b;
}
function M_WOOD_FLOOR_M() { return M_PLANK; }

/** Open-top gondola ("полувагон") — easy to fly into from above or side */
function buildGondola(seed: number): B {
  const R = rng(seed), b = new B();
  const L = 12.2, hl = L / 2, W = 3.05, hw = W / 2, fy = 1.1, hW = 2.05, topY = fy + hW;
  wagonBogies(b, hl - 0.2);
  b.box(-hw, fy - 0.2, -hl, hw, fy, hl, M_IRON_RUST, 3, M_GONDOLA_RUST, 3);
  b.box(-hw + 0.06, fy, -hl + 0.06, hw - 0.06, fy + 0.03, hl - 0.06, M_IRON_RUST, 0, M_GONDOLA_RUST, 3);
  openWallY(b, false, -hw + 0.06, 0.1, -hl + 0.06, hl - 0.06, fy, topY, [], M_GONDOLA_RUST, 3);
  openWallY(b, false, hw - 0.06, 0.1, -hl + 0.06, hl - 0.06, fy, topY, [], M_GONDOLA_RUST, 3);
  openWallY(b, true, -hl + 0.06, 0.1, -hw, hw, fy, topY, [], M_GONDOLA_RUST, 3);
  openWallY(b, true, hl - 0.06, 0.1, -hw, hw, fy, topY, [], M_GONDOLA_RUST, 3);
  // Outer ribs & top chord beams ("верхний обвяз")
  for (const s of [-1, 1]) {
    for (let k = 0; k < 12; k++) {
      const zr = -hl + 0.55 + k * 1.0;
      b.box(s > 0 ? hw : -hw - 0.07, fy, zr - 0.05, s > 0 ? hw + 0.07 : -hw, topY, zr + 0.05, M_GONDOLA_RUST, 0);
    }
    b.box(s > 0 ? hw - 0.02 : -hw - 0.12, topY - 0.1, -hl, s > 0 ? hw + 0.12 : -hw + 0.02, topY + 0.06, hl, M_IRON_RUST, 0);
  }
  // Partial load: heap of ballast/scrap in middle leaving room around it, or empty on half gondolas
  if (R() < 0.55) {
    b.box(-hw + 0.25, fy, -hl * 0.45, hw - 0.25, fy + 0.55, hl * 0.4, M_BALLAST, 3, M_BALLAST, 3);
  }
  for (let i = 0; i < b.a.length; i += 4) b.a[i] = Math.min(b.a[i], 210);
  return b;
}

/* =================================================== STATION BUILDINGS & PROPS */

/** Station building ("вокзал") in local frame with floor at y=0, front facade (toward platform) at local z=+d/2 */
function buildStationHouse(L: number, D: number, H: number, seed: number): B {
  const R = rng(seed), b = new B();
  const hx = L / 2, hz = D / 2; // local X along platform length (long axis), front toward +Z!
  // Thick floor slab (floor top y=0) + plinth down 2 m
  b.box(-hx - 0.25, -2.2, -hz - 0.25, hx + 0.25, -0.06, hz + 0.25, M_BRICK, 3, M_CONC, 3);
  b.box(-hx, -0.12, -hz, hx, 0, hz, M_CONC_WALL, 3, M_CONC_WALL, 3);

  // Windows: tall 1.35×1.8 m openings (fly-through!), main double door 2.3×2.55 m on front (+z)
  const doorW = 2.3, doorH = 2.55;
  const frontOps: { a: number; b: number; y0: number; y1: number }[] = [{ a: -doorW / 2, b: doorW / 2, y0: 0, y1: doorH }];
  const winW = 1.36, sill = 0.8, winH = 1.85;
  for (const sx of [-hx + 2.5, -hx + 5.0, hx - 5.0, hx - 2.5]) {
    if (Math.abs(sx) < doorW / 2 + 1.5) continue;
    frontOps.push({ a: sx - winW / 2, b: sx + winW / 2, y0: sill, y1: sill + winH });
  }
  const backOps: typeof frontOps = [];
  for (let k = 0; k < 4; k++) {
    const sx = -hx + 2.6 + k * ((L - 5.2) / 3);
    backOps.push({ a: sx - winW / 2, b: sx + winW / 2, y0: sill, y1: sill + winH });
  }
  // Back door too for loop-like flight through building!
  backOps.push({ a: -0.75, b: 0.75, y0: 0, y1: 2.35 });
  const sideOps = [{ a: -0.75, b: 0.75, y0: 1.1, y1: 2.85 }];

  const wt = 0.36;
  for (const [isZ, fixed, u0, u1, ops] of [
    [true, hz - wt / 2, -hx, hx, frontOps],
    [true, -hz + wt / 2, -hx, hx, backOps],
    [false, -hx + wt / 2, -hz, hz, sideOps],
    [false, hx - wt / 2, -hz, hz, sideOps],
  ] as const) {
    openWallY(b, isZ, fixed, wt, u0 as number, u1 as number, 0, H, ops as any, M_PLASTER, 3);
    // Interior two-tone paint: sage green dado up to 1.45 m and cream above (thin inner lining fl=0)
    const inFixed = (isZ ? (fixed > 0 ? fixed - wt / 2 - 0.025 : fixed + wt / 2 + 0.025) : (fixed > 0 ? fixed - wt / 2 - 0.025 : fixed + wt / 2 + 0.025));
    openWallY(b, isZ, inFixed, 0.03, (u0 as number) + 0.08, (u1 as number) - 0.08, 0, 1.45, ops as any, 40, 0); // L=40 sage green oil paint
    openWallY(b, isZ, inFixed, 0.03, (u0 as number) + 0.08, (u1 as number) - 0.08, 1.45, H - 0.1, ops as any, M_CREAM, 0);
  }
  // Window casings & frames around tall windows
  for (const op of [...frontOps, ...backOps]) {
    if (op.y0 === 0) continue;
    const zF = (frontOps.includes(op) ? hz : -hz) + (frontOps.includes(op) ? 0.04 : -0.04);
    b.box(op.a - 0.12, op.y0 - 0.07, zF - 0.06, op.b + 0.12, op.y0 + 0.02, zF + 0.06, M_TRIM, 0); // sill
    b.box(op.a - 0.12, op.y1, zF - 0.06, op.b + 0.12, op.y1 + 0.16, zF + 0.06, M_TRIM, 0);
    b.box(op.a - 0.1, op.y0, zF - 0.05, op.a - 0.01, op.y1, zF + 0.05, M_PAINT_GREEN, 0); // green painted window frames!
    b.box(op.b + 0.01, op.y0, zF - 0.05, op.b + 0.1, op.y1, zF + 0.05, M_PAINT_GREEN, 0);
  }

  // Interior partition separating ticket office from main waiting hall
  const partX = hx * 0.42;
  openWallY(b, false, partX, 0.18, -hz + wt, hz - wt, 0, H - 0.1, [{ a: -0.65, b: 0.65, y0: 0, y1: 2.2 }], M_CREAM, 3);
  // Ticket counter ("билетная касса" with window you can even fly through!) along partition wall
  b.box(partX - 1.2, 0, -hz + wt, partX - 0.2, 1.05, 1.6, M_PLANK, 3, M_PLANK, 2);
  openWallY(b, false, partX - 0.7, 0.12, -hz + wt, 1.6, 1.05, H - 0.2, [{ a: -1.4, b: -0.2, y0: 1.08, y1: 2.15 }], M_PLANK, 0);

  // Wooden waiting benches ("скамейки зала ожидания") along walls with wide central flight path!
  for (const sideZ of [-1, 1]) {
    const bz = sideZ * (hz - wt - 0.75);
    for (const segX of [-hx + 1.4, -hx + 5.2, 0.4]) {
      b.box(segX, 0.42, bz - 0.22, segX + 2.4, 0.49, bz + 0.22, M_PLANK, 3, M_PLANK, 2);
      b.box(segX, 0.5, bz + sideZ * 0.15, segX + 2.4, 0.95, bz + sideZ * 0.2, M_PLANK, 0); // backrest
      b.box(segX + 0.1, 0, bz - 0.15, segX + 0.2, 0.42, bz + 0.15, M_DARK_WOOD, 0);
      b.box(segX + 2.2, 0, bz - 0.15, segX + 2.3, 0.42, bz + 0.15, M_DARK_WOOD, 0);
    }
  }
  // Potbelly stove ("буржуйка") in corner of main hall with iron pipe to ceiling
  const stX = -hx + 1.8, stZ = hz - wt - 2.4;
  b.lathe([0.32, 0.38, 0.38, 0.3], 0.22, 1.05, 10, M_IRON_RUST, false, () => 0.6);
  // Move lathe from origin to stove corner by translating the 11×6 lathe vertices we just added:
  shiftLastLathe(b, stX, stZ, 10);
  b.beam(stX, 1.05, stZ, stX, H + 1.8, stZ, 0.18, M_IRON_RUST, 0.18, 150); // stove pipe to chimney
  b.box(stX - 0.32, 0, stZ - 0.32, stX + 0.32, 0.22, stZ + 0.32, M_BRICK, 3); // brick stove hearth base
  collFromBox(b, stX - 0.38, 0, stZ - 0.38, stX + 0.38, 1.1, stZ + 0.38);

  // Ceiling & roof
  b.box(-hx, H - 0.06, -hz, hx, H + 0.08, hz, M_PLANK, 3, M_CREAM, 4);
  const rise = D * 0.42, ridgeY = H + rise;
  pitchedRoof(b, hx + 0.55, hz + 0.55, H, ridgeY, 42);

  // Porch canopy ("козырёк над входом в вокзал") facing platform (+Z side)
  const cw = doorW + 3.2, cd = 2.5;
  pitchedCanopy(b, -cw / 2, cw / 2, hz - 0.05, hz + cd, H + 0.55, H - 0.35, M_IRON_CORR);
  for (const px of [-cw / 2 + 0.3, cw / 2 - 0.3]) {
    b.beam(px, 0, hz + cd - 0.25, px, H - 0.4, hz + cd - 0.25, 0.2, M_PLASTER, 0.2, 215);
  }
  // Station signboard above entrance with dark bars for text
  b.box(-2.6, H + 0.15, hz + 0.02, 2.6, H + 0.85, hz + 0.14, M_TRIM, 0);
  for (let k = 0; k < 7; k++) b.box(-2.2 + k * 0.65, H + 0.32, hz + 0.13, -1.8 + k * 0.65, H + 0.68, hz + 0.16, M_PAINT_BLUE, 0);

  // Analytic interior AO
  for (let i = 0; i < b.p.length / 3; i++) {
    const x = b.p[i * 3], y = b.p[i * 3 + 1], z = b.p[i * 3 + 2];
    if (y >= -0.05 && y <= H + 0.12 && Math.abs(x) < hx && Math.abs(z) < hz) {
      const k = clamp(Math.min(hx - Math.abs(x), hz - Math.abs(z), y + 0.25, (H - y) * 0.8) / 1.4, 0, 1);
      b.a[i * 4] = Math.round(clamp((0.38 + 0.58 * k) * 255, 30, 250));
    }
  }
  void R;
  return b;
}

function collFromBox(b: B, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) { b.col.push(x0, y0, z0, x1, y1, z1); }
function shiftLastLathe(b: B, dx: number, dz: number, seg: number) {
  // lathe pushed (m+1)*(seg+1) vertices; find count by matching lathe rings? Simpler use count of ring verts we know: [m+1] rings passed (4 radii -> 5 rings!) -> store via param seg & rings? Here rad had 4 elements -> 5 rings!
  const rings = 5, n = rings * (seg + 1), startV = b.p.length / 3 - n;
  for (let i = Math.max(0, startV); i < b.p.length / 3; i++) { b.p[i * 3] += dx; b.p[i * 3 + 2] += dz; }
}
function pitchedRoof(b: B, hx: number, hz: number, eaveY: number, ridgeY: number, mat: number) {
  // Two solid sloped slabs made of top quad, bottom quad & side quads via explicit local coordinates (local X along ridge)
  const t = 0.1;
  const s1 = [[-hx, ridgeY, 0], [hx, ridgeY, 0], [hx, eaveY, hz], [-hx, eaveY, hz]];
  const s2 = [[-hx, eaveY, -hz], [hx, eaveY, -hz], [hx, ridgeY, 0], [-hx, ridgeY, 0]];
  for (const s of [s1, s2]) {
    q(b, s[0], s[1], s[2], s[3], mat, 228, [0, 0.8, s === s1 ? 0.6 : -0.6]);
    const dn = s.map((p) => [p[0], p[1] - t, p[2]]);
    q(b, dn[0], dn[3], dn[2], dn[1], M_DARK_WOOD, 195, [0, -0.8, s === s1 ? -0.6 : 0.6]);
  }
  // Gable triangles (plaster)
  for (const sx of [-hx + 0.2, hx - 0.2]) {
    const h0 = eaveY, rY = ridgeY - t;
    b.box(sx - 0.12, h0, -hz + 0.4, sx + 0.12, h0 + (rY - h0) * 0.35, hz - 0.4, M_PLASTER, 0);
  }
}
function pitchedCanopy(b: B, x0: number, x1: number, zA: number, zB: number, yA: number, yB: number, mat: number) {
  q(b, [x0, yA, zA], [x1, yA, zA], [x1, yB, zB], [x0, yB, zB], mat, 225, [0, 1, 0]);
  q(b, [x0, yB - 0.08, zB], [x0, yA - 0.08, zA], [x1, yA - 0.08, zA], [x1, yB - 0.08, zB], M_DARK_WOOD, 195, [0, -1, 0]);
}

/** Water tower ("водонапорная башня") local frame (base y=0 on ground) with accessible brick base room */
function buildWaterTower(): B {
  const b = new B();
  const hs = 2.7, H = 7.2;
  b.box(-hs, -1.8, -hs, hs, 0.1, hs, M_CONC, 3, M_CONC, 3);
  // Brick shaft walls with door on +X and window on -X
  openWallY(b, true, -hs + 0.25, 0.5, -hs, hs, 0.1, H, [], M_BRICK, 3);
  openWallY(b, true, hs - 0.25, 0.5, -hs, hs, 0.1, H, [], M_BRICK, 3);
  openWallY(b, false, hs - 0.25, 0.5, -hs, hs, 0.1, H, [{ a: -0.85, b: 0.85, y0: 0.1, y1: 2.7 }], M_BRICK, 3);
  openWallY(b, false, -hs + 0.25, 0.5, -hs, hs, 0.1, H, [{ a: -0.7, b: 0.7, y0: 3.4, y1: 4.6 }], M_BRICK, 3);
  // Steel tank above (large cylinder)
  b.lathe([3.3, 3.55, 3.55, 3.3], H, H + 4.8, 20, M_BOX_RED, false, () => 0.75);
  // Dome cone roof
  b.lathe([3.95, 3.1, 2.0, 0.8, 0.25], H + 4.8, H + 7.2, 20, M_IRON_RUST, false, () => 0.7);
  // Water pipe from tank going down beside brick base
  b.beam(hs + 0.45, 0, 0, hs + 0.45, H + 2.5, 0, 0.28, M_IRON_RUST, 0.28, 200);
  // Colliders: outer walls have col from openWallY, plus tank cylinder approximate box at height so you bounce off tank
  b.col.push(-3.4, H, -3.4, 3.4, H + 5, 3.4);
  b.col = b.col; // keep
  return b;
}

/** Goods warehouse ("товарный склад") with open loading doors and crates inside */
function buildGoodsShed(L: number, D: number, H: number): B {
  const b = new B(), hx = L / 2, hz = D / 2, wt = 0.38;
  b.box(-hx, -1.5, -hz, hx, 0.05, hz, M_CONC, 3, M_FLOOR, 4); // loading floor
  const doors = [{ a: -1.3, b: 1.3, y0: 0.05, y1: 3.35 }, { a: -hx + 2, b: -hx + 4.4, y0: 0.05, y1: 3.2 }];
  openWallY(b, true, hz - wt / 2, wt, -hx, hx, 0.05, H, doors, M_BRICK, 3);
  openWallY(b, true, -hz + wt / 2, wt, -hx, hx, 0.05, H, [{ a: -1.3, b: 1.3, y0: 0.05, y1: 3.2 }], M_BRICK, 3);
  openWallY(b, false, -hx + wt / 2, wt, -hz, hz, 0.05, H, [{ a: -0.8, b: 0.8, y0: 1.5, y1: 2.7 }], M_BRICK, 3);
  openWallY(b, false, hx - wt / 2, wt, -hz, hz, 0.05, H, [{ a: -0.8, b: 0.8, y0: 1.5, y1: 2.7 }], M_BRICK, 3);
  b.box(-hx, H, -hz, hx, H + 0.1, hz, M_IRON_CORR, 0);
  pitchedRoof(b, hx + 0.4, hz + 0.4, H, H + D * 0.32, M_IRON_CORR);
  // Wooden crates & barrels inside along walls
  b.box(-hx + 0.8, 0.05, -hz + 0.8, -hx + 2.2, 1.1, -hz + 2.0, M_PLANK, 3, M_PLANK, 2);
  b.box(hx - 2.4, 0.05, -hz + 0.8, hx - 1.0, 0.85, -hz + 2.1, M_PLANK, 3, M_PLANK, 2);
  b.box(-1.2, 0.05, -hz + 0.7, 0.1, 0.95, -hz + 1.7, M_IRON_RUST, 3, M_IRON_RUST, 2);
  for (let i = 0; i < b.a.length; i += 4) if (b.a[i] === 255) b.a[i] = 170;
  return b;
}

/* =================================================== STATION ASSEMBLY (world coords -> shifted to local origin) */


export function passengerSlots(st: Station): { lx: number; lz: number; wx: number; wy: number; wz: number; yaw: number; seed: number; livery: number }[] {
  const rr = rng(st.seed + 90123);
  const halfFlat = st.halfFlat, sideEnd = halfFlat - 52, sideStart = -sideEnd;
  const nPass = st.kind === 0 ? 1 + Math.floor(rr() * 2) : 2 + Math.floor(rr() * 3) + (st.kind === 2 ? 2 : 0);
  const trainGroupZ = (rr() - 0.5) * Math.max(10, sideEnd - sideStart - nPass * 22) * 0.5;
  const out: { lx: number; lz: number; wx: number; wy: number; wz: number; yaw: number; seed: number; livery: number }[] = [];
  const passSidX = 6.4;
  for (let i = 0; i < nPass; i++) {
    const lz = trainGroupZ - ((nPass - 1) * 10.7) + i * 21.4;
    if (lz < sideStart + 9 || lz > sideEnd - 9) continue;
    const wx = st.x + passSidX * st.c + lz * st.s, wz = st.z - passSidX * st.s + lz * st.c;
    const rv = rr(), seed = Math.floor(rr() * 1e9);
    const livery = rv < 0.72 ? M_COACH_GREEN : rv < 0.85 ? M_BOX_RED : M_BOX_BLUE;
    out.push({ lx: passSidX, lz, wx, wy: st.y + RAIL_H_ABOVE, wz, yaw: st.yaw, seed, livery });
  }
  return out;
}

export function buildStation(st: Station): { mesh: Mesh; coll: Coll[]; x: number; y: number; z: number; yaw: number } {
  const R = rng(st.seed + 12), bW = new B(), coll: Coll[] = [];
  const hf = st.halfFlat;
  // Local point (lx, lz) of station -> world (lx lateral perpendicular to track, lz along track)
  const toW = (lx: number, lz: number): [number, number] => [st.x + lx * st.c + lz * st.s, st.z - lx * st.s + lz * st.c];
  const wYaw = (addYaw: number) => st.yaw + addYaw;

  // 1. Tracks inside yard on flat station grade st.y:
  // Main track along local X=0 (side platform at local X in [-6.9, -1.7] serves track 0)
  const tracksX = st.kind === 0 ? [0, 6.4] : [0, 6.4, -12.8]; // track 0 main; +6.4 passenger siding; -12.8 freight siding (behind station house? Keep station house on + side!)
  // Simplify clean layout: side platform & вокзал on -X side (main track 0 at lx=0); sidings on +X side (lx=+6.4 and +12.8 on kind>=1)
  const mainTracks = st.kind === 0 ? [0, 6.4] : st.kind === 1 ? [0, 6.4] : [0, 6.4, 12.8];
  void tracksX;
  const trackY = st.y;

  // Build main track along local Z (in piece frame X lateral, Z along track -> put in a local track B then mergeWorld at (st.x, trackY, st.z, st.yaw)!)
  // Using local piece frame for whole station tracks avoids any world/rotation confusion!
  const tb = new B();
  // Main track local x=0, local y=0 relative to trackY
  // Main track at lx=0 is drawn continuously by railTile along railTrackY (which equals st.y in yard!).

  // Side tracks & turnouts & buffer stops
  const sideTracks = mainTracks.slice(1); // [6.4] or [6.4, 12.8]
  const sideStart = -(hf - 52), sideEnd = hf - 52;
  for (let si = 0; si < sideTracks.length; si++) {
    const sx = sideTracks[si];
    const pts: number[][] = [];
    for (let lz = sideStart; lz <= sideEnd + 0.01; lz += 4) pts.push([sx, 0, lz]);
    trackRunLocal(tb, pts);
    // Turnouts ("стрелочные переводы") at BOTH ends connecting siding to main line smoothly:
    // Curve from (0, zMerge) -> (sx, zSideEnd) over length throatLen
    for (const dir of [-1, 1]) {
      const lZ0 = dir > 0 ? sideEnd : -sideEnd, lZM = dir > 0 ? sideEnd + 34 : -(sideEnd + 34); // merge on main track at lz = lZM
      void lZ0;
      const tPts: number[][] = [];
      const steps = 12;
      for (let k = 0; k <= steps; k++) {
        const t = k / steps, sm = t * t * (3 - 2 * t); // smooth S-curve
        const zl = lerp(lZM, sideEnd * (sx > 0 ? 1 : 1) * 0 + (dir > 0 ? sideEnd : -sideEnd), sm); // careful below
        void zl;
        const zCurve = dir > 0 ? lerp(hf - 10, sideEnd, t) : lerp(-(hf - 10), -sideEnd, t);
        tPts.push([sx * sm, 0, zCurve]);
      }
      // Draw curved rails & sleepers on this branch (without ballast to overlap main slightly)
      drawBranchLocal(tb, tPts);
      // Switch stand ("переводной столбик") beside turnout
      const tsx = sx * 0.18 + 2.2, tsz = dir > 0 ? hf - 8 : -(hf - 8);
      tb.box(tsx - 0.12, 0.1, tsz - 0.12, tsx + 0.12, 1.05, tsz + 0.12, M_IRON_RUST, 0);
      tb.beam(tsx, 0.85, tsz, tsx + 0.45, 1.25, tsz, 0.06, M_PAINT_BLUE, 0.06, 200);
    }
    // Wooden buffer stops ("тупиковые башмаки") at far siding outer ends for freight spur (only on last siding so turnout-free outer track ends):
    if (si === sideTracks.length - 1) {
      for (const dir of [-1, 1]) {
        const bz = dir > 0 ? sideEnd + 0.8 : -(sideEnd + 0.8);
        tb.box(sx - 1.35, 0.25, bz - 0.2, sx + 1.35, 0.75, bz + 0.2, M_BOX_RED, 0);
      }
    }
  }
  // Merge station local track geometry (tb is in station-local coordinates with origin at (st.x, trackY, st.z) and rotation st.yaw!)
  // We'll place tb vertices into bW in world coordinates directly (using local->world formula):
  mergeWorld(bW, tb, st.x, trackY, st.z, st.yaw);
  // Track bed colliders along main track & sidings inside station yard (so drone can land on rails)
  for (const lx of sideTracks) {
    const [wx, wz] = toW(lx, 0);
    coll.push({ x: wx, y: trackY, z: wz, c: st.c, s: st.s, r: sideEnd + 20, b: new Float32Array([-1.9, -3.0, -(sideEnd + 8), 1.9, 0.45, sideEnd + 8]) });
  }

  // 2. Platform ("старая платформа") along main track on side lx in [-6.9, -1.7] (world/station local height st.y + 1.62)
  const platLen = st.kind === 0 ? 52 : st.kind === 1 ? 92 : 118;
  const platW = 5.2, platX = -1.72 - platW / 2; // [-6.92, -1.72]
  const platH = 1.62; // platform top above station grade st.y (rail top at st.y+0.57 -> platform 1.05 m above rails)
  const platB = new B();
  platB.box(platX - platW / 2, -0.8, -platLen / 2, platX + platW / 2, platH, platLen / 2, M_CONC, 3, M_CONC_WALL, 4);
  // Faded yellow safety stripe along platform edge (thin box on top)
  platB.box(platX + platW / 2 - 0.38, platH - 0.002, -platLen / 2 + 0.4, platX + platW / 2 - 0.24, platH + 0.01, platLen / 2 - 0.4, M_YEL, 0);
  // Benches on platform ("скамейки")
  for (let bz = -platLen / 2 + 8; bz < platLen / 2 - 8; bz += 14) {
    if (Math.abs(bz) < 9) continue;
    const bx = platX - 1.1;
    platB.box(bx - 0.25, platH + 0.42, bz - 1.2, bx + 0.25, platH + 0.49, bz + 1.2, M_PLANK, 3, M_PLANK, 1.5);
    platB.box(bx - 0.28, platH + 0.48, bz - 1.2, bx - 0.2, platH + 0.95, bz + 1.2, M_PLANK, 0);
    platB.box(bx - 0.2, platH, bz - 1.0, bx + 0.2, platH + 0.42, bz - 0.9, M_IRON_RUST, 0);
    platB.box(bx - 0.2, platH, bz + 0.9, bx + 0.2, platH + 0.42, bz + 1.0, M_IRON_RUST, 0);
  }
  // Platform lamp posts ("фонари платформы") with curved arm and lamp shade
  for (let lz = -platLen / 2 + 6; lz < platLen / 2; lz += 18) {
    const lx = platX - 1.8;
    platB.beam(lx, platH - 0.3, lz, lx, platH + 4.9, lz, 0.11, M_IRON_RUST, 0.11, 210);
    platB.beam(lx, platH + 4.85, lz, lx + 1.1, platH + 5.25, lz, 0.07, M_IRON_RUST, 0.07, 210);
    platB.box(lx + 0.85, platH + 5.05, lz - 0.25, lx + 1.35, platH + 5.2, lz + 0.25, M_IRON_RUST, 0);
  }
  // Station name boards ("указатели станции") — white enamel boards on 2 posts with dark border and letter bars
  for (const lz of [-platLen / 2 + 14, platLen / 2 - 14]) {
    const lx = platX - 2.3;
    platB.beam(lx - 1.1, platH - 0.3, lz, lx - 1.1, platH + 3.0, lz, 0.1, M_IRON_RUST, 0.1, 210);
    platB.beam(lx + 1.1, platH - 0.3, lz, lx + 1.1, platH + 3.0, lz, 0.1, M_IRON_RUST, 0.1, 210);
    platB.box(lx - 1.45, platH + 1.95, lz - 0.06, lx + 1.45, platH + 2.62, lz + 0.06, M_TRIM, 0);
    platB.box(lx - 1.4, platH + 2.02, lz - 0.07, lx + 1.4, platH + 2.08, lz + 0.07, M_IRON_RUST, 0);
    for (let k = 0; k < 7; k++) platB.box(lx - 1.05 + k * 0.32, platH + 2.2, lz - 0.07, lx - 0.88 + k * 0.32, platH + 2.45, lz + 0.07, M_PAINT_BLUE, 0);
  }
  // Merge platform into world mesh & its own world Coll group (easy to land on)
  mergeWorld(bW, platB, st.x, trackY, st.z, st.yaw);
  {
    const [wx, wz] = toW(platX, 0);
    coll.push({ x: wx, y: trackY, z: wz, c: st.c, s: st.s, r: Math.hypot(platW, platLen) * 0.55 + 4, b: new Float32Array([platX - platW / 2 - platX, -0.5, -platLen / 2, platX + platW / 2 - platX, platH, platLen / 2]) });
    // Note: Coll local x is centred at its own Coll x! Let's compute center in Coll local frame via piece coll helper below instead for clean offset:
  }
  // Remove the simplified platform coll just pushed (off-center x) and add exact piece Coll via platB.col:
  coll.pop();
  coll.push(...platCollGroups(platB, st, platX, 0, trackY));

  // 3. Station building ("вокзал") placed behind side platform on local lx = platX - platW/2 - D/2 - 1.1, floor at platform height (platH) minus 0.05
  const shD = st.kind === 0 ? 7.8 : 9.4, shL = st.kind === 0 ? 15.0 : st.kind === 1 ? 21.0 : 26.0;
  const houseLX = platX - platW / 2 - shD / 2 - 1.3; // left of side platform (station front faces +local X toward platform!)
  // Build station house in its local frame (front facade +Z toward platform): rotate by hy = -PI/2?
  // Local house +Z maps to (sin(hy), cos(hy)) in (lx, lz); platform is in +local X direction from house -> want +Z -> (+1, 0) -> sin(hy)=1 -> hy = +PI/2!
  const houseBaseY = trackY + platH - 0.05; // floor level ~5cm above platform -> easy to fly inside
  const hb = buildStationHouse(shL, shD, 4.1, st.seed + 33);
  const houseWX = st.x + houseLX * st.c + 0 * st.s, houseWZ = st.z - houseLX * st.s; // center on lz=0
  const [hwx, hwz] = toW(houseLX, 0);
  mergeWorld(bW, hb, hwx, houseBaseY, hwz, wYaw(Math.PI / 2));
  const hc = pieceColl(hb, hwx, houseBaseY, hwz, wYaw(Math.PI / 2), 8);
  if (hc) coll.push(hc);
  // Also plinth under house extends to platform ground (hb already has -2.2m foundation) -> zero floating!
  void houseWX; void houseWZ;

  // 4. Water tower ("водонапорная башня") on stations kind >= 1 (and 40% of kind 0)
  if (st.kind >= 1 || R() < 0.45) {
    const wtLX = platX - platW / 2 - 11, wtLZ = -platLen / 2 + 24;
    const [twx, twz] = toW(wtLX, wtLZ), tgy = heightAt(twx, twz);
    const wb = buildWaterTower();
    mergeWorld(bW, wb, twx, tgy, twz, st.yaw + 0.3);
    const wc = pieceColl(wb, twx, tgy, twz, st.yaw + 0.3, 4);
    if (wc) coll.push(wc);
  }

  // 5. Goods warehouse ("товарный склад") on kind===2 or half of kind===1 beside freight siding
  if (st.kind === 2 || (st.kind === 1 && R() < 0.6)) {
    const gsLX = (sideTracks[sideTracks.length - 1] || 6.4) + 8.5, gsLZ = -hf + 85;
    const gsL = 18, gsD = 9, gsH = 4.4;
    const [gwx, gwz] = toW(gsLX, gsLZ), ggy = heightAt(gwx, gwz);
    const gb = buildGoodsShed(gsL, gsD, gsH);
    // shed front (+Z) faces track -> rotate by hy = PI/2 so +Z points along -X? Track is at smaller lx (- side) -> face -lx -> +Z to (-1,0) -> sin(hy)=-1 -> hy = -PI/2!
    const gyaw = wYaw(-Math.PI / 2);
    mergeWorld(bW, gb, gwx, ggy + 0.05, gwz, gyaw);
    const gc = pieceColl(gb, gwx, ggy + 0.05, gwz, gyaw, 4);
    if (gc) coll.push(gc);
  }

  // 6. Abandoned rolling stock ("заброшенные пассажирские и грузовые вагоны") on sidings!
  // Passenger siding = sideTracks[0] (lx = +6.4), freight siding = sideTracks[1] (lx = +12.8 on kind>=1, or put mixed wagons on kind 0)
  for (const ps of passengerSlots(st)) {
    const wb = buildPlatzkart(ps.seed, ps.livery);
    mergeWorld(bW, wb, ps.wx, ps.wy, ps.wz, ps.yaw);
    const wc = pieceColl(wb, ps.wx, ps.wy, ps.wz, ps.yaw, 6);
    if (wc) coll.push(wc);
  }
  const freSidX = sideTracks[1];
  if (freSidX !== undefined) {
    const nF = st.kind === 2 ? 4 + Math.floor(R() * 4) : 2 + Math.floor(R() * 2);
    const baseZ = (R() - 0.5) * 25;
    for (let i = 0; i < nF; i++) {
      const lz = baseZ + i * 14.7 - ((nF - 1) * 7.35);
      if (lz < sideStart + 6 || lz > sideEnd - 6) continue;
      const [wx, wz] = toW(freSidX, lz);
      const wy = trackY + RAIL_H_ABOVE;
      const kindW = R();
      const wb = kindW < 0.52 ? buildBoxcar(Math.floor(R() * 1e9)) : buildGondola(Math.floor(R() * 1e9));
      mergeWorld(bW, wb, wx, wy, wz, st.yaw);
      const wc = pieceColl(wb, wx, wy, wz, st.yaw, 4);
      if (wc) coll.push(wc);
    }
  }
  // Kind 0 stations sometimes get 2 freight wagons on the same siding separate from passenger group
  if (st.kind === 0 && R() < 0.7) {
    const baseL = sideStart + 16;
    for (let i = 0; i < 2; i++) {
      const lz = baseL + i * 14.6;
      if (passengerSlots(st).some((ps) => Math.abs(lz - ps.lz) < 12)) continue;
      const [wx, wz] = toW(6.4, lz), wy = trackY + RAIL_H_ABOVE;
      const wb = buildBoxcar(Math.floor(R() * 1e9));
      mergeWorld(bW, wb, wx, wy, wz, st.yaw);
      const wc = pieceColl(wb, wx, wy, wz, st.yaw, 4);
      if (wc) coll.push(wc);
    }
  }

  // Shift all station-local merged world coordinates (which are relative to world origin at (0,0,0)) -> careful:
  // bW currently holds TRUE WORLD positions from mergeWorld, except platforms merged relative (st.x, trackY, st.z)!
  // Normalize: all mergeWorld calls above used world (wx, wy, wz) or (st.x, trackY, st.z) -> yes ALL are world coords!
  // Now convert bW.p from world to station local relative to (st.x, st.y, st.z) with rotation.y = 0:
  for (let i = 0; i < bW.p.length; i += 3) { bW.p[i] -= st.x; bW.p[i + 1] -= st.y; bW.p[i + 2] -= st.z; }
  // Note mesh placed with yaw=0 and position (st.x, st.y, st.z) -> exact match!
  return { mesh: bW.mesh(), coll, x: st.x, y: st.y, z: st.z, yaw: 0 };
}

/** Track drawing in local coordinates of piece B (same math works in local X, Z since beam/quads use vectors) */
function trackRunLocal(b: B, pts: number[][]) {
  ballastRun(b, pts);
  sleepersRun(b, pts, 0.63, 0.36, 0.31);
  for (let i = 0; i < pts.length - 1; i++) trackSegment(b, pts[i], pts[i + 1]);
}
function drawBranchLocal(b: B, pts: number[][]) {
  sleepersRun(b, pts, 0.72, 0.36, 0.2);
  for (let i = 0; i < pts.length - 1; i++) trackSegment(b, pts[i], pts[i + 1]);
}
function platCollGroups(platB: B, st: Station, localCenterX: number, localCenterZ: number, trackY: number): Coll[] {
  // platB boxes are in station-local coordinates -> return Coll groups covering platform box solidly
  if (!platB.col.length) return [];
  // platB col boxes have local coords relative to station origin; create Coll with origin = station world (st.x, trackY, st.z) and yaw = st.yaw!
  // But note buildStation's mesh is placed with yaw = 0 and positions shifted by (-st.x, -st.y, -st.z) -> mesh world rotation is 0!
  // In mesh world coords, platform vertices are TRUE WORLD positions (st.x + local rotated by st.yaw).
  // Therefore colliders for platform must ALSO be in world orientation (c = cos(yaw), s = sin(yaw)) with origin at the platform's world center!
  const wx = st.x + localCenterX * st.c + localCenterZ * st.s, wz = st.z - localCenterX * st.s + localCenterZ * st.c;
  void platB;
  const platLen = st.kind === 0 ? 52 : st.kind === 1 ? 92 : 118, platW = 5.2, platH = 1.62;
  return [{ x: wx, y: trackY, z: wz, c: st.c, s: st.s, r: Math.hypot(platW, platH, platLen), b: new Float32Array([-platW / 2, -0.5, -platLen / 2, platW / 2, platH, platLen / 2]) }];
}

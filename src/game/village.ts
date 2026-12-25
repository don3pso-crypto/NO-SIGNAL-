/**
 * Заброшенные деревни Ленинградской области и Карелии.
 * Каждая деревня собирается из детальных подобъектов в локальных системах координат,
 * запекает небо/AO (bake) для интерьеров и объединяется в один меш (1 draw call).
 * Коллизии передаются отдельными локальными группами (на дом, сарай, забор) — дрон залетает в проёмы.
 */
import { B, type Mesh, type Coll } from "./build";
import { heightAt, rng, lerp, clamp, type Village } from "./gen";

// Material IDs handled in STR_F (30..56)
export const M_LOG = 30;          // grey-brown weathered hand-hewn logs
export const M_LOG_IN = 31;       // warm aged interior log walls
export const M_PLANK = 32;        // weathered grey boards (g16)
export const M_SIDING = 33;       // dark brown weathered boards (g17)
export const M_PAINT_BLUE = 34;   // blue flaking boards (g18)
export const M_PAINT_GREEN = 35;  // green flaking boards (g20)
export const M_PAINT_OCHRE = 36;  // faded ochre/brown boards
export const M_TRIM = 37;         // pale cream carved window trims / наличники
export const M_WALLPAPER_A = 38;  // faded beige-peach wallpaper with peeling plaster
export const M_WALLPAPER_B = 39;  // faded greenish-blue Soviet wallpaper
export const M_PAINT_DADO = 40;   // sage green Soviet oil paint (lower wall panel)
export const M_ROOF_GREY = 41;    // grey asbestos-cement slate (шифер)
export const M_ROOF_RUST = 42;    // rusted corrugated iron roof
export const M_WOOD_FLOOR = 43;   // plank floorboards (g19 toned down)
export const M_DARK_WOOD = 44;    // dark creosote timber, beams, window frames
export const M_FABRIC = 45;       // old ticking / striped mattress fabric
export const M_STOVE = 46;        // whitewashed Russian brick stove with soot above firebox
export const M_BRICK = 13;        // existing photogrammetry brick (M_BRICK from build.ts = 13)
export const M_CONC = 9;          // existing concrete 9
export const M_PLASTER = 12;      // existing worn plaster 12
export const M_METAL_ROOF = 15;   // existing corrugated iron 15
export const M_COACH_GREEN = 48;
export const M_RUST_IRON = 54;    // heavy rusty iron (ladders, buckets, tools, stoves pipes, roofs)
export const M_CAR_BLUE = 52;     // faded pale-blue Soviet car paint + rust
export const M_CAR_CREAM = 53;    // faded beige Soviet car paint + rust
export const M_PORCELAIN = 55;    // old enamelware pots, buckets, washstands

type Rnd = () => number;

interface HouseSpec {
  hx: number; hz: number; wallH: number; roofKind: number;
  matWall: number; inMat: number; roofMat: number; trimMat: number;
  ruin: number; doorsX: number; windows: number; interior: boolean; logWall: boolean;
  seed: number; lean: number;
}

/** Oriented quad with explicit outward normal and AO = 255 (marked for baked AO) */
function q(b: B, p0: number[], p1: number[], p2: number[], p3: number[], mat: number, ao = 255, nrm?: number[]) {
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
/** Sloped solid slab (4 corners on top plane, extruded downward by thickness) */
function slab(b: B, p0: number[], p1: number[], p2: number[], p3: number[], t: number, matTop: number, matBot: number, matEdge = matTop) {
  // normal of top
  const ux = p1[0] - p0[0], uy = p1[1] - p0[1], uz = p1[2] - p0[2];
  const vx = p3[0] - p0[0], vy = p3[1] - p0[1], vz = p3[2] - p0[2];
  let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
  if (ny < 0) { nx = -nx; ny = -ny; nz = -nz; }
  const down = (p: number[]) => [p[0] - nx * t, p[1] - ny * t, p[2] - nz * t];
  // ensure top quad uses normal direction matching winding via q with explicit normal
  q(b, p0, p1, p2, p3, matTop, 255, [nx, ny, nz]);
  const d0 = down(p0), d1 = down(p1), d2 = down(p2), d3 = down(p3);
  q(b, d0, d3, d2, d1, matBot, 255, [-nx, -ny, -nz]);
  q(b, p0, d0, d1, p1, matEdge, 255, [-uz, 0, ux]);
  q(b, p3, p2, d2, d3, matEdge, 255, [uz, 0, -ux]);
  q(b, p0, p3, d3, d0, matEdge, 255, [-vx, 0, -vy]);
  q(b, p1, d1, d2, p2, matEdge, 255, [vx, 0, vy]);
}

/** Axis-aligned wall segment along u (x for Z-walls, z for X-walls) at fixed perpendicular coord. */
function wBox(b: B, isZ: boolean, fixed: number, t: number, u0: number, y0: number, u1: number, y1: number, mat: number, fl = 3, topMat = mat, step = 8) {
  if (u1 - u0 < 0.03 || y1 - y0 < 0.03) return;
  if (isZ) b.box(u0, y0, fixed - t / 2, u1, y1, fixed + t / 2, mat, fl, topMat, step);
  else b.box(fixed - t / 2, y0, u0, fixed + t / 2, y1, u1, mat, fl, topMat, step);
}

/** Build a wall with rectangular openings (y0,y1 in wall-local coordinates) */
function openWall(b: B, isZ: boolean, fixed: number, t: number, u0: number, u1: number, wallH: number, ops: { a: number; b: number; y0: number; y1: number }[], mat: number, fl = 3, topMat = mat, logCourses = false, seedShift = 0) {
  // sort openings by left edge
  const sorted = [...ops].sort((p, r) => p.a - r.a);
  const pushSeg = (a: number, b0: number, y0: number, y1: number, top = topMat) => {
    if (b0 - a < 0.04 || y1 - y0 < 0.03) return;
    if (!logCourses) wBox(b, isZ, fixed, t, a, y0, b0, y1, mat, fl, top);
    else {
      // Horizontal logs stacked to form this segment
      const lh = 0.235, cT = 0.205;
      let row = Math.max(0, Math.floor(y0 / lh)), yA = y0;
      while (yA < y1 - 0.04) {
        const yNext = (row + 1) * lh - 0.014;
        const yEnd = Math.min(y1, Math.max(yA + cT, yNext));
        const protrude = (row & 1) ? 0.035 : -0.025;
        const padU = (y0 < 0.2 && yA === y0) ? 0 : 0;
        void padU;
        wBox(b, isZ, fixed + protrude, t, a, Math.max(y0, row * lh), b0, yEnd, mat, fl, top, 2.0);
        row++;
        yA = yEnd;
      }
      void cT;
    }
  };
  let cur = u0;
  for (const o of sorted) {
    const a = Math.max(u0, o.a), bb = Math.min(u1, o.b);
    if (bb <= a) continue;
    if (a > cur) pushSeg(cur, a, 0, wallH);
    if (o.y0 > 0.02) pushSeg(a, bb, 0, Math.min(wallH, o.y0));
    if (o.y1 < wallH - 0.02) pushSeg(a, bb, Math.max(0, o.y1), wallH);
    cur = Math.max(cur, bb);
  }
  if (u1 > cur) pushSeg(cur, u1, 0, wallH);
  void seedShift;
}

function windowDress(b: B, isZ: boolean, fixed: number, sideSign: number, op: { a: number; b: number; y0: number; y1: number }, trimMat: number, R: Rnd, ruin: number) {
  // 'fixed' is wall CENTER plane; outer surface is fixed + sideSign*(wallHalf) — caller passes outer fixed with margin handled by fixed param
  const h = op.y1 - op.y0, cx = (op.a + op.b) / 2;
  const outer = fixed + sideSign * 0.06; // right on outer wall skin
  // Outer frame jambs sitting flush against wall
  wBox(b, isZ, outer, 0.08, op.a - 0.04, op.y0, op.a + 0.06, op.y1, M_DARK_WOOD, 0);
  wBox(b, isZ, outer, 0.08, op.b - 0.06, op.y0, op.b + 0.04, op.y1, M_DARK_WOOD, 0);
  wBox(b, isZ, outer, 0.09, op.a, op.y1 - 0.07, op.b, op.y1 + 0.01, M_DARK_WOOD, 0);
  // Sill board projecting slightly
  wBox(b, isZ, outer + sideSign * 0.03, 0.15, op.a - 0.08, op.y0 - 0.045, op.b + 0.08, op.y0 + 0.045, trimMat, 0);

  // Carved наличники flush on outer wall skin
  const bw = 0.15, d = 0.055;
  const pos = (u0: number, y0: number, u1: number, y1: number) => {
    if (isZ) b.box(u0, y0, outer - (sideSign > 0 ? 0 : d), u1, y1, outer + (sideSign > 0 ? d : 0), trimMat, 0, trimMat, 4);
    else b.box(outer - (sideSign > 0 ? 0 : d), y0, u0, outer + (sideSign > 0 ? d : 0), y1, u1, trimMat, 0, trimMat, 4);
  };
  if (ruin < 0.9) {
    pos(op.a - bw - 0.02, op.y0 - 0.05, op.a, op.y1 + 0.08);
    pos(op.b, op.y0 - 0.05, op.b + bw + 0.02, op.y1 + 0.08);
    pos(op.a - bw - 0.04, op.y1 + 0.08, op.b + bw + 0.04, op.y1 + 0.25);
    pos(op.a - bw - 0.08, op.y1 + 0.24, op.b + bw + 0.08, op.y1 + 0.32);
  }
  // Remaining mullion stubs (always leave big flyable opening!)
  if (R() < 0.45) {
    wBox(b, isZ, outer - sideSign * 0.04, 0.05, cx - 0.025, op.y1 - h * 0.32, cx + 0.025, op.y1, M_DARK_WOOD, 0);
  }
  // Open shutter swung against exterior wall beside window (rotPanel touching outer skin, no floating!)
  if (R() < 0.3 && ruin < 0.85) {
    const hingeU = R() < 0.5 ? op.a - bw - 0.03 : op.b + bw + 0.03;
    const sw = 0.58, sh = h + 0.06;
    if (isZ) {
      // hinge along Z line at (hingeU, yMid, outerZ); panel extends away from window along X by rotPanel centered
      const dir = hingeU < op.a ? -1 : 1;
      rotPanel(b, hingeU + dir * sw * 0.5, op.y0 + h * 0.5, outer + sideSign * 0.045, sw, sh, 0.035, 0, R() < 0.6 ? M_PAINT_BLUE : M_PAINT_GREEN);
    } else {
      rotPanel(b, outer + sideSign * 0.045, op.y0 + h * 0.5, hingeU, sw, sh, 0.035, Math.PI / 2, M_PAINT_GREEN);
    }
  }
}

/** Solid oriented panel centered at (cx, cy, cz): width along local X of panel, height along Y, thickness along local Z, rotated by yaw around Y */
function rotPanel(b: B, cx: number, cy: number, cz: number, w: number, h: number, t: number, yaw: number, mat: number, fl = 0) {
  void fl;
  const c = Math.cos(yaw), s = Math.sin(yaw);
  const P = (u: number, vv: number, n: number) => [cx + u * c + n * s, cy + vv, cz - u * s + n * c];
  const hw = w / 2, hh = h / 2, ht = t / 2;
  const nU = [c, 0, -s], nN = [s, 0, c];
  const side = (p0: number[], p1: number[], p2: number[], p3: number[], nn: number[]) => q(b, p0, p1, p2, p3, mat, 215, nn);
  side(P(-hw, -hh, -ht), P(hw, -hh, -ht), P(hw, hh, -ht), P(-hw, hh, -ht), [-nN[0], 0, -nN[2]]);
  side(P(hw, -hh, ht), P(-hw, -hh, ht), P(-hw, hh, ht), P(hw, hh, ht), nN);
  side(P(-hw, -hh, ht), P(-hw, -hh, -ht), P(-hw, hh, -ht), P(-hw, hh, ht), [-nU[0], 0, -nU[2]]);
  side(P(hw, -hh, -ht), P(hw, -hh, ht), P(hw, hh, ht), P(hw, hh, -ht), nU);
  q(b, P(-hw, hh, ht), P(-hw, hh, -ht), P(hw, hh, -ht), P(hw, hh, ht), mat, 225, [0, 1, 0]);
  q(b, P(-hw, -hh, -ht), P(-hw, -hh, ht), P(hw, -hh, ht), P(hw, -hh, -ht), mat, 180, [0, -1, 0]);
}

/** Interior furnishing for izba: Russian stove, bed, table, benches, wardrobe, stools, shelf with pots */
function furnishInterior(b: B, hx: number, hz: number, wallH: number, R: Rnd, openSideX: number) {
  void R;
  // Main room occupies x in [-hx+0.35, hx*0.2] or side depending on partition (partition at z = partZ)
  // Use partition parallel to X (along front wall side): izba on z > partZ, seni on z < partZ
  const partZ = -hz * 0.22;
  // Furnish living room z in [partZ + 0.4, hz - 0.4], x in [-hx + 0.4, hx - 0.4]
  const z0 = partZ + 0.35, z1 = hz - 0.35;
  // 1. Russian brick stove in far back corner (-hx corner of living room)
  const sx0 = -hx + 0.35, sz0 = z0 + 0.1, sw = 1.75, sd = 1.65;
  b.box(sx0, 0, sz0, sx0 + sw, 2.05, sz0 + sd, M_STOVE, 3, M_PLASTER, 0.9);
  // Brick hearth lip & dark firebox mouth on front side (+X of stove or +Z)
  b.box(sx0 + 0.15, 0, sz0 + sd, sx0 + sw - 0.15, 0.85, sz0 + sd + 0.35, M_BRICK, 3, M_BRICK, 0.6);
  b.box(sx0 + 0.52, 0.22, sz0 + sd - 0.02, sx0 + 1.2, 0.75, sz0 + sd + 0.02, M_DARK_WOOD, 0); // dark firebox opening recess
  b.box(sx0 + 0.12, 1.25, sz0 + sd - 0.02, sx0 + sw - 0.12, 1.62, sz0 + sd + 0.01, M_PORCELAIN, 0); // whitewashed hearth niche
  // Iron chimney pipe rising from stove through roof
  b.beam(sx0 + sw * 0.5, 2.05, sz0 + sd * 0.45, sx0 + sw * 0.5, wallH + 3.8, sz0 + sd * 0.45, 0.26, M_RUST_IRON, 0.26, 160);
  b.col.push(sx0, -0.2, sz0, sx0 + sw, 2.1, sz0 + sd);

  // 2. Bed along right wall (+x side of living room)
  const bedX1 = hx - 0.42, bedW = 1.15, bedL = 1.95;
  const bz0 = z1 - bedL - 0.2;
  b.box(bedX1 - bedW, 0.32, bz0, bedX1, 0.48, bz0 + bedL, M_DARK_WOOD, 3, M_WOOD_FLOOR, 0.8); // frame
  b.box(bedX1 - bedW + 0.05, 0.48, bz0 + 0.04, bedX1 - 0.05, 0.62, bz0 + bedL - 0.05, M_FABRIC, 0, M_FABRIC, 0.8); // mattress
  b.box(bedX1 - bedW + 0.12, 0.62, bz0 + 0.12, bedX1 - 0.12, 0.76, bz0 + 0.55, M_PLASTER, 0); // pillow
  for (const [lx, lz] of [[bedX1 - bedW + 0.04, bz0 + 0.04], [bedX1 - 0.08, bz0 + 0.04], [bedX1 - bedW + 0.04, bz0 + bedL - 0.08], [bedX1 - 0.08, bz0 + bedL - 0.08]]) {
    b.box(lx, 0, lz, lx + 0.05, 0.33, lz + 0.05, M_DARK_WOOD, 0);
  }
  // Headboard & footboard
  b.box(bedX1 - bedW, 0.4, bz0, bedX1, 1.0, bz0 + 0.06, M_WOOD_FLOOR, 0);
  b.box(bedX1 - bedW, 0.4, bz0 + bedL - 0.06, bedX1, 0.82, bz0 + bedL, M_WOOD_FLOOR, 0);

  // 3. Wardrobe in opposite corner
  const wx0 = -hx + 0.35, wz1 = z1 - 0.15;
  b.box(wx0, 0, wz1 - 0.62, wx0 + 1.28, 2.0, wz1, M_WOOD_FLOOR, 3, M_DARK_WOOD, 0.9);
  b.box(wx0 + 0.05, 0.08, wz1 - 0.64, wx0 + 0.6, 1.9, wz1 - 0.62, M_PAINT_OCHRE, 0); // door panel 1
  b.box(wx0 + 0.64, 0.08, wz1 - 0.64, wx0 + 1.22, 1.9, wz1 - 0.62, M_WOOD_FLOOR, 0); // door panel 2

  // 4. Wooden dining table with stools — placed along window row with wide clear lanes around
  const tx = lerp(sx0 + sw + 0.5, hx - bedW - 1.5, 0.45), tz = lerp(z0 + 0.6, z1 - bedL - 0.6, 0.5);
  const tw = 1.25, td = 0.85, th = 0.76;
  b.box(tx - tw / 2, th - 0.07, tz - td / 2, tx + tw / 2, th, tz + td / 2, M_WOOD_FLOOR, 3, M_WOOD_FLOOR, 0.6);
  for (const [dx, dz] of [[-tw / 2 + 0.08, -td / 2 + 0.08], [tw / 2 - 0.12, -td / 2 + 0.08], [-tw / 2 + 0.08, td / 2 - 0.12], [tw / 2 - 0.12, td / 2 - 0.12]]) {
    b.box(tx + dx, 0, tz + dz, tx + dx + 0.05, th - 0.07, tz + dz + 0.05, M_DARK_WOOD, 0);
  }
  // Cups/pots on table (close-up details!)
  b.box(tx - 0.36, th, tz - 0.05, tx - 0.24, th + 0.09, tz + 0.07, M_PORCELAIN, 0); // mug
  b.box(tx + 0.18, th, tz + 0.12, tx + 0.34, th + 0.14, tz + 0.28, M_PORCELAIN, 0); // pot
  // Two stools
  for (const [ox, oz] of [[-0.35, td / 2 + 0.36], [0.25, -td / 2 - 0.4]]) {
    const stx = tx + ox, stz = tz + oz;
    b.box(stx - 0.2, 0.42, stz - 0.2, stx + 0.2, 0.47, stz + 0.2, M_WOOD_FLOOR, 3, M_WOOD_FLOOR, 1);
    b.box(stx - 0.17, 0, stz - 0.17, stx - 0.12, 0.42, stz - 0.12, M_DARK_WOOD, 0);
    b.box(stx + 0.12, 0, stz + 0.12, stx + 0.17, 0.42, stz + 0.17, M_DARK_WOOD, 0);
  }

  // 5. Bench (лавка) along wall + rug on floor + wall picture frame
  const bnx0 = z0 + 0.3, bnx1 = z0 + 2.8;
  b.box(-hx + 0.28, 0.4, bnx0, -hx + 0.72, 0.46, bnx1, M_WOOD_FLOOR, 3, M_WOOD_FLOOR, 0.8);
  b.box(-hx + 0.3, 0, bnx0 + 0.08, -hx + 0.68, 0.4, bnx0 + 0.14, M_DARK_WOOD, 0);
  b.box(-hx + 0.3, 0, bnx1 - 0.14, -hx + 0.68, 0.4, bnx1 - 0.08, M_DARK_WOOD, 0);
  // Worn rug on wooden floor (thin flat)
  b.box(lerp(sx0 + sw + 0.6, hx - 2.4, 0.5), 0.002, partZ + 1.4, lerp(sx0 + sw + 0.6, hx - 2.4, 0.5) + 1.9, 0.016, partZ + 3.3, M_FABRIC, 0);

  // Wall shelf on back wall (z = partZ + wall thickness side) with jars/boxes
  const shZ = partZ + 0.25, shX = 0.3;
  b.box(shX, 1.35, shZ, shX + 1.4, 1.41, shZ + 0.28, M_WOOD_FLOOR, 0);
  for (let k = 0; k < 4; k++) {
    const jx = shX + 0.12 + k * 0.3, h = 0.1 + (k % 2) * 0.06;
    b.box(jx, 1.41, shZ + 0.07, jx + 0.11, 1.41 + h, shZ + 0.18, k % 2 ? M_DARK_WOOD : M_PAINT_OCHRE, 0);
  }
  // Hanging lamp cord & shade (no collision -> easy to fly around, adds human trace!)
  b.beam(0.2, wallH - 0.05, lerp(z0, z1, 0.5), 0.2, wallH - 0.72, lerp(z0, z1, 0.5), 0.025, M_DARK_WOOD, 0.025, 100);
  b.beam(0.2, wallH - 0.74, lerp(z0, z1, 0.5), 0.2, wallH - 0.92, lerp(z0, z1, 0.5), 0.36, M_METAL_ROOF, 0.36, 120);

  // Picture frame on front inner wall
  b.box(hx * 0.4, 1.55, hz - 0.25, hx * 0.4 + 0.56, 1.95, hz - 0.22, M_DARK_WOOD, 0);
  b.box(hx * 0.4 + 0.05, 1.6, hz - 0.225, hx * 0.4 + 0.51, 1.9, hz - 0.22, M_PAINT_OCHRE, 0);
  void openSideX;
}


function applyRoomAO(b: B, hx: number, hz: number, wallH: number) {
  const nv = b.p.length / 3;
  for (let i = 0; i < nv; i++) {
    const x = b.p[i * 3], y = b.p[i * 3 + 1], z = b.p[i * 3 + 2];
    if (y >= -0.02 && y <= wallH + 0.18 && Math.abs(x) < hx + 0.1 && Math.abs(z) < hz + 0.1) {
      const dWall = Math.min(hx - Math.abs(x), hz - Math.abs(z));
      const k = clamp(Math.min(dWall, y * 0.75, (wallH - y) * 0.9) / 1.15, 0, 1);
      b.a[i * 4] = Math.round(clamp((0.32 + 0.62 * k) * 255, 20, 250));
    } else if (b.a[i * 4] === 255) b.a[i * 4] = 228;
  }
  b.box6.length = 0;
}

/** Build a full wooden house in local frame with floor top at y=0, front facade at z=+hz */
function buildHouse(spec: HouseSpec): { b: B; worldColl: number[] } {
  const { hx, hz, wallH, roofKind } = spec;
  const R = rng(spec.seed), b = new B();
  b.col = []; // house uses b.col boxes -> collected into its own Coll group
  // Keep roof/flap colliders off some high overhangs? Keep b.box fl as specified.
  // 1. Foundation plinth & plank floor (floor top at local y=0)
  b.box(-hx - 0.08, -2.6, -hz - 0.08, hx + 0.08, -0.02, hz + 0.08, M_CONC, 3, M_DARK_WOOD, 1.6);
  b.box(-hx, -0.14, -hz, hx, 0, hz, spec.logWall ? M_WOOD_FLOOR : M_WOOD_FLOOR, 3, M_WOOD_FLOOR, 1.6);
  void spec.inMat;

  // Windows along front (+z) and back (-z), door in front or side
  const doorU = hx * (R() < 0.5 ? -0.34 : 0.34);
  const doorW = 1.08, doorH = 2.08;
  const winW = 1.12, winH = 1.18, sill = 0.84;
  const doorOnFront = spec.roofKind % 2 === 0;
  const frontOps: { a: number; b: number; y0: number; y1: number }[] = [];
  const occupied: [number, number][] = [];
  const fits = (a: number, b: number) => a >= -hx + 0.65 && b <= hx - 0.65 && occupied.every(([o0, o1]) => b < o0 - 0.55 || a > o1 + 0.55);
  if (doorOnFront) {
    frontOps.push({ a: doorU - doorW / 2, b: doorU + doorW / 2, y0: 0, y1: doorH });
    occupied.push([doorU - doorW / 2 - 0.1, doorU + doorW / 2 + 0.1]);
  }
  // Evenly sample candidate window positions along facade and pick well-spaced ones
  const candidates: number[] = [];
  const nSlots = 8;
  for (let i = 0; i < nSlots; i++) candidates.push(-hx + 1.15 + ((hx * 2 - 2.3) * i) / (nSlots - 1));
  // Shuffle deterministically by rotating start
  const startOff = Math.floor(R() * nSlots);
  const ordered = candidates.map((_, i) => candidates[(i + startOff) % nSlots]).sort((a, b) => Math.abs(a - (doorOnFront ? -doorU : 0)) - Math.abs(b - (doorOnFront ? -doorU : 0)));
  let placedWins = 0;
  const maxWins = spec.windows;
  // Sort ordered by symmetric beauty (prefer balanced windows around door)
  ordered.sort((a, b) => Math.abs(Math.abs(a - (doorOnFront ? doorU : 0)) - 2.6) - Math.abs(Math.abs(b - (doorOnFront ? doorU : 0)) - 2.6));
  for (const u of ordered) {
    if (placedWins >= maxWins) break;
    const a = u - winW / 2, b = u + winW / 2;
    if (!fits(a, b)) continue;
    frontOps.push({ a, b, y0: sill, y1: sill + winH });
    occupied.push([a, b]); placedWins++;
  }
  const wallMat = spec.matWall, wallT = spec.logWall ? 0.34 : 0.2;
  openWall(b, true, hz - wallT / 2, wallT, -hx, hx, wallH, frontOps, wallMat, 3, wallMat, spec.logWall);
  // Interior wallpaper lining on inside of front wall (thin panel inset by 0.02 so inner face shows wallpaper)
  if (spec.interior) {
    openWall(b, true, hz - wallT - 0.03, 0.04, -hx + 0.12, hx - 0.12, wallH - 0.1, frontOps, spec.inMat, 0, spec.inMat, false);
  }

  // Back wall (-z) with 2 windows (and side door if door not on front)
  const backOps = [
    { a: -hx * 0.55 - winW / 2, b: -hx * 0.55 + winW / 2, y0: sill, y1: sill + winH },
    { a: hx * 0.35 - winW / 2, b: hx * 0.35 + winW / 2, y0: sill, y1: sill + winH },
  ];
  if (!doorOnFront) backOps.push({ a: -0.15, b: -0.15 + doorW, y0: 0, y1: doorH });
  openWall(b, true, -hz + wallT / 2, wallT, -hx, hx, wallH, backOps, wallMat, 3, wallMat, spec.logWall);
  if (spec.interior) {
    openWall(b, true, -hz + wallT + 0.03, 0.04, -hx + 0.12, hx - 0.12, wallH - 0.1, backOps, spec.inMat, 0, spec.inMat, false);
  }

  // Side walls x = -hx and x = +hx (with gable triangles above!)
  const sideOpsL: { a: number; b: number; y0: number; y1: number }[] = [{ a: -0.65, b: 0.65, y0: sill, y1: sill + winH }];
  if (spec.logWall || R() < 0.7) {
    // Left wall at x = -hx spans z in [-hz, hz]
    openWall(b, false, -hx + wallT / 2, wallT, -hz, hz, wallH, sideOpsL, wallMat, 3, wallMat, spec.logWall);
  } else {
    openWall(b, false, -hx + wallT / 2, wallT, -hz, hz, wallH, [], wallMat, 3, wallMat, spec.logWall);
  }
  const rightOps = [{ a: -winW / 2, b: winW / 2, y0: sill, y1: sill + winH }];
  if (!doorOnFront) rightOps.push({ a: hz * 0.4 - 0.52, b: hz * 0.4 + 0.52, y0: 0, y1: doorH });
  openWall(b, false, hx - wallT / 2, wallT, -hz, hz, wallH, rightOps, wallMat, 3, wallMat, spec.logWall);
  if (spec.interior) {
    openWall(b, false, -hx + wallT + 0.03, 0.04, -hz + 0.12, hz - 0.12, wallH - 0.1, sideOpsL, spec.inMat, 0, spec.inMat, false);
    openWall(b, false, hx - wallT - 0.03, 0.04, -hz + 0.12, hz - 0.12, wallH - 0.1, rightOps, spec.inMat, 0, spec.inMat, false);
  }

  // Corner log overhangs ("в охлоп") or corner boards ("нагель"/нащельник)
  if (spec.logWall) {
    const courses = Math.floor(wallH / 0.235);
    for (let c = 0; c < courses; c++) {
      const y = c * 0.235;
      if (c % 2 === 0) {
        b.box(-hx - 0.34, y, -hz + 0.06, -hx + 0.34, y + 0.21, -hz + 0.4, wallMat, 0, wallMat, 2);
        b.box(hx - 0.34, y, -hz + 0.06, hx + 0.34, y + 0.21, -hz + 0.4, wallMat, 0, wallMat, 2);
        b.box(-hx - 0.34, y, hz - 0.4, -hx + 0.34, y + 0.21, hz - 0.06, wallMat, 0, wallMat, 2);
        b.box(hx - 0.34, y, hz - 0.4, hx + 0.34, y + 0.21, hz - 0.06, wallMat, 0, wallMat, 2);
      }
    }
  } else {
    for (const [sx, sz] of [[-hx, -hz], [hx, -hz], [-hx, hz], [hx, hz]]) {
      b.box(sx - 0.09, 0, sz - 0.09, sx + 0.09, wallH, sz + 0.09, M_PLANK, 0, M_PLANK, 1.5);
    }
  }

  // Window trims for all openings on walls
  for (const op of frontOps) {
    if (op.y0 < 0.2) continue; // door
    windowDress(b, true, hz - 0.02, 1, op, spec.trimMat, R, spec.ruin);
  }
  for (const op of backOps) if (op.y0 > 0.2) windowDress(b, true, -hz + 0.02, -1, op, spec.trimMat, R, spec.ruin);
  for (const op of sideOpsL) if (op.y0 > 0.2) windowDress(b, false, -hx + 0.02, -1, op, spec.trimMat, R, spec.ruin);
  for (const op of rightOps) if (op.y0 > 0.2 && op.y0 > 0.2) windowDress(b, false, hx - 0.02, 1, op, spec.trimMat, R, spec.ruin);

  // Open wooden doors: solid rotated door panels on hinges touching door jambs
  for (const isF of [true, false]) {
    const ops = isF ? frontOps : backOps;
    for (const op of ops.filter((o) => o.y0 === 0)) {
      const zPlane = isF ? hz - wallT * 0.5 : -hz + wallT * 0.5;
      // Door leaf hinged on side 'op.a' swings inward by angle `ang`
      const hingeX = op.a + 0.04;
      const inwardZ = isF ? -1 : 1;
      const ang = 1.15 + R() * 0.85; // 66°..115° open
      // Door extends along direction (cos(ang), inwardZ*sin(ang)) in local (x, z) from hinge
      const dirX = Math.cos(ang), dirZ = inwardZ * Math.sin(ang);
      const cxD = hingeX + dirX * (doorW * 0.46), czD = zPlane + dirZ * (doorW * 0.46);
      // rotPanel width along local X rotated by yaw where +X maps to (cos(yaw), -sin(yaw)) in (x,z):
      // Want +X direction = (dirX, dirZ) -> cos(yaw)=dirX, -sin(yaw)=dirZ -> yaw = atan2(-dirZ, dirX)
      const yawDoor = Math.atan2(-dirZ, dirX);
      rotPanel(b, cxD, 1.0, czD, doorW * 0.92, 1.98, 0.055, yawDoor, isF ? M_PLANK : M_PAINT_GREEN);
      // Lintel trim above door on outer side
      b.box(op.a - 0.12, doorH, isF ? hz + 0.01 : -hz - 0.08, op.b + 0.12, doorH + 0.16, isF ? hz + 0.09 : -hz - 0.01, spec.trimMat, 0, spec.trimMat, 4);
    }
  }
  // Interior partition wall with doorway ("сени" smaller hallway on back side z < partZ)
  if (spec.interior) {
    const partZ = -hz * 0.22, dU = -hx * 0.25;
    const partOps = [{ a: dU - 0.53, b: dU + 0.53, y0: 0, y1: 2.08 }];
    openWall(b, true, partZ, 0.14, -hx + wallT, hx - wallT, wallH - 0.08, partOps, spec.inMat, 3, spec.inMat, false);
    // Door casing on interior doorway
    b.box(dU - 0.6, 0, partZ - 0.1, dU - 0.53, 2.14, partZ + 0.1, M_DARK_WOOD, 0);
    b.box(dU + 0.53, 0, partZ - 0.1, dU + 0.6, 2.14, partZ + 0.1, M_DARK_WOOD, 0);
    b.box(dU - 0.6, 2.08, partZ - 0.1, dU + 0.6, 2.15, partZ + 0.1, M_DARK_WOOD, 0);
    furnishInterior(b, hx - wallT, hz - wallT, wallH, R, 0);
  }

  // Ceiling planks (solid horizontal beams/boxes so interior feels real, above y = wallH)
  const ceilY = wallH + 0.02;
  b.box(-hx + 0.05, ceilY, -hz + 0.05, hx - 0.05, ceilY + 0.1, hz - 0.05, M_DARK_WOOD, 3, M_WOOD_FLOOR, 1.8);

  // Roof geometry (pitched roof with ridge along local X, slopes toward z = ±hz)
  const overZ = hz + 0.55, overX = hx + 0.6;
  const rise = roofKind === 1 ? hz * 0.86 : (hz * (0.72 + R() * 0.22)); // 36..43 deg
  const ridgeY = wallH + rise, eaveY = wallH - 0.04;
  const roofMat = spec.roofMat;
  const bays = 5, bayLen = (overX * 2) / bays;
  const missingRoof = spec.ruin > 0.45 ? Math.floor(R() * bays) : -1;
  const sag = spec.ruin * 0.22;

  for (let i = 0; i < bays; i++) {
    const x0 = -overX + i * bayLen - 0.01, x1 = x0 + bayLen + 0.02;
    const midT = (i + 0.5) / bays;
    const droop = Math.sin(midT * Math.PI) * sag;
    // Front slope (+Z)
    const fy0 = eaveY - droop * 0.4, ry = ridgeY - droop;
    if (i !== missingRoof || spec.ruin < 0.6) {
      slab(b, [x0, ry, 0], [x1, ry, 0], [x1, fy0, overZ], [x0, fy0, overZ], 0.07, roofMat, M_DARK_WOOD, roofMat);
      // Collider boxes approximating slope in 3 steps (only if roof intact-ish)
      for (let s = 0; s < 3; s++) {
        const t0 = s / 3, t1 = (s + 1) / 3;
        const ya = lerp(ry, fy0, t0), yb = lerp(ry, fy0, t1);
        b.col.push(x0, Math.min(ya, yb) - 0.1, lerp(0, overZ, t0), x1, Math.max(ya, yb), lerp(0, overZ, t1));
      }
    }
    // Back slope (-Z)
    if (i !== missingRoof) {
      slab(b, [x0, fy0, -overZ], [x1, fy0, -overZ], [x1, ry, 0], [x0, ry, 0], 0.07, roofMat, M_DARK_WOOD, roofMat);
      for (let s = 0; s < 3; s++) {
        const t0 = s / 3, t1 = (s + 1) / 3;
        const ya = lerp(fy0, ry, t0), yb = lerp(fy0, ry, t1);
        b.col.push(x0, Math.min(ya, yb) - 0.1, lerp(-overZ, 0, t0), x1, Math.max(ya, yb), lerp(-overZ, 0, t1));
      }
    }
    // Exposed rafters (inside roof!)
    for (const rx of [x0 + 0.25, x0 + bayLen * 0.6]) {
      b.beam(rx, ry - 0.22, 0, rx, fy0 - 0.2, overZ - 0.2, 0.11, M_DARK_WOOD, 0.12, 185);
      b.beam(rx, fy0 - 0.2, -overZ + 0.2, rx, ry - 0.22, 0, 0.11, M_DARK_WOOD, 0.12, 185);
    }
  }
  // Ridge log ("конёк")
  b.beam(-overX - 0.05, ridgeY + 0.02 - sag * 0.3, 0, overX + 0.05, ridgeY + 0.02 - sag * 0.3, 0, 0.24, spec.logWall ? M_LOG : M_DARK_WOOD, 0.22, 220);

  // Gable triangles (stacked horizontal planks along z width shrinking with y)
  const gCourses = 14;
  for (const sideX of [-1, 1]) {
    const gx = sideX * (hx - wallT * 0.5);
    const gMat = spec.logWall ? wallMat : M_SIDING;
    for (let c = 0; c < gCourses; c++) {
      const t0 = c / gCourses, t1 = (c + 1) / gCourses;
      const y0 = wallH + rise * t0 * 0.96, y1 = wallH + rise * t1 * 0.96;
      if (y1 <= y0) continue;
      const halfZ = Math.max(0.04, hz * (1 - (y1 - wallH) / rise));
      // Attic broken window hole on one gable? Simple narrow vertical plank siding look via thin boxes
      b.box(gx - wallT * 0.4, y0, -halfZ, gx + wallT * 0.4, y1, halfZ, gMat, 3, gMat, 1.4);
    }
    // Bargeboards along roof edge
    const bx = sideX * (overX - 0.06);
    b.beam(bx, ridgeY - sag * 0.25 - 0.06, 0, bx, eaveY - 0.03, overZ, 0.2, M_PLANK, 0.06, 228);
    b.beam(bx, ridgeY - sag * 0.25 - 0.06, 0, bx, eaveY - 0.03, -overZ, 0.2, M_PLANK, 0.06, 228);
  }

  // Porch / крыльцо in front of main door (with steps, small canopy and porch posts)
  if (doorOnFront) {
    const pz0 = hz, pd = 1.75, pH = 2.35;
    b.box(doorU - 1.05, -0.05, pz0 - 0.05, doorU + 1.05, 0.02, pz0 + pd, M_WOOD_FLOOR, 3, M_WOOD_FLOOR, 1);
    // Steps down from porch
    for (let s = 0; s < 3; s++) {
      b.box(doorU - 0.62, -0.25 * (s + 1), pz0 + pd + s * 0.28, doorU + 0.62, -0.25 * s, pz0 + pd + (s + 1) * 0.32, M_WOOD_FLOOR, 3, M_WOOD_FLOOR, 1);
    }
    b.box(doorU - 1.02, -2.5, pz0 - 0.05, doorU + 1.02, -0.05, pz0 + pd - 0.05, M_WOOD_FLOOR, 0); // thick skirt under porch (no floating!)
    // Two porch posts & sloped canopy roof
    for (const sx of [doorU - 0.95, doorU + 0.95]) b.beam(sx, 0, pz0 + pd - 0.12, sx, pH - 0.55 + 0.08, pz0 + pd - 0.12, 0.13, M_PAINT_GREEN, 0.13, 205);
    slab(b, [doorU - 1.25, pH + 0.45, hz - 0.05], [doorU + 1.25, pH + 0.45, hz - 0.05], [doorU + 1.25, pH - 0.5, pz0 + pd + 0.22], [doorU - 1.25, pH - 0.5, pz0 + pd + 0.22], 0.07, roofMat, M_DARK_WOOD);
    // Porch railing one side (broken on other)
    b.beam(doorU - 1.0, 0.85, pz0 + 0.05, doorU - 1.0, 0.85, pz0 + pd - 0.12, 0.07, M_TRIM, 0.07, 200);
    b.beam(doorU - 1.0, 0.05, pz0 + pd - 0.12, doorU - 1.0, 0.85, pz0 + pd - 0.12, 0.06, M_TRIM, 0.06, 200);
  }

  applyRoomAO(b, hx, hz, wallH);
  return { b, worldColl: b.col };
}

/** Furniture / outbuilding builders in local coordinates with bottom at y=0 */

function buildShed(w: number, d: number, h: number, seed: number): B {
  const R = rng(seed), b = new B();
  b.box(-w / 2, -1.2, -d / 2, w / 2, 0.03, d / 2, M_PLANK, 3, M_WOOD_FLOOR, 1.2); // floor + base
  const opsF = [{ a: -0.65, b: 0.65, y0: 0, y1: 1.95 }];
  openWall(b, true, d / 2 - 0.06, 0.12, -w / 2, w / 2, h, opsF, M_SIDING, 3, M_PLANK, false);
  openWall(b, true, -d / 2 + 0.06, 0.12, -w / 2, w / 2, h + 0.35, R() < 0.5 ? [{ a: -0.4, b: 0.4, y0: 1.3, y1: 1.9 }] : [], M_SIDING, 3, M_PLANK, false);
  openWall(b, false, -w / 2 + 0.06, 0.12, -d / 2, d / 2, h + 0.18, [], M_PLANK, 3, M_PLANK, false);
  openWall(b, false, w / 2 - 0.06, 0.12, -d / 2, d / 2, h + 0.18, [{ a: -0.35, b: 0.35, y0: 1.2, y1: 1.75 }], M_PLANK, 3, M_PLANK, false);
  // Slanted single-slope roof (sloped slab with slope from z=-d/2 high to +d/2 low)
  const yh = h + 0.35, yl = h - 0.05;
  slab(b, [-w / 2 - 0.25, yh, -d / 2 - 0.25], [w / 2 + 0.25, yh, -d / 2 - 0.25], [w / 2 + 0.25, yl, d / 2 + 0.25], [-w / 2 - 0.25, yl, d / 2 + 0.25], 0.08, R() < 0.5 ? M_ROOF_RUST : M_ROOF_GREY, M_DARK_WOOD);
  for (let s = 0; s < 3; s++) {
    const z0 = lerp(-d / 2, d / 2, s / 3), z1 = lerp(-d / 2, d / 2, (s + 1) / 3), y0 = lerp(yh, yl, s / 3), y1 = lerp(yh, yl, (s + 1) / 3);
    b.col.push(-w / 2, Math.min(y0, y1) - 0.1, z0, w / 2, Math.max(y0, y1), z1);
  }
  // Old ladder leaning against shed inside/back and barrels inside
  const lx = -w / 2 + 0.2;
  for (const off of [-0.24, 0.24]) b.beam(lx + off, 0.03, d * 0.15, lx + off, h + 0.6, -d / 2 + 0.25, 0.06, M_PLANK, 0.06, 185);
  for (let k = 0; k < 7; k++) {
    const t = (k + 1) / 8, ry = lerp(0.03, h + 0.6, t), rz = lerp(d * 0.15, -d / 2 + 0.25, t);
    b.beam(lx - 0.24, ry, rz, lx + 0.24, ry, rz, 0.05, M_PLANK, 0.05, 185);
  }
  // Stove/heating wood pile & crate in corner
  b.box(w / 2 - 0.95, 0.03, -d / 2 + 0.2, w / 2 - 0.25, 0.65, -d / 2 + 1.1, M_PLANK, 3, M_WOOD_FLOOR, 1);
  applyRoomAO(b, w / 2, d / 2, h); return b;
}

/** Log well with pitched little roof, posts, spindle, rope & bucket beside it */
function buildWell(): B {
  const b = new B();
  const hw = 0.78;
  for (let c = 0; c < 5; c++) {
    const y = c * 0.2;
    if (c % 2 === 0) {
      b.box(-hw - 0.22, y, -hw, hw + 0.22, y + 0.19, -hw + 0.24, M_LOG, 0);
      b.box(-hw - 0.22, y, hw - 0.24, hw + 0.22, y + 0.19, hw, M_LOG, 0);
    } else {
      b.box(-hw, y, -hw - 0.22, -hw + 0.24, y + 0.19, hw + 0.22, M_LOG, 0);
      b.box(hw - 0.24, y, -hw - 0.22, hw, y + 0.19, hw + 0.22, M_LOG, 0);
    }
  }
  // Well dark water/floor bottom at y=-0.3 inside shaft, rim collider around opening so drone doesn't sink through fake floor
  b.box(-hw, -0.6, -hw, hw, -0.45, hw, M_RUST_IRON, 0, M_WOOD_FLOOR, 1);
  b.col.push(-hw - 0.25, -0.5, -hw - 0.25, hw + 0.25, 1.02, -hw + 0.15);
  b.col.push(-hw - 0.25, -0.5, hw - 0.15, hw + 0.25, 1.02, hw + 0.25);
  b.col.push(-hw - 0.25, -0.5, -hw, -hw + 0.15, 1.02, hw);
  b.col.push(hw - 0.15, -0.5, -hw, hw + 0.25, 1.02, hw);
  // Posts + roof + spindle + rope
  b.beam(-0.88, 0, 0, -0.88, 2.35, 0, 0.15, M_LOG, 0.15, 205);
  b.beam(0.88, 0, 0, 0.88, 2.35, 0, 0.15, M_LOG, 0.15, 205);
  slab(b, [-1.25, 2.75, 0], [1.25, 2.75, 0], [1.25, 1.95, 0.95], [-1.25, 1.95, 0.95], 0.06, M_PLANK, M_DARK_WOOD);
  slab(b, [-1.25, 1.95, -0.95], [1.25, 1.95, -0.95], [1.25, 2.75, 0], [-1.25, 2.75, 0], 0.06, M_PLANK, M_DARK_WOOD);
  b.beam(-0.95, 1.55, 0, 0.95, 1.55, 0, 0.15, M_DARK_WOOD, 0.15, 200);
  b.beam(0.02, 0.35, 0, 0.02, 1.55, 0, 0.035, M_PLANK, 0.035, 170); // rope hanging from spindle!
  // Wooden bucket resting on rim
  b.box(0.28, 1.02, -0.58, 0.58, 1.32, -0.28, M_PLANK, 3, M_WOOD_FLOOR, 1);
  applyPropAO(b); return b;
}

/** Overgrown skeletal greenhouse frame (wooden ribs, overgrown inside by ground grass, entry open) */
function buildGreenhouse(w: number, d: number, h: number): B {
  const b = new B();
  const bays = 5, step = d / bays;
  const hw = w / 2;
  for (let i = 0; i <= bays; i++) {
    const z = -d / 2 + i * step;
    // Left & right leg + sloping rafters
    b.beam(-hw, -0.1, z, -hw, h * 0.52, z, 0.055, M_PLANK, 0.055, 215);
    b.beam(hw, -0.1, z, hw, h * 0.52, z, 0.055, M_PLANK, 0.055, 215);
    b.beam(-hw, h * 0.52, z, 0, h, z, 0.05, M_PLANK, 0.05, 215);
    b.beam(hw, h * 0.52, z, 0, h, z, 0.05, M_PLANK, 0.05, 215);
  }
  // Longitudinal purlins & low walls (some missing ribs leave openings to fly inside)
  b.beam(0, h, -d / 2, 0, h, d / 2, 0.06, M_PLANK, 0.06, 220);
  for (const s of [-1, 1]) {
    b.beam(s * hw, h * 0.52, -d / 2, s * hw, h * 0.52, d / 2, 0.05, M_PLANK, 0.05, 210);
    b.beam(s * hw, 0.45, -d / 2, s * hw, 0.45, d / 2, 0.05, M_PLANK, 0.05, 200);
  }
  // Two broken lower glass-panel boards on side to give partial structure
  b.box(-hw - 0.02, 0.02, -d * 0.36, -hw + 0.02, h * 0.48, -d * 0.05, M_PORCELAIN, 0);
  applyPropAO(b);
  return b;
}

/** Firewood stack with visible individual log ends */
function buildWoodpile(w: number, len: number): B {
  const b = new B(), rows = 5, cols = Math.max(4, Math.floor(len / 0.2));
  const h = rows * 0.2, l2 = cols * 0.19;
  // Core solid mass (dark inside)
  b.box(-w / 2, 0, -l2 / 2 + 0.08, w / 2, h - 0.04, l2 / 2 - 0.08, M_DARK_WOOD, 3, M_LOG, 1.5);
  // Individual log ends on +X and -X faces
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (r === rows - 1 && (c % 3 === 0)) continue; // irregular top
      const y = r * 0.2 + (c % 2) * 0.012;
      b.box(-w / 2 - 0.08, y, -l2 / 2 + c * 0.19, w / 2 + 0.08, y + 0.185, -l2 / 2 + c * 0.19 + 0.18, M_LOG, 0, M_WOOD_FLOOR, 2);
    }
  }
  applyPropAO(b);
  return b;
}

/** Simplified clean tyre quad helper (no redundant splice) */
function tyreRing(b: B, cx: number, cy: number, cz: number, r: number, w: number, mat: number) {
  const seg = 8;
  for (let i = 0; i < seg; i++) {
    const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
    const y0 = Math.sin(a0) * r, z0 = Math.cos(a0) * r, y1 = Math.sin(a1) * r, z1 = Math.cos(a1) * r;
    const mx = (y0 + y1) * 0.5, mz = (z0 + z1) * 0.5, ml = Math.hypot(mx, mz) || 1;
    const ny = mx / ml, nz = mz / ml;
    q(b, [cx + w / 2, cy + y0, cz + z0], [cx - w / 2, cy + y0, cz + z0], [cx - w / 2, cy + y1, cz + z1], [cx + w / 2, cy + y1, cz + z1], mat, 195, [0, ny, nz]);
    q(b, [cx - w / 2, cy + y0, cz + z0], [cx + w / 2, cy + y0, cz + z0], [cx + w / 2, cy + y1, cz + z1], [cx - w / 2, cy + y1, cz + z1], mat, 150, [0, -ny, -nz]);
    q(b, [cx + w / 2, cy + y0 * 0.45, cz + z0 * 0.45], [cx + w / 2, cy + y1 * 0.45, cz + z1 * 0.45], [cx + w / 2, cy + y1, cz + z1], [cx + w / 2, cy + y0, cz + z0], M_RUST_IRON, 195, [1, 0, 0]);
    q(b, [cx - w / 2, cy + y0 * 0.45, cz + z0 * 0.45], [cx - w / 2, cy + y0, cz + z0], [cx - w / 2, cy + y1, cz + z1], [cx - w / 2, cy + y1 * 0.45, cz + z1 * 0.45], M_RUST_IRON, 195, [-1, 0, 0]);
  }
}

/** Rusty Soviet car (sedan/hatchback) with accessible interior cabin (missing driver door & open windows) */
function buildOldCar(seed: number): B {
  const R = rng(seed), b = new B();
  const bodyMat = R() < 0.5 ? M_CAR_BLUE : M_CAR_CREAM;
  const len = 4.15, wid = 1.66, hw = wid / 2;
  // Chassis bottom slab (collider below cabin floor so interior floor is solid)
  b.box(-hw + 0.05, 0.28, -len / 2 + 0.15, hw - 0.05, 0.62, len / 2 - 0.12, bodyMat, 3, M_DARK_WOOD, 1.2);
  // Hood & trunk (slightly tapered via stepped boxes)
  b.box(-hw + 0.08, 0.62, len / 2 - 1.32, hw - 0.08, 0.94, len / 2 - 0.08, bodyMat, 3, bodyMat, 1.2); // hood
  b.box(-hw + 0.08, 0.62, -len / 2 + 0.06, hw - 0.08, 0.94, -len / 2 + 1.12, bodyMat, 3, bodyMat, 1.2); // trunk
  // Engine grill & bumpers
  b.box(-hw + 0.14, 0.56, len / 2 - 0.1, hw - 0.14, 0.8, len / 2 + 0.04, M_RUST_IRON, 0);
  b.box(-hw + 0.06, 0.38, len / 2 - 0.06, hw - 0.06, 0.54, len / 2 + 0.14, M_PLASTER, 0);
  b.box(-hw + 0.06, 0.38, -len / 2 - 0.14, hw - 0.06, 0.54, -len / 2 + 0.06, M_PLASTER, 0);
  // Headlights (2 small pale boxes)
  b.box(-hw + 0.18, 0.72, len / 2 - 0.06, -hw + 0.46, 0.88, len / 2 - 0.02, M_PORCELAIN, 0);
  b.box(hw - 0.46, 0.72, len / 2 - 0.06, hw - 0.18, 0.88, len / 2 - 0.02, M_PORCELAIN, 0);

  // Cabin: roof, pillars and window openings! Driver door (+X side? local +X side door removed!)
  const cabZ0 = -len / 2 + 1.12, cabZ1 = len / 2 - 1.32, roofY = 1.52;
  // Roof plate
  b.box(-hw + 0.2, roofY - 0.06, cabZ0 + 0.05, hw - 0.2, roofY, cabZ1 - 0.05, bodyMat, 3, bodyMat, 1.1);
  // Roof collider slab (hollow cabin inside!)
  // Corner pillars (4 corners with slight rake via beam)
  const pillars: [number, number, number, number][] = [
    [-hw + 0.24, cabZ0 + 0.12, -hw + 0.16, cabZ0 - 0.25], // rear left
    [hw - 0.24, cabZ0 + 0.12, hw - 0.16, cabZ0 - 0.25],   // rear right
    [-hw + 0.24, cabZ1 - 0.12, -hw + 0.14, cabZ1 + 0.3],  // front left
    [hw - 0.24, cabZ1 - 0.12, hw - 0.14, cabZ1 + 0.3],    // front right
  ];
  for (const [px, pz, tx, tz] of pillars) b.beam(px, 0.92, pz, tx, roofY - 0.05, tz, 0.11, bodyMat, 0.11, 200);
  // Left side door closed (+X missing! Open doorway on +X side at z near cabZ1 so you can fly right into driver seat!)
  b.box(-hw + 0.1, 0.6, cabZ0 + 0.1, -hw + 0.24, 0.98, cabZ1 - 0.1, bodyMat, 3, bodyMat, 1); // left door sheet metal below window
  // Rear door small sheet on +X rear quarter so doorway window is wide open between z = cabZ1 - 0.2 and cabZ0 + 0.8
  b.box(hw - 0.24, 0.6, cabZ0 + 0.1, hw - 0.1, 0.96, cabZ0 + 0.85, bodyMat, 0);
  // Interior seats (front bench + back bench) inside cabin!
  b.box(-hw + 0.32, 0.62, cabZ1 - 0.85, hw - 0.32, 0.92, cabZ1 - 0.15, M_FABRIC, 0); // front seat cushion
  b.box(-hw + 0.32, 0.88, cabZ1 - 0.18, hw - 0.32, 1.32, cabZ1 - 0.02, M_FABRIC, 0);  // front seat back
  b.box(-hw + 0.32, 0.62, cabZ0 + 0.12, hw - 0.32, 0.92, cabZ0 + 0.8, M_FABRIC, 0);   // rear seat
  b.box(-hw + 0.32, 0.88, cabZ0 - 0.02, hw - 0.32, 1.32, cabZ0 + 0.14, M_FABRIC, 0);  // rear backrest
  // Dashboard & steering wheel hint
  b.box(-hw + 0.24, 0.92, cabZ1 + 0.08, hw - 0.24, 1.12, cabZ1 + 0.36, M_DARK_WOOD, 0);
  b.beam(hw - 0.65, 1.05, cabZ1 + 0.15, hw - 0.65, 1.3, cabZ1 - 0.12, 0.32, M_RUST_IRON, 0.08, 180);

  // 4 wheels (tyres) sunk slightly into soil
  for (const [wx, wz] of [[-hw + 0.05, len / 2 - 0.95], [hw - 0.05, len / 2 - 0.95], [-hw + 0.05, -len / 2 + 0.92], [hw - 0.05, -len / 2 + 0.92]]) {
    tyreRing(b, wx, 0.31, wz, 0.33, 0.22, M_RUST_IRON);
  }
  // Colliders for car wheels/axles & side sills so it feels solid, cabin accessible from open door & open windows!
  b.col.push(-hw - 0.05, 0.0, len / 2 - 1.25, -hw + 0.3, 0.62, len / 2 - 0.65);
  b.col.push(hw - 0.3, 0.0, len / 2 - 1.25, hw + 0.05, 0.62, len / 2 - 0.65);
  b.col.push(-hw - 0.05, 0.0, -len / 2 + 0.62, -hw + 0.3, 0.62, -len / 2 + 1.22);
  b.col.push(hw - 0.3, 0.0, -len / 2 + 0.62, hw + 0.05, 0.62, -len / 2 + 1.22);
  applyPropAO(b);
  return b;
}

function applyPropAO(b: B) {
  for (let i = 0; i < b.a.length; i += 4) if (b.a[i] === 255) b.a[i] = 212;
  b.box6.length = 0;
}

/** Merge a sub-builder into main village B at (cx, cy, cz) in village local coords rotated by hy (rad) */
function mergeInto(dst: B, src: B, cx: number, cy: number, cz: number, hy: number) {
  const c = Math.cos(hy), s = Math.sin(hy);
  const v0 = dst.p.length / 3;
  const np = src.p.length / 3;
  for (let i = 0; i < np; i++) {
    const lx = src.p[i * 3], ly = src.p[i * 3 + 1], lz = src.p[i * 3 + 2];
    const rx = lx * c + lz * s, rz = -lx * s + lz * c;
    dst.p.push(rx + cx, ly + cy, rz + cz);
    const nx = src.n[i * 4] / 127, ny = src.n[i * 4 + 1] / 127, nz = src.n[i * 4 + 2] / 127;
    const rnx = nx * c + nz * s, rnz = -nx * s + nz * c;
    dst.n.push(Math.round(rnx * 127), Math.round(ny * 127), Math.round(rnz * 127), 0);
    dst.a.push(src.a[i * 4], src.a[i * 4 + 1], src.a[i * 4 + 2], src.a[i * 4 + 3]);
  }
  for (let k = 0; k < src.i.length; k++) dst.i.push(src.i[k] + v0);
}

/** Collect sub-builder local colliders into world-space Coll groups matching Three.js mesh transform */
function addColl(coll: Coll[], hb: B, v: Village, hcx: number, hcy: number, hcz: number, hy: number) {
  if (!hb.col.length) return;
  // world position of village-local point (hcx, hcy, hcz)
  const wx = v.x + hcx * v.c + hcz * v.s;
  const wz = v.z - hcx * v.s + hcz * v.c;
  const yaw = v.yaw + hy;
  const rad = Math.max(...Array.from({ length: hb.col.length / 6 }, (_, i) => {
    const x = hb.col[i * 6 + 3], y = hb.col[i * 6 + 4], z = hb.col[i * 6 + 5];
    return Math.hypot(x, y, z);
  }), 4);
  coll.push({ x: wx, y: v.y + hcy, z: wz, c: Math.cos(yaw), s: Math.sin(yaw), r: rad + 2, b: new Float32Array(hb.col) });
}

/** Simple local placement of object geometry in village local coords at ground height */
function groundAtLocal(v: Village, lx: number, lz: number): [number, number, number] {
  const wx = v.x + lx * v.c + lz * v.s;
  const wz = v.z - lx * v.s + lz * v.c;
  const gy = heightAt(wx, wz);
  return [wx, wz, gy - v.y];
}

/** Build leaning fences along local line segment using heightAt per post */
function buildFenceLine(outB: B, outColl: Coll[], v: Village, x0: number, z0: number, x1: number, z1: number, R: Rnd, ruin: number) {
  const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
  if (len < 1) return;
  const ux = dx / len, uz = dz / len;
  const nSegs = Math.floor(len / 2.6);
  for (let s = 0; s < nSegs; s++) {
    const t0 = (s * 2.6) / len, t1 = Math.min(1, ((s + 1) * 2.6) / len);
    const ax = x0 + dx * t0, az = z0 + dz * t0;
    const bx = x0 + dx * t1, bz = z0 + dz * t1;
    const [, , ay] = groundAtLocal(v, ax, az);
    const [, , by] = groundAtLocal(v, bx, bz);
    // Convert endpoints to world -> fence runs are drawn in main village mesh directly:
    const pickets = Math.max(2, Math.floor(Math.hypot(bx - ax, bz - az) / 0.29));
    const leanA = (R() - 0.5) * 0.32 * (0.4 + ruin), leanB = (R() - 0.5) * 0.28 * (0.4 + ruin);
    // Rails (2 thin slats along line, sagging slightly)
    for (const ry of [0.42, 1.02]) {
      outB.beam(ax, ay + ry, az, bx, by + ry * 0.95, bz, 0.06, M_PLANK, 0.08, 205);
    }
    for (let p = 0; p < pickets; p++) {
      if (R() < 0.12 + ruin * 0.22) continue; // missing rotten pickets!
      const f = (p + 0.5) / pickets;
      const px = lerp(ax, bx, f), pz = lerp(az, bz, f), py = lerp(ay, by, f);
      const ph = 1.22 + (R() - 0.5) * 0.25;
      const lx = (R() - 0.5) * 0.22 * (0.5 + ruin) + leanA * p / Math.max(1, pickets);
      const mat = R() < 0.12 ? M_PAINT_GREEN : M_PLANK;
      outB.beam(px, py - 0.12, pz, px + lx, py + ph - R() * 0.12, pz + leanB, 0.15, mat, 0.035, 215);
    }
    // One coarse collider box along fence segment if not too ruined (height ~1.15m so easy to fly over!)
    if (ruin < 0.72) {
      const mxL = (ax + bx) * 0.5, mzL = (az + bz) * 0.5;
      const wyaw = v.yaw + Math.atan2(ux, uz); // local x across, z along line? Use Coll frame: local Z along fence
      const wx = v.x + mxL * v.c + mzL * v.s, wz = v.z - mxL * v.s + mzL * v.c;
      void wyaw;
      const segL = Math.hypot(bx - ax, bz - az);
      // world yaw so local Z aligns with fence direction (ux, uz)
      const dirWx = ux * v.c + uz * v.s, dirWz = -ux * v.s + uz * v.c;
      const cY = Math.atan2(dirWx, dirWz);
      outColl.push({
        x: wx, y: v.y + (ay + by) * 0.5, z: wz,
        c: Math.cos(cY), s: Math.sin(cY),
        r: segL * 0.6 + 1.2,
        b: new Float32Array([-0.08, -0.3, -segL / 2, 0.08, 1.12, segL / 2]),
      });
    }
  }
}

/** Build the whole abandoned village */
export function buildVillage(v: Village): { mesh: Mesh; coll: Coll[] } {
  const R = rng(v.seed + 77), vb = new B(), coll: Coll[] = [];
  const kind = v.kind; // 0 hamlet, 1 village, 2 big village

  interface Placed { lx: number; lz: number; hy: number; hx: number; hz: number; gy: number; }
  const placed: Placed[] = v.houses.map((h) => {
    const wx = v.x + h.lx * v.c + h.lz * v.s, wz = v.z - h.lx * v.s + h.lz * v.c;
    const gY = heightAt(wx, wz);
    return { lx: h.lx, lz: h.lz, hy: h.hy, hx: h.hx, hz: h.hz, gy: gY - v.y + 0.1 };
  });

  // Sort houses along street to group and build each house individually (with local colliders & AO bake)
  for (const p of placed) {
    const spec: HouseSpec = {
      hx: p.hx, hz: p.hz, wallH: 2.75 + R() * 0.65,
      roofKind: Math.floor(R() * 2.4),
      matWall: (() => { const r = R(); return r < 0.54 ? M_LOG : r < 0.74 ? M_PLANK : r < 0.88 ? M_PAINT_BLUE : M_PAINT_GREEN; })(),
      inMat: R() < 0.55 ? M_WALLPAPER_A : R() < 0.8 ? M_WALLPAPER_B : M_PLANK,
      roofMat: (() => { const r = R(); return r < 0.56 ? M_ROOF_GREY : M_ROOF_RUST; })(),
      trimMat: (() => { const r = R(); return r < 0.42 ? M_TRIM : r < 0.78 ? M_PAINT_BLUE : M_PAINT_GREEN; })(),
      ruin: 0.25 + R() * 0.65,
      doorsX: 1,
      windows: 3 + (R() < 0.45 ? 1 : 0) + (kind === 2 && R() < 0.35 ? 1 : 0),
      interior: R() < 0.68, // ~2/3 of houses have full furnished interiors
      logWall: true,
      seed: Math.floor(R() * 1e9),
      lean: R(),
    };
    spec.logWall = spec.matWall === M_LOG;
    const house = buildHouse(spec);
    mergeInto(vb, house.b, p.lx, p.gy, p.lz, p.hy);
    addColl(coll, house.b, v, p.lx, p.gy, p.lz, p.hy);
    house.b.p.length = 0;

    // Yard details around this house (shed, well, fences, garden beds, greenhouse, woodpile, barrels, car)
    // Direction "away from street" in village local coords is side = sign(lx)
    const side = p.lx > 0 ? 1 : -1;
    // Yard bounds in village local coords: front at |lx| = 9.5 (facing street), house at |lx| = |p.lx|
    const frontFenceX = side * 9.2;
    const plotHalfL = p.hz + 3.5;
    const lz0 = p.lz - plotHalfL, lz1 = p.lz + plotHalfL;
    // Front fence (broken gaps for driveway) — only parts along front (skipping middle 3.6m gate)
    if (R() < 0.86) {
      buildFenceLine(vb, coll, v, frontFenceX, lz0, frontFenceX, p.lz - 2.0, R, 0.2 + R() * 0.7);
      buildFenceLine(vb, coll, v, frontFenceX, p.lz + 2.0, frontFenceX, lz1, R, 0.2 + R() * 0.7);
    }
    // Side fences along plot sides going back
    const backX = p.lx + side * 14.5;
    buildFenceLine(vb, coll, v, frontFenceX, lz0, backX, lz0, R, 0.3 + R() * 0.65);
    if (R() < 0.8) buildFenceLine(vb, coll, v, frontFenceX, lz1, backX, lz1, R, 0.3 + R() * 0.65);

    // Woodpile against side/back wall
    if (R() < 0.82) {
      const wpLx = p.lx + side * (p.hx + 1.2), wpLz = p.lz - p.hz * 0.4;
      const [ , , gyL] = groundAtLocal(v, wpLx, wpLz);
      const wp = buildWoodpile(0.62, 2.6 + R() * 1.4);
      mergeInto(vb, wp, wpLx, gyL, wpLz, side > 0 ? 0 : Math.PI);
      coll.push({ x: v.x + wpLx * v.c + wpLz * v.s, y: v.y + gyL, z: v.z - wpLx * v.s + wpLz * v.c, c: v.c, s: v.s, r: 4, b: new Float32Array([-0.4, 0, -1.3, 0.4, 1.05, 1.3]) });
    }

    // Outbuilding (shed) in back of yard
    const shedLx = p.lx + side * (8.5 + R() * 3.2), shedLz = p.lz + (R() < 0.5 ? -1 : 1) * (p.hz + 4.2);
    // Ensure shed is inside plot & not colliding with neighbour
    if (Math.abs(shedLx) < 38 && placed.every((o) => o === p || Math.hypot(o.lx - shedLx, o.lz - shedLz) > o.hx + 4)) {
      const [ , , sgyL] = groundAtLocal(v, shedLx, shedLz);
      const sh = buildShed(3.3 + R() * 0.8, 4.2 + R() * 1.2, 2.35 + R() * 0.3, Math.floor(R() * 1e9));
      const shy = R() * Math.PI * 2;
      mergeInto(vb, sh, shedLx, sgyL + 0.05, shedLz, shy);
      addColl(coll, sh, v, shedLx, sgyL + 0.05, shedLz, shy);
    }

    // Old well in yard (common in 45% of yards)
    if (R() < 0.45) {
      const wLx = side * (7.4 + R() * 1.4), wLz = p.lz + (R() < 0.5 ? -1 : 1) * (p.hz + 2.2);
      const [ , , wgy] = groundAtLocal(v, wLx, wLz);
      const wb = buildWell();
      mergeInto(vb, wb, wLx, wgy, wLz, R() * 1.5);
      addColl(coll, wb, v, wLx, wgy, wLz, 0);
    }

    // Overgrown vegetable garden beds (борозды) in rear of yard
    const gx0 = p.lx + side * (p.hx + 3.6), rows = 4 + Math.floor(R() * 4), rowDir = R() < 0.5 ? 0 : 1;
    for (let r = 0; r < rows; r++) {
      const gx = gx0 + side * r * 1.25;
      const gz0 = p.lz - 4.8, gz1 = p.lz + 4.8;
      if (Math.abs(gx) > 42) continue;
      const [ , , g0y] = groundAtLocal(v, gx, gz0), [ , , g1y] = groundAtLocal(v, gx, gz1);
      const gy = (g0y + g1y) * 0.5;
      if (rowDir === 0) vb.box(gx - 0.4, gy - 0.25, gz0, gx + 0.4, gy - 0.06, gz1, M_PLANK, 0, M_PLANK, 4);
      // Draw soil beds using mud material? STR_F L=8 uses mud texture! Use material M_SOIL below:
      const segB = new B();
      // We'll draw beds with soil material 8 via custom boxes in soilMat below
      void segB;
      drawSoilRidge(vb, gx, gy, gz0, gz1, rowDir);
    }

    // Greenhouse frame (in ~22% of plots)
    if (R() < 0.24) {
      const ghLx = gx0 + side * (rows * 1.25 + 2.6), ghLz = p.lz + 2.0;
      if (Math.abs(ghLx) < 48) {
        const [ , , ghy] = groundAtLocal(v, ghLx, ghLz);
        const gh = buildGreenhouse(3.0, 5.4, 2.2);
        mergeInto(vb, gh, ghLx, ghy, ghLz, side * Math.PI * 0.5);
        addColl(coll, gh, v, ghLx, ghy, ghLz, side * Math.PI * 0.5);
      }
    }


  }

  // Cleanly draw barrels & items via local helper (overwrite no-op ones placed above are at ground?) ->
  // Better draw barrels deterministically below in one clean pass:
  return finishVillage(v, vb, coll, placed, R);
}

function drawSoilRidge(vb: B, gx: number, gy: number, z0: number, z1: number, _dir: number) {
  vb.box(gx - 0.38, gy - 0.25, z0, gx + 0.38, gy - 0.05, z1, 8, 0, 8, 3.5); // L=8 handled in STR_F as dark soil (mud texture L=8)
}

function finishVillage(v: Village, vb: B, coll: Coll[], placed: { lx: number; lz: number; hy: number; hx: number; hz: number; gy: number }[], R: Rnd) {
  // Barrels in yards (clean local placement)
  for (const p of placed) {
    const side = p.lx > 0 ? 1 : -1;
    const nb = 2 + Math.floor(R() * 3);
    for (let i = 0; i < nb; i++) {
      const bxL = p.lx + side * (p.hx * 0.55) + (R() - 0.5) * 2.2;
      const bzL = p.lz - p.hz - 1.1 - i * 0.85;
      const wx = v.x + bxL * v.c + bzL * v.s, wz = v.z - bxL * v.s + bzL * v.c;
      const gy = heightAt(wx, wz);
      const by = gy - v.y;
      // Vertical barrel via lathe into temp B then merge
      const tb = new B();
      tb.lathe([0.28, 0.31, 0.32, 0.31, 0.28], 0, 0.86, 10, M_RUST_IRON, false, () => 0.85);
      mergeLatheBarrel(vb, tb, bxL, by, bzL);
      coll.push({ x: wx, y: gy, z: wz, c: 1, s: 0, r: 2.2, b: new Float32Array([-0.32, 0, -0.32, 0.32, 0.86, 0.32]) });
    }
  }

  // Old rusty cars parked in yards or along village dirt street (1 to 4 depending on village size)
  const nCars = (v.kind === 0 ? 1 : v.kind === 1 ? 2 + Math.floor(R() * 2) : 3 + Math.floor(R() * 3));
  for (let i = 0; i < nCars; i++) {
    const side = R() < 0.5 ? -1 : 1;
    const inYard = R() < 0.55;
    const cxL = side * (inYard ? 7.4 + R() * 2.2 : 3.8 + R() * 2.0) * (inYard ? 1 : 1);
    // Avoid placing cars right on house door lane (keep outside house footprint)
    const czL = (placed.length ? placed[Math.floor(R() * placed.length)].lz : 0) + (R() - 0.5) * 14;
    const cx = Math.abs(cxL) < 9.5 && inYard ? side * 7.2 : cxL;
    const carYaw = v.yaw + (R() - 0.5) * 0.6;
    void carYaw;
    const wx = v.x + cx * v.c + czL * v.s, wz = v.z - cx * v.s + czL * v.c;
    const gy = heightAt(wx, wz);
    const chy = (R() - 0.5) * 0.9; // yaw relative to street
    const cb = buildOldCar(Math.floor(R() * 1e9));
    // Cars are placed directly in world-ish group -> use village local coords for mesh, exact gy for Y
    const localY = gy - v.y;
    mergeInto(vb, cb, cx, localY, czL, chy);
    // Colliders for car in car's own world yaw (chy relative to village)
    coll.push({ x: wx, y: gy, z: wz, c: Math.cos(v.yaw + chy), s: Math.sin(v.yaw + chy), r: 3.2, b: new Float32Array(cb.col) });
  }

  // Old weathered village entrance sign (blue & white wooden boards)
  {
    const sx = -7.2, sz = -(v.kind === 0 ? 26 : v.kind === 1 ? 68 : 116);
    const [ , , sgy] = groundAtLocal(v, sx, sz);
    const sb = new B();
    sb.beam(-0.8, -0.5, 0, -0.8, 2.05, 0, 0.11, M_PLANK, 0.11, 215);
    sb.beam(0.8, -0.5, 0, 0.8, 2.05, 0, 0.11, M_PLANK, 0.11, 215);
    sb.box(-1.05, 1.2, -0.04, 1.05, 1.95, 0.04, M_PLANK, 0, M_PLANK, 4);
    sb.box(-1.02, 1.24, -0.045, 1.02, 1.48, 0.045, M_PAINT_BLUE, 0);
    sb.box(-1.02, 1.68, -0.045, 1.02, 1.72, 0.045, M_TRIM, 0);
    for (let k = 0; k < 5; k++) sb.box(-0.75 + k * 0.32, 1.76, -0.05, -0.55 + k * 0.32, 1.84, 0.05, M_DARK_WOOD, 0);
    mergeInto(vb, sb, sx, sgy, sz, Math.PI / 2);
  }

  // Household debris / wooden crates / planks lying near houses
  for (let i = 0; i < placed.length * 2; i++) {
    const p = placed[i % Math.max(1, placed.length)];
    if (!p) break;
    const dxL = p.lx + (R() - 0.5) * 14, dzL = p.lz + (R() - 0.5) * 16;
    const [ , , gy] = groundAtLocal(v, dxL, dzL);
    const w = 0.5 + R() * 0.7, d = 0.45 + R() * 0.5, h = 0.35 + R() * 0.35;
    vb.box(dxL - w / 2, gy - 0.05, dzL - d / 2, dxL + w / 2, gy + h - 0.05, dzL + d / 2, M_PLANK, 0, M_WOOD_FLOOR, 4);
  }

  return { mesh: vb.mesh(), coll };
}

function mergeLatheBarrel(vb: B, src: B, cx: number, cy: number, cz: number) {
  // merge lathe directly in village local coords (no rotation needed since symmetric!)
  mergeInto(vb, src, cx, cy, cz, 0);
}

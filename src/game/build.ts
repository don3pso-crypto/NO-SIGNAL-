/**
 * Procedural concrete relics. Everything is assembled from boxes / beams / lathes,
 * then ambient light is baked per-vertex by ray casting against the same boxes,
 * which gives soft window light inside the buildings.
 */
import { rng, clamp, lerp, roadH, roadX, heightAt, newSmp, natural, sample, type Site } from "./gen";

export const M_CONC = 9, M_DARK = 10, M_BOARD = 11, M_PLASTER = 12, M_BRICK = 13, M_FLOOR = 14, M_IRON = 15, M_ASPH = 7, M_STEEL = 20;

/** Collision group: boxes axis-aligned in a yawed local frame; optional surface of revolution */
export interface Coll {
  x: number; y: number; z: number; c: number; s: number;
  r: number; // broad-phase radius
  b: Float32Array; // stride 6: min, max
  rev?: number[]; // [y0, y1, thickness, legCount, legY, ...radii sampled uniformly y0..y1]
}
export interface Mesh {
  p: Float32Array; n: Int8Array; a: Uint8Array; i: Uint32Array;
}
export interface Built { mesh: Mesh; coll: Coll[]; }

const DIRS: number[][] = [];
{
  const N = 30;
  for (let i = 0; i < N; i++) {
    const u = (i + 0.5) / N, r = Math.sqrt(u), ph = i * 2.399963;
    DIRS.push([r * Math.cos(ph), Math.sqrt(1 - u), r * Math.sin(ph)]); // cosine weighted around +Y
  }
}

export class B {
  p: number[] = []; n: number[] = []; a: number[] = []; i: number[] = [];
  box6: number[] = []; // occluders
  col: number[] = []; // colliders
  faces: { v0: number; cnt: number }[] = [];

  quad(o: number[], u: number[], v: number[], nu: number, nv: number, n: number[], mat: number, ao = 255) {
    const b0 = this.p.length / 3;
    for (let j = 0; j <= nv; j++)
      for (let i = 0; i <= nu; i++) {
        const s = i / nu, t = j / nv;
        this.p.push(o[0] + u[0] * s + v[0] * t, o[1] + u[1] * s + v[1] * t, o[2] + u[2] * s + v[2] * t);
        this.n.push(n[0] * 127, n[1] * 127, n[2] * 127, 0);
        this.a.push(ao, mat, 128, 128);
      }
    const w = nu + 1;
    // winding so that u x v == n
    const cx = u[1] * v[2] - u[2] * v[1], cy = u[2] * v[0] - u[0] * v[2], cz = u[0] * v[1] - u[1] * v[0];
    const f = cx * n[0] + cy * n[1] + cz * n[2] > 0;
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        const k = b0 + j * w + i;
        if (f) this.i.push(k, k + 1, k + w + 1, k, k + w + 1, k + w);
        else this.i.push(k, k + w + 1, k + 1, k, k + w, k + w + 1);
      }
  }
  /** axis-aligned box. flags: 1 collide, 2 occlude */
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, mat: number, fl = 3, topMat = mat, step = 2.7) {
    const sx = x1 - x0, sy = y1 - y0, sz = z1 - z0;
    if (sx <= 0.001 || sy <= 0.001 || sz <= 0.001) return;
    const d = (l: number) => clamp(Math.ceil(l / step), 1, 26);
    const nx = d(sx), ny = d(sy), nz = d(sz);
    this.quad([x0, y1, z0], [sx, 0, 0], [0, 0, sz], nx, nz, [0, 1, 0], topMat);
    if (y0 > 0.2) this.quad([x0, y0, z0], [sx, 0, 0], [0, 0, sz], nx, nz, [0, -1, 0], mat);
    this.quad([x0, y0, z1], [sx, 0, 0], [0, sy, 0], nx, ny, [0, 0, 1], mat);
    this.quad([x0, y0, z0], [sx, 0, 0], [0, sy, 0], nx, ny, [0, 0, -1], mat);
    this.quad([x1, y0, z0], [0, 0, sz], [0, sy, 0], nz, ny, [1, 0, 0], mat);
    this.quad([x0, y0, z0], [0, 0, sz], [0, sy, 0], nz, ny, [-1, 0, 0], mat);
    if (fl & 2) this.box6.push(x0, y0, z0, x1, y1, z1);
    if (fl & 1) this.col.push(x0, y0, z0, x1, y1, z1);
  }
  /** square-section beam between two points */
  beam(ax: number, ay: number, az: number, bx: number, by: number, bz: number, w: number, mat: number, w2 = w, ao = 200) {
    let dx = bx - ax, dy = by - ay, dz = bz - az;
    const l = Math.hypot(dx, dy, dz) || 1;
    dx /= l; dy /= l; dz /= l;
    let ux = 0, uy = 1, uz = 0;
    if (Math.abs(dy) > 0.95) { ux = 1; uy = 0; }
    let sx = dy * uz - dz * uy, sy = dz * ux - dx * uz, sz = dx * uy - dy * ux;
    const sl = Math.hypot(sx, sy, sz);
    sx /= sl; sy /= sl; sz /= sl;
    const tx = sy * dz - sz * dy, ty = sz * dx - sx * dz, tz = sx * dy - sy * dx;
    const L = [bx - ax, by - ay, bz - az], h = w / 2, k = w2 / 2;
    const c = (a: number, b: number) => [ax + sx * a + tx * b, ay + sy * a + ty * b, az + sz * a + tz * b];
    this.quad(c(h, -k), [tx * w2, ty * w2, tz * w2], L, 1, 1, [sx, sy, sz], mat, ao);
    this.quad(c(-h, -k), [tx * w2, ty * w2, tz * w2], L, 1, 1, [-sx, -sy, -sz], mat, ao);
    this.quad(c(-h, k), [sx * w, sy * w, sz * w], L, 1, 1, [tx, ty, tz], mat, ao);
    this.quad(c(-h, -k), [sx * w, sy * w, sz * w], L, 1, 1, [-tx, -ty, -tz], mat, ao);
  }

  /** surface of revolution, radii sampled uniformly between y0..y1 */
  lathe(rad: number[], y0: number, y1: number, seg: number, mat: number, inside: boolean, ao: (y: number) => number) {
    const b0 = this.p.length / 3, m = rad.length - 1;
    for (let j = 0; j <= m; j++) {
      const y = lerp(y0, y1, j / m), r = rad[j];
      const dr = (rad[Math.min(m, j + 1)] - rad[Math.max(0, j - 1)]) / (((y1 - y0) / m) * (j === 0 || j === m ? 1 : 2));
      const nl = Math.hypot(1, dr), sg = inside ? -1 : 1;
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        this.p.push(c * r, y, s * r);
        this.n.push((sg * c * 127) / nl, (sg * -dr * 127) / nl, (sg * s * 127) / nl, 0);
        this.a.push(clamp(ao(y) * 255, 0, 255), mat, inside ? 128 : 128 + c * 60, 200);
      }
    }
    const w = seg + 1;
    for (let j = 0; j < m; j++)
      for (let i = 0; i < seg; i++) {
        const k = b0 + j * w + i;
        if (inside) this.i.push(k, k + 1, k + w + 1, k, k + w + 1, k + w);
        else this.i.push(k, k + w + 1, k + 1, k, k + w, k + w + 1);
      }
  }

  /** per-vertex sky visibility + bent normal, only for vertices with ao==255 marker */
  bake(from = 0) {
    const bx = this.box6, nb = bx.length / 6;
    if (!nb) return;
    // uniform grid
    let mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
    for (let i = 0; i < nb; i++) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], bx[i * 6 + k]); mx[k] = Math.max(mx[k], bx[i * 6 + 3 + k]); }
    const C = 3.2, g = [0, 1, 2].map((k) => Math.max(1, Math.ceil((mx[k] - mn[k]) / C) + 1));
    const cells: number[][] = Array.from({ length: g[0] * g[1] * g[2] }, () => []);
    const ci = (v: number, k: number) => clamp(Math.floor((v - mn[k]) / C), 0, g[k] - 1);
    for (let i = 0; i < nb; i++) {
      const a = [0, 1, 2].map((k) => ci(bx[i * 6 + k], k)), b = [0, 1, 2].map((k) => ci(bx[i * 6 + 3 + k], k));
      for (let z = a[2]; z <= b[2]; z++) for (let y = a[1]; y <= b[1]; y++) for (let x = a[0]; x <= b[0]; x++) cells[(z * g[1] + y) * g[0] + x].push(i * 6);
    }
    const hit = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
      const ix = 1 / (dx || 1e-9), iy = 1 / (dy || 1e-9), iz = 1 / (dz || 1e-9);
      // enter grid
      let t = 0;
      const o = [ox, oy, oz], d = [dx, dy, dz], inv = [ix, iy, iz];
      let tmax = 34;
      for (let k = 0; k < 3; k++) {
        const hi = mn[k] + g[k] * C;
        let a = (mn[k] - o[k]) * inv[k], b = (hi - o[k]) * inv[k];
        if (a > b) { const q = a; a = b; b = q; }
        t = Math.max(t, a);
        tmax = Math.min(tmax, b);
      }
      if (t > tmax) return false;
      const px = ox + dx * (t + 1e-4), py = oy + dy * (t + 1e-4), pz = oz + dz * (t + 1e-4);
      let x = ci(px, 0), y = ci(py, 1), z = ci(pz, 2);
      const sx = d[0] > 0 ? 1 : -1, sy = d[1] > 0 ? 1 : -1, sz = d[2] > 0 ? 1 : -1;
      let tx = (mn[0] + (x + (sx > 0 ? 1 : 0)) * C - ox) * ix, ty = (mn[1] + (y + (sy > 0 ? 1 : 0)) * C - oy) * iy, tz = (mn[2] + (z + (sz > 0 ? 1 : 0)) * C - oz) * iz;
      const ddx = Math.abs(C * ix), ddy = Math.abs(C * iy), ddz = Math.abs(C * iz);
      for (let it = 0; it < 40; it++) {
        const c = cells[(z * g[1] + y) * g[0] + x];
        for (let q = 0; q < c.length; q++) {
          const k = c[q];
          let a = (bx[k] - ox) * ix, b = (bx[k + 3] - ox) * ix, e = (bx[k + 1] - oy) * iy, f = (bx[k + 4] - oy) * iy;
          if (a > b) { const w = a; a = b; b = w; }
          if (e > f) { const w = e; e = f; f = w; }
          a = a > e ? a : e; b = b < f ? b : f;
          if (a > b) continue;
          e = (bx[k + 2] - oz) * iz; f = (bx[k + 5] - oz) * iz;
          if (e > f) { const w = e; e = f; f = w; }
          a = a > e ? a : e; b = b < f ? b : f;
          if (a <= b && b > 0.001 && a < 34) return true;
        }
        if (tx < ty && tx < tz) { x += sx; if (tx > tmax) return false; tx += ddx; }
        else if (ty < tz) { y += sy; if (ty > tmax) return false; ty += ddy; }
        else { z += sz; if (tz > tmax) return false; tz += ddz; }
        if (x < 0 || y < 0 || z < 0 || x >= g[0] || y >= g[1] || z >= g[2]) return false;
      }
      return false;
    };
    const nv = this.p.length / 3;
    for (let v = from; v < nv; v++) {
      if (this.a[v * 4] !== 255) continue;
      const nx = this.n[v * 4] / 127, ny = this.n[v * 4 + 1] / 127, nz = this.n[v * 4 + 2] / 127;
      const ox = this.p[v * 3] + nx * 0.06, oy = this.p[v * 3 + 1] + ny * 0.06, oz = this.p[v * 3 + 2] + nz * 0.06;
      // basis
      let tx: number, ty: number, tz: number;
      if (Math.abs(ny) > 0.9) { tx = 1; ty = 0; tz = 0; } else { tx = 0; ty = 1; tz = 0; }
      const bx2 = ny * tz - nz * ty, by2 = nz * tx - nx * tz, bz2 = nx * ty - ny * tx;
      let vis = 0, cx = 0, cz = 0;
      for (const d of DIRS) {
        const dx = tx * d[0] + nx * d[1] + bx2 * d[2], dy = ty * d[0] + ny * d[1] + by2 * d[2], dz = tz * d[0] + nz * d[1] + bz2 * d[2];
        if (hit(ox, oy, oz, dx, dy, dz)) continue;
        const w = dy > -0.02 ? 1 : 0.3; // ground bounce
        vis += w;
        cx += dx * w;
        cz += dz * w;
      }
      vis /= DIRS.length;
      this.a[v * 4] = clamp(vis * 254, 4, 254);
      this.a[v * 4 + 2] = clamp(128 + (cx / DIRS.length) * 120, 0, 255);
      this.a[v * 4 + 3] = clamp(128 + (cz / DIRS.length) * 120, 0, 255);
    }
  }
  mesh(): Mesh {
    return { p: new Float32Array(this.p), n: new Int8Array(this.n), a: new Uint8Array(this.a), i: new Uint32Array(this.i) };
  }
}

/* ---------------------------------------------------------------- frame */
function frame(b: B, R: () => number) {
  const nx = 5 + Math.floor(R() * 3), nz = 2 + Math.floor(R() * 2.6), fl = 4 + Math.floor(R() * 6), S = 6, fh = 3.5;
  const X = (nx * S) / 2, Z = (nz * S) / 2;
  b.box(-X - 1, -1.2, -Z - 1, X + 1, 0.12, Z + 1, M_CONC, 3, M_FLOOR);
  const ruin = Math.floor(R() * nx), core = 1 + Math.floor(R() * (nx - 2));
  for (let f = 0; f < fl; f++) {
    const y = f * fh + 0.12, top = f === fl - 1;
    for (let i = 0; i <= nx; i++)
      for (let j = 0; j <= nz; j++) {
        const x = -X + i * S, z = -Z + j * S;
        const h = top ? fh * (0.35 + R() * 0.65) : fh;
        if (top && R() < 0.12) continue;
        b.box(x - 0.22, y, z - 0.22, x + 0.22, y + h, z + 0.22, M_BOARD);
        if (top) for (let q = 0; q < 4; q++) b.beam(x + (q & 1 ? 0.14 : -0.14), y + h, z + (q & 2 ? 0.14 : -0.14), x + (q & 1 ? 0.14 : -0.14) + (R() - 0.5) * 0.35, y + h + 0.8 + R() * 0.5, z + (q & 2 ? 0.14 : -0.14) + (R() - 0.5) * 0.35, 0.028, M_STEEL);
      }
    if (top) break;
    const yt = y + fh;
    for (let j = 0; j <= nz; j++) b.box(-X, yt - 0.62, -Z + j * S - 0.17, X, yt - 0.2, -Z + j * S + 0.17, M_BOARD);
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++) {
        const miss = R() < 0.05 + 0.16 * (f / fl) + (Math.abs(i - ruin) < 1 && f > 0 ? 0.42 : 0);
        if (miss || (i === core && j === 0)) continue;
        const x = -X + i * S, z = -Z + j * S;
        if (R() < 0.12) b.box(x, yt - 0.2, z, x + S, yt, z + S * (0.4 + R() * 0.3), M_CONC, 3, M_FLOOR);
        else b.box(x, yt - 0.2, z, x + S, yt, z + S, M_CONC, 3, M_FLOOR);
      }
    // lift / stair core
    {
      const x0 = -X + core * S + 0.4, z0 = -Z + 0.3, x1 = x0 + 5.2, z1 = z0 + 5;
      b.box(x0, y, z0, x0 + 0.2, yt, z1, M_DARK);
      b.box(x1 - 0.2, y, z0, x1, yt, z1, M_DARK);
      b.box(x0 + 0.2, y, z1 - 0.2, x0 + 1.7, yt, z1, M_DARK);
      b.box(x0 + 3.1, y, z1 - 0.2, x1 - 0.2, yt, z1, M_DARK);
      b.box(x0 + 1.7, y + 2.2, z1 - 0.2, x0 + 3.1, yt, z1, M_DARK);
      const st = 7;
      for (let q = 0; q < st; q++) b.box(x0 + 0.25 + q * 0.62, y + (q * fh) / st, z0 + 0.3, x0 + 0.25 + (q + 1) * 0.62, y + ((q + 1) * fh) / st, z0 + 1.7, M_CONC, 3, M_FLOOR, 4);
    }
    // infill masonry
    const wall = (x0: number, z0: number, ax: boolean) => {
      const r = R(), t = 0.13, m = R() < 0.72 ? M_BRICK : M_PLASTER, y1 = yt - 0.62, L = S - 0.44;
      const W = (a: number, b0: number, c: number, d: number) => (ax ? b.box(x0 + 0.22 + a, b0, z0 - t, x0 + 0.22 + c, d, z0 + t, m) : b.box(x0 - t, b0, z0 + 0.22 + a, x0 + t, d, z0 + 0.22 + c, m));
      if (r < 0.3) W(0, y, L, y1);
      else if (r < 0.72) {
        W(0, y, L, y + 0.95);
        W(0, y1 - 0.45, L, y1);
        W(0, y + 0.95, 1.35, y1 - 0.45);
        W(L - 1.35, y + 0.95, L, y1 - 0.45);
      } else {
        const n = 4;
        for (let q = 0; q < n; q++) W((q * L) / n, y, ((q + 1) * L) / n, y + 0.3 + R() * 1.9);
      }
    };
    const pw = 0.5 * (1 - f / (fl + 1)) + 0.12;
    for (let i = 0; i < nx; i++) {
      if (R() < pw) wall(-X + i * S, -Z, true);
      if (R() < pw) wall(-X + i * S, Z, true);
      for (let j = 1; j < nz; j++) if (R() < 0.13) wall(-X + i * S, -Z + j * S, true);
    }
    for (let j = 0; j < nz; j++) {
      if (R() < pw) wall(-X, -Z + j * S, false);
      if (R() < pw) wall(X, -Z + j * S, false);
    }
  }
  // tower crane
  if (R() < 0.62) {
    const cx = X + 5.5, cz = (R() - 0.5) * Z, H = fl * fh + 14 + R() * 8, w = 0.85;
    for (let q = 0; q < 4; q++) b.beam(cx + (q & 1 ? w : -w), 0, cz + (q & 2 ? w : -w), cx + (q & 1 ? w : -w), H, cz + (q & 2 ? w : -w), 0.16, M_STEEL);
    for (let y = 0; y < H - 1.7; y += 1.7)
      for (let q = 0; q < 4; q++) {
        const c = [[-w, -w], [w, -w], [w, w], [-w, w]], p = c[q], n = c[(q + 1) & 3];
        b.beam(cx + p[0], y, cz + p[1], cx + n[0], y + 1.7, cz + n[1], 0.07, M_STEEL);
        b.beam(cx + p[0], y + 1.7, cz + p[1], cx + n[0], y + 1.7, cz + n[1], 0.07, M_STEEL);
      }
    const jl = 34, bl = 11, a = R() * 6.28, c = Math.cos(a), s = Math.sin(a);
    for (const o of [-0.6, 0.6]) b.beam(cx - c * bl - s * o, H, cz - s * bl + c * o, cx + c * jl - s * o, H, cz + s * jl + c * o, 0.14, M_STEEL);
    b.beam(cx, H + 1.2, cz, cx + c * jl, H + 0.9, cz + s * jl, 0.13, M_STEEL);
    for (let q = 0; q < jl; q += 1.7) {
      const e = (q / 1.7) % 2 ? 1 : -1;
      b.beam(cx + c * q - s * 0.6 * e, H, cz + s * q + c * 0.6 * e, cx + c * (q + 1.7), H + 1.1, cz + s * (q + 1.7), 0.06, M_STEEL);
      b.beam(cx + c * q - s * 0.6 * e, H, cz + s * q + c * 0.6 * e, cx + c * (q + 1.7) + s * 0.6 * e, H, cz + s * (q + 1.7) - c * 0.6 * e, 0.06, M_STEEL);
    }
    b.beam(cx, H, cz, cx, H + 6, cz, 0.3, M_STEEL);
    b.beam(cx, H + 6, cz, cx + c * jl * 0.72, H + 1, cz + s * jl * 0.72, 0.05, M_STEEL);
    b.beam(cx, H + 6, cz, cx - c * bl, H + 0.1, cz - s * bl, 0.05, M_STEEL);
    b.beam(cx - c * (bl - 1), H - 1.5, cz - s * (bl - 1), cx - c * (bl - 1), H, cz - s * (bl - 1), 1.7, M_CONC);
    b.beam(cx + c * 22, H - 9 - R() * 8, cz + s * 22, cx + c * 22, H, cz + s * 22, 0.035, M_STEEL);
    b.col.push(cx - w, 0, cz - w, cx + w, H, cz + w);
  }
}

/* ----------------------------------------------------------------- hall */
function hall(b: B, R: () => number) {
  const X = 12, n = 13, S = 6, Z = (n * S) / 2, H = 9.6;
  b.box(-X - 0.6, -1.2, -Z - 0.6, X + 0.6, 0.1, Z + 0.6, M_CONC, 3, M_FLOOR);
  const hole = R() * 9, hole2 = R() * 9;
  for (let i = 0; i <= n; i++) {
    const z = -Z + i * S;
    for (const sx of [-1, 1]) {
      b.box(sx * X - 0.3, 0.1, z - 0.25, sx * X + 0.3, H, z + 0.25, M_BOARD);
      b.box(sx * (X - 0.62) - 0.32, 6.5, z - 0.22, sx * (X - 0.62) + 0.32, 7.05, z + 0.22, M_BOARD);
    }
    // roof truss
    b.box(-X, H - 0.12, z - 0.08, X, H + 0.06, z + 0.08, M_STEEL, 1);
    b.beam(-X, H + 1.15, z, 0, H + 1.95, z, 0.16, M_STEEL);
    b.beam(0, H + 1.95, z, X, H + 1.15, z, 0.16, M_STEEL);
    for (let q = 0; q < 8; q++) {
      const x0 = -X + q * 3, x1 = x0 + 3, t0 = H + 1.15 + 0.8 * (1 - Math.abs(x0) / X), t1 = H + 1.15 + 0.8 * (1 - Math.abs(x1) / X);
      if (q & 1) b.beam(x0, t0, z, x1, H, z, 0.08, M_STEEL);
      else b.beam(x0, H, z, x1, t1, z, 0.08, M_STEEL);
      b.beam(x0, H, z, x0, t0, z, 0.08, M_STEEL);
    }
  }
  for (const sx of [-1, 1]) b.box(sx * (X - 0.62) - 0.16, 7.05, -Z, sx * (X - 0.62) + 0.16, 7.5, Z, M_STEEL);
  // overhead crane
  const cz = (R() - 0.5) * Z;
  b.box(-X + 0.5, 7.5, cz - 0.9, X - 0.5, 8.25, cz - 0.55, M_IRON);
  b.box(-X + 0.5, 7.5, cz + 0.55, X - 0.5, 8.25, cz + 0.9, M_IRON);
  b.box(2, 7.7, cz - 0.7, 3.6, 8.5, cz + 0.7, M_IRON);
  b.beam(2.8, 4.4, cz, 2.8, 7.7, cz, 0.04, M_STEEL);
  // roof panels with collapsed areas
  for (let i = 0; i < n; i++)
    for (let q = 0; q < 8; q++) {
      const g = Math.sin(i * 0.9 + hole) * Math.cos(q * 0.8 + hole2) + (R() - 0.5) * 0.9;
      if (g > 0.34) continue;
      const x0 = -X + q * 3, z = -Z + i * S, y = H + 1.2 + 0.8 * (1 - Math.abs(x0 + 1.5) / X);
      b.box(x0, y, z, x0 + 3, y + 0.16, z + S, M_CONC, 3, M_DARK, 3.1);
    }
  // side walls
  for (let i = 0; i < n; i++)
    for (const sx of [-1, 1]) {
      const z0 = -Z + i * S + 0.25, z1 = z0 + S - 0.5, r = R(), t = 0.16, x = sx * (X + 0.02);
      const W = (y0: number, y1: number, a = z0, c = z1, m = M_BRICK) => b.box(x - t, y0, a, x + t, y1, c, m);
      W(7.6, H);
      if (r < 0.14) continue;
      if (r < 0.3) { for (let q = 0; q < 4; q++) W(0.1, 0.5 + R() * 2.4, z0 + (q * (z1 - z0)) / 4, z0 + ((q + 1) * (z1 - z0)) / 4); continue; }
      W(0.1, 2.5);
      for (let q = 0; q < 4; q++) {
        const zz = z0 + ((q + 0.5) * (z1 - z0)) / 4;
        if (R() < 0.75) b.box(x - 0.07, 2.5, zz - 0.07, x + 0.07, 7.6, zz + 0.07, M_CONC, 3, M_CONC, 6);
      }
      for (const yy of [4.2, 5.9]) if (R() < 0.8) b.box(x - 0.07, yy - 0.07, z0, x + 0.07, yy + 0.07, z1, M_CONC, 3, M_CONC, 6);
      if (R() < 0.25) W(2.5, 7.6, z0, z0 + 2.7);
    }
  // gables with gates
  for (const sz of [-1, 1]) {
    const z = sz * (Z + 0.1), t = 0.17, W = (x0: number, y0: number, x1: number, y1: number) => b.box(x0, y0, z - t, x1, y1, z + t, M_BRICK);
    W(-X, 0.1, -7.5, H + 1); W(7.5, 0.1, X, H + 1);
    W(-7.5, 6.2, 7.5, H + 1.2);
    W(-2.2, 0.1, 2.2, 6.2);
    W(-6, H + 1.2, 6, H + 1.7);
  }
  // machinery plinths
  for (let q = 0; q < 6; q++) {
    const x = (R() - 0.5) * 15, z = (R() - 0.5) * Z * 1.7, w = 0.8 + R() * 1.4, l = 1 + R() * 2.4, h = 0.4 + R() * 1.5;
    b.box(x - w, 0.1, z - l, x + w, 0.1 + h, z + l, R() < 0.5 ? M_CONC : M_IRON, 3);
  }
}

/* ---------------------------------------------------------- panel block */
function panel(b: B, R: () => number) {
  const n = 18 + Math.floor(R() * 3), S = 3.3, fl = 5 + (R() < 0.4 ? 4 : 0), fh = 2.85, X = (n * S) / 2, Z = 5.9, t = 0.16;
  b.box(-X - 0.4, -1.2, -Z - 0.4, X + 0.4, 0.5, Z + 0.4, M_DARK, 3, M_FLOOR);
  const y0 = 0.5, rc = R() < 0.65 ? 2 + Math.floor(R() * (n - 7)) : 99, rw = 3 + Math.floor(R() * 3);
  const gone = (i: number, f: number) => i >= rc && i < rc + rw && f >= 1 + (Math.abs(i - rc - rw / 2) | 0);
  for (let f = 0; f < fl; f++) {
    const y = y0 + f * fh, yt = y + fh;
    for (const sz of [-1, 1]) {
      // spandrels in runs between ruined parts
      let i = 0;
      while (i < n) {
        if (gone(i, f)) { i++; continue; }
        let e = i;
        while (e < n && !gone(e, f)) e++;
        const x0 = -X + i * S, x1 = -X + e * S;
        b.box(x0, y, sz * Z - t, x1, y + 0.85, sz * Z + t, M_PLASTER);
        b.box(x0, yt - 0.42, sz * Z - t, x1, yt, sz * Z + t, M_PLASTER);
        i = e;
      }
      for (let q = 0; q <= n; q++) {
        if (gone(q, f) && gone(q - 1, f)) continue;
        const x = -X + q * S, w = q === 0 || q === n ? 0.5 : 0.85;
        b.box(Math.max(-X, x - w), y + 0.85, sz * Z - t, Math.min(X, x + w), yt - 0.42, sz * Z + t, M_PLASTER, 3, M_PLASTER, 3);
      }
    }
    for (let i = 0; i < n; i++) {
      if (gone(i, f + 1) || (f === fl - 1 && gone(i, f))) continue;
      b.box(-X + i * S, yt - 0.16, -Z, -X + (i + 1) * S, yt, Z, M_CONC, 3, f === fl - 1 ? M_DARK : M_FLOOR, 3.4);
    }
    for (let i = 0; i <= n; i += 2) {
      if (gone(i, f)) continue;
      const x = -X + i * S, end = i === 0 || i === n;
      if (end) { b.box(x - t, y, -Z, x + t, yt, Z, M_PLASTER); continue; }
      for (const sz of [-1, 1]) {
        const d = 1.2 + R() * 2.4, a = sz < 0 ? -Z : 0.9, c = sz < 0 ? -0.9 : Z;
        b.box(x - 0.08, y, a, x + 0.08, yt - 0.16, a + d, M_PLASTER);
        b.box(x - 0.08, y, a + d + 1, x + 0.08, yt - 0.16, c, M_PLASTER);
        b.box(x - 0.08, y + 2.05, a + d, x + 0.08, yt - 0.16, a + d + 1, M_PLASTER);
      }
    }
    for (let i = 0; i < n; i += 2) {
      if (gone(i, f) || gone(i + 1, f) || R() < 0.25) continue;
      const x = -X + i * S;
      for (const sz of [-0.9, 0.9]) {
        b.box(x + 0.1, y, sz - 0.07, x + 2.3, yt - 0.16, sz + 0.07, M_PLASTER);
        b.box(x + 3.3, y, sz - 0.07, x + S * 2 - 0.1, yt - 0.16, sz + 0.07, M_PLASTER);
      }
    }
    if (f > 0)
      for (let i = 1; i < n - 1; i += 3) {
        if (gone(i, f) || R() < 0.12) continue;
        const x = -X + i * S + 0.15, z = Z + t;
        b.box(x, y - 0.12, z, x + 3, y, z + 1.05, M_CONC);
        if (R() < 0.78) b.box(x, y, z + 0.98, x + 3, y + 0.95, z + 1.05, R() < 0.5 ? M_IRON : M_PLASTER);
      }
  }
  const yr = y0 + fl * fh;
  for (const sz of [-1, 1]) b.box(-X, yr, sz * Z - 0.12, rc < 99 ? -X + rc * S : X, yr + 0.55, sz * Z + 0.12, M_CONC);
  for (let q = 0; q < 3; q++) { const x = -X + 5 + q * 18; if (x < X - 4 && !gone(Math.floor((x + X) / S), fl - 1)) b.box(x, yr, -1.4, x + 3.2, yr + 2.2, 1.6, M_BRICK); }
}

/* -------------------------------------------------------- cooling tower */
function tower(b: B, R: () => number): number[] {
  const H = 52 + R() * 10, y0 = 6, N = 26, rad: number[] = [], Rt = 13.4, yt = H * 0.74, a = H * 0.52;
  for (let j = 0; j <= N; j++) { const y = lerp(y0, H, j / N); rad.push(Rt * Math.sqrt(1 + ((y - yt) / a) ** 2)); }
  const top = rad[N], th = 0.5;
  b.lathe(rad.map((r) => r + th / 2), y0, H, 64, M_CONC, false, () => 0.92);
  b.lathe(rad.map((r) => r - th / 2), y0, H, 64, M_DARK, true, (y) => 0.07 + 0.85 * ((top * top) / (top * top + (H - y) ** 2)) + 0.12 * Math.max(0, 1 - (y - y0) / 14));
  // rims
  const rim = (y: number, r: number, up: number) => { for (let i = 0; i < 64; i++) { const p = (i / 64) * 6.28319, q = ((i + 1) / 64) * 6.28319, r0 = r - th / 2, r1 = r + th / 2; const k = b.p.length / 3; for (const [A, rr] of [[p, r0], [p, r1], [q, r1], [q, r0]]) { b.p.push(Math.cos(A) * rr, y, Math.sin(A) * rr); b.n.push(0, 127 * up, 0, 0); b.a.push(up > 0 ? 240 : 90, M_CONC, 128, 128); } if (up > 0) b.i.push(k, k + 2, k + 1, k, k + 3, k + 2); else b.i.push(k, k + 1, k + 2, k, k + 2, k + 3); } };
  rim(H, rad[N], 1); rim(y0, rad[0], -1);
  const legs = 30, rb = rad[0] + 1.9;
  for (let i = 0; i < legs; i++) {
    const A = (i / legs) * 6.28319, h = 3.14159 / legs;
    for (const s of [-1, 1]) b.beam(Math.cos(A) * rb, 0, Math.sin(A) * rb, Math.cos(A + s * h) * rad[0], y0 + 0.15, Math.sin(A + s * h) * rad[0], 0.55, M_BOARD, 0.55, 150);
  }
  b.box(-rb * 0.72, -1.2, -rb * 0.72, rb * 0.72, 0.08, rb * 0.72, M_CONC, 1, M_FLOOR, 5);
  return [y0, H, th, legs, y0, ...rad];
}

/** brick chimney next to a hall */
function chimney(b: B, R: () => number, x: number, z: number): Coll {
  const H = 34 + R() * 22, N = 14, rad: number[] = [], k0 = b.p.length / 3;
  for (let j = 0; j <= N; j++) rad.push(lerp(2.5, 1.45, j / N) + (j === N ? 0.12 : 0));
  b.lathe(rad, 0, H, 24, M_BRICK, false, () => 0.93);
  b.lathe(rad.map((r) => r - 0.35), H - 6, H, 20, M_DARK, true, (y) => 0.1 + 0.5 * clamp((y - H + 6) / 6, 0, 1));
  for (let k = k0; k < b.p.length / 3; k++) { b.p[k * 3] += x; b.p[k * 3 + 2] += z; }
  return { x, y: 0, z, c: 1, s: 0, r: H + 4, b: new Float32Array(0), rev: [0, H, 0.4, 0, 0, ...rad] };
}

export function buildSite(s: Site): Built {
  const b = new B(), R = rng(s.seed), coll: Coll[] = [];
  let rev: number[] | undefined, ch: Coll | null = null;
  if (s.type === 0) frame(b, R);
  else if (s.type === 1) { hall(b, R); if (R() < 0.75) ch = chimney(b, R, 21 * (R() < 0.5 ? -1 : 1), (R() - 0.5) * 50); }
  else if (s.type === 2) panel(b, R);
  else rev = tower(b, R);
  if (s.type !== 3) b.bake();
  else for (let v = 0; v < b.p.length / 3; v++) if (b.a[v * 4] === 255) { const r = Math.hypot(b.p[v * 3], b.p[v * 3 + 2]); b.a[v * 4] = r < 19 ? 60 : 170; }
  if (ch) {
    const lx = ch.x, lz = ch.z, gy = heightAt(s.x + lx * s.c + lz * s.s, s.z - lx * s.s + lz * s.c) - s.y;
    const nv = b.p.length / 3;
    // sink the chimney to local ground
    for (let v = 0; v < nv; v++) if (Math.hypot(b.p[v * 3] - lx, b.p[v * 3 + 2] - lz) < 2.7 && Math.abs(lx) > 14) b.p[v * 3 + 1] += Math.min(0, gy) - 0.3;
    coll.push({ x: s.x + lx * s.c + lz * s.s, y: s.y + Math.min(0, gy) - 0.3, z: s.z - lx * s.s + lz * s.c, c: 1, s: 0, r: ch.r, b: new Float32Array(0), rev: ch.rev });
  }
  let r = 0;
  for (let i = 0; i < b.p.length; i += 3) r = Math.max(r, Math.hypot(b.p[i], b.p[i + 1], b.p[i + 2]));
  coll.unshift({ x: s.x, y: s.y, z: s.z, c: s.c, s: s.s, r: r + 1, b: new Float32Array(b.col), rev });
  return { mesh: b.mesh(), coll };
}

/* --------------------------------------------------------------- viaduct */
export const BR_TILE = 96;
/** Bridge deck for road i, z-range [k*96, (k+1)*96]. Positions relative to (originX, 0, k*96) */
export function buildBridge(i: number, k: number): (Built & { ox: number }) | null {
  const Z0 = k * BR_TILE, o = newSmp(), ST = 8, n = BR_TILE / ST;
  const ox = Math.round(roadX(i, Z0 + BR_TILE / 2));
  const dh = (z: number) => { const x = roadX(i, z); natural(x, z, o); return roadH(i, z) - o.h; };
  let any = false;
  const on: boolean[] = [];
  for (let q = 0; q < n; q++) { const v = dh(Z0 + q * ST) > 3 || dh(Z0 + (q + 1) * ST) > 3 || o.br > 0.02; on.push(v); any = any || v; }
  if (!any) return null;
  const b = new B(), coll: Coll[] = [];
  for (let q = 0; q < n; q++) {
    if (!on[q]) continue;
    const z0 = Z0 + q * ST, z1 = z0 + ST, x0 = roadX(i, z0), x1 = roadX(i, z1), y0 = roadH(i, z0) + 0.02, y1 = roadH(i, z1) + 0.02;
    const P = (z: number) => { const s = (roadX(i, z + 3) - roadX(i, z - 3)) / 6, l = Math.hypot(1, s); return [1 / l, -s / l]; };
    const a = P(z0), c = P(z1);
    const pt = (e: number, off: number, dy: number) => (e ? [x1 - ox + c[0] * off, y1 + dy, z1 - Z0 + c[1] * off] : [x0 - ox + a[0] * off, y0 + dy, z0 - Z0 + a[1] * off]);
    const strip = (o0: number, h0: number, o1: number, h1: number, mat: number, ao: number) => {
      const A = pt(0, o0, h0), Bb = pt(0, o1, h1), C = pt(1, o0, h0), D = pt(1, o1, h1), v = b.p.length / 3;
      const ux = Bb[0] - A[0], uy = Bb[1] - A[1], uz = Bb[2] - A[2], vx = C[0] - A[0], vy = C[1] - A[1], vz = C[2] - A[2];
      let nx = vy * uz - vz * uy, ny = vz * ux - vx * uz, nz = vx * uy - vy * ux;
      const l = Math.hypot(nx, ny, nz) || 1; nx /= l; ny /= l; nz /= l;
      for (const p of [A, Bb, C, D]) { b.p.push(p[0], p[1], p[2]); b.n.push(nx * 127, ny * 127, nz * 127, 0); b.a.push(ao, mat, mat === M_ASPH ? (p === A || p === C ? 0 : 255) : 128, 128); }
      b.i.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    };
    const W = 5.1;
    strip(-W, 0, W, 0, M_ASPH, 250);
    for (const s of [-1, 1]) {
      const I = (a0: number, h0: number, a1: number, h1: number, m: number, ao: number) => (s > 0 ? strip(a0, h0, a1, h1, m, ao) : strip(-a1, h1, -a0, h0, m, ao));
      I(W - 0.3, 0.75, W, 0.75, M_CONC, 245);
      I(W, 0.75, W, -0.55, M_BOARD, 225);
      I(W, -0.55, 3.1, -0.75, M_BOARD, 70);
      // deep edge beam / skirt: reaches down to meet the approach embankment
      // so the deck never visually floats above the terrain at the junction
      I(3.1, -0.75, 2.9, -3.4, M_BOARD, 95);
      I(2.9, -3.4, 2.7, -3.9, M_BOARD, 60);
      // inner parapet
      const A = s > 0 ? [W - 0.3, 0, W - 0.3, 0.75] : [-(W - 0.3), 0.75, -(W - 0.3), 0];
      strip(A[0], A[1], A[2], A[3], M_CONC, 210);
    }
    strip(2.7, -3.9, -2.7, -3.9, M_BOARD, 48);
    const mx = (x0 + x1) / 2, mz = (z0 + z1) / 2, my = (y0 + y1) / 2, dir = Math.atan2(x1 - x0, z1 - z0), L = Math.hypot(x1 - x0, ST) / 2 + 0.3;
    const sl = Math.abs(y1 - y0) / 2;
    coll.push({ x: mx, y: my, z: mz, c: Math.cos(dir), s: Math.sin(dir), r: 8, b: new Float32Array([-W, -0.7 - sl, -L, W, 0.02 + sl * 0.2, L, -2.8, -3.9, -L, 2.8, -0.6, L, W - 0.3, 0, -L, W, 0.8, L, -W, 0, -L, -W + 0.3, 0.8, L]) });
    // piers
    const gq = Math.floor(z0 / ST);
    if (((gq % 4) + 4) % 4 === 0) {
      natural(mx, mz, o);
      const g = Math.min(o.h, 0) - 3, topY = my - 2.1;
      if (topY - Math.max(o.h, 0) > 2.5) {
        const co = Math.cos(dir), si = Math.sin(dir), pr = (w: number, l: number, ya: number, yb: number, w2: number, mat: number, a0: number, a1: number) => {
          const pc = (sx: number, sz: number, ww: number, y: number) => [mx - ox + sx * ww * co + sz * l * si, y, mz - Z0 - sx * ww * si + sz * l * co];
          const F = [[1, -1, 1, 1, co, -si], [-1, 1, -1, -1, -co, si], [1, 1, -1, 1, si, co], [-1, -1, 1, -1, -si, -co]];
          for (const f of F) {
            const rows = Math.max(1, Math.ceil((yb - ya) / 4)), v = b.p.length / 3;
            for (let r = 0; r <= rows; r++) { const t = r / rows, y = lerp(ya, yb, t), ww = lerp(w, w2, t); for (const [sx, sz] of [[f[0], f[1]], [f[2], f[3]]]) { const p = pc(sx, sz, ww, y); b.p.push(p[0], p[1], p[2]); b.n.push(f[4] * 127, 0, f[5] * 127, 0); b.a.push(lerp(a0, a1, t), mat, 128 + f[4] * 40, 128 + f[5] * 40); } }
            for (let r = 0; r < rows; r++) { const k2 = v + r * 2; b.i.push(k2, k2 + 2, k2 + 1, k2 + 1, k2 + 2, k2 + 3); }
          }
        };
        pr(2.1, 0.75, g, topY - 1.5, 2.1, M_BOARD, 235, 170);
        pr(2.1, 0.85, topY - 1.5, topY, 3.6, M_BOARD, 150, 60);
        coll.push({ x: mx, y: 0, z: mz, c: co, s: si, r: Math.max(20, topY + 6), b: new Float32Array([-2.1, g, -0.75, 2.1, topY - 1.5, 0.75, -3.2, topY - 1.5, -0.85, 3.2, topY, 0.85]) });
      }
    }
  }
  // Abutments: solid concrete seats at the bridge ends anchor the deck to the
  // approach embankment so the span never reads as floating. Detected at every
  // on/off transition of the deck segments (incl. tile boundaries via dh probe).
  const abut = (z: number) => {
    const x = roadX(i, z), y = roadH(i, z) + 0.02;
    natural(x, z, o);
    const gy = Math.min(o.h, y - 1.5) - 1.2; // down into the embankment
    const s = (roadX(i, z + 3) - roadX(i, z - 3)) / 6, l = Math.hypot(1, s);
    const px = 1 / l, pz = -s / l, hw = 5.6, hl = 2.2;
    const c4 = [[-hw, -hl], [hw, -hl], [hw, hl], [-hw, hl]];
    const v = b.p.length / 3;
    for (const [lx] of c4) { b.p.push(x - ox + px * lx, y, z - Z0 + pz * lx); b.n.push(0, 127, 0, 0); b.a.push(200, M_CONC, 128, 128); }
    for (const [lx] of c4) { b.p.push(x - ox + px * lx, gy, z - Z0 + pz * lx); b.n.push(0, 127, 0, 0); b.a.push(120, M_CONC, 128, 128); }
    b.i.push(v, v + 1, v + 2, v, v + 2, v + 3, v + 4, v + 6, v + 5, v + 4, v + 7, v + 6);
    // side faces
    for (let k = 0; k < 4; k++) {
      const k2 = (k + 1) % 4, A = v + k, Bv = v + k2, C = v + 4 + k2, D = v + 4 + k;
      b.i.push(A, C, Bv, A, D, C);
    }
    coll.push({ x, y: gy, z, c: Math.cos(Math.atan2(px, pz)), s: Math.sin(Math.atan2(px, pz)), r: 9, b: new Float32Array([-hw, 0, -hl, hw, y - gy, hl]) });
  };
  for (let q = 0; q < n; q++) {
    const prevOn = q > 0 ? on[q - 1] : dh(Z0 - ST) > 3;
    const nextOn = q < n - 1 ? on[q + 1] : dh(Z0 + BR_TILE + ST) > 3;
    if (on[q] && !prevOn) abut(Z0 + q * ST);
    if (on[q] && !nextOn) abut(Z0 + (q + 1) * ST);
  }
  return { mesh: b.mesh(), coll, ox };
}

/* ---------------------------------------------------------------- pylon */
export const PYLON_H = 36;
export const WIRE_PTS: [number, number][] = [[-7.6, 25.3], [7.6, 25.3], [-10.4, 30.3], [10.4, 30.3], [-6.4, 34.6], [6.4, 34.6], [0, PYLON_H + 0.2]];
export function buildPylon(): Mesh {
  const b = new B(), W = (y: number) => (y < 23 ? lerp(3.6, 1.05, y / 23) : lerp(1.05, 0.5, (y - 23) / 13));
  const ys = [0, 5.4, 10, 14, 17.4, 20.4, 23, 25.6, 28.2, 30.8, 33.4, PYLON_H];
  const C = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (let k = 0; k < ys.length - 1; k++) {
    const a = W(ys[k]), c = W(ys[k + 1]), th = k < 6 ? 0.2 : 0.13;
    for (let q = 0; q < 4; q++) {
      const p = C[q], n = C[(q + 1) & 3];
      b.beam(p[0] * a, ys[k], p[1] * a, p[0] * c, ys[k + 1], p[1] * c, th, M_STEEL, th, 230);
      b.beam(p[0] * a, ys[k], p[1] * a, n[0] * c, ys[k + 1], n[1] * c, 0.085, M_STEEL, 0.085, 230);
      b.beam(n[0] * a, ys[k], n[1] * a, p[0] * c, ys[k + 1], p[1] * c, 0.085, M_STEEL, 0.085, 230);
      b.beam(p[0] * c, ys[k + 1], p[1] * c, n[0] * c, ys[k + 1], n[1] * c, 0.08, M_STEEL, 0.08, 230);
    }
  }
  for (const [x, y] of WIRE_PTS) {
    if (x === 0) continue;
    const s = Math.sign(x), w = W(y + 1.9), y1 = y + 1.7;
    for (const e of [-1, 1]) {
      b.beam(s * w, y1, e * w, x, y1, 0, 0.12, M_STEEL, 0.12, 230);
      b.beam(s * w * 0.9, y1 + 1.7, e * w * 0.9, x, y1 + 0.05, 0, 0.1, M_STEEL, 0.1, 230);
    }
    for (let t = 0.25; t < 0.95; t += 0.25) b.beam(lerp(s * w, x, t), y1, -w * (1 - t), lerp(s * w, x, t), y1, w * (1 - t), 0.07, M_STEEL, 0.07, 230);
    b.beam(x, y, 0, x, y1, 0, 0.17, M_DARK, 0.17, 200);
  }
  for (const c of C) b.box(c[0] * 3.6 - 0.5, -1.5, c[1] * 3.6 - 0.5, c[0] * 3.6 + 0.5, 0.35, c[1] * 3.6 + 0.5, M_CONC, 0);
  for (let v = 0; v < b.p.length / 3; v++) if (b.a[v * 4] === 255) b.a[v * 4] = 220;
  return b.mesh();
}


export const POLE_INS: [number, number][] = [[-1.3, 9.82], [0, 9.82], [1.3, 9.82], [-0.95, 8.42], [0.95, 8.42]];
/** Concrete roadside utility pole, 10.3 m. Crossarm along local X, wires along local Z. */
export function buildPole(): Mesh {
  const b = new B();
  b.beam(0, -0.6, 0, 0, 10.3, 0, 0.24, M_PLASTER, 0.24, 245);
  b.box(-0.16, 0, -0.16, 0.16, 2.6, 0.16, M_DARK, 0);
  // crossarms (thin steel)
  b.box(-1.42, 9.38, -0.055, 1.42, 9.46, 0.055, M_STEEL, 0);
  b.box(-1.12, 8.0, -0.05, 1.12, 8.08, 0.05, M_STEEL, 0);
  b.beam(-1.15, 9.4, 0, -0.14, 8.6, 0, 0.05, M_STEEL, 0.05, 225);
  b.beam(1.15, 9.4, 0, 0.14, 8.6, 0, 0.05, M_STEEL, 0.05, 225);
  b.beam(-0.95, 8.02, 0, -0.14, 7.4, 0, 0.05, M_STEEL, 0.05, 225);
  b.beam(0.95, 8.02, 0, 0.14, 7.4, 0, 0.05, M_STEEL, 0.05, 225);
  for (const [x, y] of POLE_INS) {
    b.beam(x, y - 0.34, 0, x, y, 0, 0.11, M_DARK, 0.11, 215);
    b.box(x - 0.07, y - 0.2, -0.07, x + 0.07, y - 0.12, 0.07, M_DARK, 0);
  }
  for (let v = 0; v < b.p.length / 3; v++) if (b.a[v * 4] === 255) b.a[v * 4] = 225;
  return b.mesh();
}

export { sample as _sample };

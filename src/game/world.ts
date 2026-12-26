/** Streams the endless world around the camera and keeps instance buffers fresh */
import * as THREE from "three";
import TileWorker from "./worker?worker&inline";
import type { Assets } from "./assets";
import { makeMaterials, type Mats, type Uniforms } from "./glsl";
import type { Quality } from "./post";
import type { TreeProto } from "./treegen";
import { buildPylon, buildPole, POLE_INS, PYLON_H, WIRE_PTS, BR_TILE, type Coll, type Mesh as RawMesh } from "./build";
import {
  getSeed, heightAt, natural, newSmp, site, villageSlot, stationSlot, railX, RAIL_OFFSET, RAIL_STEP, RAIL_TILE, roadX, roadH, plLine, plNear, plPos, plU, plV, PL_SPAN, PL_YAW, railH as railHeight,
  TREE_TILE, MID_TILE, NEAR_TILE, SITE, ROAD_STEP, K_FERN, POLE_STEP, poleAt,
} from "./gen";

type Msg = Record<string, unknown>;
interface Job { t: string; a: number; b: number; c: number; pr: () => number; alive: () => boolean; drop?: () => void; cb: (m: Msg) => void; }

class Pool {
  ws: Worker[] = []; load: number[] = []; q: Job[] = []; cb = new Map<number, { j: Job; w: number }>(); id = 1;
  constructor(n: number) {
    for (let i = 0; i < n; i++) {
      const w = new TileWorker();
      w.onmessage = (e: MessageEvent) => {
        const m = e.data as Msg & { id: number }, r = this.cb.get(m.id);
        if (!r) return;
        this.cb.delete(m.id);
        this.load[r.w]--;
        r.j.cb(m);
        this.pump();
      };
      this.ws.push(w);
      this.load.push(0);
    }
  }
  init(seed: number) { this.q.length = 0; for (const w of this.ws) w.postMessage({ t: "I", a: seed }); }
  add(j: Job) { this.q.push(j); }
  get pending() { return this.q.length + this.cb.size; }
  pump() {
    if (!this.q.length) return;
    let free = 0;
    for (const l of this.load) free += Math.max(0, 2 - l);
    if (!free) return;
    this.q = this.q.filter((j) => { if (j.alive()) return true; j.drop?.(); return false; });
    const s = this.q.map((j) => ({ j, p: j.pr() })).sort((a, b) => a.p - b.p);
    this.q = s.map((x) => x.j);
    while (this.q.length) {
      let k = 0;
      for (let i = 1; i < this.load.length; i++) if (this.load[i] < this.load[k]) k = i;
      if (this.load[k] >= 2) break;
      const j = this.q.shift()!, id = this.id++;
      this.cb.set(id, { j, w: k });
      this.load[k]++;
      this.ws[k].postMessage({ id, t: j.t, a: j.a, b: j.b, c: j.c });
    }
  }
  dispose() { this.ws.forEach((w) => w.terminate()); }
}

interface Node { ix: number; iz: number; size: number; st: 0 | 1 | 2; mesh?: THREE.Mesh; sh?: THREE.Mesh; mn: number; mx: number; use: number; }
interface Tile { x: number; z: number; st: 0 | 1 | 2; d?: Float32Array; f?: Float32Array; mesh?: THREE.Mesh; sh?: THREE.Mesh; }
interface Built { x: number; z: number; st: 0 | 1 | 2; mesh?: THREE.Mesh; sh?: THREE.Mesh; coll: Coll[]; }

/** growable instanced batch */
class Batch {
  geo = new THREE.InstancedBufferGeometry(); n = 0; cap = 0; A!: Float32Array; Bf!: Float32Array; mesh: THREE.Mesh; sh?: THREE.Mesh;
  constructor(base: THREE.BufferGeometry, mat: THREE.Material, sc: THREE.Scene, shMat?: THREE.Material, shScene?: THREE.Scene, order = 0) {
    for (const k in base.attributes) this.geo.setAttribute(k, base.attributes[k]);
    this.geo.setIndex(base.index);
    this.grow(48);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    sc.add(this.mesh);
    if (shMat && shScene) { this.sh = new THREE.Mesh(this.geo, shMat); this.sh.frustumCulled = false; shScene.add(this.sh); }
  }
  grow(c: number) {
    const a = new Float32Array(c * 4), b = new Float32Array(c * 4);
    if (this.cap) { a.set(this.A); b.set(this.Bf); this.geo.dispose(); }
    this.A = a; this.Bf = b; this.cap = c;
    for (const [k, v] of [["iA", a], ["iB", b]] as const) { const t = new THREE.InstancedBufferAttribute(v, 4); t.setUsage(THREE.DynamicDrawUsage); this.geo.setAttribute(k, t); }
  }
  begin() { this.n = 0; }
  push(x: number, y: number, z: number, s: number, a: number, b: number, c: number, d: number) {
    if (this.n === this.cap) this.grow(this.cap * 2);
    const o = this.n++ * 4;
    this.A[o] = x; this.A[o + 1] = y; this.A[o + 2] = z; this.A[o + 3] = s;
    this.Bf[o] = a; this.Bf[o + 1] = b; this.Bf[o + 2] = c; this.Bf[o + 3] = d;
  }
  end() {
    this.geo.instanceCount = this.n;
    this.mesh.visible = this.n > 0;
    if (this.sh) this.sh.visible = this.n > 0;
    for (const k of ["iA", "iB"]) { const t = this.geo.getAttribute(k) as THREE.InstancedBufferAttribute; t.clearUpdateRanges(); t.addUpdateRange(0, this.n * 4); t.needsUpdate = true; }
  }
}

const key = (a: number, b: number) => a + "," + b;
const OBJ_NAMES = ["rock0_0", "rock0_1", "rock0_2", "rock0_3", "rock0_4", "rock0_5", "rock1_0", "rock1_1", "rock1_2", "rock1_3", "rock1_4", "rock1_5", "rock1_6", "log", "stump", "barrier", "car", "barrel", "tyre", "pole"];

export class World {
  scene = new THREE.Scene(); shScene = new THREE.Scene();
  ox = 0; oz = 0; // floating origin (multiples of 1024)
  mats: Mats; pool: Pool;
  nodes = new Map<string, Node>(); shown = new Set<Node>();
  trees = new Map<string, Tile>(); mids = new Map<string, Tile>(); nears = new Map<string, Tile>();
  sites = new Map<string, Built>(); bridges = new Map<string, Built>(); extra = new Map<string, Built>();
  spans = new Map<string, THREE.Mesh>();
  idx: THREE.BufferAttribute; quad: THREE.BufferGeometry; tuft: THREE.BufferGeometry;
  nearT: Batch[] = []; objs: Batch[][] = []; ferns: Batch[] = []; pyl: Batch; poles: Batch;
  jobsDone: (() => void)[] = []; tick = 0;
  cx = 0; cy = 0; cz = 0; lx = 1e9; lz = 1e9; ly = 0; nx = 1e9; nz = 1e9; dirtyT = true; dirtyO = true; gen = 0;
  GR: number; ready = 0;

  constructor(public U: Uniforms, public A: Assets, public q: Quality, protos: TreeProto[]) {
    this.mats = makeMaterials(U);
    this.pool = new Pool(Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 2)));
    this.GR = q.grass < 0.6 ? 42 : q.grass < 1 ? 50 : 60;
    U.uGR.value = this.GR;
    U.uNear.value.set(q.near * 0.78, q.near);
    U.uTI.value = protos.map((t) => new THREE.Vector4(t.R, t.y1 - t.y0, (t.y0 + t.y1) / 2, t.Rb));
    U.uPU.value = A.meta.plants.map((p) => new THREE.Vector4(...(p.uv as [number, number, number, number])));
    U.uPS.value = A.meta.plants.map((p) => new THREE.Vector2(p.W, p.H));
    // shared terrain topology
    const n = 32, ix: number[] = [], w = n + 1;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { const k = j * w + i; if ((i + j) & 1) ix.push(k, k + w, k + 1, k + 1, k + w, k + w + 1); else ix.push(k, k + w, k + w + 1, k, k + w + 1, k + 1); }
    const b = w * w, E = [(k: number) => k, (k: number) => n * w + k, (k: number) => k * w, (k: number) => k * w + n];
    for (let e = 0; e < 4; e++) for (let k = 0; k < n; k++) { const a = E[e](k), c = E[e](k + 1), s = b + e * w + k; if (e === 0 || e === 3) ix.push(a, c, s, c, s + 1, s); else ix.push(a, s, c, c, s, s + 1); }
    this.idx = new THREE.BufferAttribute(new Uint16Array(ix), 1);
    this.quad = new THREE.BufferGeometry();
    this.quad.setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    this.quad.setIndex([0, 1, 2, 0, 2, 3]);
    const tp: number[] = [], td: number[] = [], ti: number[] = [];
    for (let p = 0; p < 3; p++) for (let y = 0; y < 3; y++) for (let x = -1; x < 2; x += 2) { tp.push(x, y / 2, 0); td.push(p * 1.0472 + 0.2, p === 1 ? -1 : 1, p); if (y < 2 && x < 0) { const k = p * 6 + y * 2; ti.push(k, k + 1, k + 3, k, k + 3, k + 2); } }
    this.tuft = new THREE.BufferGeometry();
    this.tuft.setAttribute("position", new THREE.BufferAttribute(new Float32Array(tp), 3));
    this.tuft.setAttribute("aD", new THREE.BufferAttribute(new Float32Array(td), 3));
    this.tuft.setIndex(ti);
    protos.forEach((t) => this.nearT.push(new Batch(t.geo, this.mats.tree(t.y1, (t.y0 + t.y1) / 2), this.scene)));
    const om = this.mats.obj(235);
    OBJ_NAMES.forEach((o, i) => {
      const L = i < 13 ? [o + "_l0", o + "_l1"] : [o];
      this.objs.push(L.map((g) => new Batch(A.geo(g), om, this.scene, this.mats.depthI, this.shScene, 1)));
    });
    const fm = this.mats.fern(48);
    for (const c of "abcd") this.ferns.push(new Batch(A.geo("fern_" + c), fm, this.scene, undefined, undefined, 2));
    this.pyl = new Batch(this.rawGeo(buildPylon()), this.mats.structI, this.scene, undefined, undefined, 1);
    this.poles = new Batch(this.rawGeo(buildPole()), this.mats.structI, this.scene, undefined, undefined, 1);
    const sky = new THREE.Mesh(new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3)), this.mats.sky);
    sky.frustumCulled = false;
    sky.renderOrder = 20;
    this.scene.add(sky);
    this.scene.matrixWorldAutoUpdate = this.shScene.matrixWorldAutoUpdate = true;
  }

  rawGeo(m: RawMesh) {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(m.p, 3));
    g.setAttribute("normal", new THREE.BufferAttribute(m.n, 4, true));
    g.setAttribute("aux", new THREE.BufferAttribute(m.a, 4, true));
    g.setIndex(new THREE.BufferAttribute(m.i, 1));
    return g;
  }
  place(o: THREE.Object3D | undefined, x: number, y: number, z: number) {
    if (!o) return;
    o.userData.x = x; o.userData.z = z;
    o.position.set(x - this.ox, y, z - this.oz);
  }

  /** wipe everything and start with a new seed */
  restart() {
    this.gen++;
    const kill = (t: { mesh?: THREE.Mesh; sh?: THREE.Mesh }) => this.drop(t);
    for (const m of [this.nodes, this.trees, this.mids, this.nears, this.sites, this.bridges, this.extra]) { m.forEach(kill); m.clear(); }
    this.spans.forEach((m) => { this.scene.remove(m); m.geometry.dispose(); });
    this.spans.clear();
    this.shown.clear();
    this.jobsDone.length = 0;
    this.lx = this.nx = 1e9;
    this.pool.init(getSeed());
  }
  drop(t: { mesh?: THREE.Mesh; sh?: THREE.Mesh }) {
    if (t.mesh) { this.scene.remove(t.mesh); t.mesh.geometry.dispose(); }
    if (t.sh) this.shScene.remove(t.sh);
    t.mesh = t.sh = undefined;
  }

  job(t: string, a: number, b: number, c: number, x: number, z: number, bias: number, alive: () => boolean, cb: (m: Msg) => void, drop?: () => void) {
    const g = this.gen;
    this.pool.add({ t, a, b, c, pr: () => Math.hypot(x - this.cx, z - this.cz) * bias, alive: () => g === this.gen && alive(), drop: () => { if (g === this.gen) drop?.(); }, cb: (m) => { if (g === this.gen) this.jobsDone.push(() => cb(m)); } });
  }

  /* ------------------------------------------------------------- terrain */
  node(ix: number, iz: number, size: number): Node {
    const k = size + ":" + ix + ":" + iz;
    let n = this.nodes.get(k);
    if (!n) { n = { ix, iz, size, st: 0, mn: 0, mx: 60, use: 0 }; this.nodes.set(k, n); }
    n.use = this.tick;
    return n;
  }
  req(n: Node) {
    if (n.st) return;
    n.st = 1;
    const x = n.ix * n.size, z = n.iz * n.size, h = n.size / 2;
    this.job("G", x, z, n.size, x + h, z + h, n.size > 256 ? 0.2 : 0.32, () => this.tick - n.use < 360, (m) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(m.pos as Float32Array, 3));
      g.setAttribute("aN", new THREE.BufferAttribute(m.nrm as Int16Array, 4, true));
      g.setAttribute("aR", new THREE.BufferAttribute(m.road as Float32Array, 2));
      g.setAttribute("aX", new THREE.BufferAttribute(m.aux as Uint8Array, 4, true));
      g.setIndex(this.idx);
      n.mn = m.mn as number; n.mx = m.mx as number;
      const s = n.size;
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(s / 2, (n.mn + n.mx) / 2, s / 2), Math.hypot(s * 0.708, (n.mx - n.mn) / 2));
      n.mesh = new THREE.Mesh(g, this.mats.terrain);
      n.mesh.visible = false;
      n.mesh.renderOrder = 3;
      this.place(n.mesh, x, 0, z);
      this.scene.add(n.mesh);
      if (s <= 256) { n.sh = new THREE.Mesh(g, this.mats.depth); n.sh.visible = false; this.place(n.sh, x, 0, z); this.shScene.add(n.sh); }
      n.st = 2;
      this.lx = 1e9;
    }, () => { if (n.st === 1) n.st = 0; });

  }
  visit(ix: number, iz: number, size: number, out: Set<Node>) {
    const n = this.node(ix, iz, size), h = size / 2;
    const dx = Math.max(Math.abs(this.cx - (ix + 0.5) * size) - h, 0), dz = Math.max(Math.abs(this.cz - (iz + 0.5) * size) - h, 0), dy = Math.max(this.cy - n.mx, 0);
    const d = Math.hypot(dx, dz, dy * 0.8);
    if (size > 32 && d < size * 1.35) {
      const c = [0, 1, 2, 3].map((q) => this.node(ix * 2 + (q & 1), iz * 2 + (q >> 1), h));
      let ok = true;
      for (const k of c) if (k.st !== 2) { this.req(k); ok = false; }
      if (ok) { for (const k of c) this.visit(k.ix, k.iz, h, out); return; }
    }
    if (n.st === 2) out.add(n);
    else this.req(n);
  }
  terrain() {
    const out = new Set<Node>(), R = 1024, a = Math.floor(this.cx / R), b = Math.floor(this.cz / R);
    for (let j = -2; j <= 2; j++) for (let i = -2; i <= 2; i++) this.visit(a + i, b + j, R, out);
    for (const n of this.shown) if (!out.has(n)) { n.mesh!.visible = false; if (n.sh) n.sh.visible = false; }
    for (const n of out) { n.mesh!.visible = true; if (n.sh) n.sh.visible = true; }
    this.shown = out;
    if (this.tick % 20 === 0) for (const [k, n] of this.nodes) if (this.tick - n.use > 240 && n.st !== 1) { this.drop(n); this.nodes.delete(k); }
  }

  /* --------------------------------------------------------------- tiles */
  ring(map: Map<string, Tile>, S: number, R: number, t: string, bias: number, c: number, make: (tl: Tile, m: Msg) => void) {
    const a = Math.floor(this.cx / S), b = Math.floor(this.cz / S), n = Math.ceil(R / S) + 1;
    const far = (tl: Tile) => Math.hypot(Math.max(Math.abs(this.cx - (tl.x + 0.5) * S) - S / 2, 0), Math.max(Math.abs(this.cz - (tl.z + 0.5) * S) - S / 2, 0));
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      const x = a + i, z = b + j, k = key(x, z);
      if (map.has(k)) continue;
      const tl: Tile = { x, z, st: 1 };
      if (far(tl) > R) continue;
      map.set(k, tl);
      this.job(t, x, z, c, (x + 0.5) * S, (z + 0.5) * S, Math.max(bias, 0.55), () => { const o = map.get(k) === tl && far(tl) < R * 1.2; if (!o && map.get(k) === tl) map.delete(k); return o; }, (m) => { if (map.get(k) !== tl) return; tl.st = 2; make(tl, m); });
    }
    for (const [k, tl] of map) if (tl.st === 2 && far(tl) > R * 1.18 + S * 0.5) { this.drop(tl); map.delete(k); this.dirtyO = this.dirtyT = true; }
  }
  inst(base: THREE.BufferGeometry, d: Float32Array, mat: THREE.Material, s: THREE.Sphere, order: number) {
    const g = new THREE.InstancedBufferGeometry();
    for (const k in base.attributes) g.setAttribute(k, base.attributes[k]);
    g.setIndex(base.index);
    const ib = new THREE.InstancedInterleavedBuffer(d, 8, 1);
    g.setAttribute("iA", new THREE.InterleavedBufferAttribute(ib, 4, 0));
    g.setAttribute("iB", new THREE.InterleavedBufferAttribute(ib, 4, 4));
    g.instanceCount = d.length / 8;
    g.boundingSphere = s;
    const m = new THREE.Mesh(g, mat);
    m.renderOrder = order;
    return m;
  }
  tiles() {
    this.ring(this.trees, TREE_TILE, this.q.trees, "T", 0.8, 0, (tl, m) => {
      const d = (tl.d = m.d as Float32Array);
      this.dirtyT = true;
      if (!d.length) return;
      let a = 1e9, b = -1e9;
      for (let i = 1; i < d.length; i += 8) { a = Math.min(a, d[i]); b = Math.max(b, d[i]); }
      b += 27;
      tl.mesh = this.inst(this.quad, d, this.mats.imp, new THREE.Sphere(new THREE.Vector3(64, (a + b) / 2, 64), Math.hypot(96, (b - a) / 2)), 4);
      this.place(tl.mesh, tl.x * TREE_TILE, 0, tl.z * TREE_TILE);
      this.scene.add(tl.mesh);
      tl.sh = new THREE.Mesh(tl.mesh.geometry, this.mats.impSh);
      this.place(tl.sh, tl.x * TREE_TILE, 0, tl.z * TREE_TILE);
      this.shScene.add(tl.sh);
    });
    this.ring(this.mids, MID_TILE, 235, "M", 1, 0, (tl, m) => { tl.d = m.d as Float32Array; this.dirtyO = true; });
    this.ring(this.nears, NEAR_TILE, this.GR, "N", 0.7, this.q.grass, (tl, m) => {
      const g = m.g as Float32Array;
      tl.f = m.m as Float32Array;
      this.dirtyO = true;
      if (!g.length) return;
      let a = 1e9, b = -1e9;
      for (let i = 1; i < g.length; i += 8) { a = Math.min(a, g[i]); b = Math.max(b, g[i]); }
      tl.mesh = this.inst(this.tuft, g, this.mats.grass, new THREE.Sphere(new THREE.Vector3(8, (a + b) / 2 + 0.5, 8), Math.hypot(12.5, (b - a) / 2 + 1)), 2);
      this.place(tl.mesh, tl.x * NEAR_TILE, 0, tl.z * NEAR_TILE);
      this.scene.add(tl.mesh);
    });
  }

  /* ---------------------------------------------------------- structures */
  structures() {
    const R = 1500, S = SITE, a = Math.floor(this.cx / S), b = Math.floor(this.cz / S), n = Math.ceil(R / S);
    const add = (map: Map<string, Built>, k: string, t: string, p: number, q: number, x: number, y: number, z: number, yaw: number) => {
      const bl: Built = { x, z, st: 1, coll: [] };
      map.set(k, bl);
      this.job(t, p, q, 0, x, z, 0.62, () => { const o = map.get(k) === bl && Math.hypot(x - this.cx, z - this.cz) < (map === this.extra ? 3100 : R * 1.25); if (!o && map.get(k) === bl) map.delete(k); return o; }, (m) => {
        if (map.get(k) !== bl) return;
        bl.st = 2;
        if (m.none) return;
        const g = this.rawGeo(m.mesh as RawMesh);
        g.computeBoundingSphere();
        bl.mesh = new THREE.Mesh(g, this.mats.struct);
        bl.mesh.renderOrder = 1;
        bl.mesh.rotation.y = yaw;
        bl.sh = new THREE.Mesh(g, this.mats.depth);
        bl.sh.rotation.y = yaw;
        const X = m.ox !== undefined ? (m.ox as number) : (m.x !== undefined ? (m.x as number) : x);
        const Z = m.ox !== undefined ? q * BR_TILE : (m.z !== undefined ? (m.z as number) : z);
        const Y = m.y !== undefined && (t === "RT") ? (m.y as number) : y;
        this.place(bl.mesh, X, Y, Z);
        this.place(bl.sh, X, Y, Z);
        bl.mesh.rotation.y = t === "RT" || t === "RS" ? 0 : yaw;
        bl.sh.rotation.y = bl.mesh.rotation.y;
        this.scene.add(bl.mesh);
        this.shScene.add(bl.sh);
        bl.coll = m.coll as Coll[];
      });
    };
    const ri0 = Math.round(this.cx / ROAD_STEP), jz0 = Math.floor(this.cz / S), jn = Math.ceil((R * 1.2) / S);
    for (let ri = ri0 - 2; ri <= ri0 + 2; ri++) for (let j = jz0 - jn; j <= jz0 + jn; j++) {
      const k = "C" + key(ri, j);
      if (this.sites.has(k)) continue;
      const s = site(ri, j);
      if (!s) continue;
      if (Math.hypot(s.x - this.cx, s.z - this.cz) < R) add(this.sites, k, "S", ri, j, s.x, s.y, s.z, s.yaw);
    }
    void a; void b; void n;
    const r0 = Math.round(this.cx / ROAD_STEP), t0 = Math.floor(this.cz / BR_TILE), tn = Math.ceil(1300 / BR_TILE);
    for (let i = r0 - 1; i <= r0 + 1; i++) for (let t = t0 - tn; t <= t0 + tn; t++) {
      const k = key(i, t);
      if (this.bridges.has(k)) continue;
      const z = (t + 0.5) * BR_TILE, x = roadX(i, z);
      if (Math.hypot(x - this.cx, z - this.cz) < 1300) add(this.bridges, k, "B", i, t, x, 0, z, 0);
    }
    // Abandoned villages streaming around drone (up to ~2.2 km away)
    const VR = 2250;
    const vd0 = Math.round(this.cx / ROAD_STEP - 0.5), vj0 = Math.floor((this.cz - VR - 400) / 2150), vj1 = Math.ceil((this.cz + VR + 400) / 2150);
    for (let vd = vd0 - 2; vd <= vd0 + 2; vd++) for (let vj = vj0; vj <= vj1; vj++) {
      const vk = "V" + vd + "," + vj;
      if (this.extra.has(vk)) continue;
      const v = villageSlot(vd, vj);
      if (!v) continue;
      if (Math.hypot(v.x - this.cx, v.z - this.cz) < VR + v.innerR) add(this.extra, vk, "V", vd, vj, v.x, v.y, v.z, v.yaw);
    }
    // Railway track tiles along nearby rail corridors (up to ~1.8 km)
    const RR = 1750, rkm = Math.round((this.cx - RAIL_OFFSET) / RAIL_STEP);
    for (let rk = rkm - 1; rk <= rkm + 1; rk++) {
      // Only stream rail line if railX(rk) passes within ~2100 m of camera X
      if (Math.abs(railX(rk, this.cz) - this.cx) > 2600) continue;
      const t0 = Math.floor((this.cz - RR - 100) / RAIL_TILE), t1 = Math.ceil((this.cz + RR + 100) / RAIL_TILE);
      for (let rt = t0; rt <= t1; rt++) {
        const rkKey = "RT" + rk + "," + rt;
        if (this.extra.has(rkKey)) continue;
        const zc = (rt + 0.5) * RAIL_TILE, rx = railX(rk, zc);
        if (Math.hypot(rx - this.cx, zc - this.cz) < RR + 120) add(this.extra, rkKey, "RT", rk, rt, rx, railHeight(rk, zc), zc, 0);
      }
    }
    // Railway stations streaming (up to ~2.4 km so large trains emerge smoothly from mist)
    const SR = 2350, sk0 = Math.round((this.cx - RAIL_OFFSET) / RAIL_STEP), sj0 = Math.floor((this.cz - SR - 300) / 5400), sj1 = Math.ceil((this.cz + SR + 300) / 5400);
    for (let sk = sk0 - 1; sk <= sk0 + 1; sk++) for (let sj = sj0; sj <= sj1; sj++) {
      const stKey = "RS" + sk + "," + sj;
      if (this.extra.has(stKey)) continue;
      const st = stationSlot(sk, sj);
      if (!st) continue;
      if (Math.hypot(st.x - this.cx, st.z - this.cz) < SR) add(this.extra, stKey, "RS", sk, sj, st.x, st.y, st.z, st.yaw);
    }
    for (const m of [this.sites, this.bridges, this.extra]) for (const [k, t] of m) {
      const keepR = (k.startsWith("V")) ? VR * 1.28 + 250 : k.startsWith("RT") ? RR * 1.35 + 160 : k.startsWith("RS") ? SR * 1.25 + 150 : R * 1.3;
      if (t.st === 2 && Math.hypot(t.x - this.cx, t.z - this.cz) > keepR) { this.drop(t); m.delete(k); }
    }
    this.lines();
  }
  wire(pts: [number, number, number][][], x0: number, z0: number) {
    const P: number[] = [], T: number[] = [], S: number[] = [], I: number[] = [];
    for (const w of pts) for (let i = 0; i < w.length; i++) {
      const a = w[Math.max(0, i - 1)], b = w[Math.min(w.length - 1, i + 1)], l = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      for (const s of [-1, 1]) { P.push(w[i][0] - x0, w[i][1], w[i][2] - z0); T.push((b[0] - a[0]) / l, (b[1] - a[1]) / l, (b[2] - a[2]) / l); S.push(s, i / (w.length - 1)); }
      if (i) { const k = P.length / 3; I.push(k - 4, k - 3, k - 2, k - 3, k - 1, k - 2); }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(P), 3));
    g.setAttribute("aT", new THREE.BufferAttribute(new Float32Array(T), 3));
    g.setAttribute("aS", new THREE.BufferAttribute(new Float32Array(S), 2));
    g.setIndex(I);
    g.computeBoundingSphere();
    const m = new THREE.Mesh(g, this.mats.wire);
    m.renderOrder = 6;
    this.place(m, x0, 0, z0);
    this.scene.add(m);
    return m;
  }
  pylons: { x: number; y: number; z: number }[] = [];
  lines() {
    const R = 1750, k0 = plNear(plU(this.cx, this.cz)), v0 = Math.round(plV(this.cx, this.cz) / PL_SPAN), n = Math.ceil(R / PL_SPAN), live = new Set<string>();
    this.pylons = [];
    this.pyl.begin();
    const top = (k: number, m: number) => { const [x, z] = plPos(plLine(k), m * PL_SPAN); return { x, z, y: Math.max(0.3, heightAt(x, z)) - 0.15 }; };
    for (let k = k0 - 1; k <= k0 + 1; k++) for (let m = v0 - n; m <= v0 + n; m++) {
      const p = top(k, m);
      if (Math.hypot(p.x - this.cx, p.z - this.cz) > R) continue;
      this.pylons.push(p);
      this.pyl.push(p.x - this.ox, p.y, p.z - this.oz, 1, PL_YAW + Math.PI / 2, 0, 0, 0);
      const id = "P" + key(k, m);
      live.add(id);
      if (this.spans.has(id)) continue;
      const e = top(k, m + 1), c = Math.cos(PL_YAW), s = Math.sin(PL_YAW);
      this.spans.set(id, this.wire(WIRE_PTS.map(([wx, wy]) => {
        const o: [number, number, number][] = [];
        const sag = wy > PYLON_H ? 4.5 : 7.5;
        for (let i = 0; i <= 18; i++) { const t = i / 18; o.push([p.x + (e.x - p.x) * t + wx * c, p.y + (e.y - p.y) * t + wy - sag * 4 * t * (1 - t), p.z + (e.z - p.z) * t - wx * s]); }
        return o;
      }), p.x, p.z));
    }
    this.pyl.end();
    // roadside utility poles along the route corridor
    this.poles.begin();
    const poleAt2 = (ri: number, q: number) => poleAt(ri, q);
    const qMin = Math.floor((this.cz - 540) / POLE_STEP), qMax = Math.ceil((this.cz + 540) / POLE_STEP);
    for (let ri = Math.round(this.cx / ROAD_STEP) - 1; ri <= Math.round(this.cx / ROAD_STEP) + 1; ri++) {
      const rxm = roadX(ri, this.cz);
      if (Math.abs(rxm - this.cx) > 900) continue;
      for (let q = qMin; q <= qMax; q++) {
        const a = poleAt2(ri, q);
        if (Math.hypot(a.x - this.cx, a.z - this.cz) > 540) continue;
        if (q % 3 === 0 || true) {
          // skip poles where the road is on a bridge
          const br = natural(a.x - 8, a.z, newSmp()).br;
          if (br > 0.05) continue;
          this.poles.push(a.x - this.ox, a.y, a.z - this.oz, 1, a.dir, 0, 0, 0);
        }
        const id = "R" + key(ri, q);
        live.add(id);
        if (this.spans.has(id)) continue;
        const b = poleAt2(ri, q + 1), ca = Math.cos(a.dir), sa = Math.sin(a.dir), cb = Math.cos(b.dir), sb = Math.sin(b.dir);
        this.spans.set(id, this.wire(POLE_INS.map(([lx, ly]) => {
          const w: [number, number, number][] = [];
          const ax = a.x + lx * ca, az = a.z - lx * sa, bx = b.x + lx * cb, bz = b.z - lx * sb, ya = a.y + ly - 0.02, yb = b.y + ly - 0.02;
          for (let i = 0; i <= 10; i++) { const t = i / 10; w.push([ax + (bx - ax) * t, ya + (yb - ya) * t - 2.4 * t * (1 - t), az + (bz - az) * t]); }
          return w;
        }), a.x, a.z));
      }
    }
    this.poles.end();
    for (const [id, m] of this.spans) if (!live.has(id)) { this.scene.remove(m); m.geometry.dispose(); this.spans.delete(id); }
  }

  /* ----------------------------------------------------------- instances */
  /** detailed trees within reach of the crossfade band, nearest first: x, y, z, scale, yaw, r1, r2, type, bounding centre y, radius */
  private cand: number[][] = []; private fr = new THREE.Frustum(); private frM = new THREE.Matrix4(); private frS = new THREE.Sphere();
  nearTrees() {
    const R = this.q.near * 1.28 + 4, TI = this.U.uTI.value as THREE.Vector4[], C: { d: number; v: number[] }[] = [];
    this.U.uFarR.value = this.q.trees;
    const a = Math.floor(this.cx / TREE_TILE), b = Math.floor(this.cz / TREE_TILE);
    for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) {
      const t = this.trees.get(key(a + i, b + j));
      if (!t?.d) continue;
      const X = t.x * TREE_TILE, Z = t.z * TREE_TILE, d = t.d;
      for (let k = 0; k < d.length; k += 8) {
        const x = d[k] + X, z = d[k + 2] + Z, dx = x - this.cx, dz = z - this.cz, D = dx * dx + dz * dz;
        if (D > R * R) continue;
        const T = TI[d[k + 5]], s = d[k + 3];
        C.push({ d: D, v: [x - this.ox, d[k + 1], z - this.oz, s, d[k + 4], d[k + 6], d[k + 7], d[k + 5], d[k + 1] + T.z * s, T.w * s * 1.15 + 0.6] });
      }
    }
    this.cand = C.sort((p, q) => p.d - q.d).map((c) => c.v);
  }
  /** per frame: submit only the detailed trees that are on screen and inside the band (height above the canopy counts) */
  cullTrees(cam: THREE.PerspectiveCamera) {
    cam.updateMatrixWorld();
    this.fr.setFromProjectionMatrix(this.frM.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    const c = cam.position, R = this.q.near * 1.28 + 0.5;
    this.nearT.forEach((b) => b.begin());
    for (const v of this.cand) {
      const dx = v[0] - c.x, dy = v[8] - c.y, dz = v[2] - c.z;
      if (dx * dx + dy * dy + dz * dz > R * R) continue;
      this.frS.center.set(v[0], v[8], v[2]);
      this.frS.radius = v[9];
      if (this.fr.intersectsSphere(this.frS)) this.nearT[v[7]].push(v[0], v[1], v[2], v[3], v[4], v[5], v[6], v[7]);
    }
    this.nearT.forEach((b) => b.end());
  }
  objects() {
    this.objs.forEach((o) => o.forEach((b) => b.begin()));
    this.ferns.forEach((b) => b.begin());
    for (const t of this.mids.values()) {
      const d = t.d;
      if (!d) continue;
      const X = t.x * MID_TILE, Z = t.z * MID_TILE;
      for (let k = 0; k < d.length; k += 10) {
        const kd = d[k], x = d[k + 1] + X, z = d[k + 3] + Z, s = d[k + 4], r = Math.hypot(x - this.cx, z - this.cz);
        if (r > (kd < 13 ? 45 + s * 95 : kd === 19 ? 400 : 150)) continue;
        const o = this.objs[kd], l = o.length > 1 && r > 16 + s * 26 ? 1 : 0;
        o[l].push(x - this.ox, d[k + 2], z - this.oz, s, d[k + 5], d[k + 6], d[k + 7], d[k + 8]);
      }
    }
    for (const t of this.nears.values()) {
      const d = t.f;
      if (!d) continue;
      const X = t.x * NEAR_TILE, Z = t.z * NEAR_TILE;
      for (let k = 0; k < d.length; k += 10) this.ferns[d[k] - K_FERN].push(d[k + 1] + X - this.ox, d[k + 2], d[k + 3] + Z - this.oz, d[k + 4], d[k + 5], d[k + 6], d[k + 7], d[k + 8]);
    }
    this.objs.forEach((o) => o.forEach((b) => b.end()));
    this.ferns.forEach((b) => b.end());
  }

  /** @returns origin shift applied this frame */
  update(x: number, y: number, z: number, budget = 4): { dx: number; dz: number } | null {
    this.cx = x; this.cy = y; this.cz = z;
    this.tick++;
    let sh: { dx: number; dz: number } | null = null;
    const nx = Math.round(x / 1024) * 1024, nz = Math.round(z / 1024) * 1024;
    if (Math.abs(x - this.ox) > 900 || Math.abs(z - this.oz) > 900) {
      sh = { dx: nx - this.ox, dz: nz - this.oz };
      this.ox = nx; this.oz = nz;
      const mv = (o: THREE.Object3D) => { if (o.userData.x !== undefined) o.position.set(o.userData.x - nx, o.position.y, o.userData.z - nz); };
      this.scene.children.forEach(mv);
      this.shScene.children.forEach(mv);
      this.dirtyT = this.dirtyO = true;
      this.nx = 1e9;
    }
    const t0 = performance.now();
    while (this.jobsDone.length && performance.now() - t0 < budget) { this.jobsDone.shift()!(); this.ready++; }
    if (Math.hypot(x - this.lx, z - this.lz, y - this.ly) > 3) { this.lx = x; this.lz = z; this.ly = y; this.terrain(); }
    if (this.tick % 6 === 1) this.tiles();
    if (Math.hypot(x - this.nx, z - this.nz) > 60) { this.nx = x; this.nz = z; this.structures(); }
    const mvd = Math.hypot(x - this.tx, z - this.tz);
    if (this.dirtyT || mvd > 2) { this.dirtyT = false; this.tx = x; this.tz = z; this.nearTrees(); }
    if ((this.dirtyO && this.tick % 4 === 0) || Math.hypot(x - this.qx, z - this.qz) > 7) { this.dirtyO = false; this.qx = x; this.qz = z; this.objects(); }
    this.pool.pump();
    return sh;
  }
  tx = 1e9; tz = 1e9; qx = 1e9; qz = 1e9;
  get busy() { return this.pool.pending + this.jobsDone.length; }
  dispose() { this.pool.dispose(); }
}
export { natural, roadH };

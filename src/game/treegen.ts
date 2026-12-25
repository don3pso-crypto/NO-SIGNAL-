/**
 * Procedural conifer prototypes for the near LOD and a runtime-baked impostor atlas for the far LOD.
 * Both LODs are rendered from the SAME geometry, so the silhouette of a tree is identical at every
 * distance: the crossfade band no longer swaps one shape for another.
 */
import * as THREE from "three";

export interface TreeProto { name: string; geo: THREE.BufferGeometry; R: number; Rb: number; y0: number; y1: number; }
type V3 = [number, number, number];
interface Spec {
  name: string; seed: number; H: number; R: number; kind: "fir" | "pine" | "sap";
  bark: number; bark2: number; trunkR: number; topCut: number; cardSz: number; cardsPerM: number;
}

// Heights and radii match TREE_H / TREE_R in gen.ts (drone collision and tile clearance use them).
const SPECS: Spec[] = [
  { name: "fir_a", seed: 101, H: 18.9, R: 3.58, kind: "fir", bark: 0, bark2: 1, trunkR: 0.17, topCut: 1, cardSz: 0.82, cardsPerM: 2.5 },
  { name: "fir_b", seed: 202, H: 14.0, R: 3.27, kind: "fir", bark: 0, bark2: 1, trunkR: 0.14, topCut: 0.95, cardSz: 0.8, cardsPerM: 2.4 },
  { name: "fir_c", seed: 303, H: 14.5, R: 3.6, kind: "fir", bark: 0, bark2: 2, trunkR: 0.14, topCut: 1, cardSz: 0.9, cardsPerM: 2.2 },
  { name: "pine_a", seed: 404, H: 20.3, R: 4.7, kind: "pine", bark: 3, bark2: 1, trunkR: 0.2, topCut: 1, cardSz: 0.95, cardsPerM: 2.9 },
  { name: "pine_b", seed: 505, H: 14.9, R: 4.11, kind: "pine", bark: 2, bark2: 1, trunkR: 0.14, topCut: 0.93, cardSz: 0.9, cardsPerM: 2.9 },
  { name: "pine_c", seed: 606, H: 17.5, R: 4.4, kind: "pine", bark: 3, bark2: 2, trunkR: 0.16, topCut: 1, cardSz: 0.9, cardsPerM: 2.8 },
  { name: "sap_a", seed: 707, H: 8.8, R: 2.99, kind: "sap", bark: 0, bark2: 1, trunkR: 0.12, topCut: 1, cardSz: 0.7, cardsPerM: 2.7 },
  { name: "sap_b", seed: 808, H: 7.8, R: 2.43, kind: "sap", bark: 0, bark2: 2, trunkR: 0.12, topCut: 1, cardSz: 0.66, cardsPerM: 2.7 },
];

const TAU = Math.PI * 2;
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** xorshift32 seeded RNG, deterministic per prototype */
function rng(seed: number) {
  let s = (Math.imul(seed, 2654435761) >>> 0) || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return (s >>> 0) / 4294967296; };
}

/** Growable mesh buffers in the vertex layout expected by TREE_V (position, normal.xyz+flex, uv, aux) */
class MB {
  p: number[] = []; n: number[] = []; uv: number[] = []; ax: number[] = []; ix: number[] = [];
  count() { return this.p.length / 3; }
  v(x: number, y: number, z: number, nx: number, ny: number, nz: number, fx: number, u: number, w: number, ao: number, mat: number, ph: number) {
    this.p.push(x, y, z); this.n.push(nx, ny, nz, fx); this.uv.push(u, w); this.ax.push(ao, mat / 255, ph, 0);
  }
}

/** Tapered tube (trunk, roots, branches) with parallel-ish frames */
function tube(m: MB, pts: V3[], rad: number[], sides: number, mat: number, fx0: number, fx1: number, ao0: number, ao1: number, ph: number) {
  const base = m.count(), n = pts.length;
  let acc = 0;
  for (let i = 0; i < n; i++) {
    if (i > 0) acc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    const t = norm(add(pts[Math.min(n - 1, i + 1)], scl(pts[Math.max(0, i - 1)], -1)));
    const ref: V3 = Math.abs(t[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const n1 = norm(cross(t, ref)), n2 = cross(n1, t);
    const s = i / (n - 1), f = fx0 + (fx1 - fx0) * s, ao = ao0 + (ao1 - ao0) * s;
    for (let k = 0; k <= sides; k++) {
      const a = (k / sides) * TAU, c = Math.cos(a), w = Math.sin(a);
      const d: V3 = [n1[0] * c + n2[0] * w, n1[1] * c + n2[1] * w, n1[2] * c + n2[2] * w];
      const p = add(pts[i], scl(d, rad[i]));
      m.v(p[0], p[1], p[2], d[0], d[1], d[2], f, k / sides, acc * 0.45, ao, mat, ph);
    }
  }
  for (let i = 0; i < n - 1; i++) for (let k = 0; k < sides; k++) {
    const a = base + i * (sides + 1) + k, b = a + sides + 1;
    m.ix.push(a, b, a + 1, a + 1, b, b + 1);
  }
}

/** Needle spray card sampled from the baked cards atlas (uv rect = [u0,v0,u1,v1], may be flipped) */
function card(m: MB, c: V3, right: V3, up: V3, hw: number, hh: number, uv: number[], fx: number, ao: number, ph: number, rad: V3) {
  let nn = norm(cross(right, up));
  if (dot(nn, rad) < 0) nn = scl(nn, -1);
  const N = norm(add(scl(nn, 0.55), scl(rad, 0.45)));
  const base = m.count();
  const corners: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
  for (const [sx, sy] of corners) {
    const p = add(add(c, scl(right, hw * sx)), scl(up, hh * sy));
    m.v(p[0], p[1], p[2], N[0], N[1], N[2], fx, uv[0] + (uv[2] - uv[0]) * (sx + 1) / 2, uv[1] + (uv[3] - uv[1]) * (sy + 1) / 2, ao, 255, ph);
  }
  m.ix.push(base, base + 1, base + 2, base, base + 2, base + 3);
}

function build(sp: Spec, cards: { uv: number[] }[]): TreeProto {
  const rnd = rng(sp.seed), m = new MB();
  const H = sp.H, R = sp.R, pine = sp.kind === "pine", sap = sp.kind === "sap";
  const topY = H * sp.topCut;
  const cs = pine ? 0.4 : sap ? 0.14 : 0.1; // crown base as fraction of height
  const ph = rnd();
  const rv = (): V3 => { const z = rnd() * 2 - 1, a = rnd() * TAU, q = Math.sqrt(1 - z * z); return [q * Math.cos(a), z, q * Math.sin(a)]; };
  const cardUV = () => cards[Math.floor(rnd() * cards.length) % cards.length].uv;

  // Trunk: root flare at the ground, taper to a thin leader, slight natural wobble
  const NT = 18, tp: V3[] = [], tr: number[] = [], r0 = sp.trunkR;
  for (let i = 0; i <= NT; i++) {
    const t = i / NT, y = -0.12 + (topY + 0.12) * t;
    const wob = 0.035 * Math.sin(t * 3.2 + ph * TAU) * t;
    tp.push([wob, y, wob * 0.5]);
    tr.push(Math.max(0.018, r0 * (1 - 0.9 * Math.pow(t, 0.85)) * (1 + 0.5 * Math.exp(-(y + 0.12) / 0.35))));
  }
  tube(m, tp, tr, 8, sp.bark, 0, 0, 0.42, 1, ph);

  // Surface roots entering the litter (grounding / contact)
  for (let k = 0; k < 5; k++) {
    const a = rnd() * TAU, ln = 0.8 + rnd() * 0.9, rr = r0 * (0.5 + 0.35 * rnd()), cx = Math.cos(a), cz = Math.sin(a);
    tube(m, [[0, -0.03, 0], [cx * ln * 0.5, -0.05, cz * ln * 0.5], [cx * ln, -0.13, cz * ln]], [rr, rr * 0.55, rr * 0.2], 5, sp.bark, 0, 0, 0.3, 0.45, ph);
  }

  // Whorls of branches with needle sprays
  const span = topY * 0.97 - cs * H;
  const nW = pine ? 7 : Math.max(8, Math.round(span / (sap ? 0.5 : 0.62)));
  for (let w = 0; w < nW; w++) {
    const f = (w + 0.5 + (rnd() - 0.5) * 0.6) / nW; // 0 bottom .. 1 top
    const yw = cs * H + span * f;
    const nb = pine ? 4 + Math.floor(rnd() * 3) : Math.round(6.6 - 2.4 * f + rnd() * 1.4);
    const wa = rnd() * TAU;
    for (let b = 0; b < nb; b++) {
      const az = wa + (b / nb) * TAU + (rnd() - 0.5) * 0.5;
      const hx = Math.cos(az), hz = Math.sin(az);
      let L: number, el: number, droop: number;
      if (pine) {
        L = R * (0.5 + 0.45 * rnd()) * (0.6 + 0.4 * Math.sin(Math.PI * Math.min(1, 0.25 + f * 0.8)));
        el = 0.12 + 0.3 * rnd() + 0.12 * (1 - f);
        droop = 0.13;
      } else {
        L = R * 0.92 * (0.3 + 0.78 * Math.pow(1 - f, 0.85)) * (0.82 + 0.36 * rnd());
        el = -0.26 + 0.42 * f + (rnd() - 0.5) * 0.14;
        droop = 0.2;
      }
      const rb = (0.045 + 0.02 * rnd()) * Math.pow(R / 3.5, 0.6);
      const ce = Math.cos(el), se = Math.sin(el);
      const P = (s: number): V3 => [hx * L * ce * s, yw + L * se * s - droop * L * s * s, hz * L * ce * s];
      const T = (s: number): V3 => norm([hx * L * ce, L * se - 2 * droop * L * s, hz * L * ce]);
      tube(m, [P(0), P(0.25), P(0.5), P(0.75), P(1)], [rb, rb * 0.78, rb * 0.56, rb * 0.36, Math.max(0.006, rb * 0.18)], 4, sp.bark2, 0.1, 0.4, 0.5, 0.8, ph);

      const nc = Math.max(3, Math.round(L * sp.cardsPerM));
      for (let c = 0; c < nc; c++) {
        const s = 0.12 + 0.88 * Math.pow(rnd(), 0.8);
        const p = P(s), tg = T(s), rr = rv();
        const right = norm(cross(tg, rr));
        const hw = 0.36 * sp.cardSz * (0.85 + 0.3 * rnd()), hh = 0.42 * sp.cardSz * (0.8 + 0.4 * rnd());
        const rad = norm([p[0], 0.25, p[2]]);
        card(m, add(p, scl(right, (rnd() - 0.5) * 0.1)), right, tg, hw, hh, cardUV(), 0.3 + 0.7 * s, 0.5 + 0.5 * s, ph, rad);
      }
      if (pine) { // clumped tips give the pine its flat umbrella silhouette
        const tip = P(1), rad = norm([tip[0], 0.25, tip[2]]);
        for (let c = 0; c < 3; c++) {
          const rr = rv(), up = norm(add(T(1), scl(rr, 0.7)));
          const right = norm(cross(up, rv()));
          card(m, add(tip, scl(rr, 0.12)), right, up, 0.36 * sp.cardSz, 0.38 * sp.cardSz, cardUV(), 1, 1, ph, rad);
        }
      }
    }
  }
  if (!pine && topY >= H) { // leader cluster
    for (let c = 0; c < 4; c++) {
      const rr = rv();
      const up = norm([rr[0] * 0.2, 1, rr[2] * 0.2]);
      const right = norm(cross(up, rv()));
      card(m, [0, topY - 0.25 + c * 0.12, 0], right, up, 0.25 * sp.cardSz, 0.5 * sp.cardSz, cardUV(), 1, 1, ph, [0, 1, 0]);
    }
  }

  let R2 = 0, y0 = 1e9, y1 = -1e9;
  for (let i = 0; i < m.p.length; i += 3) {
    const x = m.p[i], y = m.p[i + 1], z = m.p[i + 2];
    R2 = Math.max(R2, x * x + z * z); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const Rh = Math.sqrt(R2);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.Float32BufferAttribute(m.p, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(m.n, 4));
  geo.setAttribute("uv", new THREE.Float32BufferAttribute(m.uv, 2));
  geo.setAttribute("aux", new THREE.Float32BufferAttribute(m.ax, 4));
  geo.setIndex(m.ix);
  geo.computeBoundingSphere();
  return { name: sp.name, geo, R: Rh, Rb: Math.hypot(Rh, (y1 - y0) / 2), y0, y1 };
}

/** Builds the eight near-LOD prototypes (index = tree type used by treeTile in gen.ts) */
export function makeTreeProtos(cards: { uv: number[] }[]): TreeProto[] {
  return SPECS.map((s) => build(s, cards));
}

/* ------------------------------------------------------------ impostor bake */

const GRID = 8; // 8x8 directional frames per tree type, same layout as the shader expects
const BAKE_V = /* glsl */ `precision highp float;
uniform vec3 uCe,uRi,uUi,uDd; uniform float uR,uHi,uDp;
in vec3 position; in vec4 normal; in vec2 uv; in vec4 aux;
out vec2 vU; out vec4 vX; out vec3 vN;
void main(){
  vec3 p=position-uCe;
  gl_Position=vec4(dot(p,uRi)/uR, -dot(p,uUi)*2./uHi, -dot(p,uDd)/uDp, 1.);
  vU=uv; vX=aux; vN=normal.xyz;
}`;
const BAKE_FC = /* glsl */ `precision highp float; precision highp sampler2D; precision highp sampler2DArray;
uniform sampler2D uCC; uniform sampler2DArray uOC;
in vec2 vU; in vec4 vX; in vec3 vN; out vec4 o;
vec3 toLin(vec3 c){return c*(c*(c*.305306+.682171)+.012523);}
void main(){
  float L=floor(vX.y*255.+.5); vec3 al;
  if(L>200.){ vec4 t=texture(uCC,vU); if(t.a<.27) discard; al=toLin(t.rgb); }
  else { al=toLin(texture(uOC,vec3(vU,L)).rgb)*vec3(.54,.48,.4); }
  o=vec4(pow(max(al,vec3(0.)),vec3(.4545)),1.);
}`;
const BAKE_FN = /* glsl */ `precision highp float; precision highp sampler2D;
uniform sampler2D uCC; uniform vec3 uDd;
in vec2 vU; in vec4 vX; in vec3 vN; out vec4 o;
void main(){
  float L=floor(vX.y*255.+.5);
  if(L>200.&&texture(uCC,vU).a<.27) discard;
  vec3 n=normalize(vN); if(dot(n,uDd)<0.) n=-n;
  o=vec4(n*.5+.5,1.);
}`;

/**
 * Renders every prototype from 64 directions into colour and normal atlases (same frame mapping as IMP_V/IMP_S).
 * Returns null when the bake is not usable (e.g. shader failure); the caller then falls back to baked assets.
 */
export function bakeTreeImpostors(r: THREE.WebGLRenderer, protos: TreeProto[], cardTex: THREE.Texture, objTex: THREE.Texture):
  { color: THREE.DataArrayTexture; normal: THREE.DataArrayTexture } | null {
  const N = protos.length, CW = 128 * GRID, CH = 256 * GRID, NW = 64 * GRID, NH = 128 * GRID;
  const colorAll = new Uint8Array(CW * CH * 4 * N), normAll = new Uint8Array(NW * NH * 4 * N);
  const mkRT = (w: number, h: number) => new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, generateMipmaps: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  const rtC = mkRT(CW, CH), rtN = mkRT(NW, NH);
  const uni = {
    uCe: { value: new THREE.Vector3() }, uRi: { value: new THREE.Vector3() }, uUi: { value: new THREE.Vector3() }, uDd: { value: new THREE.Vector3() },
    uR: { value: 1 }, uHi: { value: 1 }, uDp: { value: 40 }, uCC: { value: cardTex }, uOC: { value: objTex },
  };
  const mk = (fs: string) => new THREE.RawShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: BAKE_V, fragmentShader: fs, uniforms: uni, side: THREE.DoubleSide });
  const matC = mk(BAKE_FC), matN = mk(BAKE_FN);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), matC);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const prevClear = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
  const cov: number[] = [];

  for (let t = 0; t < N; t++) {
    const p = protos[t], H = p.y1 - p.y0, cy = (p.y0 + p.y1) / 2;
    mesh.geometry = p.geo;
    uni.uCe.value.set(0, cy, 0);
    uni.uR.value = p.R;
    for (let pass = 0; pass < 2; pass++) {
      const rt = pass === 0 ? rtC : rtN, fw = pass === 0 ? 128 : 64, fh = pass === 0 ? 256 : 128;
      mesh.material = pass === 0 ? matC : matN;
      r.setClearColor(pass === 0 ? new THREE.Color(0.2, 0.22, 0.12) : new THREE.Color(0.5, 1, 0.5), 0);
      for (let j = 0; j < GRID; j++) for (let i = 0; i < GRID; i++) {
        // frame direction: hemi-octahedral mapping used by hD() in glsl.ts
        const ex = (i / 7) * 2 - 1, ey = (j / 7) * 2 - 1;
        const px = (ex + ey) * 0.5, py = (ex - ey) * 0.5;
        const d = norm([px, 1 - Math.abs(px) - Math.abs(py), py]);
        const ri = norm([d[2], 0, -d[0]]);
        const ui = cross(d, ri);
        const hi = H * Math.sqrt(Math.max(0, 1 - d[1] * d[1])) + 2 * p.R * d[1];
        uni.uRi.value.set(ri[0], ri[1], ri[2]);
        uni.uUi.value.set(ui[0], ui[1], ui[2]);
        uni.uDd.value.set(d[0], d[1], d[2]);
        uni.uHi.value = hi;
        rt.viewport.set(i * fw, j * fh, fw, fh);
        rt.scissor.set(i * fw, j * fh, fw, fh);
        rt.scissorTest = true;
        r.setRenderTarget(rt);
        r.clear(true, true, false);
        r.render(scene, cam);
      }
      r.setRenderTarget(null);
      const n4 = rt.width * rt.height * 4;
      const dst = pass === 0 ? colorAll.subarray(t * n4, (t + 1) * n4) : normAll.subarray(t * n4, (t + 1) * n4);
      r.readRenderTargetPixels(rt, 0, 0, rt.width, rt.height, dst);
      if (pass === 0) { let c = 0; for (let k = 3; k < dst.length; k += 4) if (dst[k] > 0) c++; cov.push(c / (dst.length / 4)); }
    }
  }
  r.setRenderTarget(null);
  r.setClearColor(prevClear, prevAlpha);
  r.setScissorTest(false);
  rtC.dispose(); rtN.dispose(); matC.dispose(); matN.dispose();
  if (!cov.every((c) => c > 0.04)) return null;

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

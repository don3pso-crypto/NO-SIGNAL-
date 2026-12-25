/** Loads the baked photoscan pack (Poly Haven, CC0) straight into GPU arrays */
import * as THREE from "three";

export interface MeshRec { v: number; i: number; i32: number; p: number; n: number; u: number; a: number; x: number; lo: number[]; hi: number[]; }
export interface SkyRec { sun: number[]; sunE: number[]; sh: number[][]; horizon: number[]; elev: number; avg: number; }
export interface Meta {
  trees: { name: string; R: number; Rb: number; y0: number; y1: number; trunkR: number }[];
  cards: { uv: number[] }[]; plants: { name: string; uv: number[]; W: number; H: number }[];
  meshes: Record<string, MeshRec>; sky: Record<string, SkyRec>;
}
export interface Assets {
  meta: Meta; geo: (name: string) => THREE.BufferGeometry;
  matC: THREE.Texture; matN: THREE.Texture; objC: THREE.Texture; objN: THREE.Texture; treeC: THREE.Texture; treeN: THREE.Texture;
  cardC: THREE.Texture; cardN: THREE.Texture; plC: THREE.Texture; plN: THREE.Texture; fern: THREE.Texture;
  noise: THREE.Texture; water: THREE.Texture; sky: (k: string) => Promise<THREE.Texture>;
}

const url = (f: string) => new URL("a/" + f, document.baseURI).href;

async function get(f: string, tries = 3): Promise<Response> {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url(f));
      if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
      return r;
    } catch (e) {
      if (i + 1 >= tries) throw e;
      await new Promise((s) => setTimeout(s, 400 * (i + 1)));
    }
  }
}
async function bmp(f: string, w: number, h: number, k: number) {
  const b = await (await get(f)).blob();
  const o: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" };
  if (k !== 1) { o.resizeWidth = Math.round(w * k); o.resizeHeight = Math.round(h * k); o.resizeQuality = "medium"; }
  return createImageBitmap(b, o);
}

export function noiseTex(): { noise: THREE.DataTexture; water: THREE.DataTexture } {
  const N = 256, d = new Uint8Array(N * N * 4);
  const mk = (seed: number, per: number, oct: number) => {
    const out = new Float32Array(N * N);
    let amp = 1, p = per;
    for (let o = 0; o < oct; o++, p *= 2, amp *= 0.5) {
      const g = new Float32Array(p * p * 2);
      let s = (seed * 7919 + o * 104729) >>> 0;
      for (let i = 0; i < p * p; i++) { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; const a = (s / 4294967296) * 6.28318; g[i * 2] = Math.cos(a); g[i * 2 + 1] = Math.sin(a); }
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const fx = (x / N) * p, fy = (y / N) * p, ix = Math.floor(fx), iy = Math.floor(fy), u = fx - ix, v = fy - iy;
        const q = (a: number, b: number) => { const k = (((iy + b) % p) * p + ((ix + a) % p)) * 2; return g[k] * (u - a) + g[k + 1] * (v - b); };
        const sx = u * u * u * (u * (u * 6 - 15) + 10), sy = v * v * v * (v * (v * 6 - 15) + 10);
        const a = q(0, 0) + (q(1, 0) - q(0, 0)) * sx, b = q(0, 1) + (q(1, 1) - q(0, 1)) * sx;
        out[y * N + x] += (a + (b - a) * sy) * amp;
      }
    }
    // equalise to a uniform-ish histogram so thresholds are predictable
    const s = Float32Array.from(out).sort(), lo = s[(N * N * 0.02) | 0], hi = s[(N * N * 0.98) | 0];
    return out.map((q) => Math.max(0, Math.min(1, (q - lo) / (hi - lo))));
  };
  const c = [mk(11, 4, 6), mk(23, 5, 6), mk(37, 3, 7), mk(53, 8, 5)];
  for (let i = 0; i < N * N; i++) for (let k = 0; k < 4; k++) d[i * 4 + k] = c[k][i] * 255;
  const noise = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  const w = new Uint8Array(N * N * 4), W: number[][] = [];
  let s = 991;
  const R = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let i = 0; i < 44; i++) { const k = 2 + R() * R() * 26, a = -0.5 + (R() + R() - 1) * 2.1; const kx = Math.round(Math.cos(a) * k), ky = Math.round(Math.sin(a) * k); if (kx || ky) W.push([kx, ky, R() * 6.28, 1 / Math.pow(Math.hypot(kx, ky), 0.85)]); }
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    let gx = 0, gy = 0;
    for (const [kx, ky, p, a] of W) { const c2 = Math.cos(((kx * x + ky * y) / N) * 6.28318 + p) * a; gx += c2 * kx; gy += c2 * ky; }
    const o = (y * N + x) * 4, q = 0.085;
    w[o] = Math.max(0, Math.min(255, 128 - gx * q * 127)); w[o + 1] = Math.max(0, Math.min(255, 128 - gy * q * 127)); w[o + 2] = 255; w[o + 3] = 255;
  }
  const water = new THREE.DataTexture(w, N, N, THREE.RGBAFormat);
  for (const t of [noise, water]) { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.needsUpdate = true; }
  return { noise, water };
}

export async function loadAssets(r: THREE.WebGLRenderer, k: number, onP: (p: number) => void): Promise<Assets> {
  const gl = r.getContext() as WebGL2RenderingContext;
  const ani = gl.getExtension("EXT_texture_filter_anisotropic");
  const maxA = ani ? Math.min(8, gl.getParameter(ani.MAX_TEXTURE_MAX_ANISOTROPY_EXT)) : 1;
  let done = 0, total = 1;
  const tick = <T,>(p: Promise<T>) => { total++; return p.then((v) => { done++; onP(Math.min(1, done / total)); return v; }); };

  const array = (names: string[], w: number, h: number, repeat: boolean, aniso: number, fmt: number = gl.RGBA8) => {
    const W = Math.round(w * k), H = Math.round(h * k), t = gl.createTexture()!;
    const tex = new THREE.DataArrayTexture(null, W, H, names.length);
    (r.properties.get(tex) as { __webglTexture: WebGLTexture; __webglInit: boolean }).__webglTexture = t;
    (r.properties.get(tex) as { __webglInit: boolean }).__webglInit = true;
    r.state.bindTexture(gl.TEXTURE_2D_ARRAY, t);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(Math.max(W, H))) + 1, fmt, W, H, names.length);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    const wr = repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, wr);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, wr);
    if (ani && aniso > 1) gl.texParameterf(gl.TEXTURE_2D_ARRAY, ani.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(aniso, maxA));
    const all = names.map((n, i) => tick(bmp(n, w, h, k).then((b) => {
      r.state.bindTexture(gl.TEXTURE_2D_ARRAY, t);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, W, H, 1, gl.RGBA, gl.UNSIGNED_BYTE, b);
      b.close();
    })));
    return { tex, fin: Promise.all(all).then(() => { r.state.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY); }) };
  };
  const tex2 = async (n: string, w: number, h: number, rep = false, kk = k) => {
    const b = await tick(bmp(n, w, h, kk));
    const t = new THREE.Texture(b as unknown as HTMLImageElement);
    t.flipY = false; t.premultiplyAlpha = false; t.colorSpace = THREE.NoColorSpace;
    t.wrapS = rep ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = true; t.anisotropy = Math.min(4, maxA); t.needsUpdate = true;
    return t;
  };
  const seq = (p: string, n: number, s: string) => Array.from({ length: n }, (_, i) => `${p}${i}_${s}.webp`);
  const [meta, bin] = await Promise.all([tick(get("world.json").then((x) => x.json() as Promise<Meta>)), tick(get("world.bin").then((x) => x.arrayBuffer()))]);
  const mC = array(seq("g", 21, "c"), 1024, 1024, true, 8), mN = array(seq("g", 21, "n"), 1024, 1024, true, 8);
  const oC = array(seq("o", 14, "c"), 1024, 1024, true, 4), oN = array(seq("o", 14, "n"), 512, 512, true, 2);
  const tC = array(seq("t", 8, "c"), 1024, 2048, false, 1), tN = array(seq("t", 8, "n"), 512, 1024, false, 1);
  const [cardC, cardN, plC, plN, fern] = await Promise.all([tex2("cards_c.webp", 1024, 1024), tex2("cards_n.webp", 1024, 1024), tex2("plants_c.webp", 2048, 1024), tex2("plants_n.webp", 2048, 1024), tex2("fern_c.webp", 1024, 1024), mC.fin, mN.fin, oC.fin, oN.fin, tC.fin, tN.fin]);
  const { noise, water } = noiseTex();
  const geo = (name: string) => {
    const m = meta.meshes[name], g = new THREE.BufferGeometry();
    if (!m) throw new Error("mesh " + name);
    g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(bin, m.p, m.v * 3), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(new Int8Array(bin, m.n, m.v * 4), 4, true));
    g.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(bin, m.u, m.v * 2), 2));
    g.setAttribute("aux", new THREE.BufferAttribute(new Uint8Array(bin, m.a, m.v * 4), 4, true));
    g.setIndex(new THREE.BufferAttribute(m.i32 ? new Uint32Array(bin, m.x, m.i) : new Uint16Array(bin, m.x, m.i), 1));
    return g;
  };
  const skies = new Map<string, Promise<THREE.Texture>>();
  const sky = (key: string) => {
    let p = skies.get(key);
    if (!p) { p = tex2(`sky_${key}.webp`, 4096, 1072, true, k < 1 ? 0.5 : 1); skies.set(key, p); p.catch(() => skies.delete(key)); }
    return p;
  };
  return { meta, geo, matC: mC.tex, matN: mN.tex, objC: oC.tex, objN: oN.tex, treeC: tC.tex, treeN: tN.tex, cardC, cardN, plC, plN, fern, noise, water, sky };
}

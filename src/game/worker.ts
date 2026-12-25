/// <reference lib="webworker" />
import { setSeed, sample, newSmp, treeTile, midTile, nearTile, site, TREE_TILE, TREE_R } from "./gen";
import { buildSite, buildBridge } from "./build";
import { buildVillage } from "./village";
import { buildRailTile, buildStation } from "./railway";
import { stationSlot } from "./gen";
import { villageSlot } from "./gen";

const G = 32;
const trees = new Map<number, Float32Array>();
function treesOf(tx: number, tz: number) {
  const k = (tx + 524288) * 2097152 + (tz + 524288);
  let t = trees.get(k);
  if (!t) {
    if (trees.size > 160) trees.clear();
    t = treeTile(tx, tz);
    trees.set(k, t);
  }
  return t;
}

function terrain(x0: number, z0: number, size: number) {
  const n = G, st = size / n, m = n + 3, o = newSmp();
  const H = new Float32Array(m * m);
  const nv = (n + 1) * (n + 1) + 4 * (n + 1);
  const pos = new Float32Array(nv * 3), nrm = new Int16Array(nv * 4), road = new Float32Array(nv * 2), aux = new Uint8Array(nv * 4);
  const occ = new Float32Array((n + 1) * (n + 1));
  const zb = ((z0 % 1024) + 1024) % 1024;
  let mn = 1e9, mx = -1e9;
  for (let j = 0; j < m; j++)
    for (let i = 0; i < m; i++) {
      const x = x0 + (i - 1) * st, z = z0 + (j - 1) * st;
      sample(x, z, o);
      H[j * m + i] = o.h;
      if (i > 0 && j > 0 && i <= n + 1 && j <= n + 1) {
        const v = (j - 1) * (n + 1) + i - 1;
        pos[v * 3] = (i - 1) * st;
        pos[v * 3 + 1] = o.h;
        pos[v * 3 + 2] = (j - 1) * st;
        nrm[v * 4 + 3] = o.f * 32767;
        road[v * 2] = o.br > 0.6 ? 60 : Math.max(-60, Math.min(60, o.rd));
        road[v * 2 + 1] = zb + (j - 1) * st;
        aux[v * 4 + 1] = o.pad * 255;
        aux[v * 4 + 2] = Math.min(255, Math.max(0, (o.h + 2) * 40));
        aux[v * 4 + 3] = o.dirt * 255;
        mn = Math.min(mn, o.h);
        mx = Math.max(mx, o.h);
      }
    }
  if (size <= 128) {
    const a0 = Math.floor((x0 - 12) / TREE_TILE), a1 = Math.floor((x0 + size + 12) / TREE_TILE), b0 = Math.floor((z0 - 12) / TREE_TILE), b1 = Math.floor((z0 + size + 12) / TREE_TILE);
    for (let tz = b0; tz <= b1; tz++)
      for (let tx = a0; tx <= a1; tx++) {
        const t = treesOf(tx, tz);
        for (let q = 0; q < t.length; q += 8) {
          const x = t[q] + tx * TREE_TILE - x0, z = t[q + 2] + tz * TREE_TILE - z0, r = Math.max(1.4, TREE_R[t[q + 5]] * t[q + 3] * 0.78);
          if (x < -r * 3 || z < -r * 3 || x > size + r * 3 || z > size + r * 3) continue;
          const i0 = Math.max(0, Math.floor((x - r * 2.2) / st)), i1 = Math.min(n, Math.ceil((x + r * 2.2) / st)), j0 = Math.max(0, Math.floor((z - r * 2.2) / st)), j1 = Math.min(n, Math.ceil((z + r * 2.2) / st));
          for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
            const d = ((i * st - x) ** 2 + (j * st - z) ** 2) / (r * r);
            occ[j * (n + 1) + i] += 0.62 * Math.exp(-d * 1.15);
          }
        }
      }
  }
  for (let j = 0; j <= n; j++)
    for (let i = 0; i <= n; i++) {
      const c = (j + 1) * m + i + 1, v = j * (n + 1) + i;
      const nx = H[c - 1] - H[c + 1], nz = H[c - m] - H[c + m], ny = 2 * st, l = 32767 / Math.hypot(nx, ny, nz);
      nrm[v * 4] = nx * l;
      nrm[v * 4 + 1] = ny * l;
      nrm[v * 4 + 2] = nz * l;
      const f = nrm[v * 4 + 3] / 32767;
      const a = size <= 128 ? Math.exp(-occ[v]) * (1 - 0.22 * f) : 1 - 0.35 * f * f;
      aux[v * 4] = Math.max(0.14, a) * 255;
    }
  // skirts
  const sk = st * 1.2 + 0.4;
  let v = (n + 1) * (n + 1);
  const edge = (f: (k: number) => number) => {
    for (let k = 0; k <= n; k++) {
      const s = f(k);
      for (let e = 0; e < 3; e++) pos[v * 3 + e] = pos[s * 3 + e];
      pos[v * 3 + 1] -= sk;
      for (let e = 0; e < 4; e++) { nrm[v * 4 + e] = nrm[s * 4 + e]; aux[v * 4 + e] = aux[s * 4 + e]; }
      road[v * 2] = road[s * 2];
      aux[v * 4 + 3] = aux[s * 4 + 3];
      road[v * 2 + 1] = road[s * 2 + 1];
      v++;
    }
  };
  edge((k) => k);
  edge((k) => n * (n + 1) + k);
  edge((k) => k * (n + 1));
  edge((k) => k * (n + 1) + n);
  return { pos, nrm, road, aux, mn: mn - sk, mx };
}

self.onmessage = (e: MessageEvent) => {
  const { id, t, a, b, c } = e.data as { id: number; t: string; a: number; b: number; c: number };
  const post = (d: Record<string, unknown>, tr: Transferable[]) => (self as unknown as DedicatedWorkerGlobalScope).postMessage({ id, ...d }, tr);
  switch (t) {
    case "I":
      setSeed(a);
      trees.clear();
      return;
    case "G": {
      const r = terrain(a, b, c);
      return post(r, [r.pos.buffer, r.nrm.buffer, r.road.buffer, r.aux.buffer]);
    }
    case "T": {
      const d = treesOf(a, b).slice();
      return post({ d }, [d.buffer]);
    }
    case "M": {
      const d = midTile(a, b);
      return post({ d }, [d.buffer]);
    }
    case "N": {
      const { g, m } = nearTile(a, b, c);
      return post({ g, m }, [g.buffer, m.buffer]);
    }
    case "RT": {
      const r = buildRailTile(a, b);
      if (!r) return post({ none: 1 }, []);
      return post({ mesh: r.mesh, coll: r.coll, x: r.x, y: r.y, z: r.z, yaw: r.yaw }, [r.mesh.p.buffer, r.mesh.n.buffer, r.mesh.a.buffer, r.mesh.i.buffer]);
    }
    case "RS": {
      const st = stationSlot(a, b);
      if (!st) return post({ none: 1 }, []);
      const r = buildStation(st);
      return post({ mesh: r.mesh, coll: r.coll, x: r.x, y: r.y, z: r.z, yaw: r.yaw }, [r.mesh.p.buffer, r.mesh.n.buffer, r.mesh.a.buffer, r.mesh.i.buffer]);
    }
    case "V": {
      const v = villageSlot(a, b);
      if (!v) return post({ none: 1 }, []);
      const r = buildVillage(v);
      return post({ mesh: r.mesh, coll: r.coll }, [r.mesh.p.buffer, r.mesh.n.buffer, r.mesh.a.buffer, r.mesh.i.buffer]);
    }
    case "S": {
      const s = site(a, b);
      if (!s) return post({ none: 1 }, []);
      const r = buildSite(s);
      return post({ mesh: r.mesh, coll: r.coll }, [r.mesh.p.buffer, r.mesh.n.buffer, r.mesh.a.buffer, r.mesh.i.buffer]);
    }
    case "B": {
      const r = buildBridge(a, b);
      if (!r) return post({ none: 1 }, []);
      return post({ mesh: r.mesh, coll: r.coll, ox: r.ox }, [r.mesh.p.buffer, r.mesh.n.buffer, r.mesh.a.buffer, r.mesh.i.buffer]);
    }
  }
};

// IDs que o Unity gera para objetos dentro de um FBX (Unity 2019.3+):
// XXH64("Type:<tipo>-><caminho>0", seed 0) como inteiro de 64 bits com sinal.
const M = (1n << 64n) - 1n;
const P1 = 11400714785074694791n, P2 = 14029467366897019727n, P3 = 1609587929392839161n, P4 = 9650029242287828579n, P5 = 2870177450012600261n;
const rotl = (x, r) => ((x << BigInt(r)) | (x >> BigInt(64 - r))) & M;
const round = (acc, v) => rotl((acc + v * P2) & M, 31) * P1 & M;
const merge = (acc, v) => (((acc ^ round(0n, v)) * P1) & M) + P4 & M;
function xxh64(bytes) {
  const len = bytes.length, dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u64 = o => dv.getBigUint64(o, true), u32 = o => BigInt(dv.getUint32(o, true));
  let i = 0, h;
  if (len >= 32) {
    let v1 = (P1 + P2) & M, v2 = P2, v3 = 0n, v4 = (M + 1n - P1) & M;
    for (; i + 32 <= len; i += 32) { v1 = round(v1, u64(i)); v2 = round(v2, u64(i + 8)); v3 = round(v3, u64(i + 16)); v4 = round(v4, u64(i + 24)); }
    h = (rotl(v1, 1) + rotl(v2, 7) + rotl(v3, 12) + rotl(v4, 18)) & M;
    h = merge(h, v1); h = merge(h, v2); h = merge(h, v3); h = merge(h, v4);
  } else h = P5;
  h = (h + BigInt(len)) & M;
  for (; i + 8 <= len; i += 8) h = (rotl(h ^ round(0n, u64(i)), 27) * P1 + P4) & M;
  if (i + 4 <= len) { h = (rotl(h ^ (u32(i) * P1 & M), 23) * P2 + P3) & M; i += 4; }
  for (; i < len; i++) h = rotl(h ^ (BigInt(bytes[i]) * P5 & M), 11) * P1 & M;
  h ^= h >> 33n; h = h * P2 & M; h ^= h >> 29n; h = h * P3 & M; h ^= h >> 32n;
  return h;
}
const enc = new TextEncoder();
export const unityId = key => BigInt.asIntN(64, xxh64(enc.encode(key))).toString();

// Mapa ID -> objeto para tudo que veio do FBX (GameObject, Transform e renderers)
export function idMap(root) {
  const map = new Map();
  const put = (key, obj, type) => map.set(unityId(key), { obj, type });
  put('Type:GameObject->//RootNode/root0', root, 'GameObject');
  put('Type:Transform->//RootNode/root/Transform0', root, 'Transform');
  const walk = (o, path) => {
    for (const c of o.children) {
      const p = path + '/' + (c.userData.orig ?? c.name);
      put(`Type:GameObject->${p}0`, c, 'GameObject');
      put(`Type:Transform->${p}/Transform0`, c, 'Transform');
      if (c.isSkinnedMesh) put(`Type:SkinnedMeshRenderer->${p}/SkinnedMeshRenderer0`, c, 'SkinnedMeshRenderer');
      else if (c.isMesh) { put(`Type:MeshRenderer->${p}/MeshRenderer0`, c, 'MeshRenderer'); put(`Type:MeshFilter->${p}/MeshFilter0`, c, 'MeshFilter'); }
      walk(c, p);
    }
  };
  walk(root, '//RootNode/root');
  return map;
}

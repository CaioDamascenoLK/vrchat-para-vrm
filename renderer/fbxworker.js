// Lê o FBX fora da thread da janela e devolve tudo em arrays transferíveis
import { FBXLoader } from './vendor/three/examples/jsm/loaders/FBXLoader.js';
FBXLoader.skipTextures = true;

self.onmessage = async ev => {
  try {
    const { url } = ev.data;
    self.postMessage({ type: 'progress', t: 'Baixando FBX…', p: 0.05 });
    const res = await fetch(url);
    const buf = await res.arrayBuffer();
    self.postMessage({ type: 'progress', t: 'Lendo FBX (' + (buf.byteLength / 1048576).toFixed(0) + ' MB)…', p: 0.2 });
    const root = new FBXLoader().parse(buf, '');
    self.postMessage({ type: 'progress', t: 'Organizando malhas…', p: 0.8 });
    root.updateMatrixWorld(true);
    const list = [], idx = new Map();
    root.traverse(o => { idx.set(o, list.length); list.push(o); });
    const transfer = [];
    const seen = new Set();
    const take = arr => { if (!seen.has(arr.buffer)) { seen.add(arr.buffer); transfer.push(arr.buffer); } return arr; };
    const nodes = list.map(o => ({
      name: o.name, orig: o.userData.originalName || o.name,
      type: o.isBone ? 'Bone' : o.isSkinnedMesh ? 'SkinnedMesh' : o.isMesh ? 'Mesh' : 'Object',
      parent: o.parent && idx.has(o.parent) ? idx.get(o.parent) : -1, m: o.matrix.toArray()
    }));
    const meshes = [];
    list.forEach((o, i) => {
      if (!o.isMesh) return;
      const g = o.geometry, attrs = {};
      for (const k of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) {
        const a = g.attributes[k]; if (!a) continue;
        attrs[k] = { array: take(a.array), itemSize: a.itemSize, normalized: a.normalized };
      }
      const sm = g.userData.sparseMorphs;
      const morphs = sm ? { nCP: sm.nCP, cpMap: take(sm.cpMap), list: sm.morphs.map(m => ({ name: m.name, idx: take(m.idx), d: take(m.d) })) } : null;
      meshes.push({
        node: i, attrs, index: g.index ? take(g.index.array) : null, groups: g.groups,
        materials: (Array.isArray(o.material) ? o.material : [o.material]).map(m => m.name),
        skin: o.isSkinnedMesh ? { bones: o.skeleton.bones.map(b => b ? idx.get(b) : -1), inverses: take(Float32Array.from(o.skeleton.boneInverses.flatMap(m => m.elements))), bind: o.bindMatrix.toArray() } : null,
        morphs
      });
    });
    self.postMessage({ type: 'done', nodes, meshes }, transfer);
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.stack || err) });
  }
};

import * as THREE from './vendor/three/build/three.module.min.js';
import { OrbitControls } from './vendor/three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from './vendor/three/examples/jsm/loaders/GLTFLoader.js';
import { mergeGeometries } from './vendor/three/examples/jsm/utils/BufferGeometryUtils.js';
import { VRMLoaderPlugin, VRMUtils } from './vendor/three-vrm/three-vrm.module.min.js';
import { idMap } from './unityid.js';
import { defaultAdj, isIdentity, installAdjust, setAdjust, adjustColor, bakeTexture } from './color.js';
import { normName, REQUIRED, FINGER_BONES, collectBones, autoMap, EXPRESSIONS, autoExpressions, findSpringChains, computeFrame, convertToVRM } from './core.js';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const san = n => String(n || '').replace(/\s/g, '_').replace(/[\[\]\.:\/]/g, '');
const api = window.api;
const nextFrame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------- palco 3D ----------
const stage = $('#stage');
const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
stage.prepend(renderer.domElement);
const scene = new THREE.Scene();
const cam = new THREE.PerspectiveCamera(30, 1, 0.01, 100);
cam.position.set(0, 1.2, 4.5);
const controls = new OrbitControls(cam, renderer.domElement);
controls.target.set(0, 0.9, 0); controls.enableDamping = true;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8899aa, 2.4));
const dirL = new THREE.DirectionalLight(0xffffff, 1.6); dirL.position.set(1, 2, 3); scene.add(dirL);
const floor = new THREE.Group(); scene.add(floor);
const grid = new THREE.GridHelper(4, 16, 0xff6a4d, 0x556677); grid.material.opacity = 0.4; grid.material.transparent = true; floor.add(grid);
function resize() { const w = stage.clientWidth, h = stage.clientHeight; renderer.setSize(w, h, false); cam.aspect = w / Math.max(h, 1); cam.updateProjectionMatrix(); }
new ResizeObserver(resize).observe(stage);
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => { const dt = Math.min(clock.getDelta(), 0.05); controls.update(); tickTest(dt); renderer.render(scene, cam); });

// ---------- estado ----------
const S = {
  desc: null, src: null, gltfMats: new Map(), gltfTex: new Map(), root: null, items: [], mats: new Map(), images: new Map(), texCache: new Map(),
  sel: new Set(), bones: [], boneMap: {}, facing: null, frame: null, exprs: {}, springs: [], vrmBuf: null, vrm: null, loose: false, label: ''
};
function busy(t, p, sub) { $('#busy').classList.toggle('on', !!t); if (t) { $('#busyT').textContent = t; $('#busyS').textContent = sub || ''; } $('#busyB').style.width = ((p ?? 0) * 100) + '%'; }
api && api.onProgress(v => busy(v.t, v.p));

// ---------- abrir ----------
$('#openBtn').addEventListener('click', pick);
$('#pickBtn').addEventListener('click', pick);
async function pick() { const p = await api.pick(); if (p) openPath(p); }
['dragenter', 'dragover'].forEach(e => stage.addEventListener(e, ev => { ev.preventDefault(); $('#drop').classList.add('over'); }));
['dragleave', 'drop'].forEach(e => stage.addEventListener(e, ev => { ev.preventDefault(); $('#drop').classList.remove('over'); }));
stage.addEventListener('drop', ev => { const f = ev.dataTransfer.files[0]; if (f) openPath(api.pathOf(f)); });

async function openPath(p) {
  try {
    if (!/\.(unitypackage|fbx|vrm|glb)$/i.test(p)) return toast('Escolha um .unitypackage, .fbx ou .vrm.');
    busy('Abrindo ' + p.split(/[\\/]/).pop(), 0);
    const r = await api.import(p);
    if (r.kind === 'gltf') { S.desc = null; S.loose = false; S.images = new Map(); return loadGltf(r.url, r.name); }
    S.src = null;
    if (r.kind === 'fbx') {
      S.desc = null; S.loose = true; S.images = new Map(r.images.map(i => [i.name.toLowerCase(), i]));
      return loadFbx(r.url, r.name);
    }
    S.loose = false;
    if (!r.avatars.length) { busy(null); return toast(r.fbxCount ? 'Achei FBX no pacote, mas nenhum prefab de avatar usando ele. Tente abrir o .fbx direto.' : 'Esse pacote não tem avatar (nenhum FBX).'); }
    const real = r.avatars.filter(a => a.isAvatar), withDesc = real.filter(a => a.descriptor);
    if (r.avatars.length === 1) return chooseAvatar(0);
    if (withDesc.length === 1) return chooseAvatar(withDesc[0].i); // só um é avatar do VRChat de verdade
    if (!withDesc.length && real.length === 1) return chooseAvatar(real[0].i);
    busy(null);
    $('#drop').style.display = '';
    const btn = a => `<button class="av${a.isAvatar ? '' : ' extra'}" data-av="${a.i}">${esc(a.name)}<small>${esc(a.path)} · ${a.renderers} peças${a.descriptor ? ' · avatar do VRChat' : ''}</small></button>`;
    const extras = r.avatars.filter(a => !a.isAvatar);
    const top = real.length ? real : r.avatars;
    $('#dropCard').innerHTML = '<h2>Qual avatar?</h2><p>' + (top.length > 1 ? 'Esse pacote tem mais de um avatar montado.' : 'Achei esse avatar no pacote.') + '</p>' + top.map(btn).join('') +
      (real.length && extras.length ? `<details class="extras"><summary>Outros prefabs (${extras.length}) · parecem roupa, acessório ou extra</summary>${extras.map(btn).join('')}</details>` : '');
  } catch (err) { console.error(err); busy(null); toast('Não consegui abrir: ' + (err.message || err)); }
}
$('#drop').addEventListener('click', ev => { const b = ev.target.closest('[data-av]'); if (b) chooseAvatar(+b.dataset.av); });

async function chooseAvatar(i) {
  busy('Lendo o prefab…', 0.1);
  S.desc = await api.describe(i);
  if (!S.desc.fbx) { busy(null); return toast('O prefab não aponta para nenhum FBX do pacote.'); }
  $('#mTitle').value = S.desc.name;
  await loadFbx(S.desc.fbx.url, S.desc.fbx.name);
}

function loadFbx(url, name) {
  return new Promise((resolve) => {
    busy('Lendo ' + name, 0.05, 'Isso roda numa thread separada, a janela continua livre.');
    const w = new Worker(new URL('./fbxworker.js', import.meta.url), { type: 'module' });
    w.onmessage = async ev => {
      const m = ev.data;
      if (m.type === 'progress') busy(m.t, m.p, 'Isso roda numa thread separada, a janela continua livre.');
      else if (m.type === 'error') { w.terminate(); busy(null); console.error(m.message); toast('Erro lendo o FBX: ' + m.message.split('\n')[0]); resolve(); }
      else if (m.type === 'done') { w.terminate(); busy('Montando o avatar…', 0.9); await nextFrame(); try { await setModel(rebuild(m), name); } catch (e) { console.error(e); toast('Erro montando: ' + e.message); busy(null); } resolve(); }
    };
    w.postMessage({ url });
  });
}

// ---------- abrir .vrm / .glb (VRM 0.x e 1.0) ----------
const V1_TO_V0 = { aa: 'a', ih: 'i', ou: 'u', ee: 'e', oh: 'o', blink: 'blink', blinkLeft: 'blink_l', blinkRight: 'blink_r', happy: 'joy', angry: 'angry', sad: 'sorrow', relaxed: 'fun' };
async function loadGltf(url, name) {
  try {
    busy('Lendo ' + name, 0.2);
    clearModel(); S.root = null; S.items = []; await nextFrame();
    const buf = await (await fetch(url)).arrayBuffer();
    const gltf = await new GLTFLoader().parseAsync(buf, '');
    busy('Montando…', 0.7); await nextFrame();
    const json = gltf.parser.json, root = gltf.scene;
    const nodeObj = [];
    for (const [obj, a] of gltf.parser.associations) if (obj.isObject3D && a && a.nodes !== undefined) { nodeObj[a.nodes] = obj; const nm = json.nodes[a.nodes].name; if (nm) obj.userData.orig = nm; }
    // junta as partes (primitives) de cada malha numa peça só, com um material por grupo
    const meshObj = [];
    (json.nodes || []).forEach((n, i) => {
      if (n.mesh === undefined) return;
      let o = nodeObj[i]; if (!o) return;
      if (!o.isMesh) {
        const parts = o.children.filter(c => c.isMesh);
        if (parts.length) {
          const geo = joinParts(parts.map(c => c.geometry));
          const mats = parts.map(c => c.material);
          const m = parts[0].isSkinnedMesh ? new THREE.SkinnedMesh(geo, mats) : new THREE.Mesh(geo, mats);
          m.name = o.name || json.meshes[n.mesh].name || 'mesh'; m.userData.orig = o.userData.orig || m.name;
          m.position.copy(o.position); m.quaternion.copy(o.quaternion); m.scale.copy(o.scale);
          o.parent.add(m); o.parent.remove(o);
          if (parts[0].isSkinnedMesh) { m.userData.__skin = [parts[0].skeleton, parts[0].bindMatrix]; }
          nodeObj[i] = m; o = m;
        }
      }
      if (meshObj[n.mesh] === undefined) meshObj[n.mesh] = o;
    });
    root.updateMatrixWorld(true);
    root.traverse(m => { if (m.userData.__skin) { m.bind(m.userData.__skin[0], m.userData.__skin[1]); delete m.userData.__skin; } });
    // shape keys densas -> formato esparso que o app usa
    S.gltfMats = new Map();
    root.traverse(m => {
      if (!m.isMesh) return;
      m.frustumCulled = false;
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      m.userData.fbxMats = mats.map(x => x.name || 'material');
      m.userData.matIds = mats.map(x => { S.gltfMats.set('gl:' + x.uuid, x); return 'gl:' + x.uuid; });
      const g = m.geometry, tg = g.morphAttributes.position;
      if (tg && tg.length) {
        const names = []; const dict = m.morphTargetDictionary || {};
        for (const [k, i] of Object.entries(dict)) names[i] = k;
        const n = g.attributes.position.count;
        const list = tg.map((a, k) => {
          let c = 0; for (let v = 0; v < n; v++) if (a.getX(v) || a.getY(v) || a.getZ(v)) c++;
          const idx = new Int32Array(c), d = new Float32Array(c * 3); let j = 0;
          for (let v = 0; v < n; v++) { const x = a.getX(v), y = a.getY(v), z = a.getZ(v); if (x || y || z) { idx[j] = v; d[j * 3] = x; d[j * 3 + 1] = y; d[j * 3 + 2] = z; j++; } }
          return { name: names[k] || ('morph_' + k), idx, d };
        });
        const cpMap = new Uint32Array(n); for (let v = 0; v < n; v++) cpMap[v] = v;
        m.userData.sparse = { nCP: n, cpMap, list };
        m.userData.morphNames = list.map(x => x.name); m.userData.want = new Map(); m.userData.dense = new Map();
        delete g.morphAttributes.position; delete g.morphAttributes.normal; g.morphTargetsRelative = false;
        m.morphTargetInfluences = undefined; m.morphTargetDictionary = undefined;
      }
    });
    S.src = readVrmExt(json, nodeObj, meshObj);
    await setModel(root, name);
  } catch (err) { console.error(err); busy(null); toast('Não consegui abrir o VRM: ' + (err.message || err)); }
}
// partes que usam os mesmos vértices viram uma geometria só com grupos (sem copiar nada)
function joinParts(geos) {
  const g0 = geos[0];
  const shared = geos.every(g => g.attributes.position === g0.attributes.position && g.index);
  if (!shared) return mergeGeometries(geos, true);
  const g = new THREE.BufferGeometry();
  for (const k in g0.attributes) g.setAttribute(k, g0.attributes[k]);
  for (const k in g0.morphAttributes) g.morphAttributes[k] = g0.morphAttributes[k];
  g.morphTargetsRelative = g0.morphTargetsRelative;
  const total = geos.reduce((a, x) => a + x.index.count, 0);
  const idx = g0.attributes.position.count > 65535 ? new Uint32Array(total) : new Uint16Array(total);
  let o = 0;
  geos.forEach((x, i) => { idx.set(x.index.array, o); g.addGroup(o, x.index.count, i); o += x.index.count; });
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return g;
}
function readVrmExt(json, nodeObj, meshObj) {
  const ext = json.extensions || {};
  const out = { boneMap: {}, exprs: null, springs: null, meta: {}, version: null };
  const v0 = ext.VRM, v1 = ext.VRMC_vrm;
  if (v0) {
    out.version = '0.x';
    for (const hb of (v0.humanoid && v0.humanoid.humanBones) || []) if (nodeObj[hb.node]) out.boneMap[hb.bone] = nodeObj[hb.node];
    out.exprs = {};
    for (const g of (v0.blendShapeMaster && v0.blendShapeMaster.blendShapeGroups) || []) {
      const key = (g.presetName || '').toLowerCase(); if (!EXPRESSIONS.some(([k]) => k === key)) continue;
      out.exprs[key] = (g.binds || []).map(b => { const m = meshObj[b.mesh]; return m && m.userData.morphNames ? { mesh: m, name: m.userData.morphNames[b.index] } : null; }).filter(x => x && x.name);
    }
    const sa = v0.secondaryAnimation || {};
    out.springs = (sa.boneGroups || []).map((g, i) => ({ name: g.comment || ('Grupo ' + (i + 1)), cat: 'VRM', bones: (g.bones || []).map(n => nodeObj[n]).filter(Boolean), stiff: g.stiffiness ?? 1, drag: g.dragForce ?? 0.4, grav: g.gravityPower ?? 0, radius: g.hitRadius ?? 0.02, key: 'v:' + i })).filter(s => s.bones.length);
    out.meta = { title: v0.meta && v0.meta.title, author: v0.meta && v0.meta.author };
  } else if (v1) {
    out.version = '1.0';
    const fix = k => k.replace(/^(left|right)ThumbMetacarpal$/, '$1ThumbProximal_').replace(/^(left|right)ThumbProximal$/, '$1ThumbIntermediate').replace(/_$/, '');
    for (const [k, v] of Object.entries((v1.humanoid && v1.humanoid.humanBones) || {})) if (nodeObj[v.node]) out.boneMap[fix(k)] = nodeObj[v.node];
    out.exprs = {};
    for (const [k, e] of Object.entries((v1.expressions && v1.expressions.preset) || {})) {
      const key = V1_TO_V0[k]; if (!key) continue;
      out.exprs[key] = (e.morphTargetBinds || []).map(b => { const n = json.nodes[b.node]; const m = n && meshObj[n.mesh]; return m && m.userData.morphNames ? { mesh: m, name: m.userData.morphNames[b.index] } : null; }).filter(x => x && x.name);
    }
    const sb = ext.VRMC_springBone;
    if (sb) out.springs = (sb.springs || []).map((sp, i) => { const j = (sp.joints || [])[0] || {}; return { name: sp.name || ('Spring ' + (i + 1)), cat: 'VRM', bones: [nodeObj[j.node]].filter(Boolean), stiff: j.stiffness ?? 1, drag: j.dragForce ?? 0.4, grav: j.gravityPower ?? 0, radius: j.hitRadius ?? 0.02, key: 'v:' + i }; }).filter(s => s.bones.length);
    out.meta = { title: v1.meta && v1.meta.name, author: v1.meta && (v1.meta.authors || [])[0] };
  }
  return out;
}

// reconstrói a cena a partir dos arrays do worker
function rebuild({ nodes, meshes }) {
  const byNode = new Map(meshes.map(m => [m.node, m]));
  const objs = nodes.map((n, i) => {
    let o;
    const md = byNode.get(i);
    if (md) {
      const g = new THREE.BufferGeometry();
      for (const [k, a] of Object.entries(md.attrs)) g.setAttribute(k, new THREE.BufferAttribute(a.array, a.itemSize, a.normalized));
      if (md.index) g.setIndex(new THREE.BufferAttribute(md.index, 1));
      md.groups.forEach(gr => g.addGroup(gr.start, gr.count, gr.materialIndex));
      const mats = md.materials.map(nm => { const x = new THREE.MeshBasicMaterial({ color: 0xbbbbbb }); x.name = nm; return x; });
      o = md.skin ? new THREE.SkinnedMesh(g, mats.length > 1 ? mats : mats[0]) : new THREE.Mesh(g, mats.length > 1 ? mats : mats[0]);
      o.userData.fbxMats = md.materials;
      if (md.morphs) { o.userData.sparse = md.morphs; o.userData.morphNames = md.morphs.list.map(x => x.name); o.userData.want = new Map(); o.userData.dense = new Map(); }
      o.frustumCulled = false;
    } else o = n.type === 'Bone' ? new THREE.Bone() : new THREE.Object3D();
    o.name = n.name; o.userData.orig = n.orig;
    new THREE.Matrix4().fromArray(n.m).decompose(o.position, o.quaternion, o.scale);
    return o;
  });
  nodes.forEach((n, i) => { if (n.parent >= 0) objs[n.parent].add(objs[i]); });
  const root = objs[0];
  root.updateMatrixWorld(true);
  for (const md of meshes) {
    if (!md.skin) continue;
    const mesh = objs[md.node];
    const inv = []; for (let k = 0; k < md.skin.bones.length; k++) inv.push(new THREE.Matrix4().fromArray(md.skin.inverses, k * 16));
    const bones = md.skin.bones.map(b => b >= 0 ? objs[b] : new THREE.Bone());
    mesh.bind(new THREE.Skeleton(bones, inv), new THREE.Matrix4().fromArray(md.skin.bind));
  }
  return root;
}

// ---------- avatar montado como instância do FBX (cena / prefab variant) ----------
// As mudanças apontam para IDs com hash; aqui eles viram objetos reais do FBX.
function resolveInstance(root) {
  const d = S.desc, ids = idMap(root);
  const get = h => ids.get(String(h))?.obj || null;
  const nameOf = o => o ? (o.userData.orig ?? o.name) : null;
  const goActive = new Map(), enabled = new Map(), slotsOver = new Map(), blends = new Map();
  let hit = 0;
  for (const m of d.mods) {
    const e = ids.get(m.t); if (!e) continue; hit++;
    const o = e.obj, idx = (m.p.match(/\[(\d+)\]/) || [])[1];
    if (m.p === 'm_IsActive' && e.type === 'GameObject') goActive.set(o, m.v !== '0');
    else if (m.p === 'm_Enabled' && /Renderer/.test(e.type)) enabled.set(o, m.v !== '0');
    else if (m.p.startsWith('m_Materials.Array.data[') && m.ref) { if (!slotsOver.has(o)) slotsOver.set(o, []); slotsOver.get(o)[+idx] = m.ref; }
    else if (m.p.startsWith('m_BlendShapeWeights.Array.data[')) { if (!blends.has(o)) blends.set(o, []); blends.get(o)[+idx] = +m.v || 0; }
  }
  for (const h of d.removed || []) { const o = get(h); if (o) goActive.set(o, false); }
  // a raiz do avatar (e acima dela) não conta: tem prefab salvo desligado que o VRChat liga ao subir
  const active = o => { for (let x = o; x && x !== root; x = x.parent) if (goActive.get(x) === false) return false; return true; };
  d.renderers = [];
  root.traverse(o => {
    if (!o.isMesh) return;
    const names = o.userData.fbxMats, slots = unitySlots(o);
    const mats = slots.map((fi, k) => (slotsOver.get(o) || [])[k] || d.matByName[String(names[fi] || '').toLowerCase()] || null);
    const b = blends.get(o) || [];
    const rec = { name: nameOf(o), active: active(o) && enabled.get(o) !== false, materials: mats, blend: Array.from({ length: b.length }, (_, i) => b[i] || 0) };
    o.userData.rec = rec; d.renderers.push(rec);
  });
  const refName = r => r ? (r.h ? nameOf(get(r.h)) : r.name) : null;
  d.physbones = (d.physbones || []).map(pb => ({ ...pb, root: refName(pb.rootRef) })).filter(pb => pb.root);
  const dr = d.descriptorRaw;
  if (dr) d.descriptor = { view: dr.view, visemeMesh: refName(dr.visemeMeshRef), visemes: dr.visemes, leftEye: refName(dr.leftEyeRef), rightEye: refName(dr.rightEyeRef), eyelidType: dr.eyelidType, eyelidMesh: refName(dr.eyelidMeshRef), eyelidShapes: dr.eyelidShapes };
  console.info(`[instância] ${hit}/${d.mods.length} mudanças ligadas a objetos do FBX`);
}

// ---------- shape keys esparsas ----------
function dense(mesh, name) {
  const ud = mesh.userData; if (ud.dense.has(name)) return ud.dense.get(name);
  const sp = ud.sparse, m = sp.list.find(x => x.name === name); if (!m) return null;
  const lut = new Int32Array(sp.nCP).fill(-1); for (let j = 0; j < m.idx.length; j++) lut[m.idx[j]] = j;
  const n = sp.cpMap.length, out = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) { const j = lut[sp.cpMap[k]]; if (j >= 0) { out[k * 3] = m.d[j * 3]; out[k * 3 + 1] = m.d[j * 3 + 1]; out[k * 3 + 2] = m.d[j * 3 + 2]; } }
  if (ud.xfLinear) { const e = ud.xfLinear.elements; for (let k = 0; k < n; k++) { const x = out[k * 3], y = out[k * 3 + 1], z = out[k * 3 + 2]; out[k * 3] = e[0] * x + e[3] * y + e[6] * z; out[k * 3 + 1] = e[1] * x + e[4] * y + e[7] * z; out[k * 3 + 2] = e[2] * x + e[5] * y + e[8] * z; } }
  ud.dense.set(name, out); return out;
}
function applyMorphs(mesh) {
  const ud = mesh.userData; if (!ud.sparse) return;
  const names = [...ud.want.keys()];
  const old = mesh.geometry, g = new THREE.BufferGeometry();
  for (const k in old.attributes) g.setAttribute(k, old.attributes[k]);
  g.index = old.index; old.groups.forEach(gr => g.addGroup(gr.start, gr.count, gr.materialIndex));
  if (names.length) {
    g.morphTargetsRelative = true;
    g.morphAttributes.position = names.map(nm => { const a = new THREE.BufferAttribute(dense(mesh, nm), 3); a.name = nm; return a; });
  }
  old.dispose(); mesh.geometry = g; mesh.morphTargetInfluences = undefined; mesh.morphTargetDictionary = undefined;
  if (names.length) { mesh.updateMorphTargets(); names.forEach((nm, i) => mesh.morphTargetInfluences[i] = ud.want.get(nm)); }
}
function setShape(mesh, name, w, rebuildNow = true) {
  const ud = mesh.userData; const had = ud.want.has(name);
  ud.want.set(name, w);
  if (!had) { if (rebuildNow) applyMorphs(mesh); }
  else if (mesh.morphTargetDictionary) mesh.morphTargetInfluences[mesh.morphTargetDictionary[name]] = w;
}

// ---------- montar o modelo ----------
// "TOPS: Camiseta", "[TOP] Camiseta", "TOP_Camiseta" ou "Tops/Camiseta" viram a categoria Tops
function catOf(name) {
  const m = name.match(/^\s*\[([^\]]{2,14})\]/) || name.match(/^\s*([^:\[\]]{2,20}?)\s*:/) || name.match(/^\s*([A-Z]{2,8})(?:_|\s+-\s+)/);
  if (!m) {
    const n = name.toLowerCase();
    if (/hair|bang|ponytail|pigtail|braid/.test(n)) return 'Cabelo';
    if (/boot|shoe|sneaker|heel|sandal|platform|slipper/.test(n)) return 'Shoes';
    if (/sock|thigh\s*high|stocking|tights|legwarmer|leg warmer/.test(n)) return 'Meias';
    if (/jean|short|skirt|pant|trouser|legging|panty|panties|underwear|thong/.test(n)) return 'Bottoms';
    if (/top|shirt|jacket|hoodie|sweater|coat|vest|bra\b|bodysuit|dress|crop|tank|corset|blouse/.test(n)) return 'Tops';
    if (/choker|collar|necklace|glasses|headset|earring|piercing|ring|bracelet|harness|belt|chain|hat|cap|bow|mask|glove/.test(n)) return 'Acessórios';
    return 'Outros';
  }
  let c = m[1].trim().toUpperCase();
  c = { TOP: 'TOPS', BOTTOM: 'BOTTOMS', BOT: 'BOTTOMS', BOTS: 'BOTTOMS', SHOE: 'SHOES', SHO: 'SHOES', ACC: 'ACESSÓRIOS', ACCS: 'ACESSÓRIOS', ACCESSORIES: 'ACESSÓRIOS', BODY_ACC: 'ACESSÓRIOS', 'BODY ACC': 'ACESSÓRIOS', HAIR: 'CABELO', HAIRS: 'CABELO', HAIRSTYLE: 'CABELO', HAIRSTYLES: 'CABELO' }[c] || c;
  return c.charAt(0) + c.slice(1).toLowerCase();
}
async function setModel(root, label) {
  clearModel();
  S.root = root; S.label = label;
  scene.add(root);
  S.items = [];
  if (S.desc && S.desc.kind === 'instance') resolveInstance(root);
  root.traverse(o => { if (o.isMesh) S.items.push({ mesh: o, rec: null, label: o.userData.orig || o.name, cat: 'Outros', def: true }); });
  if (S.desc) {
    const recs = new Map(); for (const r of S.desc.renderers) { recs.set(san(r.name), r); recs.set(r.name, r); }
    for (const it of S.items) {
      const r = it.mesh.userData.rec || recs.get(it.mesh.name) || recs.get(it.mesh.userData.orig);
      it.rec = r || null; it.label = r ? r.name : it.label; it.cat = r ? catOf(r.name) : 'Fora do prefab'; it.def = r ? r.active : false;
      it.mesh.visible = it.def;
      // shape keys que o prefab deixa ligadas
      if (r && it.mesh.userData.sparse) r.blend.forEach((w, i) => { const nm = it.mesh.userData.morphNames[i]; if (w && nm) it.mesh.userData.want.set(nm, w / 100); });
    }
  } else S.items.forEach(it => it.cat = catOf(it.label));
  // segurança: se o prefab deixou tudo desligado (alguns são salvos assim e o menu do VRChat liga as peças),
  // liga tudo pra não abrir uma cena vazia. Aí é só desligar o que não quiser.
  if (S.items.length && !S.items.some(it => it.def)) {
    S.items.forEach(it => { it.def = true; it.mesh.visible = true; });
    S.allOffFallback = true;
  } else S.allOffFallback = false;
  S.items.forEach(it => { if (it.mesh.userData.want && it.mesh.userData.want.size) applyMorphs(it.mesh); });
  S.bones = collectBones(root);
  const am = autoMap(root, S.bones); S.boneMap = am.map; S.facing = am.facing;
  if (S.src && Object.keys(S.src.boneMap).length) S.boneMap = { ...S.src.boneMap };
  if (S.src) { if (S.src.meta.title) $('#mTitle').value = S.src.meta.title; if (S.src.meta.author) $('#mAuthor').value = S.src.meta.author; }
  if (S.desc && S.desc.descriptor) {
    const byN = new Map(S.bones.map(b => [b.name, b])); const d = S.desc.descriptor;
    if (d.leftEye && byN.get(san(d.leftEye))) S.boneMap.leftEye = byN.get(san(d.leftEye));
    if (d.rightEye && byN.get(san(d.rightEye))) S.boneMap.rightEye = byN.get(san(d.rightEye));
  }
  S.frame = computeFrame(root, visibleMeshes(), S.facing);
  frameCamera();
  $('#drop').style.display = 'none';
  buildMaterials();
  const restored = loadPrefs();
  if (S.allOffFallback && !restored) toast('Esse avatar veio com todas as peças desligadas. Liguei tudo: agora é só desligar o que não quiser.');
  S.sel.clear(); syncColorBox();
  setupExpressions();
  loadExprPrefs();
  setupFit();
  renderMeshes(); renderShapes(); renderBones(); renderExprs(); renderSprings(); validate();
  $('#build').disabled = false;
  $('#imgBtns').hidden = !S.loose;
  hud();
  busy('Carregando texturas…', 0.95);
  await loadVisibleTextures();
  busy(null);
  if (restored) toast('Restaurei suas últimas escolhas para esse avatar (peças e cores). "Voltar ao padrão do VRChat" desfaz as peças.');
}
function hud() {
  const vis = visibleMeshes().length;
  $('#hud').innerHTML = `<span class="chip">${esc(S.desc ? S.desc.name : S.label)}</span><span class="chip">${vis} de ${S.items.length} peças visíveis</span><span class="chip">${S.bones.length} ossos</span><span class="chip">altura ${S.frame.height.toFixed(2)} m</span>`;
}
function frameCamera() {
  const k = 1 / S.frame.scale;
  floor.scale.setScalar(k); floor.position.y = S.frame.minY * k;
  const h = S.frame.height * k, f = S.facing;
  controls.target.set(0, floor.position.y + h * 0.55, 0);
  cam.position.set(f.x * h * 2.4, floor.position.y + h * 0.65, (f.z || 1) * h * 2.4);
  cam.near = h * 0.005; cam.far = h * 60; cam.updateProjectionMatrix();
}
function clearModel() {
  if (S.vrm) { scene.remove(S.vrm.scene); VRMUtils.deepDispose(S.vrm.scene); S.vrm = null; }
  if (S.root) { scene.remove(S.root); S.root.traverse(o => { if (o.geometry) o.geometry.dispose(); }); }
  for (const t of S.texCache.values()) { t.then?.(x => x && x.dispose()); }
  S.texCache.clear(); S.mats.clear(); S.gltfTex.clear();
  S.vrmBuf = null; S.adjItem = null; renderAdjust(); $('#save').disabled = true; $('#testbar').classList.remove('on');
}
const meshVisible = m => { for (let o = m; o; o = o.parent) if (!o.visible) return false; return true; };
const visibleMeshes = () => S.items.filter(it => meshVisible(it.mesh)).map(it => it.mesh);

// ---------- 1. peças ----------
function renderMeshes() {
  const q = $('#meshQ').value.toLowerCase();
  const cats = new Map();
  S.items.forEach((it, i) => { if (q && !it.label.toLowerCase().includes(q)) return; if (!cats.has(it.cat)) cats.set(it.cat, []); cats.get(it.cat).push(i); });
  const order = [...cats.keys()].sort((a, b) => (a === 'Fora do prefab') - (b === 'Fora do prefab') || (a === 'Outros') - (b === 'Outros') || a.localeCompare(b));
  $('#meshList').innerHTML = order.length ? order.map(c => `<div class="cat">${esc(c)} <button data-solo="${esc(c)}" title="Esconder as outras desta categoria">só uma</button></div>` + cats.get(c).map(i => {
    const it = S.items[i], m = it.mesh;
    const short = it.label.replace(/^[^:]+:\s*/, '');
    const moved = it.xf && !xfIdentity(it.xf);
    return `<div class="row${S.adjItem === it ? ' cur' : ''}"><input type="checkbox" class="tog" data-m="${i}" id="mv${i}" ${m.visible ? 'checked' : ''}><label for="mv${i}" class="nm">${esc(short)}${it.def && S.desc ? '<span class="tag">padrão</span>' : ''}${moved ? '<span class="tag">ajustada</span>' : ''}<br><small>${m.geometry.attributes.position.count.toLocaleString('pt-BR')} vértices</small></label><button class="btn sm" data-adj="${i}">Ajustar</button></div>`;
  }).join('')).join('') : '<p class="empty">Nada com esse nome.</p>';
}
async function visChanged() {
  // se abriu sem nada visível, o enquadramento ficou sem medida: refaz quando uma peça aparece
  if (!isFinite(S.frame.height) || !isFinite(S.frame.minY)) { S.frame = computeFrame(S.root, visibleMeshes(), S.facing); frameCamera(); }
  applyFit(); savePrefs(); renderMeshes(); validate(); hud(); renderSprings(); await loadVisibleTextures(); }
$('#meshList').addEventListener('change', ev => { const i = ev.target.dataset.m; if (i == null) return; S.items[+i].mesh.visible = ev.target.checked; visChanged(); });
$('#meshList').addEventListener('click', ev => {
  if (ev.target.dataset.adj != null) { openAdjust(S.items[+ev.target.dataset.adj]); return; }
  const c = ev.target.dataset.solo; if (!c) return;
  const inCat = S.items.filter(it => it.cat === c);
  const on = inCat.filter(it => it.mesh.visible);
  inCat.forEach(it => it.mesh.visible = false);
  (on[0] || inCat[0]).mesh.visible = true; visChanged();
});
$('#meshQ').addEventListener('input', renderMeshes);
$('#resetVis').addEventListener('click', () => { S.items.forEach(it => it.mesh.visible = it.def); visChanged(); });
$('#allOff').addEventListener('click', () => { S.items.forEach(it => it.mesh.visible = false); visChanged(); });

// ---------- corpo encolhido pras roupas ----------
// Muitos avatares têm shape keys que afinam/achatam o corpo por baixo de uma roupa (ex: "Shorts On", "Shrink_Boots").
// Se a roupa sai, o corpo continuaria achatado. Aqui cada shape dessas fica ligada à(s) peça(s) dela
// e só vale quando a peça está aparecendo.
const FIT_RE = /shrink|hide|squish|squash|flat+en|flat|tuck|compress|smaller|thin+er|fix|clip|under|cloth|outfit|wear|[ _\-]on$|^on[ _]|[ _]on[ _]|_on\b/i;
const STOP = new Set(['on', 'off', 'shrink', 'hide', 'fix', 'for', 'body', 'the', 'and', 'flat', 'flatten', 'squish', 'squash', 'tuck', 'compress', 'under', 'clip', 'cloth', 'clothes', 'outfit', 'wear', 'smaller', 'thin', 'left', 'right', 'mesh', 'shape', 'key', 'blend', 'acc', 'body_acc', 'bodyacc', 'other', 'misc', 'ver', 'version', 'new', 'old']);
const toks = str => {
  const t = str.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(t => t.length >= 3 && !STOP.has(t) && !/^v?\d+$/.test(t));
  const whole = str.toLowerCase().replace(/[^a-z0-9]+/g, ''); if (whole.length >= 4 && whole.length <= 14 && !t.includes(whole)) t.push(whole);
  return t;
};
const tokMatch = (a, b) => a === b || (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a)));
const pieceName = l => l.replace(/^\s*\[[^\]]*\]\s*/, '').replace(/^[^:]+:\s*/, '');
// palavras do corpo que apontam pra um tipo de roupa ("Flat Foot" é do sapato, "Arms Shrink" é da manga)
const CAT_SYN = { shoes: ['foot', 'feet', 'toe', 'toes', 'heel', 'ankle'], tops: ['chest', 'breast', 'boob', 'boobs', 'torso', 'belly'], bottoms: ['hip', 'hips', 'butt', 'waist', 'crotch'], 'acessórios': [] };
const isBodyish = it => /body|hair|head|face|eye|teeth|tongue|nail|lash|brow/i.test(it.label) && !/acc|cloth|top|bottom|shoe|sock/i.test(it.cat + ' ' + it.label);
function setupFit() {
  S.fit = [];
  let prefFit = {}; try { prefFit = (JSON.parse(localStorage.getItem(prefKey()) || 'null') || {}).fit || {}; } catch (e) { /* sem prefs */ }
  const faceNames = new Set((S.faceBase || []).map(b => b.mesh.uuid + '|' + b.name));
  const pieces = S.items.filter(it => !isBodyish(it) && it.rec);
  const pTok = new Map(pieces.map(it => [it, toks(pieceName(it.label)).concat(toks(it.cat), CAT_SYN[it.cat.toLowerCase()] || [])]));
  const defOn = pieces.filter(it => it.def && !/hair|cabelo/i.test(it.cat));
  for (const it of S.items) {
    const ud = it.mesh.userData; if (!ud.sparse || !ud.morphNames) continue;
    const defs = new Map(); (it.rec ? it.rec.blend : []).forEach((w, i) => { const nm = ud.morphNames[i]; if (w && nm) defs.set(nm, w / 100); });
    for (const nm of ud.morphNames) {
      const def = defs.get(nm) || 0, kw = FIT_RE.test(nm);
      if (!def && !kw) continue;
      if (!kw && /\b(ear|ears|eye|eyes|nose|mouth|brow|lip|lips|fang|fangs|teeth|tooth|cheek|face|tail|horn|horns|wing|wings|finger|nail|nails|chin|jaw|pupil|iris)\b/i.test(nm.replace(/[_\-.]/g, ' '))) continue; // é forma do corpo/rosto, não de roupa
      if (faceNames.has(it.mesh.uuid + '|' + nm) || isExprMorph(it.mesh, nm)) continue;
      // liga às peças que dividem palavras com o nome da shape
      const st = toks(nm); let best = 0, links = [];
      const hairShape = /hair|bang/i.test(nm);
      for (const pc of pieces) {
        if (pc === it) continue;
        if (hairShape && !/hair|bang|hood|hat|cap|helmet|headset|beanie|ears|crown|bow/i.test(pc.label)) continue;
        const sc = st.filter(t => pTok.get(pc).some(u => tokMatch(t, u))).length;
        if (sc > best) { best = sc; links = [pc]; } else if (sc && sc === best) links.push(pc);
      }
      if (!best) {
        if (!def || !kw) continue;          // ligada no padrão sem dizer de qual roupa: depende das roupas padrão
        links = defOn;
        if (!links.length) continue;
      }
      const key = (ud.orig || it.mesh.name) + '|' + nm;
      S.fit.push({ key, mesh: it.mesh, owner: it, name: nm, def, on: def || 1, links, guess: !best, inv: /\boff\b|\bremoved?\b|\bnone\b|\bno[ _]/i.test(nm) && !!best, mode: prefFit[key] || 'auto' });
    }
  }
  applyFit(); renderFit();
}
function fitTarget(f) {
  if (f.mode === 'on') return f.on;
  if (f.mode === 'off') return 0;
  if (!f.def && f.guess) return 0;
  const shown = f.links.some(l => l.mesh.visible);
  return (f.inv ? !shown : shown) ? f.on : 0;
}
function applyFit() {
  if (!S.fit || !S.fit.length) return;
  const touched = new Set();
  for (const f of S.fit) {
    const ud = f.mesh.userData, w = fitTarget(f), had = ud.want.has(f.name);
    if (w) { if (!had) touched.add(f.mesh); ud.want.set(f.name, w); if (had && f.mesh.morphTargetDictionary) f.mesh.morphTargetInfluences[f.mesh.morphTargetDictionary[f.name]] = w; }
    else if (had) { ud.want.delete(f.name); touched.add(f.mesh); }
  }
  touched.forEach(applyMorphs);
  renderFit();
  if ($('#shapeBox').open) renderShapeList();
}
function renderFit() {
  const box = $('#fitBox'); if (!box) return;
  const list = S.fit || [];
  box.style.display = list.length ? '' : 'none';
  $('#fitList').innerHTML = list.map((f, i) => {
    const w = fitTarget(f), names = f.links.slice(0, 2).map(l => pieceName(l.label)).join(', ') + (f.links.length > 2 ? '…' : '');
    return `<div class="fitrow"><div class="nm"><b>${esc(f.name)}</b><small>${f.guess ? 'roupas padrão' : 'peça: ' + esc(names)} · ${w ? '<span class="tag on">ativa</span>' : '<span class="tag">desligada</span>'}</small></div>
      <select data-fit="${i}" aria-label="Quando usar ${esc(f.name)}"><option value="auto"${f.mode === 'auto' ? ' selected' : ''}>Automático</option><option value="on"${f.mode === 'on' ? ' selected' : ''}>Sempre</option><option value="off"${f.mode === 'off' ? ' selected' : ''}>Nunca</option></select></div>`;
  }).join('');
}
document.addEventListener('change', ev => {
  const i = ev.target.dataset && ev.target.dataset.fit; if (i == null) return;
  S.fit[+i].mode = ev.target.value; applyFit(); savePrefs();
});
document.addEventListener('click', ev => {
  if (!ev.target.dataset || ev.target.dataset.fitall == null) return;
  (S.fit || []).forEach(f => f.mode = ev.target.dataset.fitall); applyFit(); savePrefs();
});

// ---------- mover / girar / tamanho de uma peça ----------
// O ajuste é aplicado nos vértices (em volta do centro da peça), então vale também no VRM exportado.
const xfDefault = () => ({ p: [0, 0, 0], r: [0, 0, 0], s: 100 });
const xfIdentity = x => !x || (x.p.every(v => !v) && x.r.every(v => !v) && x.s === 100);
function xfMatrix(it) {
  const m = it.mesh, x = it.xf, ud = m.userData;
  const k = 1 / S.frame.scale; // cm na tela -> unidades do modelo
  const world = new THREE.Matrix4().compose(
    new THREE.Vector3(x.p[0] / 100 * k, x.p[1] / 100 * k, x.p[2] / 100 * k),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(...x.r.map(THREE.MathUtils.degToRad), 'YXZ')),
    new THREE.Vector3(x.s / 100, x.s / 100, x.s / 100));
  const piv = ud.pivot;
  const A = new THREE.Matrix4().makeTranslation(piv.x, piv.y, piv.z).multiply(world).multiply(new THREE.Matrix4().makeTranslation(-piv.x, -piv.y, -piv.z));
  const M = ud.xfSpace; // espaço da malha -> mundo, na pose de descanso
  return new THREE.Matrix4().copy(M).invert().multiply(A).multiply(M);
}
function ensureXf(it) {
  const m = it.mesh, ud = m.userData;
  if (ud.pos0) return;
  ud.pos0 = m.geometry.attributes.position.array.slice();
  if (m.geometry.attributes.normal) ud.nor0 = m.geometry.attributes.normal.array.slice();
  S.root.updateMatrixWorld(true);
  ud.xfSpace = m.isSkinnedMesh ? new THREE.Matrix4().copy(m.matrixWorld) : m.matrixWorld.clone();
  ud.pivot = new THREE.Box3().setFromObject(m, true).getCenter(new THREE.Vector3());
}
function applyXf(it) {
  const m = it.mesh, ud = m.userData; ensureXf(it);
  const L = xfMatrix(it), N = new THREE.Matrix3().getNormalMatrix(L);
  ud.xfLinear = new THREE.Matrix3().setFromMatrix4(L);
  const pa = m.geometry.attributes.position, p0 = ud.pos0, v = new THREE.Vector3();
  for (let i = 0; i < pa.count; i++) { v.set(p0[i * 3], p0[i * 3 + 1], p0[i * 3 + 2]).applyMatrix4(L); pa.array[i * 3] = v.x; pa.array[i * 3 + 1] = v.y; pa.array[i * 3 + 2] = v.z; }
  pa.needsUpdate = true;
  const na = m.geometry.attributes.normal;
  if (na && ud.nor0) { for (let i = 0; i < na.count; i++) { v.set(ud.nor0[i * 3], ud.nor0[i * 3 + 1], ud.nor0[i * 3 + 2]).applyMatrix3(N).normalize(); na.array[i * 3] = v.x; na.array[i * 3 + 1] = v.y; na.array[i * 3 + 2] = v.z; } na.needsUpdate = true; }
  m.geometry.computeBoundingSphere(); m.geometry.boundingBox = null;
  if (ud.sparse && ud.want.size) { ud.dense.clear(); applyMorphs(m); } else if (ud.dense) ud.dense.clear();
}
function openAdjust(it) {
  S.adjItem = S.adjItem === it ? null : it;
  if (S.adjItem && !S.adjItem.xf) S.adjItem.xf = xfDefault();
  renderAdjust(); renderMeshes();
}
const AX = ['X', 'Y', 'Z'];
function renderAdjust() {
  const it = S.adjItem, box = $('#adjBox');
  if (!it) { box.hidden = true; return; }
  box.hidden = false;
  $('#adjName').textContent = it.label.replace(/^[^:]+:\s*/, '');
  const x = it.xf;
  $('#adjGrid').innerHTML =
    AX.map((a, i) => `<label for="ap${i}">Mover ${a}</label><div class="rng"><input type="range" id="ap${i}" data-xf="p${i}" min="-30" max="30" step="0.1" value="${x.p[i]}"><output>${x.p[i].toFixed(1)} cm</output></div>`).join('') +
    AX.map((a, i) => `<label for="ar${i}">Girar ${a}</label><div class="rng"><input type="range" id="ar${i}" data-xf="r${i}" min="-180" max="180" step="1" value="${x.r[i]}"><output>${x.r[i]}°</output></div>`).join('') +
    `<label for="as">Tamanho</label><div class="rng"><input type="range" id="as" data-xf="s" min="25" max="300" step="1" value="${x.s}"><output>${x.s}%</output></div>`;
}
$('#adjGrid') && $('#adjGrid').addEventListener('input', ev => {
  const k = ev.target.dataset.xf, it = S.adjItem; if (!k || !it) return;
  const v = +ev.target.value;
  if (k === 's') it.xf.s = v; else it.xf[k[0]][+k[1]] = v;
  ev.target.nextElementSibling.textContent = k === 's' ? v + '%' : k[0] === 'r' ? v + '°' : v.toFixed(1) + ' cm';
  applyXf(it); savePrefs();
});
$('#adjReset') && $('#adjReset').addEventListener('click', () => { const it = S.adjItem; if (!it) return; it.xf = xfDefault(); applyXf(it); renderAdjust(); renderMeshes(); savePrefs(); });
$('#adjClose') && $('#adjClose').addEventListener('click', () => { S.adjItem = null; renderAdjust(); renderMeshes(); });

function renderShapes() {
  const withM = S.items.filter(it => it.mesh.userData.sparse);
  $('#shapeBox').style.display = withM.length ? '' : 'none';
  $('#shapeMesh').innerHTML = withM.map(it => `<option value="${S.items.indexOf(it)}">${esc(it.label)} (${it.mesh.userData.morphNames.length})</option>`).join('');
  const body = withM.find(it => /body/i.test(it.label)); if (body) $('#shapeMesh').value = S.items.indexOf(body);
  renderShapeList();
}
function renderShapeList() {
  const it = S.items[+$('#shapeMesh').value]; if (!it) { $('#shapeList').innerHTML = ''; return; }
  const q = $('#shapeQ').value.toLowerCase(), ud = it.mesh.userData;
  const names = ud.morphNames.filter(n => !q || n.toLowerCase().includes(q));
  $('#shapeList').innerHTML = names.slice(0, 300).map(n => { const v = Math.round((ud.want.get(n) || 0) * 100); return `<div class="sl"><span title="${esc(n)}">${esc(n)}</span><input type="range" min="0" max="100" value="${v}" data-k="${esc(n)}" aria-label="${esc(n)}"><output>${v}</output></div>`; }).join('') + (names.length > 300 ? `<p class="hint">Mostrando 300 de ${names.length}. Use o filtro.</p>` : '');
}
$('#shapeMesh').addEventListener('change', renderShapeList);
$('#shapeQ').addEventListener('input', renderShapeList);
$('#shapeList').addEventListener('input', ev => {
  const n = ev.target.dataset.k; if (n == null) return;
  const it = S.items[+$('#shapeMesh').value]; const w = ev.target.value / 100;
  if (!w && it.mesh.userData.want.has(n) && !isExprMorph(it.mesh, n)) { it.mesh.userData.want.delete(n); applyMorphs(it.mesh); }
  else setShape(it.mesh, n, w);
  ev.target.nextElementSibling.textContent = ev.target.value;
});
const isExprMorph = (mesh, n) => Object.values(S.exprs).some(arr => arr.some(r => r.mesh === mesh && r.name === n));

// ---------- 2. materiais e texturas ----------
const PNG_SIG = [137, 80, 78, 71];
async function imageSize(blob) {
  const h = new Uint8Array(await blob.slice(0, 32).arrayBuffer());
  if (PNG_SIG.every((b, i) => h[i] === b)) { const dv = new DataView(h.buffer); return [dv.getUint32(16), dv.getUint32(20)]; }
  return null;
}
function loadTexture(key, url) {
  const max = +$('#texMax').value; const ck = key + '@' + max;
  if (S.texCache.has(ck)) return S.texCache.get(ck);
  const p = (async () => {
    try {
      const blob = await (await fetch(url)).blob();
      let size = await imageSize(blob);
      const opt = { imageOrientation: 'flipY', premultiplyAlpha: 'none', colorSpaceConversion: 'none' };
      let bmp;
      if (!size) { bmp = await createImageBitmap(blob, opt); size = [bmp.width, bmp.height]; }
      const sc = Math.min(1, max / Math.max(size[0], size[1]));
      if (sc < 1) { const w = Math.max(1, Math.round(size[0] * sc)), h = Math.max(1, Math.round(size[1] * sc)); bmp && bmp.close(); bmp = await createImageBitmap(blob, { ...opt, resizeWidth: w, resizeHeight: h, resizeQuality: 'high' }); }
      else if (!bmp) bmp = await createImageBitmap(blob, opt);
      const t = new THREE.Texture(bmp);
      t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 4; t.needsUpdate = true;
      t.name = key;
      return t;
    } catch (e) { console.warn('textura', key, e); return null; }
  })();
  S.texCache.set(ck, p); return p;
}
// O Unity numera os submeshes pela ordem em que cada material aparece nos polígonos,
// não pela lista de materiais do FBX. Aqui converte índice do FBX -> slot do prefab.
function unitySlots(mesh) {
  if (mesh.userData.slots) return mesh.userData.slots;
  const order = [];
  for (const g of mesh.geometry.groups) if (!order.includes(g.materialIndex)) order.push(g.materialIndex);
  if (!order.length) order.push(0);
  return (mesh.userData.slots = order);
}
function matKeyFor(it, fbxIndex) {
  if (it.mesh.userData.matIds) return it.mesh.userData.matIds[fbxIndex];
  const fallback = 'fbx:' + (it.mesh.userData.fbxMats[fbxIndex] || fbxIndex);
  if (!(S.desc && it.rec)) return fallback;
  const slot = unitySlots(it.mesh).indexOf(fbxIndex);
  return (slot >= 0 && it.rec.materials[slot]) || fallback;
}
function buildMaterials() {
  for (const it of S.items) {
    const n = it.mesh.userData.fbxMats.length;
    const mats = [];
    for (let s = 0; s < n; s++) {
      const key = matKeyFor(it, s);
      if (!S.mats.has(key)) {
        const md = S.desc && S.desc.materials[key];
        const gm = S.gltfMats.get(key);
        const st = md ? { key, name: md.name, tex: md.tex || null, mode: md.mode, double: md.double, color: new THREE.Color().fromArray(md.color), alpha: md.color[3], st: md.main } : { key, name: key.replace(/^fbx:/, ''), tex: null, mode: 'opaque', double: false, color: new THREE.Color(0.85, 0.85, 0.85), alpha: 1 };
        if (!md && S.loose) st.tex = guessImage(st.name);
        if (gm) {
          st.name = gm.name || 'material'; st.color = gm.color ? gm.color.clone() : new THREE.Color(1, 1, 1); st.alpha = gm.opacity ?? 1;
          st.mode = gm.transparent ? 'blend' : gm.alphaTest > 0 ? 'cutout' : 'opaque'; st.double = gm.side === THREE.DoubleSide;
          if (gm.map) { st.tex = 'gt:' + gm.map.uuid; S.gltfTex.set(st.tex, gm.map); }
        }
        st.mat = new THREE.MeshBasicMaterial({ name: st.name });
        st.users = 0;
        st.color0 = st.color.clone();
        st.adj0 = { ...defaultAdj(), ...(md && md.adj ? md.adj : {}) };
        st.adj = { ...st.adj0 };
        installAdjust(st.mat); setAdjust(st.mat, st.adj);
        S.mats.set(key, st); styleMat(st);
      }
      const st = S.mats.get(key); st.users++;
      mats.push(st.mat);
    }
    it.mesh.material = mats.length > 1 ? mats : mats[0];
    it.matKeys = [...new Set(unitySlots(it.mesh).filter(i => i < n).map(i => matKeyFor(it, i)))];
  }
  renderMats();
}
function guessImage(name) {
  const n = normName(name); let best = null, score = 0;
  for (const [k] of S.images) {
    const kn = normName(k.replace(/\.[^.]+$/, '')); let sc = 0;
    if (kn === n) sc = 100; else if (kn.includes(n) && n.length > 2) sc = 50 + n.length; else if (n.includes(kn) && kn.length > 2) sc = 30 + kn.length;
    if (/normal|mask|emi|matcap|rim|spec|ao|outline|shadow/.test(kn)) sc -= 40;
    if (sc > score) { score = sc; best = k; }
  }
  return score > 0 ? 'img:' + best : null;
}
function texUrl(texKey) {
  if (!texKey) return null;
  if (texKey.startsWith('img:')) return S.images.get(texKey.slice(4))?.url || null;
  return S.desc?.textures[texKey]?.url || null;
}
function styleMat(st) {
  const m = st.mat;
  m.color.copy(st.color);
  m.alphaTest = st.mode === 'cutout' ? 0.5 : 0;
  m.transparent = st.mode === 'blend';
  m.depthWrite = st.mode !== 'blend';
  m.opacity = st.mode === 'blend' ? st.alpha : 1;
  m.side = st.double || st.mode !== 'opaque' ? THREE.DoubleSide : THREE.FrontSide;
  m.needsUpdate = true;
}
async function loadVisibleTextures(all = false) {
  const need = new Set();
  for (const it of S.items) if (all || meshVisible(it.mesh)) it.matKeys.forEach(k => need.add(k));
  const jobs = [...need].map(async k => {
    const st = S.mats.get(k);
    if (st.tex && S.gltfTex.has(st.tex)) { const t = S.gltfTex.get(st.tex); if (st.mat.map !== t) { st.mat.map = t; st.mat.needsUpdate = true; } return; }
    const url = texUrl(st.tex);
    if (!url) { st.mat.map = null; st.mat.needsUpdate = true; return; }
    const t = await loadTexture(st.tex, url);
    if (t && st.st) { t.repeat.set(st.st.scale[0], st.st.scale[1]); t.offset.set(st.st.offset[0], st.st.offset[1]); }
    if (st.mat.map !== t) { st.mat.map = t; st.mat.needsUpdate = true; }
  });
  await Promise.all(jobs);
  renderMats();
}
function renderMats() {
  const used = new Set(); S.items.forEach(it => { if (meshVisible(it.mesh)) it.matKeys.forEach(k => used.add(k)); });
  const list = [...S.mats.values()].filter(m => used.has(m.key));
  if (!list.length) { $('#matList').innerHTML = '<p class="empty">Nenhum material nas peças visíveis.</p>'; return; }
  const texOpts = S.desc ? Object.entries(S.desc.textures).map(([k, t]) => [k, t.name]) : [...S.images.keys()].map(k => ['img:' + k, k]);
  for (const [k, t] of S.gltfTex) texOpts.push([k, t.name || ('textura ' + (texOpts.length + 1))]);
  texOpts.sort((a, b) => a[1].localeCompare(b[1]));
  $('#matList').innerHTML = `<p class="hint">${list.length} materiais nas peças visíveis.</p>` + list.map(m => {
    const tex = m.mat.map; const sw = tex ? thumb(tex) : '';
    return `<div class="mat${S.sel.has(m.key) ? ' sel' : ''}" data-mk="${esc(m.key)}"><input type="checkbox" class="chk" data-sel="${esc(m.key)}" ${S.sel.has(m.key) ? 'checked' : ''} aria-label="Selecionar ${esc(m.name)}"><div class="sw" style="${sw ? `background-image:url('${sw}')` : `background:#${m.color.getHexString()}`}"></div>
    <div><b>${esc(m.name)}</b><div class="f">
      <select data-mt="${esc(m.key)}" aria-label="Textura de ${esc(m.name)}"><option value="">(sem textura)</option>${texOpts.map(([k, n]) => `<option value="${esc(k)}" ${k === m.tex ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>
      <select data-mm="${esc(m.key)}" aria-label="Modo de ${esc(m.name)}">${[['opaque', 'Opaco'], ['cutout', 'Recorte'], ['blend', 'Transparente']].map(([v, l]) => `<option value="${v}" ${m.mode === v ? 'selected' : ''}>${l}</option>`).join('')}</select>
    </div></div></div>`;
  }).join('');
}
const thumbCache = new WeakMap();
function thumb(tex) {
  if (thumbCache.has(tex)) return thumbCache.get(tex);
  try { const c = document.createElement('canvas'); c.width = c.height = 48; const x = c.getContext('2d'); x.translate(0, 48); x.scale(1, -1); x.drawImage(tex.image, 0, 0, 48, 48); const u = c.toDataURL(); thumbCache.set(tex, u); return u; } catch (e) { return ''; }
}
$('#matList').addEventListener('change', async ev => {
  const t = ev.target;
  if (t.dataset.sel != null) { if (t.checked) S.sel.add(t.dataset.sel); else S.sel.delete(t.dataset.sel); renderMats(); syncColorBox(); return; }
  if (t.dataset.mt != null) { const st = S.mats.get(t.dataset.mt); st.tex = t.value || null; await loadVisibleTextures(); savePrefs(); }
  if (t.dataset.mm != null) { const st = S.mats.get(t.dataset.mm); st.mode = t.value; styleMat(st); savePrefs(); }
});
$('#texMax').addEventListener('change', async () => { if (!S.root) return; busy('Recarregando texturas…', 0.5); await loadVisibleTextures(); busy(null); });
$('#addImgs').addEventListener('click', async () => {
  const imgs = await api.pickImages(); imgs.forEach(i => S.images.set(i.name.toLowerCase(), i));
  for (const st of S.mats.values()) if (!st.tex) st.tex = guessImage(st.name);
  await loadVisibleTextures();
});

// clicar no card seleciona só aquele material (Ctrl/Shift soma)
$('#matList').addEventListener('click', ev => {
  if (ev.target.closest('select,input')) return;
  const card = ev.target.closest('[data-mk]'); if (!card) return;
  const k = card.dataset.mk;
  if (ev.ctrlKey || ev.shiftKey || ev.metaKey) { if (S.sel.has(k)) S.sel.delete(k); else S.sel.add(k); }
  else if (S.sel.size === 1 && S.sel.has(k)) S.sel.clear(); else { S.sel.clear(); S.sel.add(k); }
  renderMats(); syncColorBox();
});
const visibleMatKeys = () => { const u = new Set(); S.items.forEach(it => { if (meshVisible(it.mesh)) it.matKeys.forEach(k => u.add(k)); }); return u; };
document.querySelectorAll('[data-selq]').forEach(b => b.addEventListener('click', () => {
  const q = b.dataset.selq, vis = visibleMatKeys();
  S.sel.clear();
  if (q === 'all') vis.forEach(k => S.sel.add(k));
  if (q === 'hair') vis.forEach(k => { if (/hair|bang|kami|cabel|髪/i.test(S.mats.get(k).name)) S.sel.add(k); });
  renderMats(); syncColorBox();
}));
const selMats = () => [...S.sel].map(k => S.mats.get(k)).filter(Boolean);
function syncColorBox() {
  const list = selMats();
  $('#colorBox').classList.toggle('off', !list.length);
  $('#selInfo').textContent = !list.length ? 'Selecione materiais para mudar a cor' : list.length === 1 ? 'Cor de: ' + list[0].name : list.length + ' materiais selecionados';
  const a = list[0] ? list[0].adj : defaultAdj();
  $('#cHue').value = a.hue; $('#cSat').value = Math.round(a.sat * 100); $('#cBri').value = Math.round(a.bright * 100);
  $('#cColz').value = a.colz; $('#cAmt').value = Math.round(a.amt * 100);
  $('#cTint').value = list[0] ? '#' + list[0].color.getHexString() : '#ffffff';
  outs();
}
function outs() { $('#oHue').textContent = $('#cHue').value + '°'; $('#oSat').textContent = $('#cSat').value + '%'; $('#oBri').textContent = $('#cBri').value + '%'; $('#oAmt').textContent = $('#cAmt').value + '%'; }
function applyColorInputs(field) {
  const v = { hue: +$('#cHue').value, sat: $('#cSat').value / 100, bright: $('#cBri').value / 100, colz: $('#cColz').value, amt: $('#cAmt').value / 100 };
  for (const st of selMats()) {
    if (field === 'tint') { st.color.set($('#cTint').value); styleMat(st); continue; }
    if (field === 'colz' && !st.adj.amt && !v.amt) v.amt = 0.6;
    st.adj = { ...st.adj, ...(field === 'colz' ? { colz: v.colz, amt: v.amt } : field === 'amt' ? { amt: v.amt } : { [field]: v[field] }) };
    setAdjust(st.mat, st.adj);
  }
  if (field === 'colz') { $('#cAmt').value = Math.round(v.amt * 100); }
  outs(); savePrefs();
}
$('#cHue').addEventListener('input', () => applyColorInputs('hue'));
$('#cSat').addEventListener('input', () => applyColorInputs('sat'));
$('#cBri').addEventListener('input', () => applyColorInputs('bright'));
$('#cAmt').addEventListener('input', () => applyColorInputs('amt'));
$('#cColz').addEventListener('input', () => applyColorInputs('colz'));
$('#cTint').addEventListener('input', () => applyColorInputs('tint'));
$('#cReset').addEventListener('click', () => { for (const st of selMats()) { st.adj = { ...st.adj0 }; st.color.copy(st.color0); setAdjust(st.mat, st.adj); styleMat(st); } syncColorBox(); savePrefs(); });

// ---------- lembrar escolhas por avatar ----------
const prefKey = () => 'vrc2vrm:' + (S.desc ? S.desc.name + '|' + S.desc.source : (S.src ? 'vrm|' : '') + S.label);
let saveT;
function savePrefs() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    if (!S.root) return;
    const vis = {}; S.items.forEach(it => { if (it.mesh.visible !== it.def) vis[it.label] = it.mesh.visible; });
    const xf = {}; S.items.forEach(it => { if (it.xf && !xfIdentity(it.xf)) xf[it.label] = it.xf; });
    const mats = {};
    for (const st of S.mats.values()) {
      const ch = {};
      if (JSON.stringify(st.adj) !== JSON.stringify(st.adj0)) ch.adj = st.adj;
      if (!st.color.equals(st.color0)) ch.color = '#' + st.color.getHexString();
      if (st.mode !== st.mode0) ch.mode = st.mode;
      if (st.tex !== st.tex0) ch.tex = st.tex;
      if (Object.keys(ch).length) mats[st.key] = ch;
    }
    const exprs = {}; for (const [k, arr] of Object.entries(S.exprs)) exprs[k] = arr.map(r => ({ m: r.mesh.userData.orig || r.mesh.name, n: r.name, w: r.w ?? 1 }));
    const fit = {}; (S.fit || []).forEach(f => { if (f.mode !== 'auto') fit[f.key] = f.mode; });
    try { localStorage.setItem(prefKey(), JSON.stringify({ vis, mats, xf, exprs, faceBase: S.faceBaseOn, fit })); } catch (e) { /* sem storage */ }
  }, 300);
}
function loadExprPrefs() {
  let p = null; try { p = JSON.parse(localStorage.getItem(prefKey()) || 'null'); } catch (e) { p = null; }
  if (!p) return;
  if (p.faceBase === false && S.faceBaseOn) { S.faceBaseOn = false; applyFaceBase(); }
  if (!p.exprs) return;
  const meshBy = new Map(S.items.map(it => [it.mesh.userData.orig || it.mesh.name, it.mesh]));
  for (const [k, arr] of Object.entries(p.exprs)) {
    const binds = arr.map(r => { const m = meshBy.get(r.m); return m && m.userData.morphNames && m.userData.morphNames.includes(r.n) ? { mesh: m, name: r.n, w: r.w } : null; }).filter(Boolean);
    if (binds.length || !arr.length) { S.exprs[k] = binds; if (S.exprSrc) S.exprSrc[k] = 'suas escolhas'; }
  }
}
function loadPrefs() {
  for (const st of S.mats.values()) { st.mode0 = st.mode; st.tex0 = st.tex; }
  let p = null; try { p = JSON.parse(localStorage.getItem(prefKey()) || 'null'); } catch (e) { p = null; }
  if (!p) return false;
  S.items.forEach(it => { if (p.vis && it.label in p.vis) it.mesh.visible = p.vis[it.label]; });
  S.items.forEach(it => { if (p.xf && p.xf[it.label]) { it.xf = p.xf[it.label]; applyXf(it); } });
  for (const [k, ch] of Object.entries(p.mats || {})) {
    const st = S.mats.get(k); if (!st) continue;
    if (ch.adj) { st.adj = { ...defaultAdj(), ...ch.adj }; setAdjust(st.mat, st.adj); }
    if (ch.color) st.color.set(ch.color);
    if (ch.mode) st.mode = ch.mode;
    if ('tex' in ch) st.tex = ch.tex;
    styleMat(st);
  }
  return true;
}

// ---------- 3. ossos ----------
const BONE_PT = { hips: 'Quadril', spine: 'Coluna', chest: 'Peito', upperChest: 'Peito sup.', neck: 'Pescoço', head: 'Cabeça', leftShoulder: 'Ombro E', rightShoulder: 'Ombro D', leftUpperArm: 'Braço E', rightUpperArm: 'Braço D', leftLowerArm: 'Antebraço E', rightLowerArm: 'Antebraço D', leftHand: 'Mão E', rightHand: 'Mão D', leftUpperLeg: 'Coxa E', rightUpperLeg: 'Coxa D', leftLowerLeg: 'Canela E', rightLowerLeg: 'Canela D', leftFoot: 'Pé E', rightFoot: 'Pé D', leftToes: 'Dedos pé E', rightToes: 'Dedos pé D', leftEye: 'Olho E', rightEye: 'Olho D' };
const ORDER = ['hips', 'spine', 'chest', 'upperChest', 'neck', 'head', 'leftEye', 'rightEye', 'leftShoulder', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightShoulder', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'leftToes', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot', 'rightToes'];
const fingerPt = k => k.replace(/^left/, 'E ').replace(/^right/, 'D ').replace('Thumb', 'polegar ').replace('Index', 'indicador ').replace('Middle', 'médio ').replace('Ring', 'anelar ').replace('Little', 'mínimo ').replace('Proximal', '1').replace('Intermediate', '2').replace('Distal', '3');
let boneOpts = '';
function boneSelect(k) {
  const cur = S.boneMap[k], req = REQUIRED.includes(k);
  const sel = cur ? S.bones.indexOf(cur) : -1;
  return `<label for="b_${k}" class="${req ? 'req' : ''}">${esc(BONE_PT[k] || fingerPt(k))}</label><select id="b_${k}" data-b="${k}" data-v="${sel}" class="${req && !cur ? 'miss' : ''}"><option value="">(nenhum)</option>${boneOpts}</select>`;
}
function renderBones() {
  boneOpts = S.bones.map((b, i) => `<option value="${i}">${esc(b.userData.orig || b.name || 'osso ' + i)}</option>`).join('');
  $('#boneGrid').innerHTML = ORDER.map(boneSelect).join('');
  $('#fingerGrid').innerHTML = FINGER_BONES.map(boneSelect).join('');
  document.querySelectorAll('[data-b]').forEach(s => { s.value = s.dataset.v >= 0 ? s.dataset.v : ''; });
}
const onBone = ev => { const k = ev.target.dataset.b; if (!k) return; const v = ev.target.value; if (v === '') delete S.boneMap[k]; else S.boneMap[k] = S.bones[+v]; ev.target.classList.toggle('miss', REQUIRED.includes(k) && v === ''); validate(); renderSprings(); };
$('#boneGrid').addEventListener('change', onBone); $('#fingerGrid').addEventListener('change', onBone);

// ---------- 4. expressões ----------
const EXP_PT = { a: 'Boca A', i: 'Boca I', u: 'Boca U', e: 'Boca E', o: 'Boca O', blink: 'Piscar', blink_l: 'Piscar E', blink_r: 'Piscar D', joy: 'Alegre', angry: 'Bravo', sorrow: 'Triste', fun: 'Divertido' };
let morphOpts = [];
// emoções: animações do avatar > ARKit > MMD > composição por região > shape key solta
const EMO = ['joy', 'angry', 'sorrow', 'fun'];
const nk = n => String(n).toLowerCase().replace(/[^a-z0-9぀-ヿ一-鿿∧▲ω]/g, '');
const ARKIT = {
  joy: [['mouthSmileLeft', 1], ['mouthSmileRight', 1], ['cheekSquintLeft', .6], ['cheekSquintRight', .6], ['eyeSquintLeft', .5], ['eyeSquintRight', .5]],
  angry: [['browDownLeft', 1], ['browDownRight', 1], ['noseSneerLeft', .5], ['noseSneerRight', .5], ['mouthFrownLeft', .6], ['mouthFrownRight', .6], ['eyeSquintLeft', .3], ['eyeSquintRight', .3]],
  sorrow: [['browInnerUp', 1], ['mouthFrownLeft', .8], ['mouthFrownRight', .8], ['mouthShrugLower', .3], ['eyeSquintLeft', .2], ['eyeSquintRight', .2]],
  fun: [['mouthSmileLeft', .55], ['mouthSmileRight', .55], ['eyeSquintLeft', .7], ['eyeSquintRight', .7], ['cheekSquintLeft', .4], ['cheekSquintRight', .4]]
};
// MMD: olhos + sobrancelha + boca (as primeiras opções de cada grupo que existirem)
const MMD = {
  joy: [[['笑い', '喜び'], 1], [['にこり'], .9], [['にっこり', '口角上げ', 'にやり'], .8]],
  angry: [[['怒り'], 1], [['敵意', 'じと目'], .5], [['口角下げ', '∧', '▲'], .7]],
  sorrow: [[['困る'], 1], [['悲しむ'], .8], [['口角下げ', '∧'], .6]],
  fun: [[['なごみ', 'なごみω'], 1], [['にこり'], .6], [['にやり', 'ω', '口角上げ'], .6]]
};
const EMO_RX = {
  joy: /smile|happy|joy|grin|laugh|笑/i, angry: /anger|angry|mad|frown|怒/i, sorrow: /sad|sorrow|cry|worr|困|悲/i, fun: /fun|relax|content|smug|なごみ|楽/i
};
const REGION = n => /brow|眉/i.test(n) ? 'brow' : /eye|lid|lash|目/i.test(n) ? 'eye' : /mouth|lip|jaw|口/i.test(n) ? 'mouth' : /cheek|頬/i.test(n) ? 'cheek' : 'other';
function findShape(withM, wanted) {
  const w = nk(wanted);
  for (const it of withM) { const nm = it.mesh.userData.morphNames.find(n => nk(n) === w); if (nm) return { mesh: it.mesh, name: nm }; }
  return null;
}
function compositeAlt(withM, table) {
  const binds = [];
  for (const [alts, w] of table) for (const n of alts) { const f = findShape(withM, n); if (f) { if (!binds.some(b => b.mesh === f.mesh && b.name === f.name)) binds.push({ ...f, w }); break; } }
  return binds;
}
function composite(withM, table) {
  const binds = []; for (const [n, w] of table) { const f = findShape(withM, n); if (f && !binds.some(b => b.mesh === f.mesh && b.name === f.name)) binds.push({ ...f, w }); }
  return binds;
}
function byRegion(withM, key) {
  const rx = EMO_RX[key], best = {};
  for (const it of withM) for (const n of it.mesh.userData.morphNames) {
    if (!rx.test(n) || /^vrc\./i.test(n)) continue;
    const r = REGION(n), side = /(left|right|_l$|_r$|\.l$|\.r$|\sl$|\sr$)/i.test(n);
    const score = (side ? 0 : 2) + (/body|face|head/i.test(it.label) ? 1 : 0) - n.length / 100;
    if (!best[r] || score > best[r].score) best[r] = { mesh: it.mesh, name: n, w: 1, score };
  }
  return Object.values(best).map(({ mesh, name, w }) => ({ mesh, name, w }));
}
// animações de rosto do pacote -> binds reais; o que for igual em todas as da mesma pasta é o "rosto base"
function resolveFaceAnims(withM) {
  const meshByName = new Map();
  for (const it of withM) { meshByName.set(it.label, it.mesh); meshByName.set(it.mesh.userData.orig || it.mesh.name, it.mesh); }
  const anims = ((S.desc && S.desc.faceAnims) || []).map(a => ({
    name: a.name, dir: a.dir,
    binds: a.shapes.map(sh => { const m = meshByName.get(sh.path.split('/').pop()); return m && m.userData.morphNames.includes(sh.shape) ? { mesh: m, name: sh.shape, w: Math.min(1, Math.abs(sh.value) / 100) } : null; }).filter(Boolean)
  })).filter(a => a.binds.length);
  const base = [], byDir = new Map();
  anims.forEach(a => { if (!byDir.has(a.dir)) byDir.set(a.dir, []); byDir.get(a.dir).push(a); });
  for (const group of byDir.values()) {
    if (group.length < 3) continue;
    for (const b of group[0].binds) if (group.every(a => a.binds.some(x => x.mesh === b.mesh && x.name === b.name && Math.abs(x.w - b.w) < 0.01))) base.push(b);
    for (const a of group) a.binds = a.binds.filter(x => !base.some(b => b.mesh === x.mesh && b.name === x.name));
  }
  return { anims: anims.filter(a => a.binds.length), base };
}
const ANIM_PICK = {
  joy: [/happy|joy|cheer/i, /big ?smile|grin|laugh/i, /smile/i],
  angry: [/angry|anger|mad|rage|grr/i, /upset|annoy/i],
  sorrow: [/sad|cry|sorrow|tear|depress/i, /pout|worr/i],
  fun: [/fun|relax|smug|content/i, /lip ?bite|tongue|blep|cute|playful|wink/i]
};
let faceAnimsResolved = [];
// Perfect Sync: acha as 52 formas ARKit (ou os nomes do Unified Expressions do VRCFaceTracking)
const ARK52 = ['eyeBlinkLeft', 'eyeLookDownLeft', 'eyeLookInLeft', 'eyeLookOutLeft', 'eyeLookUpLeft', 'eyeSquintLeft', 'eyeWideLeft', 'eyeBlinkRight', 'eyeLookDownRight', 'eyeLookInRight', 'eyeLookOutRight', 'eyeLookUpRight', 'eyeSquintRight', 'eyeWideRight', 'jawForward', 'jawLeft', 'jawRight', 'jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker', 'mouthLeft', 'mouthRight', 'mouthSmileLeft', 'mouthSmileRight', 'mouthFrownLeft', 'mouthFrownRight', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthStretchLeft', 'mouthStretchRight', 'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthPressLeft', 'mouthPressRight', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft', 'cheekSquintRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut'];
const UE_ALT = { eyeBlink: ['EyeClosed', 'Eye_Blink', 'Blink'], mouthClose: ['MouthClosed'], mouthFunnel: ['LipFunnel'], mouthPucker: ['LipPucker'], mouthRollLower: ['LipSuckLower'], mouthRollUpper: ['LipSuckUpper'],
  mouthShrugLower: ['MouthRaiserLower'], mouthShrugUpper: ['MouthRaiserUpper'], mouthDimple: ['MouthDimple'], browInnerUp: ['BrowInnerUp'] };
function perfectSyncRefs(withM) {
  const out = {};
  for (const k of ARK52) {
    const side = /Left$/.test(k) ? 'Left' : /Right$/.test(k) ? 'Right' : '', base = side ? k.slice(0, -side.length) : k;
    const cands = [k, 'ARKit_' + k, k[0].toUpperCase() + k.slice(1)];
    for (const alt of (UE_ALT[base] || [])) { cands.push(alt + side); if (side) cands.push(alt); }
    let f = null;
    for (const c of cands) { f = findShape(withM, c); if (f) break; }
    if (f) out[k] = [{ ...f, w: 1 }];
  }
  return Object.keys(out).length >= 30 ? out : null;
}
function setupExpressions() {
  const withM = S.items.filter(it => it.mesh.userData.sparse);
  morphOpts = withM.flatMap(it => it.mesh.userData.morphNames.map(n => ({ mesh: it.mesh, name: n, label: it.label })));
  S.exprs = autoExpressions(withM.map(it => ({ mesh: it.mesh, names: it.mesh.userData.morphNames })));
  for (const k of Object.keys(S.exprs)) S.exprs[k] = S.exprs[k].map(r => ({ ...r, w: 1 }));
  S.exprSrc = {};
  // boca e piscar pelo descriptor do VRChat
  const d = S.desc && S.desc.descriptor;
  if (d && d.visemeMesh && d.visemes.length >= 15) {
    const it = withM.find(x => x.rec && x.rec.name === d.visemeMesh);
    if (it) {
      const has = n => it.mesh.userData.morphNames.includes(n);
      for (const [k, i] of [['a', 10], ['e', 11], ['i', 12], ['o', 13], ['u', 14]]) if (has(d.visemes[i])) S.exprs[k] = [{ mesh: it.mesh, name: d.visemes[i], w: 1 }];
      if (d.eyelidType === 2 && d.eyelidMesh) {
        const em = withM.find(x => x.rec && x.rec.name === d.eyelidMesh);
        const nm = em && em.mesh.userData.morphNames[d.eyelidShapes[0]];
        if (nm) S.exprs.blink = [{ mesh: em.mesh, name: nm, w: 1 }];
      }
    }
  }
  // emoções
  const fa = resolveFaceAnims(withM); faceAnimsResolved = fa.anims; S.faceBase = fa.base;
  const used = new Set();
  for (const k of EMO) {
    let pick = null;
    for (const rx of ANIM_PICK[k]) { const c = fa.anims.filter(a => !used.has(a) && rx.test(a.name)).sort((x, y) => y.binds.length - x.binds.length); if (c.length) { pick = c[0]; break; } }
    if (pick) { used.add(pick); S.exprs[k] = pick.binds.map(b => ({ ...b })); S.exprSrc[k] = 'animação "' + pick.name + '"'; continue; }
    const mmd = compositeAlt(withM, MMD[k]); if (mmd.length >= 2) { S.exprs[k] = mmd; S.exprSrc[k] = 'combinação MMD (olhos, sobrancelha, boca)'; continue; }
    const ark = composite(withM, ARKIT[k]); if (ark.length >= 3) { S.exprs[k] = ark; S.exprSrc[k] = 'combinação ARKit'; continue; }
    if (mmd.length) { S.exprs[k] = mmd; S.exprSrc[k] = 'combinação MMD'; continue; }
    const reg = byRegion(withM, k); if (reg.length) { S.exprs[k] = reg; S.exprSrc[k] = 'combinação por nome'; continue; }
  }
  // VRM reaberto: mantém o que já vinha no arquivo
  if (S.src && S.src.exprs) for (const [k, v] of Object.entries(S.src.exprs)) if (v.length) { S.exprs[k] = v.map(r => ({ w: 1, ...r })); S.exprSrc[k] = 'do VRM'; }
  // rosto base (formato do rosto que o VRChat aplica sempre)
  S.faceBaseOn = S.faceBase.length > 0;
  applyFaceBase();
}
function applyFaceBase() {
  const touched = new Set();
  for (const b of S.faceBase || []) {
    const ud = b.mesh.userData;
    if (S.faceBaseOn) { if (ud.want.get(b.name) !== b.w) { ud.want.set(b.name, b.w); touched.add(b.mesh); } }
    else if (ud.want.has(b.name) && !isExprMorph(b.mesh, b.name)) { ud.want.delete(b.name); touched.add(b.mesh); }
  }
  touched.forEach(applyMorphs);
}
function renderExprs() {
  if (!morphOpts.length) { $('#expList').innerHTML = '<p class="empty">Esse modelo não tem shape keys, então o VRM vai sair sem boca e sem piscar.</p>'; return; }
  const optAll = '<option value="">+ adicionar shape key…</option>' + morphOpts.map((o, i) => `<option value="${i}">${esc(o.label.replace(/^[^:]+:\s*/, ''))} · ${esc(o.name)}</option>`).join('');
  const animOpts = faceAnimsResolved.length ? '<option value="">usar animação do avatar…</option>' + faceAnimsResolved.map((a, i) => `<option value="${i}">${esc(a.name)} (${a.binds.length})</option>`).join('') : '';
  const base = (S.faceBase || []).length ? `<div class="excard"><div class="row" style="border:0;padding:0"><input type="checkbox" class="tog" id="faceBase" ${S.faceBaseOn ? 'checked' : ''}><label for="faceBase" class="nm"><b>Formato do rosto do VRChat</b><br><small>${S.faceBase.length} shape keys que o avatar aplica sempre (${esc(S.faceBase.slice(0, 3).map(b => b.name).join(', '))}…)</small></label></div></div>` : '';
  const card = (k) => {
    const b = S.exprs[k] || [];
    return `<div class="excard"><div class="exhead"><b>${EXP_PT[k]}</b><small>${esc(S.exprSrc && S.exprSrc[k] || (b.length ? '' : 'vazio'))}</small><button class="btn sm" data-try="${k}">ver</button></div>
    ${b.map((r, j) => `<div class="sl"><span title="${esc(r.name)}">${esc(r.name)}</span><input type="range" min="0" max="100" value="${Math.round((r.w ?? 1) * 100)}" data-ew="${k}:${j}" aria-label="Peso de ${esc(r.name)}"><button class="x" data-ex="${k}:${j}" aria-label="Tirar ${esc(r.name)}">×</button></div>`).join('')}
    <div class="exadd"><select data-eadd="${k}" aria-label="Adicionar shape key em ${EXP_PT[k]}">${optAll}</select>${EMO.includes(k) && animOpts ? `<select data-eanim="${k}" aria-label="Animação para ${EXP_PT[k]}">${animOpts}</select>` : ''}</div></div>`;
  };
  $('#expList').innerHTML = base + '<h4 class="exsec">Emoções</h4>' + EMO.map(card).join('') + '<h4 class="exsec">Boca</h4>' + ['a', 'i', 'u', 'e', 'o'].map(card).join('') + '<h4 class="exsec">Olhos</h4>' + ['blink', 'blink_l', 'blink_r'].map(card).join('');
}
$('#expList').addEventListener('change', ev => {
  const t = ev.target;
  if (t.id === 'faceBase') { S.faceBaseOn = t.checked; applyFaceBase(); savePrefs(); return; }
  if (t.dataset.eadd && t.value !== '') { const o = morphOpts[+t.value]; (S.exprs[t.dataset.eadd] = S.exprs[t.dataset.eadd] || []).push({ mesh: o.mesh, name: o.name, w: 1 }); S.exprSrc[t.dataset.eadd] = 'editado'; renderExprs(); validate(); savePrefs(); }
  if (t.dataset.eanim && t.value !== '') { const a = faceAnimsResolved[+t.value]; S.exprs[t.dataset.eanim] = a.binds.map(b => ({ ...b })); S.exprSrc[t.dataset.eanim] = 'animação "' + a.name + '"'; renderExprs(); savePrefs(); }
});
$('#expList').addEventListener('input', ev => {
  const k = ev.target.dataset.ew; if (!k) return;
  const [e, j] = k.split(':'); S.exprs[e][+j].w = ev.target.value / 100; savePrefs();
});
$('#expList').addEventListener('click', ev => {
  const k = ev.target.dataset.ex; if (!k) return;
  const [e, j] = k.split(':'); S.exprs[e].splice(+j, 1); S.exprSrc[e] = 'editado'; renderExprs(); validate(); savePrefs();
});
let tryRestore = null;
let camSaved = null;
function zoomFace(on) {
  if (on) {
    const head = S.boneMap.head; if (!head || camSaved) return;
    camSaved = { p: cam.position.clone(), t: controls.target.clone() };
    const k = 1 / S.frame.scale, f = S.facing.clone().setY(0).normalize();
    const le = S.boneMap.leftEye, re = S.boneMap.rightEye;
    // centro entre olhos e boca; sem ossos de olho, um pouco acima do osso da cabeça
    const t = le && re ? le.getWorldPosition(new THREE.Vector3()).add(re.getWorldPosition(new THREE.Vector3())).multiplyScalar(0.5).add(new THREE.Vector3(0, -0.035 * k, 0))
      : head.getWorldPosition(new THREE.Vector3()).add(new THREE.Vector3(0, 0.05 * k, 0));
    controls.target.copy(t); cam.position.copy(t).add(f.multiplyScalar(0.42 * k));
  } else if (camSaved) { cam.position.copy(camSaved.p); controls.target.copy(camSaved.t); camSaved = null; }
}
function tryOn(k) {
  tryOff(); const saved = []; zoomFace(true);
  const byMesh = new Map();
  for (const r of S.exprs[k] || []) { const ud = r.mesh.userData; saved.push([r.mesh, r.name, ud.want.has(r.name) ? ud.want.get(r.name) : null]); setShape(r.mesh, r.name, r.w ?? 1, false); byMesh.set(r.mesh, true); }
  for (const m of byMesh.keys()) applyMorphs(m);
  tryRestore = saved;
}
function tryOff() {
  zoomFace(false);
  if (!tryRestore) return;
  tryRestore.forEach(([m, n, w]) => { if (w == null) { m.userData.want.delete(n); m.morphTargetDictionary && (m.morphTargetInfluences[m.morphTargetDictionary[n]] = 0); } else setShape(m, n, w); });
  tryRestore = null;
}
$('#expList').addEventListener('pointerdown', ev => { const k = ev.target.dataset.try; if (k) tryOn(k); });
['pointerup', 'pointerleave', 'pointercancel'].forEach(e => $('#expList').addEventListener(e, tryOff));

// ---------- 5. física ----------
function weightedBones() {
  const used = new Set();
  for (const m of visibleMeshes()) {
    if (!m.isSkinnedMesh) continue;
    const si = m.geometry.attributes.skinIndex, sw = m.geometry.attributes.skinWeight, bones = m.skeleton.bones;
    const seen = new Uint8Array(bones.length);
    for (let i = 0; i < si.count; i++) for (let j = 0; j < 4; j++) { if (sw.getComponent(i, j) > 0.01) seen[si.getComponent(i, j)] = 1; }
    seen.forEach((f, i) => { if (f && bones[i]) used.add(bones[i]); });
  }
  return used;
}
const subtreeAny = (b, set) => { let hit = false; b.traverse(x => { if (set.has(x)) hit = true; }); return hit; };
function computeSprings() {
  const used = weightedBones();
  const human = new Set(Object.values(S.boneMap));
  if (S.src && S.src.springs && S.src.springs.length) return S.src.springs.filter(s => s.bones.some(b => subtreeAny(b, used)));
  if (!S.desc || !S.desc.physbones.length) {
    return findSpringChains(S.bones, human).filter(c => subtreeAny(c.bone, used)).map(c => ({ name: c.bone.userData.orig || c.bone.name, cat: c.cat, bones: [c.bone], stiff: c.stiff, drag: c.drag, grav: c.grav, radius: 0.02, key: 'n:' + c.bone.name }));
  }
  const byN = new Map(); S.bones.forEach(b => { if (!byN.has(b.name)) byN.set(b.name, b); });
  const out = [];
  S.desc.physbones.forEach((pb, i) => {
    if (!pb.on) return;
    const root = byN.get(san(pb.root)); if (!root) return;
    let roots = [root];
    if (human.has(root)) roots = root.children.filter(c => c.isBone && !subtreeAny(c, human));
    roots = roots.filter(r => subtreeAny(r, used));
    if (!roots.length) return;
    const ws = root.getWorldScale(new THREE.Vector3()).x * S.frame.scale;
    out.push({
      name: pb.root, cat: 'PhysBone', bones: roots, key: 'p:' + i,
      stiff: +Math.min(4, Math.max(0.2, 0.3 + pb.pull * 3 + pb.stiffness * 1.5)).toFixed(2),
      drag: +Math.min(1, Math.max(0.05, 0.75 - pb.spring * 0.55 + pb.immobile * 0.2)).toFixed(2),
      grav: +Math.min(2, Math.max(0, pb.gravity * 1.5)).toFixed(2),
      radius: Math.max(0.005, pb.radius * ws)
    });
  });
  // tira cadeias aninhadas (duas físicas no mesmo osso tremem)
  const all = new Set(out.flatMap(s => s.bones));
  for (const s of out) s.bones = s.bones.filter(b => { for (let p = b.parent; p; p = p.parent) if (all.has(p)) return false; return true; });
  return out.filter(s => s.bones.length);
}
const springOff = new Set();
function renderSprings() {
  if (!S.root) return;
  S.springs = computeSprings();
  $('#springList').innerHTML = S.springs.length ? S.springs.map((s, i) => `<div class="row"><input type="checkbox" class="tog" id="sp${i}" data-sp="${esc(s.key)}" ${springOff.has(s.key) ? '' : 'checked'}><label for="sp${i}" class="nm">${esc(s.name)}<br><small>${s.bones.length > 1 ? s.bones.length + ' cadeias · ' : ''}rigidez ${s.stiff} · arrasto ${s.drag}${s.grav ? ' · gravidade ' + s.grav : ''}</small></label></div>`).join('')
    : '<p class="empty">Nenhuma física mexe nas peças visíveis.</p>';
}
$('#springList').addEventListener('change', ev => { const k = ev.target.dataset.sp; if (k == null) return; if (ev.target.checked) springOff.delete(k); else springOff.add(k); });

// ---------- 6. exportar ----------
function validate() {
  if (!S.root) return;
  const msgs = [];
  const miss = REQUIRED.filter(k => !S.boneMap[k]);
  if (miss.length) msgs.push(['', 'Faltam ossos obrigatórios: ' + miss.map(k => BONE_PT[k]).join(', ') + '. Ajuste na aba Ossos.']);
  const used = Object.values(S.boneMap); if (new Set(used).size !== used.length) msgs.push(['', 'O mesmo osso foi usado em dois lugares na aba Ossos.']);
  const vis = visibleMeshes();
  if (!vis.length) msgs.push(['', 'Todas as peças estão escondidas.']);
  if (!(S.exprs.a || []).length) msgs.push(['', 'Sem visema "A": a boca não vai mexer.']);
  if (!(S.exprs.blink || []).length) msgs.push(['', 'Sem shape key de piscar (dá pra escolher na aba Rosto).']);
  if (S.desc && S.desc.extraRenderers.length) msgs.push(['', 'Fica de fora (outro FBX): ' + S.desc.extraRenderers.map(p => p.split('/').pop()).join(', ') + '.']);
  if (!miss.length && vis.length) msgs.push(['ok', `${vis.length} peças, ${Object.keys(S.boneMap).length} ossos humanoides.`]);
  $('#msgs').innerHTML = msgs.map(([c, t]) => `<li class="${c}">${esc(t)}</li>`).join('');
  const warn = msgs.find(([c]) => !c), dm = $('#dockMsg');
  dm.className = warn ? 'warn' : 'ok';
  dm.textContent = warn ? warn[1] : `Pronto: ${vis.length} peças visíveis.`;
  dm.title = dm.textContent;
  $('#build').disabled = !!miss.length || !vis.length;
}

const wpos = o => o.getWorldPosition(new THREE.Vector3());
function aimBone(b, child, dir) {
  if (!b || !child) return;
  const cur = wpos(child).sub(wpos(b)).normalize();
  if (cur.angleTo(dir) < 0.03) return;
  const q = new THREE.Quaternion().setFromUnitVectors(cur, dir);
  const wq = b.getWorldQuaternion(new THREE.Quaternion());
  const pq = b.parent.getWorldQuaternion(new THREE.Quaternion());
  b.quaternion.copy(pq.invert().multiply(q.multiply(wq)));
  b.updateMatrixWorld(true);
}
function tPose() {
  const left = new THREE.Vector3(0, 1, 0).cross(S.facing).normalize();
  for (const [s, d] of [['left', left], ['right', left.clone().negate()]]) {
    const m = S.boneMap;
    aimBone(m[s + 'UpperArm'], m[s + 'LowerArm'], d);
    aimBone(m[s + 'LowerArm'], m[s + 'Hand'], d);
  }
}

$('#build').addEventListener('click', async () => {
  try {
    tryOff(); S.adjItem = null; renderAdjust(); renderMeshes();
    busy('Preparando…', 0.1); await nextFrame(); if (window.__dbg) console.warn('[etapa] preparando');
    if (S.vrm) { scene.remove(S.vrm.scene); VRMUtils.deepDispose(S.vrm.scene); S.vrm = null; }
    S.root.visible = true;
    const wardrobe = !!($('#wardrobe') && $('#wardrobe').checked);
    await loadVisibleTextures(wardrobe); if (window.__dbg) console.warn('[etapa] texturas ok');
    // garante que as shape keys das expressões existam na malha
    const touched = new Set();
    for (const arr of Object.values(S.exprs)) for (const r of arr) if (!r.mesh.userData.want.has(r.name)) { r.mesh.userData.want.set(r.name, 0); touched.add(r.mesh); }
    touched.forEach(applyMorphs);
    if ($('#tpose').checked) tPose();
    S.root.updateMatrixWorld(true);
    const vis = visibleMeshes();
    S.frame = computeFrame(S.root, vis, S.facing);
    const ks = +$('#kStiff').value, kd = +$('#kDrag').value;
    const springs = computeSprings().filter(s => !springOff.has(s.key)).map(s => ({ ...s, stiff: +(s.stiff * ks).toFixed(2), drag: Math.min(1, +(s.drag * kd).toFixed(2)) }));
    const keepMorphs = new Map();
    for (const arr of Object.values(S.exprs)) for (const r of arr) { if (!keepMorphs.has(r.mesh)) keepMorphs.set(r.mesh, new Set()); keepMorphs.get(r.mesh).add(r.name); }
    vis.forEach(m => { if (!keepMorphs.has(m)) keepMorphs.set(m, new Set()); });
    // roupas trocáveis: leva todas as peças, e as formas de "corpo encolhido" automáticas viram formas
    // de verdade no VRM (o MorcegoCam liga cada uma junto com a peça dela, em vez de ficar fixa no corpo)
    let outMeshes = vis, wardrobeInfo = null;
    if (wardrobe) {
      const its = S.items.filter(it => it.mesh.geometry && it.mesh.geometry.attributes.position && it.mesh.geometry.attributes.position.count);
      outMeshes = its.map(it => it.mesh);
      outMeshes.forEach(m => { if (!keepMorphs.has(m)) keepMorphs.set(m, new Set()); });
      const dyn = (S.fit || []).filter(f => f.mode === 'auto' && !(!f.def && f.guess) && f.links.length);
      const tf = new Set();
      for (const f of dyn) { f.mesh.userData.want.set(f.name, 0); tf.add(f.mesh); if (!keepMorphs.has(f.mesh)) keepMorphs.set(f.mesh, new Set()); keepMorphs.get(f.mesh).add(f.name); }
      tf.forEach(applyMorphs);
      wardrobeInfo = {
        pieces: its.map(it => ({ mesh: it.mesh, name: pieceName(it.label) || it.label, cat: it.cat, on: meshVisible(it.mesh), body: isBodyish(it) })),
        fits: dyn.map(f => ({ mesh: f.mesh, morph: f.name, value: f.on, links: f.links.map(l => its.indexOf(l)).filter(i => i >= 0), inv: !!f.inv }))
      };
    }
    const ps = $('#perfectSync').checked ? perfectSyncRefs(S.items.filter(it => it.mesh.userData.sparse && outMeshes.includes(it.mesh))) : null;
    if (ps) {
      const tm = new Set();
      for (const arr of Object.values(ps)) for (const r of arr) { if (!r.mesh.userData.want.has(r.name)) { r.mesh.userData.want.set(r.name, 0); tm.add(r.mesh); } keepMorphs.get(r.mesh).add(r.name); }
      tm.forEach(applyMorphs); // uma vez só por malha (refazer 52 vezes estourava a memória)
    }
    console.warn('[perfectSync]', ps ? Object.keys(ps).length : 0);
    const matModes = new Map([...S.mats.values()].map(st => [st.mat, st.mode]));
    const matDouble = new Map([...S.mats.values()].map(st => [st.mat, !!st.double]));
    busy('Aplicando cores…', 0.25); await nextFrame();
    const restoreMats = [];
    for (const st of S.mats.values()) {
      if (isIdentity(st.adj)) continue;
      restoreMats.push([st, st.mat.map, st.mat.color.clone()]);
      if (st.mat.map && st.mat.map.image) st.mat.map = bakeTexture(st.mat.map, st.adj);
      else st.mat.color.copy(adjustColor(st.mat.color, st.adj));
    }
    busy('Convertendo ' + outMeshes.length + ' peças…', 0.3, 'Peças com muitos vértices demoram um pouco.'); await nextFrame();
    try { S.vrmBuf = await convertToVRM({ root: S.root, meshes: outMeshes, boneMap: S.boneMap, expressions: S.exprs, springs, C: S.frame.C, height: S.frame.height, perfectSync: ps || undefined, meta: { title: $('#mTitle').value.trim(), author: $('#mAuthor').value.trim() }, shader: $('#mShader').value, matModes, matDouble, keepMorphs, wardrobe: wardrobeInfo }); }
    finally { for (const [st, map, col] of restoreMats) { if (st.mat.map !== map) st.mat.map.dispose(); st.mat.map = map; st.mat.color.copy(col); } if (wardrobe) applyFit(); }
    if (window.__dbg) console.warn('[etapa] convertido', S.vrmBuf && S.vrmBuf.byteLength);
    if (window.__noTest) { window.__built = true; busy(null); return; }
    busy('Testando o VRM…', 0.85); await nextFrame();
    const loader = new GLTFLoader(); loader.register(p => new VRMLoaderPlugin(p));
    const g = await loader.parseAsync(S.vrmBuf.slice(0), '');
    const vrm = g.userData.vrm;
    VRMUtils.rotateVRM0(vrm);
    // roupas trocáveis: no teste mostra igual ao MorcegoCam (peças desligadas escondidas, corpo acompanhando)
    const wr = g.parser.json.extras && g.parser.json.extras.morcegoWardrobe;
    if (wr) {
      const on = new Set(wr.pieces.filter(p => p.on).map(p => p.id));
      for (const p of wr.pieces) { const o = vrm.scene.getObjectByName(p.node); if (o) o.visible = p.on; }
      for (const f of wr.fits) {
        const shown = f.links.some(id => on.has(id)), w = (f.inv ? !shown : shown) ? f.value : 0;
        const o = vrm.scene.getObjectByName(f.node); if (!o) continue;
        o.traverse(m => { if (m.isMesh && m.morphTargetDictionary && m.morphTargetDictionary[f.morph] != null) m.morphTargetInfluences[m.morphTargetDictionary[f.morph]] = w; });
      }
    }
    vrm.scene.traverse(o => { if (o.isMesh) o.frustumCulled = false; });
    S.root.visible = false;
    floor.scale.setScalar(1); floor.position.y = 0;
    controls.target.set(0, S.frame.height * 0.55, 0); cam.near = 0.01; cam.far = 100; cam.updateProjectionMatrix();
    cam.position.set(0, S.frame.height * 0.65, S.frame.height * 2.4);
    scene.add(vrm.scene); S.vrm = vrm;
    $('#testbar').classList.add('on'); $('#save').disabled = false;
    $('#dockMsg').className = 'ok'; $('#dockMsg').textContent = `VRM pronto (${(S.vrmBuf.byteLength / 1048576).toFixed(1)} MB). Teste no palco e salve.`;
    const nExp = vrm.expressionManager ? vrm.expressionManager.expressions.filter(e => e._binds && e._binds.length).length : 0;
    $('#hud').innerHTML = `<span class="chip">VRM pronto · ${(S.vrmBuf.byteLength / 1048576).toFixed(1)} MB</span><span class="chip">${nExp} expressões</span><span class="chip">${vrm.springBoneManager ? vrm.springBoneManager.joints.size : 0} ossos com física</span>`;
    busy(null);
  } catch (err) { console.error(err); busy(null); toast('Falhou ao converter: ' + (err.message || err)); }
});

$('#tBack').addEventListener('click', () => {
  if (S.vrm) { scene.remove(S.vrm.scene); VRMUtils.deepDispose(S.vrm.scene); S.vrm = null; }
  S.root.visible = true; frameCamera(); hud();
  $('#testbar').classList.remove('on');
});

const T = { blink: 0, talk: 0, wave: 0, t: 0 };
$('#tBlink').addEventListener('click', () => T.blink = 0.35);
$('#tTalk').addEventListener('click', () => T.talk = 2.5);
$('#tWave').addEventListener('click', () => T.wave = T.wave > 0 ? 0 : 6);
function tickTest(dt) {
  const vrm = S.vrm; if (!vrm) return;
  T.t += dt;
  const em = vrm.expressionManager;
  if (em) {
    em.setValue('blink', T.blink > 0 ? Math.sin(Math.max((T.blink -= dt), 0) / 0.35 * Math.PI) : 0);
    const vow = ['aa', 'ih', 'ou', 'ee', 'oh']; vow.forEach(v => em.setValue(v, 0));
    if (T.talk > 0) { T.talk -= dt; const i = Math.floor((2.5 - T.talk) * 2) % 5; em.setValue(vow[i], 0.5 + 0.5 * Math.abs(Math.sin(T.talk * 12))); }
  }
  const h = vrm.humanoid;
  const ua = h.getNormalizedBoneNode('rightUpperArm'), la = h.getNormalizedBoneNode('rightLowerArm'), lua = h.getNormalizedBoneNode('leftUpperArm');
  if (ua) {
    if (T.wave > 0) { T.wave -= dt; ua.rotation.z = THREE.MathUtils.lerp(ua.rotation.z, 1.25, 0.2); if (la) la.rotation.y = Math.sin(T.t * 8) * 0.5 - 0.2; }
    else { ua.rotation.z = THREE.MathUtils.lerp(ua.rotation.z, -1.2, 0.08); if (la) la.rotation.y *= 0.9; }
  }
  if (lua) lua.rotation.z = THREE.MathUtils.lerp(lua.rotation.z, 1.2, 0.08);
  const sp = h.getNormalizedBoneNode('spine'); if (sp) sp.rotation.y = Math.sin(T.t * 1.4) * 0.25;
  const hd = h.getNormalizedBoneNode('head'); if (hd) hd.rotation.x = Math.sin(T.t * 0.9) * 0.08;
  vrm.update(dt);
}

$('#save').addEventListener('click', async () => {
  if (!S.vrmBuf) return;
  const nm = ($('#mTitle').value.trim() || 'avatar').replace(/[^\w\-. ]+/g, '_');
  const p = await api.save(S.vrmBuf.slice(0), nm);
  if (p) { toast('Salvo em ' + p); api.reveal(p); }
});

async function cacheInfo() { const b = await api.cacheSize(); $('#cacheInfo').textContent = `Pacotes descompactados ocupam ${(b / 1048576).toFixed(0)} MB. Apagar só faz o próximo abrir demorar uns segundos a mais.`; }
$('#clearCache').addEventListener('click', async () => { await api.clearCache(); cacheInfo(); toast('Cache limpo.'); });
api && cacheInfo();

let toastT;
function toast(t) {
  let el = $('#toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); el.style.cssText = 'position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:10px 16px;border-radius:10px;z-index:9;max-width:90vw;font-size:14px'; document.body.appendChild(el); }
  el.textContent = t; el.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => el.style.display = 'none', 5000);
}
$('#tabs').addEventListener('click', ev => {
  const b = ev.target.closest('button'); if (!b) return;
  document.querySelectorAll('#tabs button').forEach(x => x.setAttribute('aria-selected', x === b));
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('on', x.id === 't-' + b.dataset.t));
  if (b.dataset.t === 'mats') renderMats();
});
window.__S = S; window.__open = openPath; window.__loadGltf = loadGltf; window.__zoom = zoomFace; // para depuração

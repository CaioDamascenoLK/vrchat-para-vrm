// ===== Núcleo: unitypackage, mapeamento humanoide, normalização e exportação VRM 0.x =====
import * as THREE from './vendor/three/build/three.module.min.js';
import { GLTFExporter } from './vendor/three/examples/jsm/exporters/GLTFExporter.js';

// ---------- utilidades de nomes ----------
export const normName = n => (n || '').toLowerCase()
  .replace(/^(mixamorig\d*[:_]?|j_bip_[clr]_|j_sec_[lr]?_?|bip0?1[ _]?|def[-_])/, '')
  .replace(/[\s_.\-:|()]/g, '');
const stripSide = n => n.replace(/(left|right)/g, '').replace(/^(l|r)(?=[a-z])/, '').replace(/(l|r)$/, '').replace(/[左右]/g, '');

// ---------- mapeamento humanoide automático ----------
export const REQUIRED = ['hips', 'spine', 'chest', 'neck', 'head', 'leftUpperArm', 'leftLowerArm', 'leftHand', 'rightUpperArm', 'rightLowerArm', 'rightHand', 'leftUpperLeg', 'leftLowerLeg', 'leftFoot', 'rightUpperLeg', 'rightLowerLeg', 'rightFoot'];
export const OPTIONAL = ['upperChest', 'leftShoulder', 'rightShoulder', 'leftToes', 'rightToes', 'leftEye', 'rightEye'];
const FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Little'];
const SEGS = ['Proximal', 'Intermediate', 'Distal'];
export const FINGER_BONES = ['left', 'right'].flatMap(s => FINGERS.flatMap(f => SEGS.map(g => s + f + g)));
export const ALL_HUMAN = [...REQUIRED, ...OPTIONAL, ...FINGER_BONES];

export function collectBones(root) {
  const set = new Set();
  root.traverse(o => { if (o.isBone) set.add(o); if (o.isSkinnedMesh && o.skeleton) o.skeleton.bones.forEach(b => b && set.add(b)); });
  return [...set];
}

const wp = o => o.getWorldPosition(new THREE.Vector3());

export function autoMap(root, bones) {
  root.updateMatrixWorld(true);
  const isB = new Set(bones);
  const kids = b => b.children.filter(c => isB.has(c));
  const depth = b => { let d = 0, p = b.parent; while (p) { d++; p = p.parent; } return d; };
  const subtree = b => { const out = []; const st = [b]; while (st.length) { const x = st.pop(); out.push(x); kids(x).forEach(k => st.push(k)); } return out; };
  const nn = new Map(bones.map(b => [b, normName(b.name)]));
  const map = {};

  // cabeça
  let heads = bones.filter(b => stripSide(nn.get(b)) === 'head');
  if (!heads.length) heads = bones.filter(b => /head/.test(nn.get(b)) && !/end|top|nub|dummy|tip|ctrl/.test(nn.get(b)));
  heads.sort((a, b) => depth(a) - depth(b));
  const head = heads[0];
  if (!head) return { map, facing: new THREE.Vector3(0, 0, 1), error: 'Não achei o osso da cabeça (Head).' };
  // ancestrais da cabeça
  const anc = []; { let p = head.parent; while (p && isB.has(p)) { anc.unshift(p); p = p.parent; } }
  let hips = anc.find(b => /^(hips?|pelvis)$/.test(nn.get(b))) || anc.find(b => /hip|pelvis/.test(nn.get(b)));
  if (!hips) hips = anc.find(b => kids(b).length >= 3) || anc[0];
  const path = anc.slice(anc.indexOf(hips) + 1);
  map.hips = hips; map.head = head;
  if (path.length) {
    let neckIdx = path.findIndex(b => /neck/.test(nn.get(b)));
    if (neckIdx < 0) neckIdx = path.length - 1;
    const body = path.slice(0, neckIdx);
    map.neck = path[neckIdx];
    if (body.length >= 1) map.spine = body[0];
    if (body.length >= 2) map.chest = body[1];
    if (body.length >= 3) map.upperChest = body[body.length - 1];
    if (body.length === 1 && path.length >= 3) { /* raro */ }
  }
  const onPath = new Set([hips, ...path, head]);

  // pernas: filhos do quadril que descem mais
  const minY = b => Math.min(...subtree(b).map(x => wp(x).y));
  const legRoots = kids(hips).filter(b => !onPath.has(b)).map(b => ({ b, y: minY(b) })).sort((a, c) => a.y - c.y).slice(0, 2).map(x => x.b);
  const chainDown = b => { const ch = [b]; let c = b; while (true) { const k = kids(c); if (!k.length) break; c = k.map(x => ({ x, y: minY(x), n: subtree(x).length })).sort((a, d) => a.y - d.y || d.n - a.n)[0].x; ch.push(c); } return ch; };
  const legs = legRoots.map(chainDown);

  // direção para onde o modelo olha
  let facing = new THREE.Vector3();
  for (const L of legs) if (L.length >= 4) { const d = wp(L[3]).sub(wp(L[2])); d.y = 0; facing.add(d); }
  if (facing.lengthSq() < 1e-10) {
    const eyes = subtree(head).filter(b => /eye/.test(nn.get(b)) && !/brow|lid|lash/.test(nn.get(b)));
    if (eyes.length) { const c = new THREE.Vector3(); eyes.forEach(e => c.add(wp(e))); c.multiplyScalar(1 / eyes.length).sub(wp(head)); c.y = 0; facing.copy(c); }
  }
  if (facing.lengthSq() < 1e-10) facing.set(0, 0, 1);
  facing.normalize();
  const leftDir = new THREE.Vector3(0, 1, 0).cross(facing).normalize();
  const hipsP = wp(hips);
  const side = b => wp(b).sub(hipsP).dot(leftDir) > 0 ? 'left' : 'right';

  for (const L of legs) {
    const s = side(L[0]);
    if (L[0]) map[s + 'UpperLeg'] = L[0];
    if (L[1]) map[s + 'LowerLeg'] = L[1];
    if (L[2]) map[s + 'Foot'] = L[2];
    if (L[3]) map[s + 'Toes'] = L[3];
  }

  // braços: ramificações da coluna que terminam numa mão
  const armCands = bones.filter(b => b.parent && (path.includes(b.parent)) && !onPath.has(b));
  const best = {};
  for (const r of armCands) {
    const ch = [r]; let c = r, hand = null;
    for (let i = 0; i < 8; i++) {
      const n = nn.get(c);
      if (/hand|wrist/.test(n) && !/twist/.test(n)) { hand = c; break; }
      const k = kids(c);
      if (k.length >= 3 && ch.length >= 3) { hand = c; break; }
      if (!k.length) break;
      c = k.sort((a, d) => subtree(d).length - subtree(a).length)[0]; ch.push(c);
    }
    if (!hand) { if (ch.length >= 3 && ch.length <= 4) hand = ch[ch.length - 1]; else continue; }
    const lat = Math.abs(wp(hand).sub(hipsP).dot(leftDir));
    const s = side(hand);
    if (!best[s] || lat > best[s].lat) best[s] = { lat, ch: ch.slice(0, ch.indexOf(hand) + 1) };
  }
  for (const s of ['left', 'right']) {
    const ch = best[s]?.ch; if (!ch || ch.length < 3) continue;
    const n = ch.length;
    map[s + 'Hand'] = ch[n - 1]; map[s + 'LowerArm'] = ch[n - 2]; map[s + 'UpperArm'] = ch[n - 3];
    if (n >= 4) map[s + 'Shoulder'] = ch[n - 4];
    // dedos
    const hand = ch[n - 1];
    for (const f of kids(hand)) {
      const n2 = nn.get(f);
      let fname = null;
      if (/thumb|oyayubi|親指/.test(n2)) fname = 'Thumb';
      else if (/index|hitosashi|人差/.test(n2)) fname = 'Index';
      else if (/middle|naka|中指/.test(n2)) fname = 'Middle';
      else if (/ring|kusuri|薬指/.test(n2)) fname = 'Ring';
      else if (/little|pinky|koyubi|小指/.test(n2)) fname = 'Little';
      if (!fname) continue;
      let c = f;
      for (const g of SEGS) { if (!c) break; map[s + fname + g] = c; c = kids(c)[0]; }
    }
  }
  // olhos
  for (const b of subtree(head)) {
    if (b === head || depth(b) - depth(head) > 2) continue;
    const n = nn.get(b);
    if (/eye/.test(n) && !/brow|lid|lash|end|highlight|light|tip/.test(n)) { const s = side(b); if (!map[s + 'Eye']) map[s + 'Eye'] = b; }
  }
  // corrige o nome "chest" caso a coluna seja curta demais
  return { map, facing };
}

// ---------- expressões ----------
export const EXPRESSIONS = [
  ['a', 'A', [/^vrc\.v_aa$/i, /v_aa$/i, /^(mouth_?)?a$/i, /^あ$/, /mouth.?a$/i]],
  ['i', 'I', [/^vrc\.v_ih$/i, /v_ih$/i, /^(mouth_?)?i$/i, /^い$/, /mouth.?i$/i]],
  ['u', 'U', [/^vrc\.v_ou$/i, /v_ou$/i, /^(mouth_?)?u$/i, /^う$/, /mouth.?u$/i]],
  ['e', 'E', [/^vrc\.v_e$/i, /v_ee?$/i, /^(mouth_?)?e$/i, /^え$/, /mouth.?e$/i]],
  ['o', 'O', [/^vrc\.v_oh$/i, /v_oh$/i, /^(mouth_?)?o$/i, /^お$/, /mouth.?o$/i]],
  ['blink', 'Blink', [/^vrc\.blink$/i, /^blink$/i, /blink.?both/i, /^まばたき$/, /eyes?.?clos/i, /^blink(?!.*(left|right|_l|_r|\.l|\.r))/i]],
  ['blink_l', 'Blink_L', [/^vrc\.blink_left$/i, /blink.?(l|left)$/i, /wink.?(l|left)?$/i, /ウィンク$/]],
  ['blink_r', 'Blink_R', [/^vrc\.blink_right$/i, /blink.?(r|right)$/i, /wink.?(r|right)$/i, /ウィンク右/]],
  ['joy', 'Joy', [/^joy$/i, /smile/i, /happy/i, /笑/]],
  ['angry', 'Angry', [/^angry$/i, /angry|anger/i, /怒/]],
  ['sorrow', 'Sorrow', [/^sorrow$/i, /sad|sorrow/i, /悲|困/]],
  ['fun', 'Fun', [/^fun$/i, /fun|grin/i, /楽/]],
];

export function autoExpressions(meshes) {
  // meshes: [{mesh, names:[...]}]  (preferência: Body/Face/Head)
  const pref = m => /face|head|body|kao|顔/i.test(m.name) ? 0 : 1;
  const ordered = [...meshes].sort((a, b) => pref(a.mesh) - pref(b.mesh));
  const res = {};
  for (const [key, , rxs] of EXPRESSIONS) {
    res[key] = [];
    outer: for (const rx of rxs) for (const m of ordered) for (const n of m.names) if (rx.test(n)) { res[key].push({ mesh: m.mesh, name: n }); break outer; }
  }
  if (!res.blink.length && res.blink_l.length && res.blink_r.length) res.blink = [res.blink_l[0], res.blink_r[0]];
  return res;
}

// ---------- física (spring bones) ----------
const SPRING_RX = [
  ['Cabelo', /hair|kami|髪|bang|maegami|ushiro|yokogami|ahoge|アホ毛|ponytail|twintail|braid/, { stiff: 1.0, drag: 0.4, grav: 0, col: 'head' }],
  ['Saia / roupa', /skirt|スカート|frill|coat|cloth|sode|sleeve|cape|hood|tie|ribbon|リボン|scarf|mant/, { stiff: 1.2, drag: 0.5, grav: 0.1, col: 'legs' }],
  ['Rabo', /tail|尻尾|shippo/, { stiff: 0.8, drag: 0.3, grav: 0, col: 'none' }],
  ['Orelhas', /(^|[^h])ear|耳|mimi/, { stiff: 2.0, drag: 0.6, grav: 0, col: 'none' }],
  ['Peito', /breast|bust|胸|oppai|boob/, { stiff: 2.5, drag: 0.7, grav: 0, col: 'none' }],
];
export function findSpringChains(bones, humanSet) {
  const out = [];
  for (const b of bones) {
    if (humanSet.has(b)) continue;
    const n = normName(b.name);
    const cat = SPRING_RX.find(([, rx]) => rx.test(n));
    if (!cat) continue;
    const pn = b.parent ? normName(b.parent.name) : '';
    if (b.parent && !humanSet.has(b.parent) && cat[1].test(pn)) continue; // não é a raiz da cadeia
    out.push({ bone: b, cat: cat[0], ...cat[2] });
  }
  return out;
}

// ---------- conversão ----------
function uniqueNamer() {
  const used = new Set();
  return base => { base = (base || 'node').replace(/[^\w\-. :]/g, '_') || 'node'; let n = base, i = 2; while (used.has(n)) n = base + '_' + i++; used.add(n); return n; };
}

export function computeFrame(root, meshes, facing) {
  root.updateMatrixWorld(true);
  const box = new THREE.Box3();
  meshes.forEach(m => box.expandByObject(m, true));
  if (box.isEmpty()) root.traverse(o => { if (o.isMesh) box.expandByObject(o, true); }); // nada visível: mede pelo modelo inteiro
  if (box.isEmpty()) box.set(new THREE.Vector3(-0.5, 0, -0.5), new THREE.Vector3(0.5, 1.6, 0.5));
  const h = box.max.y - box.min.y;
  const s = h > 2000 ? 0.001 : h > 20 ? 0.01 : 1;
  let theta = Math.PI - Math.atan2(facing.x, facing.z);
  theta = Math.round(theta / (Math.PI / 2)) * (Math.PI / 2);
  const C = new THREE.Matrix4().makeRotationY(theta).multiply(new THREE.Matrix4().makeScale(s, s, s));
  return { C, scale: s, height: h * s, minY: box.min.y * s };
}

export async function convertToVRM(opt) {
  const { root, meshes, boneMap, expressions, springs, C, meta, shader = 'mtoon', matModes = new Map() } = opt;
  root.updateMatrixWorld(true);
  const name = uniqueNamer();
  const allBones = collectBones(root);
  const isB = new Set(allBones);
  const scene = new THREE.Scene(); scene.name = 'Scene';
  const nb = new Map(); const nbWorld = new Map();
  // ossos normalizados (sem rotação, posição em espaço VRM)
  const ordered = [...allBones].sort((a, b) => { let da = 0, db = 0, p; for (p = a; p; p = p.parent) da++; for (p = b; p; p = p.parent) db++; return da - db; });
  for (const b of ordered) {
    const n = new THREE.Bone(); n.name = name(b.name || 'bone');
    const w = wp(b).applyMatrix4(C); nbWorld.set(b, w);
    let p = b.parent; while (p && !isB.has(p)) p = p.parent;
    if (p && nb.has(p)) { n.position.copy(w).sub(nbWorld.get(p)); nb.get(p).add(n); }
    else { n.position.copy(w); scene.add(n); }
    nb.set(b, n);
  }
  // materiais
  const matCache = new Map();
  const conv = m => {
    if (matCache.has(m)) return matCache.get(m);
    const mode = matModes.get(m) || (m.transparent ? 'blend' : m.alphaTest > 0 ? 'cutout' : 'opaque');
    const nm = new THREE.MeshBasicMaterial({ map: m.map || null, color: m.color ? m.color.clone() : 0xffffff });
    nm.name = m.name || 'material';
    if (nm.map && mode === 'opaque') { nm.map = nm.map.clone(); nm.map.userData.mimeType = 'image/jpeg'; }
    if (mode === 'cutout') { nm.alphaTest = 0.5; nm.side = THREE.DoubleSide; }
    if (mode === 'blend') { nm.transparent = true; nm.side = THREE.DoubleSide; }
    if (opt.matDouble && opt.matDouble.get(m)) nm.side = THREE.DoubleSide;
    nm.userData.mode = mode;
    matCache.set(m, nm); return nm;
  };

  const meshOut = []; // {src, out}
  const M = new THREE.Matrix4(), tmp = new THREE.Matrix4(), v = new THREE.Vector3(), n3 = new THREE.Matrix3();
  for (const mesh of meshes) {
    const g = mesh.geometry, pos = g.attributes.position; if (!pos || !pos.count) continue;
    const nor = g.attributes.normal, uv = g.attributes.uv;
    const morphs = g.morphAttributes.position || [];
    const rel = g.morphTargetsRelative;
    const infl = mesh.morphTargetInfluences || [];
    const dictInv = []; if (mesh.morphTargetDictionary) for (const [k, i] of Object.entries(mesh.morphTargetDictionary)) dictInv[i] = k;
    const count = pos.count;
    const P = new Float32Array(count * 3), N = nor ? new Float32Array(count * 3) : null;
    const keepNames = opt.keepMorphs ? (opt.keepMorphs.get(mesh) || new Set()) : null;
    const D = morphs.map((_, k) => (!keepNames || keepNames.has(dictInv[k])) ? new Float32Array(count * 3) : null);
    let skinI = null, skinW = null, bones = [], inverses = [];
    let pre = null;
    const K = new THREE.Matrix4();
    let parentBone = null;
    if (mesh.isSkinnedMesh && mesh.skeleton) {
      K.copy(C).multiply(mesh.matrixWorld).multiply(mesh.bindMatrixInverse);
      pre = mesh.skeleton.bones.map((b, i) => b ? new THREE.Matrix4().copy(K).multiply(b.matrixWorld).multiply(mesh.skeleton.boneInverses[i]).multiply(mesh.bindMatrix) : null);
      skinI = g.attributes.skinIndex; skinW = g.attributes.skinWeight;
      bones = mesh.skeleton.bones.map(b => nb.get(b) || nb.get(allBones[0]));
      inverses = mesh.skeleton.bones.map(b => new THREE.Matrix4().makeTranslation(nbWorld.get(b) ? nbWorld.get(b).clone().negate() : new THREE.Vector3()));
    } else {
      let p = mesh.parent; while (p && !isB.has(p)) p = p.parent; parentBone = p;
    }
    const rigid = new THREE.Matrix4().copy(C).multiply(mesh.matrixWorld);
    const e = M.elements;
    for (let i = 0; i < count; i++) {
      if (pre) {
        e.fill(0); let sw = 0;
        for (let j = 0; j < 4; j++) {
          const w = skinW.getComponent(i, j); if (!w) continue;
          const bm = pre[skinI.getComponent(i, j)]; if (!bm) continue;
          sw += w; const be = bm.elements; for (let k = 0; k < 16; k++) e[k] += w * be[k];
        }
        if (sw < 1e-6) M.copy(rigid); else if (Math.abs(sw - 1) > 1e-4) for (let k = 0; k < 16; k++) e[k] /= sw;
      } else M.copy(rigid);
      v.fromBufferAttribute(pos, i);
      for (let k = 0; k < morphs.length; k++) {
        const w = infl[k]; if (!w) continue;
        const ma = morphs[k];
        if (rel) { v.x += w * ma.getX(i); v.y += w * ma.getY(i); v.z += w * ma.getZ(i); }
        else { v.x += w * (ma.getX(i) - pos.getX(i)); v.y += w * (ma.getY(i) - pos.getY(i)); v.z += w * (ma.getZ(i) - pos.getZ(i)); }
      }
      v.applyMatrix4(M); P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z;
      n3.setFromMatrix4(M);
      if (N) { v.fromBufferAttribute(nor, i).applyMatrix3(n3).normalize(); N[i * 3] = v.x; N[i * 3 + 1] = v.y; N[i * 3 + 2] = v.z; }
      for (let k = 0; k < morphs.length; k++) {
        if (!D[k]) continue;
        const ma = morphs[k];
        if (rel) v.set(ma.getX(i), ma.getY(i), ma.getZ(i)); else v.set(ma.getX(i) - pos.getX(i), ma.getY(i) - pos.getY(i), ma.getZ(i) - pos.getZ(i));
        v.applyMatrix3(n3); D[k][i * 3] = v.x; D[k][i * 3 + 1] = v.y; D[k][i * 3 + 2] = v.z;
      }
    }
    const ng = new THREE.BufferGeometry();
    ng.setAttribute('position', new THREE.BufferAttribute(P, 3));
    if (N) ng.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    if (uv) ng.setAttribute('uv', uv.clone());
    if (g.index) ng.setIndex(g.index.clone());
    g.groups.forEach(gr => ng.addGroup(gr.start, gr.count, gr.materialIndex));
    const kept = D.map((d, k) => d ? { d, k } : null).filter(Boolean);
    if (kept.length) {
      ng.morphAttributes.position = kept.map(({ d, k }) => { const a = new THREE.BufferAttribute(d, 3); a.name = dictInv[k] || ('morph_' + k); return a; });
      ng.morphTargetsRelative = true;
    }
    const mats = Array.isArray(mesh.material) ? mesh.material.map(conv) : conv(mesh.material);
    let out;
    if (pre) {
      ng.setAttribute('skinIndex', skinI.clone()); ng.setAttribute('skinWeight', skinW.clone());
      out = new THREE.SkinnedMesh(ng, mats);
      out.bind(new THREE.Skeleton(bones, inverses), new THREE.Matrix4());
    } else if (parentBone) {
      const si = new Uint16Array(count * 4), sw = new Float32Array(count * 4);
      for (let i = 0; i < count; i++) sw[i * 4] = 1;
      ng.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4)); ng.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
      out = new THREE.SkinnedMesh(ng, mats);
      out.bind(new THREE.Skeleton([nb.get(parentBone)], [new THREE.Matrix4().makeTranslation(nbWorld.get(parentBone).clone().negate())]), new THREE.Matrix4());
    } else out = new THREE.Mesh(ng, mats);
    out.name = name(mesh.name || 'mesh');
    if (kept.length) out.updateMorphTargets();
    scene.add(out);
    meshOut.push({ src: mesh, out });
  }
  scene.updateMatrixWorld(true);

  const exporter = new GLTFExporter();
  const glb = await exporter.parseAsync(scene, { binary: true, onlyVisible: false });
  const { json, bin } = readGLB(glb);

  const nodeIdx = new Map(json.nodes.map((n, i) => [n.name, i]));
  const boneNode = b => b && nb.get(b) ? nodeIdx.get(nb.get(b).name) : undefined;
  const meshIdxOf = src => { const o = meshOut.find(x => x.src === src); if (!o) return -1; const ni = nodeIdx.get(o.out.name); return ni == null ? -1 : (json.nodes[ni].mesh ?? -1); };

  const humanBones = [];
  for (const [hb, bone] of Object.entries(boneMap)) { const ni = boneNode(bone); if (ni != null) humanBones.push({ bone: hb, node: ni, useDefaultValues: true }); }

  const groups = [{ name: 'Neutral', presetName: 'neutral', binds: [], materialValues: [], isBinary: false }];
  for (const [key, label] of EXPRESSIONS) {
    const binds = [];
    for (const ref of (expressions[key] || [])) {
      const mi = meshIdxOf(ref.mesh); if (mi < 0) continue;
      const names = json.meshes[mi].extras?.targetNames || [];
      const idx = names.indexOf(ref.name); if (idx < 0) continue;
      binds.push({ mesh: mi, index: idx, weight: Math.round(Math.max(0, Math.min(1, ref.w ?? 1)) * 100) });
    }
    groups.push({ name: label, presetName: key, binds, materialValues: [], isBinary: key.startsWith('blink') ? false : false });
  }
  // Perfect Sync: as 52 formas ARKit como expressões extras (VSeeFace, Warudo, VNyan e MorcegoCam usam direto)
  for (const [nm, refs] of Object.entries(opt.perfectSync || {})) {
    const binds = [];
    for (const ref of refs) {
      const mi = meshIdxOf(ref.mesh); if (mi < 0) continue;
      const idx = (json.meshes[mi].extras?.targetNames || []).indexOf(ref.name); if (idx < 0) continue;
      binds.push({ mesh: mi, index: idx, weight: Math.round(Math.max(0, Math.min(1, ref.w ?? 1)) * 100) });
    }
    if (binds.length) groups.push({ name: nm, presetName: 'unknown', binds, materialValues: [], isBinary: false });
  }

  const height = opt.height || 1.5, k = height / 1.5;
  const head = boneNode(boneMap.head);
  const colliderGroups = [];
  const colIdx = {};
  if (head != null) { colIdx.head = colliderGroups.length; colliderGroups.push({ node: head, colliders: [{ offset: { x: 0, y: 0.07 * k, z: 0 }, radius: 0.09 * k }] }); }
  const legCols = [];
  for (const [b, off, r] of [['hips', 0, 0.1], ['leftUpperLeg', -0.12, 0.075], ['rightUpperLeg', -0.12, 0.075], ['leftUpperLeg', -0.28, 0.065], ['rightUpperLeg', -0.28, 0.065]]) {
    const ni = boneNode(boneMap[b]); if (ni == null) continue;
    legCols.push(colliderGroups.length); colliderGroups.push({ node: ni, colliders: [{ offset: { x: 0, y: off * k, z: 0 }, radius: r * k }] });
  }
  const boneGroups = [];
  const allCols = colliderGroups.map((_, i) => i);
  for (const sp of springs) {
    const nodes = (sp.bones || [sp.bone]).map(boneNode).filter(x => x != null);
    if (!nodes.length) continue;
    boneGroups.push({
      comment: sp.name || sp.cat || '', stiffiness: sp.stiff, gravityPower: sp.grav, gravityDir: { x: 0, y: -1, z: 0 }, dragForce: sp.drag, center: -1,
      hitRadius: Math.max(0.005, sp.radius ?? 0.02), bones: nodes,
      // ossos de 'jiggle' (bumbum, peito, coxa...) ficam dentro dos colisores do quadril/perna: sem colisor, senão tremem sem parar
      colliderGroups: sp.col === 'none' || /butt|boob|breast|oppai|jiggle|tummy|belly|shiri/i.test((sp.name || '') + ' ' + (sp.cat || '')) ? [] : allCols
    });
  }

  const materialProperties = (json.materials || []).map((m, i) => {
    const src = [...matCache.values()].find(x => x.name === m.name);
    const mode = src?.userData.mode || (m.alphaMode === 'BLEND' ? 'blend' : m.alphaMode === 'MASK' ? 'cutout' : 'opaque');
    const dbl = src ? src.side === THREE.DoubleSide : !!m.doubleSided;
    const tex = m.pbrMetallicRoughness?.baseColorTexture?.index;
    const col = m.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1, 1];
    if (shader !== 'mtoon') return { name: m.name, shader: 'VRM_USE_GLTFSHADER', renderQueue: 2000, floatProperties: {}, vectorProperties: {}, textureProperties: {}, keywordMap: {}, tagMap: {} };
    const blend = { opaque: 0, cutout: 1, blend: 2 }[mode];
    return {
      name: m.name, shader: 'VRM/MToon', renderQueue: [2000, 2450, 3000][blend],
      floatProperties: { _Cutoff: 0.5, _BumpScale: 1, _ReceiveShadowRate: 1, _ShadingGradeRate: 1, _ShadeShift: 0, _ShadeToony: 0.9, _LightColorAttenuation: 0, _IndirectLightIntensity: 0.1, _RimLightingMix: 0, _RimFresnelPower: 1, _RimLift: 0, _OutlineWidth: 0.08, _OutlineScaledMaxDistance: 1, _OutlineLightingMix: 1, _UvAnimScrollX: 0, _UvAnimScrollY: 0, _UvAnimRotation: 0, _MToonVersion: 38, _DebugMode: 0, _BlendMode: blend, _OutlineWidthMode: 0, _OutlineColorMode: 0, _CullMode: dbl ? 0 : 2, _OutlineCullMode: 1, _SrcBlend: blend === 2 ? 5 : 1, _DstBlend: blend === 2 ? 10 : 0, _ZWrite: blend === 2 ? 0 : 1, _AlphaToMask: 0 },
      vectorProperties: { _Color: col, _ShadeColor: [0.85, 0.82, 0.86, 1], _MainTex: [0, 0, 1, 1], _ShadeTexture: [0, 0, 1, 1], _EmissionColor: [0, 0, 0, 1], _RimColor: [0, 0, 0, 1], _OutlineColor: [0, 0, 0, 1] },
      textureProperties: tex != null ? { _MainTex: tex, _ShadeTexture: tex } : {},
      keywordMap: blend === 1 ? { _ALPHATEST_ON: true } : blend === 2 ? { _ALPHABLEND_ON: true } : {},
      tagMap: { RenderType: ['Opaque', 'TransparentCutout', 'Transparent'][blend] }
    };
  });

  const curve = { curve: [0, 0, 0, 1, 1, 1, 1, 0], xRange: 90, yRange: 10 };
  json.extensionsUsed = [...new Set([...(json.extensionsUsed || []), 'VRM'])];
  json.extensions = json.extensions || {};
  json.extensions.VRM = {
    exporterVersion: 'VRChat2VRM-web-1.0', specVersion: '0.0',
    meta: { title: meta.title || 'Avatar', version: '1.0', author: meta.author || '', contactInformation: '', reference: '', allowedUserName: 'OnlyAuthor', violentUssageName: 'Disallow', sexualUssageName: 'Disallow', commercialUssageName: 'Disallow', otherPermissionUrl: '', licenseName: 'Redistribution_Prohibited', otherLicenseUrl: '' },
    humanoid: { humanBones, armStretch: 0.05, legStretch: 0.05, upperArmTwist: 0.5, lowerArmTwist: 0.5, upperLegTwist: 0.5, lowerLegTwist: 0.5, feetSpacing: 0, hasTranslationDoF: false },
    firstPerson: {
      firstPersonBone: head ?? -1, firstPersonBoneOffset: { x: 0, y: 0.06 * k, z: 0 },
      meshAnnotations: (json.meshes || []).map((_, i) => ({ mesh: i, firstPersonFlag: 'Auto' })),
      lookAtTypeName: 'Bone', lookAtHorizontalInner: curve, lookAtHorizontalOuter: curve, lookAtVerticalDown: curve, lookAtVerticalUp: curve
    },
    blendShapeMaster: { blendShapeGroups: groups },
    secondaryAnimation: { boneGroups, colliderGroups },
    materialProperties
  };
  json.asset = { ...(json.asset || {}), generator: 'VRChat2VRM web' };
  // guarda-roupa pro MorcegoCam: quais nós são peças (e se começam ligadas) e quais formas do corpo
  // acompanham cada peça (o corpo que afina por baixo da roupa). Outros apps ignoram esse "extras".
  if (opt.wardrobe) {
    const outName = new Map(meshOut.map(m => [m.src, m.out.name]));
    json.extras = Object.assign(json.extras || {}, { morcegoWardrobe: {
      version: 1,
      pieces: opt.wardrobe.pieces.map((p, id) => ({ id, node: outName.get(p.mesh), name: p.name, cat: p.cat, on: !!p.on, body: !!p.body })).filter(p => p.node),
      fits: opt.wardrobe.fits.map(f => ({ node: outName.get(f.mesh), morph: f.morph, value: f.value, links: f.links, inv: !!f.inv })).filter(f => f.node && f.links.length)
    } });
  }
  return writeGLB(json, bin);
}

export function readGLB(buf) {
  const dv = new DataView(buf);
  const jl = dv.getUint32(12, true);
  const json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 20, jl)));
  let bin = new Uint8Array(0);
  const bo = 20 + jl;
  if (bo + 8 <= buf.byteLength) { const bl = dv.getUint32(bo, true); bin = new Uint8Array(buf, bo + 8, bl); }
  return { json, bin };
}
export function writeGLB(json, bin) {
  let js = new TextEncoder().encode(JSON.stringify(json));
  const jp = (4 - (js.length % 4)) % 4, bp = (4 - (bin.length % 4)) % 4;
  const total = 12 + 8 + js.length + jp + (bin.length ? 8 + bin.length + bp : 0);
  const out = new ArrayBuffer(total), dv = new DataView(out), u8 = new Uint8Array(out);
  dv.setUint32(0, 0x46546C67, true); dv.setUint32(4, 2, true); dv.setUint32(8, total, true);
  dv.setUint32(12, js.length + jp, true); dv.setUint32(16, 0x4E4F534A, true);
  u8.set(js, 20); for (let i = 0; i < jp; i++) u8[20 + js.length + i] = 0x20;
  if (bin.length) {
    const o = 20 + js.length + jp;
    dv.setUint32(o, bin.length + bp, true); dv.setUint32(o + 4, 0x004E4942, true); u8.set(bin, o + 8);
  }
  return out;
}


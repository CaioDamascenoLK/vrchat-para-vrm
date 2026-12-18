// Leitura de .unitypackage e de prefabs/cenas do Unity (roda no Node, fora da janela)
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const yaml = require('js-yaml');

const KEEP = /\.(fbx|prefab|unity|mat|png|jpe?g|tga|bmp|webp|psd|psb|anim)$/i;
const CACHE_VERSION = 3;
const { psdToPng } = require('./psd.js');
const IMG = /\.(png|jpe?g|tga|bmp|webp|psd|psb)$/i;
// textura pronta para a janela: PSD vira PNG uma vez só (fica no cache)
function texEntry(te) {
  if (!/\.(psd|psb)$/i.test(te.path)) return { file: te.file, name: path.basename(te.path), size: te.size };
  const png = te.file + '.png';
  try {
    if (!fs.existsSync(png)) fs.writeFileSync(png, psdToPng(fs.readFileSync(te.file)));
    return { file: png, name: path.basename(te.path), size: fs.statSync(png).size };
  } catch (e) { console.warn('PSD', te.path, e.message); return null; }
}

// ---------- extração em streaming direto para o disco ----------
function extractPackage(pkgPath, outDir, onProgress) {
  return new Promise((resolve, reject) => {
    const st = fs.statSync(pkgPath);
    fs.mkdirSync(outDir, { recursive: true });
    const idxFile = path.join(outDir, 'index.json');
    try {
      const old = JSON.parse(fs.readFileSync(idxFile, 'utf8'));
      if (old.v === CACHE_VERSION && old.size === st.size && old.mtime === st.mtimeMs && old.entries.every(e => fs.existsSync(e.file))) return resolve(old.entries);
    } catch (e) { /* sem cache */ }
    const groups = new Map(); // guid -> { tmp, path }
    let buf = Buffer.alloc(0), state = 'header', remain = 0, pad = 0, fd = null, cur = null, textAcc = null, longName = null;
    let readBytes = 0, lastTick = 0;
    const input = fs.createReadStream(pkgPath, { highWaterMark: 1 << 20 });
    input.on('data', c => { readBytes += c.length; const now = Date.now(); if (now - lastTick > 150) { lastTick = now; onProgress && onProgress(readBytes / st.size); } });
    const gun = zlib.createGunzip({ chunkSize: 1 << 20 });
    const cstr = (b, s, l) => { let e = s; while (e < s + l && b[e]) e++; return b.toString('utf8', s, e); };
    function startEntry(h) {
      let name = cstr(h, 0, 100);
      const size = parseInt(cstr(h, 124, 12).trim() || '0', 8) || 0;
      const type = h[156];
      if (cstr(h, 257, 5) === 'ustar') { const pre = cstr(h, 345, 155); if (pre) name = pre + '/' + name; }
      remain = size; pad = (512 - (size % 512)) % 512; cur = null; textAcc = null; fd = null;
      if (type === 120 || type === 76) { cur = { kind: type === 76 ? 'gnu' : 'pax' }; textAcc = []; return; }
      if (longName) { name = longName; longName = null; }
      name = name.replace(/^\.\//, '');
      const [guid, leaf] = name.split('/');
      if (!(type === 48 || type === 0) || !guid || !leaf) return;
      const g = groups.get(guid) || {}; groups.set(guid, g);
      if (leaf === 'pathname') { cur = { kind: 'pathname', g }; textAcc = []; }
      else if (leaf === 'asset') { g.tmp = path.join(outDir, guid + '.part'); g.size = size; fd = fs.openSync(g.tmp, 'w'); cur = { kind: 'asset' }; }
    }
    function endEntry() {
      if (fd !== null) { fs.closeSync(fd); fd = null; }
      if (cur && textAcc) {
        const txt = Buffer.concat(textAcc).toString('utf8');
        if (cur.kind === 'pathname') cur.g.path = txt.split('\n')[0].trim();
        else if (cur.kind === 'gnu') longName = txt.replace(/\0+$/, '');
        else { const m = txt.match(/\d+ path=([^\n]*)\n/); if (m) longName = m[1]; }
      }
      cur = null; textAcc = null;
    }
    gun.on('data', chunk => {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
      let off = 0;
      while (true) {
        if (state === 'header') {
          if (buf.length - off < 512) break;
          const h = buf.subarray(off, off + 512); off += 512;
          if (h.every(x => x === 0)) { state = 'end'; break; }
          startEntry(h);
          state = remain ? 'data' : (pad ? 'pad' : 'header');
          if (!remain) endEntry();
        } else if (state === 'data') {
          const n = Math.min(remain, buf.length - off); if (!n) break;
          const part = buf.subarray(off, off + n);
          if (fd !== null) fs.writeSync(fd, part); else if (textAcc) textAcc.push(Buffer.from(part));
          off += n; remain -= n;
          if (!remain) { endEntry(); state = pad ? 'pad' : 'header'; }
        } else if (state === 'pad') {
          const n = Math.min(pad, buf.length - off); if (!n) break;
          off += n; pad -= n; if (!pad) state = 'header';
        } else break;
      }
      buf = buf.subarray(off);
    });
    gun.on('end', finish); gun.on('error', reject); input.on('error', reject);
    input.pipe(gun);
    let done = false;
    function finish() {
      if (done) return; done = true;
      if (fd !== null) fs.closeSync(fd);
      const entries = [];
      for (const [guid, g] of groups) {
        if (!g.tmp) continue;
        if (g.path && KEEP.test(g.path)) {
          const file = path.join(outDir, guid + path.extname(g.path).toLowerCase());
          fs.renameSync(g.tmp, file);
          entries.push({ guid, path: g.path, file, size: g.size });
        } else fs.rmSync(g.tmp, { force: true });
      }
      fs.writeFileSync(idxFile, JSON.stringify({ v: CACHE_VERSION, size: st.size, mtime: st.mtimeMs, entries }));
      onProgress && onProgress(1);
      resolve(entries);
    }
  });
}

// ---------- YAML do Unity ----------
function loadUnityYaml(file) {
  const txt = fs.readFileSync(file, 'utf8');
  const docs = new Map();
  const re = /^--- !u!(\d+) &(-?\d+)( stripped)?[^\n]*\n/gm;
  const heads = []; let m;
  while ((m = re.exec(txt))) heads.push({ cls: +m[1], id: m[2], stripped: !!m[3], start: re.lastIndex, hstart: m.index });
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i], body = txt.slice(h.start, i + 1 < heads.length ? heads[i + 1].hstart : txt.length);
    let d;
    try { d = yaml.load(body.replace(/: (-?\d{16,})([,}\s])/g, ': "$1"$2'), { json: true }); } catch (e) { d = null; }
    let v = {};
    if (d && typeof d === 'object') { const k = Object.keys(d)[0]; v = d[k] || {}; v._type = k; }
    v._cls = h.cls; v._stripped = h.stripped; v._id = h.id;
    docs.set(h.id, v);
  }
  return docs;
}
const fid = r => (r && r.fileID != null) ? String(r.fileID) : '0';

// ---------- materiais ----------
function parseMat(file) {
  const t = fs.readFileSync(file, 'utf8');
  let name = (t.match(/m_Name:\s*(.*)/) || [])[1]?.trim() || path.basename(file);
  if (/^".*"$/.test(name)) { try { name = JSON.parse(name); } catch (e) { name = name.slice(1, -1); } }
  else if (/^'.*'$/.test(name)) name = name.slice(1, -1).replace(/''/g, "'");
  const tex = {};
  for (const m of t.matchAll(/- (_\w+):\s*\n\s*m_Texture: \{fileID: (-?\d+)(?:, guid: ([0-9a-f]+))?[^}]*\}\s*\n\s*m_Scale: \{x: ([-\d.e]+), y: ([-\d.e]+)\}\s*\n\s*m_Offset: \{x: ([-\d.e]+), y: ([-\d.e]+)\}/g))
    if (m[3]) tex[m[1]] = { guid: m[3], scale: [+m[4], +m[5]], offset: [+m[6], +m[7]] };
  const fl = {}; for (const m of t.matchAll(/^\s*- (_\w+): (-?[\d.e]+)\s*$/gm)) fl[m[1]] = +m[2];
  const col = {}; for (const m of t.matchAll(/- (_\w+): \{r: ([-\d.e]+), g: ([-\d.e]+), b: ([-\d.e]+), a: ([-\d.e]+)\}/g)) col[m[1]] = [+m[2], +m[3], +m[4], +m[5]];
  const renderType = (t.match(/RenderType: (\w+)/) || [])[1] || '';
  const queue = +((t.match(/m_CustomRenderQueue: (-?\d+)/) || [])[1] || -1);
  const shaderGuid = (t.match(/m_Shader: \{fileID: -?\d+, guid: ([0-9a-f]+)/) || [])[1] || '';
  const main = tex._MainTex || tex._BaseMap || tex._BaseColorMap || tex._MainTexture || null;
  let mode = 'opaque';
  if (/TransparentCutout/i.test(renderType)) mode = 'cutout';
  else if (/Transparent|Fade/i.test(renderType)) mode = 'blend';
  else if (/^Opaque$/i.test(renderType) && fl._Mode == null) mode = 'opaque';
  else if (fl._Mode != null) mode = fl._Mode === 0 ? 'opaque' : (fl._Mode === 1 || fl._Mode === 9) ? 'cutout' : 'blend';
  else if (queue >= 3000) mode = 'blend'; else if (queue >= 2450) mode = 'cutout';
  const color = col._Color || col._MainColor || col._BaseColor || [1, 1, 1, 1];
  const double = fl._Cull === 0 || fl._CullMode === 0;
  // hue shift / saturação / brilho do Poiyomi (é o que o menu radial de cor do VRChat costuma animar)
  const adj = { hue: 0, sat: 1, bright: 1 };
  if (fl._MainHueShiftToggle === 1 && fl._MainHueShift) adj.hue = Math.round(((fl._MainHueShift % 1) + 1) % 1 * 360);
  if (fl._Saturation) adj.sat = Math.max(0, 1 + fl._Saturation);
  if (fl._MainBrightness) adj.bright = Math.max(0, 1 + fl._MainBrightness);
  return { name, main, color, mode, double, cutoff: fl._Cutoff ?? 0.5, shaderGuid, adj };
}

// ---------- achar avatares (prefabs/cenas que usam o FBX do pacote) ----------
function scan(entries) {
  const byGuid = new Map(entries.map(e => [e.guid, e]));
  const fbxGuids = new Set(entries.filter(e => /\.fbx$/i.test(e.path)).map(e => e.guid));
  const out = [];
  for (const e of entries.filter(x => /\.(prefab|unity)$/i.test(x.path))) {
    const txt = fs.readFileSync(e.file, 'utf8');
    const n = [...txt.matchAll(/m_Mesh: \{fileID: -?\d+, guid: ([0-9a-f]+)/g)].filter(m => fbxGuids.has(m[1])).length;
    if (!n) continue;
    const docs = loadUnityYaml(e.file);
    const T = transforms(docs);
    const roots = new Map();
    for (const d of docs.values()) if ((d._cls === 137 || d._cls === 23 || d._cls === 33) && d.m_GameObject) {
      if (d._cls === 23) continue;
      const meshRef = d.m_Mesh; if (!meshRef || !fbxGuids.has(meshRef.guid)) continue;
      const root = T.rootOf(fid(d.m_GameObject));
      if (root) roots.set(root, (roots.get(root) || 0) + 1);
    }
    for (const [rootGo, count] of roots) {
      const hasDesc = [...docs.values()].some(d => d._cls === 114 && d.VisemeBlendShapes && T.rootOf(fid(d.m_GameObject)) === rootGo);
      // pistas de que é um avatar de verdade (e não uma roupa/acessório solto): esqueleto com quadril e cabeça + malha de corpo
      const names = [], rends = [];
      for (const d of docs.values()) {
        if (d._cls === 1 && T.isUnder(d._id, rootGo)) names.push(String(d.m_Name || ''));
        if (d._cls === 137 && d.m_GameObject && T.isUnder(fid(d.m_GameObject), rootGo)) rends.push(String(docs.get(fid(d.m_GameObject))?.m_Name || ''));
      }
      const hasHips = names.some(n => /^(j_bip_c_)?hips$|^hip$|pelvis/i.test(n)), hasHead = names.some(n => /^(j_bip_c_)?head$/i.test(n));
      const bodyMesh = rends.some(n => /^body\b|\bbody$|^body[_ \-.]|^skin|^face$/i.test(n));
      const animator = [...docs.values()].some(d => d._cls === 95 && d.m_GameObject && fid(d.m_GameObject) === rootGo);
      const name = docs.get(rootGo)?.m_Name || path.basename(e.path);
      out.push(rate({ file: e.file, path: e.path, root: rootGo, name, renderers: count, descriptor: hasDesc, hasHips, hasHead, bodyMesh, animator }));
    }
  }
  // avatares montados como "instância do FBX + mudanças" (muito comum em cenas e prefab variants)
  for (const e of entries.filter(x => /\.(prefab|unity)$/i.test(x.path))) {
    const txt = fs.readFileSync(e.file, 'utf8');
    if (!/m_SourcePrefab/.test(txt)) continue;
    const ids = [...txt.matchAll(/m_SourcePrefab: \{fileID: -?\d+, guid: ([0-9a-f]+)/g)].map(m => m[1]).filter(g => fbxGuids.has(g));
    if (!ids.length) continue;
    const docs = loadUnityYaml(e.file);
    for (const d of docs.values()) {
      if (d._cls !== 1001 || !d.m_SourcePrefab || !fbxGuids.has(d.m_SourcePrefab.guid)) continue;
      const mods = (d.m_Modification && d.m_Modification.m_Modifications) || [];
      const rename = mods.find(m => m.propertyPath === 'm_Name');
      const mine = new Set([...docs.values()].filter(x => x._stripped && fid(x.m_PrefabInstance) === d._id).map(x => x._id));
      const descDoc = [...docs.values()].find(x => x._cls === 114 && x.VisemeBlendShapes && mine.has(fid(x.m_GameObject)));
      const hasDesc = !!descDoc;
      // o nome certo é o m_Name trocado no objeto raiz (onde fica o descriptor), não o de uma peça qualquer
      const rootSrc = descDoc && docs.get(fid(descDoc.m_GameObject)) && fid(docs.get(fid(descDoc.m_GameObject)).m_CorrespondingSourceObject);
      const rootRename = rootSrc && mods.find(m => m.propertyPath === 'm_Name' && m.target && String(m.target.fileID) === rootSrc);
      const fbx = byGuid.get(d.m_SourcePrefab.guid);
      const r = mods.filter(m => /m_IsActive|m_Materials|m_BlendShapeWeights/.test(m.propertyPath)).length;
      const paths = mods.map(m => String(m.target && m.target.fileID || '')).length;
      out.push(rate({ kind: 'instance', file: e.file, path: e.path, inst: d._id, fbxGuid: d.m_SourcePrefab.guid, name: rootRename ? String(rootRename.value) : (!hasDesc && rename ? String(rename.value) : path.basename(fbx.path, path.extname(fbx.path))), renderers: r, descriptor: hasDesc, fbxPath: fbx.path, hasHips: null, hasHead: null, bodyMesh: null, animator: paths > 0 }));
    }
  }
  out.sort((a, b) => (b.score - a.score) || (b.renderers - a.renderers));
  return { avatars: out, byGuid };
}

// nota de "quão avatar" um candidato é. Roupa, cabelo avulso, prop e ferramenta (GoGo Loco etc.) viram "extra".
// ferramentas/pacotes que vêm junto (GoGo Loco, templates de face tracking...): nunca são o avatar, mesmo com descriptor
const TOOLING = /gogo|go ?loco|locomotion|vrcft|face ?tracking[- ]templates|templates?[-_ ]main|\/packages\/|\bdebug\b|\bexample|\bsample|\bdemo\b|avatar ?gobone|goavatr/i;
const NOT_AVATAR = /cloth|outfit|accessor|\bacc\b|shoe|boot|sock|hair|wig|prop|tool|gogo|locomotion|\bmat(erial)?s?\b|texture|wear|shirt|pants|skirt|jacket|hoodie|dress|bikini|lingerie|glasses|hat|earring|piercing|weapon|particle|fx\b|world|light|camera|mirror|pedestal|preview|showcase|display|\bsdk\b|example|sample|test/i;
function rate(a) {
  const looksExtra = NOT_AVATAR.test(a.name) || NOT_AVATAR.test(path.dirname(a.path)) || (a.fbxPath && NOT_AVATAR.test(a.fbxPath));
  const tooling = TOOLING.test(a.name) || TOOLING.test(a.path) || (a.fbxPath && TOOLING.test(a.fbxPath));
  const skeleton = a.hasHips && a.hasHead;
  let score = (a.descriptor ? 100 : 0) + (skeleton ? 20 : 0) + (a.bodyMesh ? 12 : 0) + (a.animator ? 4 : 0) + Math.min(a.renderers, 20) - (looksExtra ? 30 : 0);
  if (a.kind === 'instance' && !a.descriptor) score -= 5; // instância sem descriptor costuma ser o FBX cru ou uma roupa
  if (tooling) score -= 150;
  a.score = score;
  a.isAvatar = !tooling && (a.descriptor || (skeleton && a.bodyMesh && !looksExtra) || (a.kind === 'instance' && a.renderers >= 3 && !looksExtra));
  return a;
}

function transforms(docs) {
  const goTr = new Map(); // go -> transform id
  const trGo = new Map();
  for (const d of docs.values()) if ((d._cls === 4 || d._cls === 224) && d.m_GameObject) { goTr.set(fid(d.m_GameObject), d._id); trGo.set(d._id, fid(d.m_GameObject)); }
  const parentGo = go => { const t = docs.get(goTr.get(go)); const p = t && fid(t.m_Father); return p && p !== '0' ? trGo.get(p) : null; };
  const rootOf = go => { let g = go, last = go, guard = 0; while (g && guard++ < 500) { last = g; g = parentGo(g); } return last; };
  const pathOf = go => { const n = []; let g = go, guard = 0; while (g && guard++ < 500) { n.unshift(docs.get(g)?.m_Name || '?'); g = parentGo(g); } return n.join('/'); };
  // a raiz do avatar e o que fica acima dela não contam: tem criador que salva o prefab desligado e o VRChat liga ao subir
  const active = (go, stop) => { let g = go, guard = 0; while (g && g !== stop && guard++ < 500) { const d = docs.get(g); if (d && d.m_IsActive === 0) return false; g = parentGo(g); } return true; };
  const isUnder = (go, root) => { let g = go, guard = 0; while (g && guard++ < 500) { if (g === root) return true; g = parentGo(g); } return false; };
  const goOfTransform = t => trGo.get(t);
  return { goTr, trGo, parentGo, rootOf, pathOf, active, isUnder, goOfTransform };
}

// ---------- descrição do avatar ----------
function describe(entries, avatar) {
  if (avatar.kind === 'instance') return describeInstance(entries, avatar);
  const byGuid = new Map(entries.map(e => [e.guid, e]));
  const docs = loadUnityYaml(avatar.file);
  const T = transforms(docs);
  const under = go => T.isUnder(go, avatar.root);
  const goName = go => docs.get(go)?.m_Name || '';
  const mats = {}; const textures = {};
  const matOf = ref => {
    const g = ref && ref.guid; if (!g) return null;
    if (mats[g] !== undefined) return mats[g] ? g : null;
    const e = byGuid.get(g); if (!e || !/\.mat$/i.test(e.path)) { mats[g] = null; return null; }
    const m = parseMat(e.file);
    if (m.main) { const te = byGuid.get(m.main.guid); const tx = te && IMG.test(te.path) && texEntry(te); if (tx) { textures[te.guid] = tx; m.tex = te.guid; } }
    mats[g] = m; return g;
  };
  const renderers = []; let fbxGuid = null; const fbxCount = {};
  for (const d of docs.values()) {
    if (d._cls !== 137 || !d.m_GameObject) continue;
    const go = fid(d.m_GameObject); if (!under(go)) continue;
    const mesh = d.m_Mesh || {};
    const e = byGuid.get(mesh.guid);
    if (e && /\.fbx$/i.test(e.path)) fbxCount[mesh.guid] = (fbxCount[mesh.guid] || 0) + 1;
    renderers.push({
      name: goName(go), path: T.pathOf(go), active: T.active(go, avatar.root) && d.m_Enabled !== 0,
      fbx: mesh.guid || null, materials: (d.m_Materials || []).map(matOf),
      blend: (d.m_BlendShapeWeights || []).map(Number), goId: go
    });
  }
  fbxGuid = Object.entries(fbxCount).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
  // descriptor do VRChat
  let desc = null;
  for (const d of docs.values()) if (d._cls === 114 && d.VisemeBlendShapes && under(fid(d.m_GameObject))) {
    const vm = docs.get(fid(d.VisemeSkinnedMesh));
    const eye = d.customEyeLookSettings || {};
    const eyelidMesh = docs.get(fid(eye.eyelidsSkinnedMesh));
    desc = {
      view: d.ViewPosition || null,
      visemeMesh: vm ? goName(fid(vm.m_GameObject)) : null,
      visemes: d.VisemeBlendShapes || [],
      leftEye: eye.leftEye ? goName(T.goOfTransform(fid(eye.leftEye))) : null,
      rightEye: eye.rightEye ? goName(T.goOfTransform(fid(eye.rightEye))) : null,
      eyelidType: eye.eyelidType || 0,
      eyelidMesh: eyelidMesh ? goName(fid(eyelidMesh.m_GameObject)) : null,
      eyelidShapes: eye.eyelidsBlendshapes || []
    };
  }
  // PhysBones
  const physbones = [];
  for (const d of docs.values()) {
    if (d._cls !== 114 || d.pull == null || d.spring == null || d.integrationType == null) continue;
    const go = fid(d.m_GameObject); if (!under(go)) continue;
    const rootT = fid(d.rootTransform);
    const rootGo = rootT !== '0' ? T.goOfTransform(rootT) : go;
    if (!rootGo) continue;
    physbones.push({
      root: goName(rootGo), rootPath: T.pathOf(rootGo), on: d.m_Enabled !== 0 && T.active(go, avatar.root),
      ignore: (d.ignoreTransforms || []).map(r => goName(T.goOfTransform(fid(r)))).filter(Boolean),
      pull: +d.pull, spring: +d.spring, stiffness: +(d.stiffness || 0), gravity: +(d.gravity || 0), radius: +(d.radius || 0), immobile: +(d.immobile || 0)
    });
  }
  const fbx = fbxGuid ? byGuid.get(fbxGuid) : null;
  return {
    name: avatar.name, source: avatar.path,
    fbx: fbx ? { guid: fbx.guid, file: fbx.file, name: path.basename(fbx.path), size: fbx.size } : null,
    renderers: renderers.filter(r => r.fbx === fbxGuid),
    extraRenderers: renderers.filter(r => r.fbx !== fbxGuid).map(r => r.path),
    materials: Object.fromEntries(Object.entries(mats).filter(([, v]) => v)),
    textures, descriptor: desc, physbones, faceAnims: faceAnims(entries)
  };
}

// ---------- avatar = instância de um FBX + modificações ----------
// Os alvos das modificações são IDs que o Unity gera com XXH64("Type:<tipo>-><caminho>0");
// quem resolve é a janela, depois de ler os nomes do FBX.
function describeInstance(entries, avatar) {
  const byGuid = new Map(entries.map(e => [e.guid, e]));
  const docs = loadUnityYaml(avatar.file);
  const inst = docs.get(avatar.inst);
  const M = inst.m_Modification || {};
  const mods = (M.m_Modifications || []).filter(m => m.target && m.target.guid === avatar.fbxGuid)
    .map(m => ({ t: fid(m.target), p: m.propertyPath, v: m.value == null ? null : String(m.value), ref: m.objectReference && m.objectReference.guid || null }));
  const removed = (M.m_RemovedGameObjects || []).filter(r => r.guid === avatar.fbxGuid).map(fid);
  // objetos "stripped" da cena = objetos do FBX; guardam o ID original em m_CorrespondingSourceObject
  const src = new Map();
  for (const d of docs.values()) if (d._stripped && fid(d.m_PrefabInstance) === avatar.inst && d.m_CorrespondingSourceObject) src.set(d._id, fid(d.m_CorrespondingSourceObject));
  const T = transforms(docs);
  const ref = r => { const id = fid(r); if (id === '0') return null; if (src.has(id)) return { h: src.get(id) }; const go = docs.get(id)?._cls === 1 ? id : T.goOfTransform(id); return go ? { name: docs.get(go)?.m_Name || '' } : null; };
  // materiais: todos os .mat do pacote (o FBX usa o .mat com o mesmo nome do material)
  const mats = {}, textures = {}, matByName = {};
  for (const e of entries.filter(x => /\.mat$/i.test(x.path))) {
    const m = parseMat(e.file);
    if (m.main) { const te = byGuid.get(m.main.guid); const tx = te && IMG.test(te.path) && texEntry(te); if (tx) { textures[te.guid] = tx; m.tex = te.guid; } }
    mats[e.guid] = m;
    const k = path.basename(e.path, '.mat').toLowerCase(); if (!matByName[k]) matByName[k] = e.guid;
    const k2 = (m.name || '').toLowerCase(); if (k2 && !matByName[k2]) matByName[k2] = e.guid;
  }
  const physbones = [];
  let desc = null;
  for (const d of docs.values()) {
    if (d._cls !== 114) continue;
    const owner = fid(d.m_GameObject);
    const ownerRef = src.has(owner) ? { h: src.get(owner) } : null;
    if (!ownerRef) continue; // só componentes presos em objetos do avatar
    if (d.pull != null && d.spring != null && d.integrationType != null) {
      const rootRef = fid(d.rootTransform) !== '0' ? ref(d.rootTransform) : ownerRef;
      if (!rootRef) continue;
      physbones.push({ rootRef, on: d.m_Enabled !== 0, pull: +d.pull, spring: +d.spring, stiffness: +(d.stiffness || 0), gravity: +(d.gravity || 0), radius: +(d.radius || 0), immobile: +(d.immobile || 0) });
    }
    if (d.VisemeBlendShapes && ownerRef) {
      const eye = d.customEyeLookSettings || {};
      desc = {
        view: d.ViewPosition || null, visemeMeshRef: ref(d.VisemeSkinnedMesh), visemes: d.VisemeBlendShapes || [],
        leftEyeRef: eye.leftEye ? ref(eye.leftEye) : null, rightEyeRef: eye.rightEye ? ref(eye.rightEye) : null,
        eyelidType: eye.eyelidType || 0, eyelidMeshRef: eye.eyelidsSkinnedMesh ? ref(eye.eyelidsSkinnedMesh) : null, eyelidShapes: eye.eyelidsBlendshapes || []
      };
    }
  }
  const fbx = byGuid.get(avatar.fbxGuid);
  return {
    kind: 'instance', name: avatar.name, source: avatar.path,
    fbx: { guid: fbx.guid, file: fbx.file, name: path.basename(fbx.path), size: fbx.size },
    mods, removed, materials: mats, matByName, textures, physbones, descriptorRaw: desc,
    renderers: [], extraRenderers: [], descriptor: null, faceAnims: faceAnims(entries)
  };
}

// ---------- animações de rosto (.anim que só mexem em shape keys) ----------
// No VRChat, cada expressão é uma animação que mistura várias shape keys; é isso que vira emoção no VRM.
function parseAnim(file) {
  const t = fs.readFileSync(file, 'utf8');
  const a = t.indexOf('m_FloatCurves:'); if (a < 0) return null;
  const b = t.slice(a).search(/\n  m_(PPtrCurves|SampleRate|WrapMode|Bounds|ClipBindingConstant)/);
  const sec = t.slice(a, b > 0 ? a + b : undefined);
  const shapes = []; let other = 0;
  for (const item of sec.split(/\n  - /).slice(1)) {
    const attr = (item.match(/\n    attribute: (.*)/) || [])[1]?.trim() || '';
    const p = (item.match(/\n    path: ?(.*)/) || [])[1]?.trim() || '';
    const vals = [...item.matchAll(/\n\s+value: (-?[\d.eE+-]+)/g)].map(m => +m[1]);
    if (attr.startsWith('blendShape.')) {
      const v = vals.reduce((m, x) => Math.abs(x) > Math.abs(m) ? x : m, 0);
      shapes.push({ path: p.replace(/^"|"$/g, ''), shape: attr.slice(11), value: v });
    } else other++;
  }
  const on = shapes.filter(x => Math.abs(x.value) > 0.5);
  if (!on.length || other > shapes.length) return null;
  return on;
}
function faceAnims(entries) {
  const out = [];
  for (const e of entries) {
    if (!/\.anim$/i.test(e.path) || e.size > 2e6) continue;
    if (/gogo|loco|sps|\/toggle|default\.anim$|toggled\.anim$/i.test(e.path)) continue;
    let shapes = null; try { shapes = parseAnim(e.file); } catch (err) { shapes = null; }
    if (!shapes) continue;
    out.push({ name: path.basename(e.path, '.anim'), dir: path.dirname(e.path).replace(/^Assets\//, ''), shapes });
  }
  return out.sort((a, b) => a.dir.localeCompare(b.dir) || a.name.localeCompare(b.name));
}

module.exports = { extractPackage, loadUnityYaml, parseMat, scan, describe };

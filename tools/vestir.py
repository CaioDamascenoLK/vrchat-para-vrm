# Veste as roupas de um VRM (Lenora) em outro (Niyla): reaproveita malhas, materiais e física,
# reposiciona pelos ossos e ajusta no corpo novo (encosta onde era justo, empurra pra fora onde atravessa).
import json, struct, sys, io, colorsys
import numpy as np
from scipy.spatial import cKDTree
from PIL import Image

A_PATH, B_PATH, OUT = sys.argv[1], sys.argv[2], sys.argv[3]
PIECES = sys.argv[4].split(',')
PURPLE = len(sys.argv) > 5 and sys.argv[5] == 'roxo'
import os, re
HAIR_PUSH = set(filter(None, os.environ.get('HAIR_PUSH', '').split(',')))   # peças que precisam caber por cima do cabelo (capuz)
RECOLOR = os.environ.get('RECOLOR', '')  # 'regex=modo;regex=modo' nos materiais da Niyla

def read_glb(p):
    d = open(p, 'rb').read()
    l0, _ = struct.unpack_from('<II', d, 12); js = json.loads(d[20:20 + l0])
    o = 20 + l0; l1, _ = struct.unpack_from('<II', d, o)
    return js, bytearray(d[o + 8:o + 8 + l1])

A, abin = read_glb(A_PATH)
B, bbin = read_glb(B_PATH)
CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
NC = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

def acc(js, bn, i):
    a = js['accessors'][i]; bv = js['bufferViews'][a['bufferView']]
    dt = np.dtype(CT[a['componentType']]); n = NC[a['type']]
    off = bv.get('byteOffset', 0) + a.get('byteOffset', 0); stride = bv.get('byteStride', 0)
    if stride and stride != dt.itemsize * n:
        raw = np.frombuffer(bytes(bn[off:off + stride * a['count']]), dtype=np.uint8).reshape(a['count'], stride)[:, :dt.itemsize * n]
        arr = np.frombuffer(raw.tobytes(), dtype=dt).reshape(a['count'], n)
    else:
        arr = np.frombuffer(bytes(bn[off:off + dt.itemsize * n * a['count']]), dtype=dt).reshape(a['count'], n)
    if a.get('normalized'): arr = arr.astype(np.float32) / np.iinfo(dt).max
    return arr.copy()

def add_view(data, target=None):
    while len(abin) % 4: abin.append(0)
    off = len(abin); abin.extend(data)
    v = {'buffer': 0, 'byteOffset': off, 'byteLength': len(data)}
    if target: v['target'] = target
    A['bufferViews'].append(v); return len(A['bufferViews']) - 1

def add_acc(arr, typ, ctype=5126, target=34962):
    arr = np.ascontiguousarray(arr.astype(CT[ctype]))
    v = add_view(arr.tobytes(), target)
    a = {'bufferView': v, 'componentType': ctype, 'count': int(arr.shape[0]), 'type': typ}
    if ctype == 5126 and typ != 'MAT4': a['min'] = arr.min(0).tolist(); a['max'] = arr.max(0).tolist()
    A['accessors'].append(a); return len(A['accessors']) - 1

def trs(n):
    m = np.eye(4)
    if 'matrix' in n: return np.array(n['matrix']).reshape(4, 4).T
    t = n.get('translation', [0, 0, 0]); r = n.get('rotation', [0, 0, 0, 1]); s = n.get('scale', [1, 1, 1])
    x, y, z, w = r
    R = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)], [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
    m[:3, :3] = R * np.array(s); m[:3, 3] = t; return m

def worlds(js):
    par = {}
    for i, n in enumerate(js['nodes']):
        for c in n.get('children', []): par[c] = i
    W = {}
    def w(i):
        if i in W: return W[i]
        W[i] = (w(par[i]) if i in par else np.eye(4)) @ trs(js['nodes'][i]); return W[i]
    for i in range(len(js['nodes'])): w(i)
    return W, par

AW, Apar = worlds(A); BW, Bpar = worlds(B)
hum = lambda js: {h['bone']: h['node'] for h in js['extensions']['VRM']['humanoid']['humanBones']}
AH, BH = hum(A), hum(B)
B2A = {BH[k]: AH[k] for k in BH if k in AH}
# altura: cabeça até o pé
def hy(js, W, H): return W[H['head']][1, 3] - min(W[H[f]][1, 3] for f in ('leftFoot', 'rightFoot'))
K = hy(A, AW, AH) / hy(B, BW, BH)
print('escala', round(K, 3))

def mesh_world(js, bn, W, node):
    n = js['nodes'][node]; m = js['meshes'][n['mesh']]
    P, Nn = [], []; seen = set()
    for p in m['primitives']:
        if p['attributes']['POSITION'] in seen: continue
        seen.add(p['attributes']['POSITION'])
        pos = acc(js, bn, p['attributes']['POSITION']); nor = acc(js, bn, p['attributes']['NORMAL']) if 'NORMAL' in p['attributes'] else np.zeros_like(pos)
        M = W[node]; P.append(pos @ M[:3, :3].T + M[:3, 3]); Nn.append(nor @ M[:3, :3].T)
    return np.vstack(P), np.vstack(Nn)

def find(js, name):
    for i, n in enumerate(js['nodes']):
        if n.get('name') == name and 'mesh' in n: return i
    raise SystemExit('não achei ' + name)

aBodyP, aBodyN = mesh_world(A, abin, AW, find(A, 'Body'))
bBodyP, bBodyN = mesh_world(B, bbin, BW, find(B, 'Body'))
aBodyN /= np.linalg.norm(aBodyN, axis=1, keepdims=True) + 1e-9; bBodyN /= np.linalg.norm(bBodyN, axis=1, keepdims=True) + 1e-9
aTree, bTree = cKDTree(aBodyP), cKDTree(bBodyP)
# cabelo da Niyla (pro capuz caber por cima)
hairP = []
for i, n in enumerate(A['nodes']):
    if 'mesh' in n and re.search('hair|bang', n.get('name', ''), re.I): hairP.append(mesh_world(A, abin, AW, i)[0])
headC = AW[AH['head']][:3, 3] + np.array([0, 0.07, 0])
if hairP:
    hp = np.vstack(hairP); hp = hp[np.linalg.norm(hp - headC, axis=1) < 0.26]
    hr = np.linalg.norm(hp - headC, axis=1); hdir = (hp - headC) / hr[:, None]; hTree = cKDTree(hdir)

# ---------- ossos: humanoides vão pro osso da Niyla; os extras (capuz, asas, cauda) são criados ----------
newnode = {}
def a_node(bj):
    if bj in B2A: return B2A[bj]
    if bj in newnode: return newnode[bj]
    pa = a_node(Bpar[bj]) if bj in Bpar else None
    n = B['nodes'][bj]
    # posição: mesma posição relativa ao pai (já reposicionado), em escala
    rel = np.linalg.inv(BW[Bpar[bj]]) @ BW[bj] if bj in Bpar else BW[bj]
    t = (rel[:3, 3] * K).tolist()
    A['nodes'].append({'name': 'LN_' + n.get('name', 'osso'), 'translation': t})
    idx = len(A['nodes']) - 1
    if pa is not None: A['nodes'][pa].setdefault('children', []).append(idx); Apar[idx] = pa
    else: A['scenes'][0]['nodes'].append(idx)
    AW[idx] = (AW[pa] if pa is not None else np.eye(4)) @ trs(A['nodes'][idx])
    newnode[bj] = idx; return idx

def retarget(bj):  # matriz que leva um ponto do espaço da Lenora pro da Niyla perto desse osso
    aj = a_node(bj); S = np.diag([K, K, K, 1.0])
    T = np.eye(4); T[:3, 3] = AW[aj][:3, 3]; Tb = np.eye(4); Tb[:3, 3] = -BW[bj][:3, 3]
    return T @ S @ Tb

# ---------- texturas e materiais ----------
tex_map, img_map, mat_map, samp_map = {}, {}, {}, {}
def purple(img):
    im = img.convert('RGBA'); a = np.asarray(im).astype(np.float32) / 255
    rgb = a[..., :3]; mx = rgb.max(-1); mn = rgb.min(-1); v = mx; s = np.where(mx > 0, (mx - mn) / (mx + 1e-6), 0)
    # tons coloridos -> roxo/lilás; preto e cinza -> preto arroxeado
    import matplotlib.colors as mc
    hsv = mc.rgb_to_hsv(np.clip(rgb, 0, 1))
    col = s > 0.18
    hsv[..., 0] = np.where(col, 0.76 + (hsv[..., 0] - 0.76) * 0.15, 0.77)
    hsv[..., 1] = np.where(col, np.clip(hsv[..., 1] * 1.05, 0, 1), np.clip(0.35 + hsv[..., 1], 0, 0.6) * np.clip(1.2 - v, 0.2, 1))
    hsv[..., 2] = np.where(col, hsv[..., 2], v * 0.92 + 0.06 * (1 - v) )
    out = mc.hsv_to_rgb(hsv); a[..., :3] = out
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), 'RGBA')

def copy_image(bi):
    if bi in img_map: return img_map[bi]
    im = B['images'][bi]; bv = B['bufferViews'][im['bufferView']]
    data = bytes(bbin[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']]); mime = im.get('mimeType', 'image/png')
    if PURPLE:
        pil = Image.open(io.BytesIO(data)); hasA = pil.mode in ('RGBA', 'LA') or 'transparency' in pil.info
        out = purple(pil); buf = io.BytesIO()
        if hasA or mime == 'image/png': out.save(buf, 'PNG'); mime = 'image/png'
        else: out.convert('RGB').save(buf, 'JPEG', quality=92); mime = 'image/jpeg'
        data = buf.getvalue()
    v = add_view(data)
    A.setdefault('images', []).append({'bufferView': v, 'mimeType': mime, 'name': 'LN_' + im.get('name', 'img')})
    img_map[bi] = len(A['images']) - 1; return img_map[bi]

def copy_tex(ti):
    if ti in tex_map: return tex_map[ti]
    t = dict(B['textures'][ti]); t['source'] = copy_image(t['source'])
    if 'sampler' in t:
        s = t['sampler']
        if s not in samp_map: A.setdefault('samplers', []).append(B['samplers'][s]); samp_map[s] = len(A['samplers']) - 1
        t['sampler'] = samp_map[s]
    A.setdefault('textures', []).append(t); tex_map[ti] = len(A['textures']) - 1; return tex_map[ti]

def remap_tex(o):
    if isinstance(o, dict):
        r = {}
        for k, v in o.items():
            if k.endswith('Texture') and isinstance(v, dict) and 'index' in v: v = dict(v); v['index'] = copy_tex(v['index']); r[k] = remap_tex({kk: vv for kk, vv in v.items()}) if False else v
            else: r[k] = remap_tex(v)
        return r
    if isinstance(o, list): return [remap_tex(x) for x in o]
    return o

AM = A['extensions']['VRM']['materialProperties']; BM = B['extensions']['VRM']['materialProperties']
def copy_mat(bm):
    if bm in mat_map: return mat_map[bm]
    m = remap_tex(B['materials'][bm]); m['name'] = 'LN_' + m.get('name', 'mat')
    A['materials'].append(m)
    m['doubleSided'] = True  # por dentro do capuz também aparece
    mp = json.loads(json.dumps(BM[bm])); mp['name'] = m['name']
    mp.setdefault('floatProperties', {})['_CullMode'] = 0
    mp['textureProperties'] = {k: copy_tex(v) for k, v in mp.get('textureProperties', {}).items()}
    if PURPLE:
        for key in ('_Color', '_ShadeColor'):
            c = mp.get('vectorProperties', {}).get(key)
            if c:
                h, s, v = colorsys.rgb_to_hsv(*c[:3])
                if s > 0.18: h = 0.76 + (h - 0.76) * 0.15
                c[:3] = list(colorsys.hsv_to_rgb(h, s, v))
    AM.append(mp)
    mat_map[bm] = len(A['materials']) - 1; return mat_map[bm]

# ---------- malhas ----------
amesh_nodes = []
for name in PIECES:
    bn = find(B, name); node = B['nodes'][bn]; skin = B['skins'][node['skin']]; joints = skin['joints']
    Mb = BW[bn]
    prims = []
    for p in B['meshes'][node['mesh']]['primitives']:
        at = p['attributes']
        pos = acc(B, bbin, at['POSITION']).astype(np.float64); pos = pos @ Mb[:3, :3].T + Mb[:3, 3]
        nor = acc(B, bbin, at['NORMAL']).astype(np.float64) @ Mb[:3, :3].T if 'NORMAL' in at else None
        J = acc(B, bbin, at['JOINTS_0']).astype(np.int64); Wt = acc(B, bbin, at['WEIGHTS_0']).astype(np.float64)
        Wt /= Wt.sum(1, keepdims=True) + 1e-9
        used = np.unique(J[Wt > 0])
        R = {int(u): retarget(joints[u]) for u in used}
        newp = np.zeros_like(pos); newn = np.zeros_like(pos) if nor is not None else None
        for k in range(4):
            for u in np.unique(J[:, k]):
                sel = (J[:, k] == u) & (Wt[:, k] > 0)
                if not sel.any(): continue
                M = R[int(u)]; w = Wt[sel, k:k + 1]
                newp[sel] += w * (pos[sel] @ M[:3, :3].T + M[:3, 3])
                if nor is not None: newn[sel] += w * (nor[sel] @ M[:3, :3].T)
        # --- ajuste no corpo novo ---
        db, ib = bTree.query(pos); offB = np.einsum('ij,ij->i', pos - bBodyP[ib], bBodyN[ib])  # distância original até a pele da Lenora
        da, ia = aTree.query(newp); offA = np.einsum('ij,ij->i', newp - aBodyP[ia], aBodyN[ia])
        agree = np.einsum('ij,ij->i', bBodyN[ib], aBodyN[ia]) > 0.2
        want = np.maximum(offB, 0.0025)
        tight = np.clip(1 - (db - 0.01) / 0.04, 0, 1) * agree           # era justo: encosta igual no corpo novo
        push = np.where(offA < 0.003, 0.003 - offA, 0) * agree           # atravessou: empurra pra fora
        disp = np.where(tight[:, None] > 0, (want - offA)[:, None] * tight[:, None], 0) * aBodyN[ia]
        disp += (push * (1 - tight))[:, None] * aBodyN[ia]
        if name in HAIR_PUSH:
            disp = (push * agree)[:, None] * aBodyN[ia] * 0.0  # capuz: nada de "encostar" no corpo (rasgava a gola)
        # suaviza o deslocamento pelos vizinhos (evita degraus)
        idx = acc(B, bbin, p['indices']).reshape(-1) if 'indices' in p else np.arange(len(pos))
        tri = idx.reshape(-1, 3)
        for _ in range(4):
            s = np.zeros_like(disp); c = np.zeros(len(disp))
            for a_, b_ in ((0, 1), (1, 2), (2, 0)):
                np.add.at(s, tri[:, a_], disp[tri[:, b_]]); np.add.at(c, tri[:, a_], 1)
            disp = 0.5 * disp + 0.5 * s / np.maximum(c, 1)[:, None]
        newp += disp
        if name in HAIR_PUSH and hairP:
            # capuz: cresce por igual em volta da cabeça até caber o cabelo (pesado pelo quanto o vértice segue a cabeça)
            def under_head(bj):
                while bj is not None:
                    if bj == BH['head']: return True
                    bj = Bpar.get(bj)
                return False
            hj = np.array([under_head(j) for j in joints])
            wh = (Wt * hj[J]).sum(1)
            q = newp; r = np.linalg.norm(q - headC, axis=1); d = (q - headC) / r[:, None]
            near = hTree.query_ball_point(d, 0.15)
            rmax = np.array([hr[ix].max() if ix else 0 for ix in near])
            sel = wh > 0.6
            sc = np.clip(np.percentile(((rmax + 0.012) / r)[sel], 90), 1.0, 1.3) if sel.any() else 1.0
            newp = headC + (q - headC) * (1 + (sc - 1) * wh)[:, None]
            print('  capuz aumentado', round((sc - 1) * 100), '% pra caber o cabelo')
        prims.append((p, newp, newn, J, Wt, at, idx))
    # skin novo: mesmas juntas, agora nós da Niyla
    aj = [a_node(j) for j in joints]
    ibm = np.stack([np.linalg.inv(AW[x]).T.reshape(-1) for x in aj])
    A['skins'].append({'joints': aj, 'inverseBindMatrices': add_acc(ibm, 'MAT4', 5126, None), 'name': 'LN_' + name})
    skin_i = len(A['skins']) - 1
    out_prims = []
    for (p, newp, newn, J, Wt, at, idx) in prims:
        na = {'POSITION': add_acc(newp, 'VEC3')}
        if newn is not None: newn /= np.linalg.norm(newn, axis=1, keepdims=True) + 1e-9; na['NORMAL'] = add_acc(newn, 'VEC3')
        for k in at:
            if k.startswith('TEXCOORD'): na[k] = add_acc(acc(B, bbin, at[k]), 'VEC2')
        na['JOINTS_0'] = add_acc(J, 'VEC4', 5123); na['WEIGHTS_0'] = add_acc(Wt, 'VEC4')
        np_ = {'attributes': na, 'mode': p.get('mode', 4), 'material': copy_mat(p['material'])}
        if 'indices' in p: np_['indices'] = add_acc(idx.reshape(-1, 1), 'SCALAR', 5125, 34963)
        out_prims.append(np_)
    A['meshes'].append({'name': 'LN_' + name, 'primitives': out_prims})
    A['nodes'].append({'name': 'LN_' + name, 'mesh': len(A['meshes']) - 1, 'skin': skin_i})
    A['scenes'][0]['nodes'].append(len(A['nodes']) - 1); amesh_nodes.append(len(A['nodes']) - 1)
    print('vestiu', name, sum(len(x[1]) for x in prims), 'vértices')

# ---------- física dos ossos novos (capuz, asas, cauda...) ----------
sa_a = A['extensions']['VRM']['secondaryAnimation']; sa_b = B['extensions']['VRM']['secondaryAnimation']
allcols = list(range(len(sa_a.get('colliderGroups', []))))
for g in sa_b['boneGroups']:
    bones = [newnode[b] for b in g['bones'] if b in newnode]
    if not bones: continue
    ng = dict(g); ng['bones'] = bones; ng['center'] = -1
    ng['colliderGroups'] = [] if any(k in (g.get('comment') or '').lower() for k in ('butt', 'boob', 'jiggle', 'tummy', 'thigh')) else allcols
    sa_a['boneGroups'].append(ng)
fp = A['extensions']['VRM'].get('firstPerson', {})
for ni in amesh_nodes: fp.setdefault('meshAnnotations', []).append({'mesh': A['nodes'][ni]['mesh'], 'firstPersonFlag': 'Auto'})
A['extensions']['VRM']['meta']['title'] = 'Niyla Morceguinho'

# ---------- cores da Niyla (roupa verde -> roxa, cabelo branquinho) ----------
def hair_white(img):
    im = img.convert('RGBA'); a = np.asarray(im).astype(np.float32) / 255
    L = a[..., :3] @ np.array([0.299, 0.587, 0.114])
    t = np.array([0.93, 0.9, 1.0])
    a[..., :3] = np.clip((L[..., None] * 0.7 + 0.32) * t, 0, 1)
    return Image.fromarray((a * 255).astype(np.uint8), 'RGBA')
def hue_purple(img):
    import matplotlib.colors as mc
    im = img.convert('RGBA'); a = np.asarray(im).astype(np.float32) / 255
    hsv = mc.rgb_to_hsv(np.clip(a[..., :3], 0, 1))
    g = (hsv[..., 0] > 0.17) & (hsv[..., 0] < 0.55)   # verdes e azul-esverdeados
    hsv[..., 0] = np.where(g, (hsv[..., 0] - 0.33) * 0.5 + 0.77, hsv[..., 0])
    a[..., :3] = mc.hsv_to_rgb(hsv)
    return Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8), 'RGBA')
done_img = {}
for spec in filter(None, RECOLOR.split(';')):
    rx, mode = spec.rsplit('=', 1); fn = hair_white if mode == 'cabelo' else hue_purple
    for mi, m in enumerate(A['materials']):
        if not re.search(rx, m.get('name', ''), re.I): continue
        ti = m.get('pbrMetallicRoughness', {}).get('baseColorTexture', {}).get('index')
        mp = AM[mi]; tis = {ti, mp.get('textureProperties', {}).get('_MainTex'), mp.get('textureProperties', {}).get('_ShadeTexture')} - {None}
        for t in tis:
            ii = A['textures'][t]['source']
            if ii in done_img: continue
            im = A['images'][ii]; bv = A['bufferViews'][im['bufferView']]
            data = bytes(abin[bv.get('byteOffset', 0):bv.get('byteOffset', 0) + bv['byteLength']])
            out = fn(Image.open(io.BytesIO(data))); buf = io.BytesIO()
            if im.get('mimeType') == 'image/jpeg': out.convert('RGB').save(buf, 'JPEG', quality=92)
            else: out.save(buf, 'PNG')
            im['bufferView'] = add_view(buf.getvalue()); done_img[ii] = 1
        print('recolor', m['name'], mode)

# ---------- grava ----------
A['buffers'] = [{'byteLength': len(abin)}]
while len(abin) % 4: abin.append(0)
A['buffers'][0]['byteLength'] = len(abin)
js = json.dumps(A, separators=(',', ':')).encode()
while len(js) % 4: js += b' '
with open(OUT, 'wb') as f:
    f.write(struct.pack('<III', 0x46546C67, 2, 12 + 8 + len(js) + 8 + len(abin)))
    f.write(struct.pack('<II', len(js), 0x4E4F534A)); f.write(js)
    f.write(struct.pack('<II', len(abin), 0x004E4942)); f.write(abin)
print('ok', OUT, round(len(abin) / 1e6, 1), 'MB')

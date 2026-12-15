'use strict';
const { app, BrowserWindow, ipcMain, dialog, protocol, net, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { Worker } = require('worker_threads');
const { describe } = require('./lib/unity.js');

protocol.registerSchemesAsPrivileged([{ scheme: 'vrc', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);

const RENDERER = path.join(__dirname, 'renderer');
const cacheRoot = () => path.join(app.getPath('userData'), 'cache');
const allowed = new Set(); // arquivos soltos escolhidos pelo usuário
let win = null;
let pkg = { entries: null, avatars: [], dir: null };

const inside = (file, dir) => { const r = path.relative(dir, file); return r && !r.startsWith('..') && !path.isAbsolute(r); };
const cacheUrl = file => 'vrc://app/cache/' + path.relative(cacheRoot(), file).split(path.sep).map(encodeURIComponent).join('/');
const fileUrl = file => { allowed.add(path.resolve(file)); return 'vrc://app/file/' + encodeURIComponent(path.resolve(file)); };

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 900, minHeight: 600, backgroundColor: '#121518', title: 'VRChat para VRM',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: false }
  });
  win.setMenuBarVisibility(false);
  win.loadURL('vrc://app/index.html');
}

app.whenReady().then(() => {
  protocol.handle('vrc', req => {
    const u = new URL(req.url);
    const p = u.pathname.split('/').map(decodeURIComponent).join('/');
    let file;
    if (p.startsWith('/cache/')) { file = path.join(cacheRoot(), p.slice(7)); if (!inside(file, cacheRoot())) return new Response('negado', { status: 403 }); }
    else if (p.startsWith('/file/')) { file = path.resolve(p.slice(6)); if (!allowed.has(file)) return new Response('negado', { status: 403 }); }
    else { file = path.join(RENDERER, p); if (!inside(file, RENDERER)) return new Response('negado', { status: 403 }); }
    return net.fetch(pathToFileURL(file).toString());
  });
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

const send = (ch, v) => { if (win && !win.isDestroyed()) win.webContents.send(ch, v); };

ipcMain.handle('pick', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Abrir avatar', properties: ['openFile'], filters: [{ name: 'Avatar (Unity, FBX ou VRM)', extensions: ['unitypackage', 'fbx', 'vrm', 'glb'] }] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('pick-images', async () => {
  const r = await dialog.showOpenDialog(win, { title: 'Escolher texturas', properties: ['openFile', 'multiSelections'], filters: [{ name: 'Imagens', extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp'] }] });
  return r.canceled ? [] : r.filePaths.map(f => ({ name: path.basename(f), url: fileUrl(f) }));
});

ipcMain.handle('import', async (_e, filePath) => {
  const st = fs.statSync(filePath);
  if (/\.(vrm|glb)$/i.test(filePath)) return { kind: 'gltf', name: path.basename(filePath), url: fileUrl(filePath) };
  if (/\.fbx$/i.test(filePath)) {
    const dir = path.dirname(filePath);
    const imgs = fs.readdirSync(dir).filter(f => /\.(png|jpe?g|webp|bmp)$/i.test(f)).slice(0, 300);
    return { kind: 'fbx', name: path.basename(filePath), url: fileUrl(filePath), images: imgs.map(f => ({ name: f, url: fileUrl(path.join(dir, f)) })) };
  }
  const id = crypto.createHash('sha1').update(path.resolve(filePath) + '|' + st.size + '|' + st.mtimeMs).digest('hex').slice(0, 16);
  const out = path.join(cacheRoot(), id);
  const res = await new Promise((resolve, reject) => {
    const w = new Worker(path.join(__dirname, 'lib', 'extract-worker.js'), { workerData: { pkg: filePath, out } });
    w.on('message', m => { if (m.type === 'progress') send('progress', { t: 'Descompactando pacote…', p: m.p }); else if (m.type === 'done') resolve(m); else reject(new Error(m.message)); });
    w.on('error', reject);
  });
  pkg = { entries: res.entries, avatars: res.avatars, dir: out };
  return { kind: 'package', name: path.basename(filePath), avatars: res.avatars.map((a, i) => ({ i, name: a.name, path: a.path, renderers: a.renderers, descriptor: a.descriptor, isAvatar: a.isAvatar })), fbxCount: res.entries.filter(e => /\.fbx$/i.test(e.path)).length };
});

ipcMain.handle('describe', async (_e, i) => {
  const d = describe(pkg.entries, pkg.avatars[i]);
  if (d.fbx) d.fbx.url = cacheUrl(d.fbx.file);
  for (const t of Object.values(d.textures)) t.url = cacheUrl(t.file);
  return d;
});

ipcMain.handle('save', async (_e, data, name) => {
  if (process.env.VRC2VRM_AUTOTEST_OUT) { await fs.promises.writeFile(process.env.VRC2VRM_AUTOTEST_OUT, Buffer.from(data)); return process.env.VRC2VRM_AUTOTEST_OUT; }
  const r = await dialog.showSaveDialog(win, { title: 'Salvar VRM', defaultPath: (name || 'avatar') + '.vrm', filters: [{ name: 'VRM', extensions: ['vrm'] }] });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, Buffer.from(data));
  return r.filePath;
});

ipcMain.handle('reveal', (_e, p) => { shell.showItemInFolder(p); });

ipcMain.handle('cache-size', () => {
  let total = 0;
  const walk = d => { if (!fs.existsSync(d)) return; for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else total += fs.statSync(p).size; } };
  walk(cacheRoot()); return total;
});
ipcMain.handle('clear-cache', () => { fs.rmSync(cacheRoot(), { recursive: true, force: true }); pkg = { entries: null, avatars: [], dir: null }; return true; });

// ---------- teste automático (só roda com VRC2VRM_AUTOTEST=caminho) ----------
if (process.env.VRC2VRM_AUTOTEST) {
  app.whenReady().then(() => setTimeout(async () => {
    const wc = win.webContents;
    wc.on('console-message', (_e, level, msg) => { if ((level >= 2 || /inst\u00e2ncia|instância/.test(msg)) && !/skinning weights|undefined|not supported/.test(msg)) console.log('[renderer]', msg); });
    const wait = async (expr, ms) => { const t = Date.now(); while (Date.now() - t < ms) { if (await wc.executeJavaScript(expr)) return true; await new Promise(r => setTimeout(r, 1000)); } return false; };
    const t0 = Date.now();
    await wc.executeJavaScript(`window.__open(${JSON.stringify(process.env.VRC2VRM_AUTOTEST)})`);
    // se aparecer a escolha de avatar, pega o primeiro (o de nota mais alta)
    (async () => { for (let i = 0; i < 600; i++) { await new Promise(r => setTimeout(r, 1000)); if (await wc.executeJavaScript(`(()=>{const b=document.querySelector('#dropCard .av');if(b&&document.querySelector('#drop').style.display!=='none'){console.warn('[escolha] '+[...document.querySelectorAll('#dropCard .av')].map(x=>x.firstChild.textContent).join(' | '));b.click();return true}return !!(window.__S&&window.__S.root)})()`)) return; } })();
    const ok = await wait(`!!(window.__S && window.__S.root) && !document.querySelector('#busy').classList.contains('on')`, 600000);
    console.log('[autotest] info', await wc.executeJavaScript(`JSON.stringify((()=>{const S=window.__S;return{items:S.items.length,vis:S.items.filter(i=>i.mesh.visible).length,bones:Object.keys(S.boneMap).length,exprs:Object.fromEntries(Object.entries(S.exprs).map(([k,v])=>[k,v.map(r=>r.name).join('+')])),springs:S.springs.length,semTex:[...S.mats.values()].filter(m=>!m.mat.map).map(m=>m.name),mats:S.mats.size,title:document.querySelector('#mTitle').value,src:S.src&&S.src.version}})())`));
    console.log('[autotest] carregou:', ok, ((Date.now() - t0) / 1000).toFixed(1) + 's', await wc.executeJavaScript(`document.querySelector('#hud').innerText`));
    if (process.env.VRC2VRM_AUTOTEST_PRESHOT) { await new Promise(r => setTimeout(r, 4000)); fs.writeFileSync(process.env.VRC2VRM_AUTOTEST_PRESHOT, (await wc.capturePage()).toPNG()); }
    if (process.env.VRC2VRM_AUTOTEST_JS) console.log('[autotest] ajuste:', await wc.executeJavaScript(process.env.VRC2VRM_AUTOTEST_JS));
    await wc.executeJavaScript(`document.querySelector('#build').click()`);
    if (process.env.VRC2VRM_NOTEST) {
      const ok = await wait(`!!window.__built`, 1500000);
      console.log('[autotest] convertido:', ok);
      if (ok) console.log('[autotest] salvo em', await wc.executeJavaScript(`window.api.save(window.__S.vrmBuf.slice(0), 'x')`));
      app.quit(); return;
    }
    const built = await wait(`!!window.__S.vrm`, 900000);
    console.log('[autotest] vrm:', built, await wc.executeJavaScript(`document.querySelector('#hud').innerText`));
    if (built) console.log('[autotest] expressões no VRM:', await wc.executeJavaScript(`window.__S.vrm.expressionManager.expressions.filter(e => e._binds.length).map(e => e.expressionName + '=' + e._binds.length).join(' ')`));
    if (built) { await wc.executeJavaScript(`(()=>{const S=window.__S;const h=S.vrm.humanoid.getNormalizedBoneNode('head').getWorldPosition(new (S.vrm.scene.position.constructor)());window.__faceCam=h;})()`); }
    if (built && process.env.VRC2VRM_AUTOTEST_SHOTS) await wc.executeJavaScript('window.__zoom(true)');
    for (const e of (process.env.VRC2VRM_AUTOTEST_SHOTS || '').split(',').filter(Boolean)) {
      await wc.executeJavaScript(`(()=>{const S=window.__S,em=S.vrm.expressionManager;['happy','angry','sad','relaxed'].forEach(x=>em.setValue(x,0));em.setValue('${'$'}{e}',1);window.__shot=true;})()`);
      await new Promise(r => setTimeout(r, 1500)); const im = await wc.capturePage(); fs.writeFileSync('/tmp/face_' + e + '.png', im.toPNG());
    }
    if (built && process.env.VRC2VRM_AUTOTEST_OUT) console.log('[autotest] salvo em', await wc.executeJavaScript(`window.api.save(window.__S.vrmBuf.slice(0), 'x')`));
    const img = await wc.capturePage(); fs.writeFileSync('/tmp/electron_shot.png', img.toPNG());
    app.quit();
  }, 1500));
}

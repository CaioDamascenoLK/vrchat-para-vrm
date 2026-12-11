'use strict';
// Roda a extração numa thread separada para a janela nunca travar
const { parentPort, workerData } = require('worker_threads');
const { extractPackage, scan } = require('./unity.js');
(async () => {
  try {
    const entries = await extractPackage(workerData.pkg, workerData.out, p => parentPort.postMessage({ type: 'progress', p }));
    const { avatars } = scan(entries);
    parentPort.postMessage({ type: 'done', entries, avatars });
  } catch (err) {
    parentPort.postMessage({ type: 'error', message: String(err && err.stack || err) });
  }
})();

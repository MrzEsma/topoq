'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
const configPath = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'VoiceTyper', 'config.json');
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function pages() {
  return fetch('http://127.0.0.1:9222/json/list').then((response) => response.json());
}

async function connect(urlPart) {
  const page = (await pages()).find((item) => item.url.includes(urlPart));
  if (!page) return null;
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  let nextId = 0;
  const pending = new Map();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (!message.id || !pending.has(message.id)) return;
    const request = pending.get(message.id);
    pending.delete(message.id);
    if (message.result?.exceptionDetails) {
      request.reject(new Error(message.result.exceptionDetails.exception?.description || 'CDP evaluation failed'));
    } else {
      request.resolve(message.result?.result?.value);
    }
  });
  const evaluate = (expression, awaitPromise = false) => new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise, returnByValue: true },
    }));
  });
  return { socket, evaluate };
}

async function waitForPage(urlPart) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const connection = await connect(urlPart);
    if (connection) return connection;
    await sleep(250);
  }
  throw new Error(`${urlPart} page not found`);
}

async function waitForModel(modelId) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const button = await connect('button.html');
    if (button) {
      const state = JSON.parse(await button.evaluate(`JSON.stringify({
        ready: Boolean(window.__shenavaDebug?.ready),
        modelId: window.__shenavaDebug?.modelId,
        modelName: window.__shenavaDebug?.modelName,
        width: innerWidth,
        height: innerHeight
      })`));
      button.socket.close();
      if (state.ready && state.modelId === modelId) return state;
    }
    await sleep(300);
  }
  throw new Error(`${modelId} did not become ready`);
}

async function choose(settings, modelId) {
  await settings.evaluate(`(async () => {
    const select = document.getElementById('modelSelect');
    select.value = '${modelId}';
    document.getElementById('saveBtn').click();
  })()`);
  const state = await waitForModel(modelId);
  const saved = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  if (saved.modelId !== modelId) throw new Error(`config saved ${saved.modelId}, expected ${modelId}`);
  return state;
}

(async () => {
  execFile(electron, ['.'], { cwd: root }, () => {});
  const settings = await waitForPage('settings.html');
  let settingsReady = false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    settingsReady = await settings.evaluate(`Boolean(
      document.getElementById('modelSelect')?.options.length
    )`);
    if (settingsReady) break;
    await sleep(100);
  }
  if (!settingsReady) throw new Error('settings model selector did not initialize');
  const ui = JSON.parse(await settings.evaluate(`JSON.stringify({
    title: document.title,
    models: [...document.getElementById('modelSelect').options].map((option) => ({
      id: option.value,
      name: option.textContent
    }))
  })`));
  const expectedIds = ['shenava-rizeh-v1.5', 'shenava-rizeh-v1.6', 'tinyasr-fa'];
  const ids = ui.models.map((model) => model.id);
  if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) {
    throw new Error(`unexpected model options: ${JSON.stringify(ids)}`);
  }

  const v15 = await choose(settings, 'shenava-rizeh-v1.5');
  console.log(`v1.5 ready: ${v15.modelName}, ${v15.width}x${v15.height}`);
  const v16 = await choose(settings, 'shenava-rizeh-v1.6');
  console.log(`v1.6 ready: ${v16.modelName}, ${v16.width}x${v16.height}`);
  const shenavaEnglishEnabled = !(await settings.evaluate("document.getElementById('langEn').disabled"));
  const tinyAsr = await choose(settings, 'tinyasr-fa');
  console.log(`TinyASR ready: ${tinyAsr.modelName}, ${tinyAsr.width}x${tinyAsr.height}`);
  const tinyAsrEnglishDisabled = await settings.evaluate("document.getElementById('langEn').disabled");
  const finalModelId = process.env.VT_FINAL_MODEL || 'shenava-rizeh-v1.6';
  await choose(settings, finalModelId);
  await settings.evaluate('window.close()');
  settings.socket.close();

  const pass = ui.title === 'تنظیمات تپق'
    && v15.width === 40 && v15.height === 40
    && v16.width === 40 && v16.height === 40
    && tinyAsr.width === 40 && tinyAsr.height === 40
    && shenavaEnglishEnabled && tinyAsrEnglishDisabled;
  console.log(pass ? 'MODEL SWITCH E2E PASS' : 'MODEL SWITCH E2E FAIL');
  process.exit(pass ? 0 : 1);
})().catch((error) => {
  console.error('MODEL SWITCH E2E ERROR:', error.message);
  process.exit(1);
});

'use strict';

const path = require('node:path');
const { execFile } = require('node:child_process');

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function connect() {
  const pages = await fetch('http://127.0.0.1:9222/json/list').then((response) => response.json());
  const page = pages.find((item) => item.url.includes('button.html'));
  if (!page) throw new Error('button page not found — start Electron with --remote-debugging-port=9222');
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
    pending.get(message.id)(message.result?.result?.value);
    pending.delete(message.id);
  });
  const evaluate = (expression, awaitPromise = false) => new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, resolve);
    socket.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, awaitPromise, returnByValue: true },
    }));
  });
  return { socket, evaluate };
}

function runDrag(argumentsList) {
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [path.join(__dirname, 'drag.cjs'), ...argumentsList.map(String)], (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

(async () => {
  const { socket, evaluate } = await connect();
  const before = JSON.parse(await evaluate(`JSON.stringify({
    x: screenX, y: screenY, width: innerWidth, height: innerHeight,
    scale: devicePixelRatio, availWidth: screen.availWidth, availHeight: screen.availHeight
  })`));
  const deltaX = before.x > 240 ? -180 : 180;
  const deltaY = before.y > 160 ? -90 : 90;
  const startX = (before.x + before.width / 2) * before.scale;
  const startY = (before.y + before.height / 2) * before.scale;
  const endX = startX + deltaX * before.scale;
  const endY = startY + deltaY * before.scale;

  const samples = [];
  let done = false;
  const drag = runDrag([startX, startY, endX, endY, 36]).finally(() => { done = true; });
  while (!done) {
    samples.push(JSON.parse(await evaluate('JSON.stringify({x:screenX,y:screenY,width:innerWidth,height:innerHeight})')));
    await sleep(12);
  }
  await drag;
  await sleep(300);
  const after = JSON.parse(await evaluate('JSON.stringify({x:screenX,y:screenY,width:innerWidth,height:innerHeight})'));

  const touchDeltaX = 120;
  const touchDeltaY = 60;
  await evaluate(`(async () => {
    const button = document.getElementById('btn');
    const pointerId = 77;
    const emit = (type, clientX, clientY, buttons) => button.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId, pointerType: 'touch', isPrimary: true,
      button: 0, buttons, clientX, clientY,
      // Match this Windows/Chromium touch bug: screen coords equal client coords.
      screenX: clientX, screenY: clientY
    }));
    const startClientX = 20, startClientY = 20;
    const startDesktopX = window.screenX + startClientX;
    const startDesktopY = window.screenY + startClientY;
    emit('pointerdown', startClientX, startClientY, 1);
    for (let step = 1; step <= 24; step += 1) {
      const targetDesktopX = startDesktopX + ${touchDeltaX} * step / 24;
      const targetDesktopY = startDesktopY + ${touchDeltaY} * step / 24;
      emit('pointermove', targetDesktopX - window.screenX, targetDesktopY - window.screenY, 1);
      await new Promise(resolve => setTimeout(resolve, 12));
    }
    emit('pointerup', startDesktopX + ${touchDeltaX} - window.screenX,
      startDesktopY + ${touchDeltaY} - window.screenY, 0);
  })()`, true);
  await sleep(300);
  const touchAfter = JSON.parse(await evaluate('JSON.stringify({x:screenX,y:screenY,width:innerWidth,height:innerHeight})'));
  socket.close();

  const actualX = after.x - before.x;
  const actualY = after.y - before.y;
  const tolerance = 4;
  const positionOk = Math.abs(actualX - deltaX) <= tolerance && Math.abs(actualY - deltaY) <= tolerance;
  const sizeOk = after.width === 40 && after.height === 40;
  const directionX = Math.sign(deltaX);
  const directionY = Math.sign(deltaY);
  const reversals = samples.slice(1).filter((sample, index) => {
    const previous = samples[index];
    return (sample.x - previous.x) * directionX < -1 || (sample.y - previous.y) * directionY < -1;
  }).length;
  const unique = new Set(samples.map((sample) => `${sample.x},${sample.y}`)).size;
  const smoothOk = reversals === 0 && unique >= 10;
  const touchActualX = touchAfter.x - after.x;
  const touchActualY = touchAfter.y - after.y;
  const touchOk = Math.abs(touchActualX - touchDeltaX) <= tolerance
    && Math.abs(touchActualY - touchDeltaY) <= tolerance
    && touchAfter.width === 40 && touchAfter.height === 40;

  console.log(`position: (${before.x},${before.y}) -> (${after.x},${after.y})`);
  console.log(`delta: expected (${deltaX},${deltaY}), actual (${actualX},${actualY})`);
  console.log(`samples: ${samples.length}, unique: ${unique}, reverse steps: ${reversals}`);
  console.log(`size: ${after.width}x${after.height}`);
  console.log(`touch delta: expected (${touchDeltaX},${touchDeltaY}), actual (${touchActualX},${touchActualY})`);
  const pass = positionOk && sizeOk && smoothOk && touchOk;
  console.log(pass ? 'DRAG E2E PASS' : 'DRAG E2E FAIL');
  process.exit(pass ? 0 : 1);
})().catch((error) => {
  console.error('DRAG E2E ERROR:', error.message);
  process.exit(1);
});

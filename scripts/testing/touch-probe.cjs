'use strict';

const fs = require('node:fs');
const path = require('node:path');

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

(async () => {
  const pages = await fetch('http://127.0.0.1:9222/json/list').then((response) => response.json());
  const page = pages.find((item) => item.url.includes('button.html'));
  if (!page) throw new Error('button page not found');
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
  const evaluate = (expression) => new Promise((resolve) => {
    const id = ++nextId;
    pending.set(id, resolve);
    socket.send(JSON.stringify({
      id,
      method: 'Runtime.evaluate',
      params: { expression, returnByValue: true },
    }));
  });

  await evaluate(`(() => {
    const button = document.getElementById('btn');
    if (window.__vtTouchProbeCleanup) window.__vtTouchProbeCleanup();
    window.__vtTouchProbeEvents = [];
    const types = ['pointerdown', 'pointermove', 'pointerrawupdate', 'pointerup',
      'pointercancel', 'gotpointercapture', 'lostpointercapture'];
    const handler = event => {
      const coalesced = typeof event.getCoalescedEvents === 'function'
        ? event.getCoalescedEvents()
        : [];
      const latest = coalesced.length ? coalesced[coalesced.length - 1] : event;
      window.__vtTouchProbeEvents.push({
        time: Math.round(performance.now() * 10) / 10,
        type: event.type,
        pointerType: event.pointerType,
        pointerId: event.pointerId,
        isPrimary: event.isPrimary,
        buttons: event.buttons,
        pressure: event.pressure,
        clientX: Math.round(latest.clientX * 10) / 10,
        clientY: Math.round(latest.clientY * 10) / 10,
        screenX: Math.round(latest.screenX * 10) / 10,
        screenY: Math.round(latest.screenY * 10) / 10,
        movementX: event.movementX,
        movementY: event.movementY,
        windowX: window.screenX,
        windowY: window.screenY,
        width: window.innerWidth,
        height: window.innerHeight,
        captured: button.hasPointerCapture?.(event.pointerId) || false,
        coalesced: coalesced.length,
      });
    };
    for (const type of types) button.addEventListener(type, handler, true);
    window.__vtTouchProbeCleanup = () => {
      for (const type of types) button.removeEventListener(type, handler, true);
      window.__vtTouchProbeCleanup = null;
    };
    return { x: window.screenX, y: window.screenY, width: innerWidth, height: innerHeight };
  })()`);

  console.log('TOUCH PROBE READY — drag the floating button with one finger');
  const events = [];
  let sawDown = false;
  let finishedAt = 0;
  let gestureStartIndex = -1;
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    const batch = JSON.parse(await evaluate('JSON.stringify(window.__vtTouchProbeEvents.splice(0))'));
    if (batch.length) {
      events.push(...batch);
      if (batch.some((event) => event.type === 'pointerdown' && event.pointerType === 'touch')) {
        sawDown = true;
        gestureStartIndex = events.findLastIndex((event) => event.type === 'pointerdown' && event.pointerType === 'touch');
      }
      if (sawDown && batch.some((event) => ['pointerup', 'pointercancel'].includes(event.type))) {
        const gesture = events.slice(gestureStartIndex).filter((event) => event.pointerType === 'touch');
        const down = gesture.find((event) => event.type === 'pointerdown');
        const end = [...gesture].reverse().find((event) => ['pointerup', 'pointercancel'].includes(event.type));
        const moveCount = gesture.filter((event) => event.type === 'pointermove').length;
        const distance = down && end ? Math.hypot(end.screenX - down.screenX, end.screenY - down.screenY) : 0;
        if (moveCount >= 5 && distance >= 20) finishedAt = Date.now();
        else {
          sawDown = false;
          gestureStartIndex = -1;
          console.log(`ignored short touch (${moveCount} moves, ${distance.toFixed(1)} px)`);
        }
      }
    }
    if (finishedAt && Date.now() - finishedAt > 1800) break;
    await sleep(80);
  }

  await evaluate('window.__vtTouchProbeCleanup?.()');
  socket.close();
  const outputPath = path.join(__dirname, '.touch-probe.json');
  fs.writeFileSync(outputPath, JSON.stringify(events, null, 2));

  const touch = events.filter((event) => event.pointerType === 'touch');
  const moves = touch.filter((event) => event.type === 'pointermove');
  const first = touch.find((event) => event.type === 'pointerdown');
  const last = [...touch].reverse().find((event) => ['pointerup', 'pointercancel'].includes(event.type));
  console.log(`captured ${touch.length} touch events (${moves.length} moves)`);
  if (first && last) {
    console.log(`reported screen delta: ${last.screenX - first.screenX}, ${last.screenY - first.screenY}`);
    console.log(`window delta: ${last.windowX - first.windowX}, ${last.windowY - first.windowY}`);
    console.log(`client delta: ${last.clientX - first.clientX}, ${last.clientY - first.clientY}`);
    console.log(`reconstructed touch delta: ${last.windowX + last.clientX - first.windowX - first.clientX}, ${last.windowY + last.clientY - first.windowY - first.clientY}`);
  }
  console.log(`capture events: ${touch.filter((event) => event.type.includes('pointercapture')).map((event) => event.type).join(', ') || 'none'}`);
  console.log(`saved ${outputPath}`);
  process.exit(first ? 0 : 2);
})().catch((error) => {
  console.error('TOUCH PROBE ERROR:', error.message);
  process.exit(1);
});

'use strict';

let engine = null;
let memory = null;
let vad = null;
let model = 0;
let session = 0;
let engineApi = 'legacy';
const BEAM = 1;

const mem = () => new Uint8Array(memory.buffer);

function put(bytes) {
  const ptr = engine.tinyasr_alloc(bytes.length);
  mem().set(bytes, ptr);
  return [ptr, bytes.length];
}

function cstr(text) {
  return put(new TextEncoder().encode(`${text}\0`));
}

function readString(ptr) {
  if (!ptr) return null;
  const bytes = mem();
  let end = ptr;
  while (bytes[end]) end += 1;
  return new TextDecoder().decode(bytes.slice(ptr, end));
}

function free([ptr, length]) {
  engine.tinyasr_dealloc(ptr, length);
}

function withPcm(audio, callback) {
  const ptr = engine.tinyasr_alloc(audio.length * 4);
  new Float32Array(memory.buffer, ptr, audio.length).set(audio);
  try {
    return callback(ptr);
  } finally {
    engine.tinyasr_dealloc(ptr, audio.length * 4);
  }
}

function postEvents(json) {
  const events = JSON.parse(json || '[]');
  if (events.length) postMessage({ type: 'events', events });
}

function finishSession() {
  if (!session) return;
  postEvents(readString(engine.tinyasr_session_finish(session)));
  engine.tinyasr_session_free(session);
  session = 0;
}

self.onmessage = (event) => {
  const message = event.data;
  try {
    if (message.type === 'init') {
      engineApi = message.engineApi || 'legacy';
      const now = () => performance.now() / 1000;
      vad = new Uint8Array(message.vad);
      engine = new WebAssembly.Instance(
        new WebAssembly.Module(message.wasm),
        { env: { now } }
      ).exports;
      memory = engine.memory;
      postMessage({ type: 'ready' });
      return;
    }

    if (message.type === 'model') {
      const startedAt = performance.now();
      const asrBytes = put(new Uint8Array(message.model));
      const vadBytes = put(vad);
      const errorPtr = engine.tinyasr_alloc(256);
      model = engine.tinyasr_load(
        asrBytes[0],
        asrBytes[1],
        vadBytes[0],
        vadBytes[1],
        errorPtr,
        256
      );
      free(asrBytes);
      free(vadBytes);
      const error = readString(errorPtr);
      engine.tinyasr_dealloc(errorPtr, 256);
      if (!model) throw new Error(error || 'Shenava model could not be loaded');
      postMessage({ type: 'loaded', milliseconds: performance.now() - startedAt });
      return;
    }

    if (message.type === 'start') {
      finishSession();
      if (!model) throw new Error('Shenava model is not loaded');
      const languages = cstr(message.languages);
      const startLanguage = cstr(message.startLanguage || 'fa');
      let sessionError = '';
      if (engineApi === 'v10') {
        const errorPtr = engine.tinyasr_alloc(512);
        session = engine.tinyasr_session_new(
          model,
          startLanguage[0],
          engine.tinyasr_clock(),
          BEAM,
          0,
          errorPtr,
          512
        );
        sessionError = readString(errorPtr) || '';
        engine.tinyasr_dealloc(errorPtr, 512);
      } else {
        session = engine.tinyasr_session_new(
          model,
          languages[0],
          startLanguage[0],
          engine.tinyasr_clock(),
          BEAM
        );
      }
      free(languages);
      free(startLanguage);
      if (!session) throw new Error(sessionError || 'Speech recognition session could not be created');
      postMessage({ type: 'started' });
      return;
    }

    if (message.type === 'audio') {
      if (!session) return;
      const json = withPcm(message.audio, (ptr) => (
        engine.tinyasr_session_push(session, ptr, message.audio.length)
      ));
      postEvents(readString(json));
      return;
    }

    if (message.type === 'stop') {
      finishSession();
      postMessage({ type: 'stopped' });
    }
  } catch (error) {
    postMessage({ type: 'error', message: String(error?.stack || error) });
  }
};

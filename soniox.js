'use strict';

/**
 * Soniox realtime STT client — mirrors the exact protocol the CloudCLI UI uses
 * (cloudcli-plugin-soniox + soniox-composer-realtime SDK):
 *
 *   1. POST /v1/auth/temporary-api-key  → single-use temp key (60s lifetime)
 *   2. WSS wss://stt-rt.soniox.com/transcribe-websocket
 *      - first frame (text): {api_key, model, audio_format, sample_rate, ...}
 *      - audio: binary frames of PCM s16le 16kHz mono
 *      - keepalive every 5s: {"keep_alive": true}
 *      - results (text): {tokens: [{text, is_final, start_ms, end_ms}]}
 *   3. stop: stop sending audio, drain briefly, close the socket (SDK behaviour)
 */

const { EventEmitter } = require('node:events');
const WebSocket = require('ws');

const SONIOX_WS_URL = 'wss://stt-rt.soniox.com/transcribe-websocket';
const SONIOX_API_BASE = 'https://api.soniox.com/v1';
const CONTROL_TOKENS = new Set(['<end>', '<fin>']);

/**
 * Exchange a master Soniox API key for a short-lived single-use key scoped to
 * websocket transcription (same request body as the plugin's /realtime-key).
 */
async function getTemporaryApiKey(masterKey) {
  const res = await fetch(`${SONIOX_API_BASE}/auth/temporary-api-key`, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${masterKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      usage_type: 'transcribe_websocket',
      expires_in_seconds: 60,
      single_use: true,
      max_session_duration_seconds: 30 * 60,
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.message || data?.error?.message || `Soniox key exchange failed (${res.status})`);
  }
  if (!data.api_key) throw new Error('Soniox returned no temporary api_key');
  return data.api_key;
}

/** Quick connectivity/validity probe for the settings window. */
async function validateKey(masterKey) {
  const tempKey = await getTemporaryApiKey(masterKey);
  const res = await fetch(`${SONIOX_API_BASE}/models`, {
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: `Bearer ${tempKey}` },
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new Error(data?.message || `Soniox /models failed (${res.status})`);
  }
  const data = await res.json();
  const models = (data.models || []).map((m) => m.id).filter(Boolean);
  return { ok: true, models };
}

class SonioxRealtimeSession extends EventEmitter {
  constructor({ tempKey, model = 'stt-rt-v5', languageHints = ['fa'] }) {
    super();
    this.tempKey = tempKey;
    this.model = model;
    this.languageHints = languageHints;
    this.ws = null;
    this.keepaliveTimer = null;
    this.closedByUs = false;
    // transcript state — same semantics as LiveTranscriptBuffer in the plugin
    this.committed = '';
    this.provisional = '';
  }

  get text() {
    return this.committed + this.provisional;
  }

  open(timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(SONIOX_WS_URL);
      this.ws = ws;

      const fail = (err) => {
        if (settled) return;
        settled = true;
        this._cleanupTimer();
        try { ws.close(); } catch { /* ignore */ }
        reject(err);
      };

      const timer = setTimeout(() => fail(new Error('Soniox websocket connection timed out')), timeoutMs);

      ws.on('open', () => {
        clearTimeout(timer);
        // Same wire format as the CloudCLI UI voice composer: MediaRecorder
        // webm/opus chunks with audio_format "auto" (server auto-detects the
        // container). Raw PCM + explicit sample_rate decodes as garbage →
        // tokens never arrive.
        ws.send(JSON.stringify({
          api_key: this.tempKey,
          model: this.model,
          audio_format: 'auto',
          language_hints: this.languageHints,
          language_hints_strict: false,
          enable_endpoint_detection: true,
        }));
        this.keepaliveTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            // STT keepalive format per the SDK: {"type":"keepalive"} —
            // NOT {"keep_alive":true} (that's the TTS class; STT server
            // rejects it with "Control request type is invalid").
            ws.send(JSON.stringify({ type: 'keepalive' }));
          }
        }, 5000);
        if (!settled) {
          settled = true;
          resolve();
        }
      });

      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        let msg;
        try {
          msg = JSON.parse(data.toString('utf8'));
        } catch {
          console.error('[vt-ws] non-JSON frame:', data.toString('utf8').slice(0, 200));
          return;
        }
        if (process.env.VT_DEBUG_WS) {
          console.log('[vt-ws] msg:', data.toString('utf8').slice(0, 300));
        }
        if (msg.error_code || msg.error_message) {
          this.emit('error', new Error(msg.error_message || msg.error_code));
          return;
        }
        const tokens = Array.isArray(msg.tokens) ? msg.tokens : [];
        let finals = '';
        let interim = '';
        let hasFinal = false;
        for (const t of tokens) {
          const text = typeof t.text === 'string' ? t.text : '';
          if (!text || CONTROL_TOKENS.has(text)) continue;
          if (t.is_final) {
            finals += text;
            hasFinal = true;
          } else {
            interim += text;
          }
        }
        this.committed += finals;
        this.provisional = interim;
        this.emit('text', { text: this.text, hasFinal });
      });

      ws.on('error', (err) => {
        this.emit('error', err);
        fail(err instanceof Error ? err : new Error(String(err)));
      });

      ws.on('close', () => {
        this._cleanupTimer();
        this.emit('closed', { byUs: this.closedByUs });
      });
    });
  }

  /** Feed a chunk of PCM s16le 16kHz mono audio (Uint8Array/Buffer). */
  addAudio(chunk) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(chunk);
    }
  }

  _cleanupTimer() {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  /**
   * Stop: give the server a moment to flush remaining finals, then close.
   * Resolves once the socket is closed (or after the drain timeout).
   */
  stop(drainMs = 700) {
    this._cleanupTimer();
    this.closedByUs = true;
    return new Promise((resolve) => {
      const finish = () => {
        try { this.ws?.close(1000); } catch { /* ignore */ }
        setTimeout(resolve, 150);
      };
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
        finish();
        return;
      }
      setTimeout(finish, drainMs);
    });
  }
}

module.exports = { getTemporaryApiKey, validateKey, SonioxRealtimeSession };

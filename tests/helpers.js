// Shared test helpers (not a test file itself).
import { mulberry32 } from '../src/util.js';
import { camelotFromKey } from '../src/camelot.js';

export function makePool(n, { seed = 3, bpmLo = 118, bpmHi = 142 } = {}) {
  const rng = mulberry32(seed);
  const artists = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'A10'];
  return Array.from({ length: n }, (_, i) => ({
    id: `t${i}`,
    uri: `spotify:track:t${i}`,
    name: `Track ${i}`,
    artists: artists[Math.floor(rng() * artists.length)],
    durationMs: Math.round((3 + rng() * 5) * 60000),
    bpm: bpmLo + rng() * (bpmHi - bpmLo),
    camelot: camelotFromKey(Math.floor(rng() * 12), rng() < 0.5 ? 1 : 0),
    energy: rng(),
  }));
}

// Minimal fetch Response stand-in.
export function res(status, body, headers = {}) {
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: { get: (k) => h[k.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => (body === undefined || body === null ? '' : JSON.stringify(body)),
  };
}

export const noSleep = async () => {};

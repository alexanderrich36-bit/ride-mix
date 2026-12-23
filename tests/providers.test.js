import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fetchAudioFeatures, normalizeFeature, spotifyIdFromHref } from '../src/providers/reccobeats.js';
import { lookupByIsrc, SonovaultAuthError, SonovaultQuotaError } from '../src/providers/sonovault.js';
import { res, noSleep } from './helpers.js';

const ID = (n) => String(n).padStart(22, 'x');
const item = (n, over = {}) => ({ href: `https://open.spotify.com/track/${ID(n)}`, tempo: 120 + n, key: 2, mode: 1, energy: 0.6, valence: 0.4, ...over });

test('recco: parses the real response shape (verified live for one track)', () => {
  const live = {
    id: '236a6640-e384-46de-a6db-0a53f5d26bcc',
    href: 'https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV',
    isrc: 'GBDUW0000053',
    energy: 0.697,
    key: 2,
    mode: 1,
    tempo: 122.746,
    valence: 0.476,
  };
  const f = normalizeFeature(live);
  assert.deepEqual([f.id, f.bpm, f.key, f.mode, f.energy], ['0DiWol3AO6WpXZgp0goxAV', 122.746, 2, 1, 0.697]);
  assert.equal(spotifyIdFromHref('nope'), null);
  assert.equal(normalizeFeature({ href: live.href, tempo: 0 }), null);
  assert.equal(normalizeFeature({ href: live.href, tempo: 120, key: -1, mode: 1 }).key, null);
});

test('recco: ids are chunked and results merged; unknown ids are reported missing', async () => {
  const ids = Array.from({ length: 100 }, (_, i) => ID(i));
  const calls = [];
  const fetchImpl = async (url) => {
    const asked = new URL(url).searchParams.get('ids').split(',');
    calls.push(asked.length);
    // pretend id 7 is unknown to ReccoBeats
    return res(200, { content: asked.filter((x) => x !== ID(7)).map((x) => item(Number(x.replace(/x/g, '') || 0))) });
  };
  const progress = [];
  const out = await fetchAudioFeatures(ids, { fetchImpl, chunk: 40, sleep: noSleep, onProgress: (l, t) => progress.push([l, t]) });
  assert.deepEqual(calls.sort((a, b) => b - a), [40, 40, 20]);
  assert.equal(out.features.size, 99);
  assert.deepEqual(out.missing, [ID(7)]);
  assert.equal(out.errors.length, 0);
  assert.deepEqual(progress.at(-1), [100, 100]);
});

test('recco: 429 waits for Retry-After and then succeeds', async () => {
  let n = 0;
  const waits = [];
  const fetchImpl = async () => (++n === 1 ? res(429, {}, { 'Retry-After': '3' }) : res(200, { content: [item(1)] }));
  const out = await fetchAudioFeatures([ID(1)], { fetchImpl, sleep: async (ms) => void waits.push(ms) });
  assert.equal(out.features.size, 1);
  assert.deepEqual(waits, [3000]);
});

test('recco: a 400 on a big chunk splits it until it works', async () => {
  const sizes = [];
  const fetchImpl = async (url) => {
    const asked = new URL(url).searchParams.get('ids').split(',');
    sizes.push(asked.length);
    if (asked.length > 5) return res(400, {});
    return res(200, { content: asked.map((x) => item(Number(x.replace(/x/g, '') || 0))) });
  };
  const ids = Array.from({ length: 20 }, (_, i) => ID(i));
  const out = await fetchAudioFeatures(ids, { fetchImpl, chunk: 20, sleep: noSleep });
  assert.equal(out.features.size, 20);
  assert.ok(sizes.includes(20) && sizes.includes(5));
});

test('recco: one failing chunk is recorded, the others still come back', async () => {
  const ids = Array.from({ length: 80 }, (_, i) => ID(i));
  const fetchImpl = async (url) => {
    const asked = new URL(url).searchParams.get('ids').split(',');
    if (asked.includes(ID(0))) return res(403, {});
    return res(200, { content: asked.map((x) => item(Number(x.replace(/x/g, '') || 1))) });
  };
  const out = await fetchAudioFeatures(ids, { fetchImpl, chunk: 40, sleep: noSleep });
  assert.equal(out.features.size, 40);
  assert.equal(out.errors.length, 1);
  assert.equal(out.missing.length, 40);
});

test('recco: network failures retry, then surface as errors without throwing', async () => {
  let n = 0;
  const fetchImpl = async () => {
    n++;
    throw new TypeError('network down');
  };
  const out = await fetchAudioFeatures([ID(1)], { fetchImpl, sleep: noSleep });
  assert.equal(n, 3);
  assert.equal(out.errors.length, 1);
  assert.equal(out.features.size, 0);
});

test('sonovault: reads bpm and Camelot key from a bare, {data} or {track} body', async () => {
  const body = { bpm: 124.5, key_alphanumeric: '10B' };
  for (const wrapped of [body, { data: body }, { track: body }, { data: [body] }]) {
    const r = await lookupByIsrc('USABC1234567', 'k', { fetchImpl: async () => res(200, wrapped), sleep: noSleep });
    assert.deepEqual(r, { bpm: 124.5, camelot: '10B' });
  }
});

test('sonovault: sends the key header; 404 and un-analysed tracks return null', async () => {
  let headers;
  const r1 = await lookupByIsrc('X', 'my-key', { fetchImpl: async (u, o) => ((headers = o.headers), res(404, {})), sleep: noSleep });
  assert.equal(r1, null);
  assert.equal(headers['x-api-key'], 'my-key');
  const r2 = await lookupByIsrc('X', 'k', { fetchImpl: async () => res(200, { bpm: null, key_alphanumeric: null }), sleep: noSleep });
  assert.equal(r2, null);
});

test('sonovault: bad key and exhausted credits throw distinct errors; burst limit retries once', async () => {
  await assert.rejects(lookupByIsrc('X', 'k', { fetchImpl: async () => res(401, {}), sleep: noSleep }), SonovaultAuthError);
  await assert.rejects(lookupByIsrc('X', 'k', { fetchImpl: async () => res(429, {}), sleep: noSleep }), SonovaultQuotaError);
  let n = 0;
  const waits = [];
  const fetchImpl = async () => (++n === 1 ? res(429, {}, { 'Retry-After': '2' }) : res(200, { bpm: 128, key_alphanumeric: '8A' }));
  const r = await lookupByIsrc('X', 'k', { fetchImpl, sleep: async (ms) => void waits.push(ms) });
  assert.equal(r.bpm, 128);
  assert.deepEqual(waits, [2000]);
});

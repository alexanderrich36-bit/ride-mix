import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGenerate, rangeToBounds, playlistName } from '../src/pipeline.js';
import { makeDemoLibrary, makeDemoServices } from '../src/demo.js';
import { createCache, memoryStorage } from '../src/cache.js';
import { defaultSettings } from '../src/store.js';

const MIN = 60000;
const NOW = Date.parse('2026-12-22T17:05:00');

function fixture(opts = {}) {
  const lib = makeDemoLibrary({ nowMs: NOW, ...opts });
  const services = makeDemoServices({ lib });
  return { lib, services, cache: createCache(memoryStorage()), settings: defaultSettings() };
}
const cycle = (over = {}) => ({ mode: 'cycle', zone: 2, durationMin: 60, source: 'liked', range: 'all', ...over });

test('demo library: realistic shape (long mixes, half-time readings, gaps in coverage)', () => {
  const { lib } = fixture({ count: 300 });
  assert.equal(lib.tracks.length, 300);
  assert.equal(new Set(lib.tracks.map((t) => t.id)).size, 300);
  assert.ok(lib.tracks.some((t) => t.durationMs > 12 * MIN), 'has DJ-mix length tracks');
  assert.ok([...lib.features.values()].some((f) => f.bpm < 70), 'has half-time readings');
  assert.ok(lib.sonoOnly.size > 0 && lib.nowhere.size > 0);
  const again = makeDemoLibrary({ nowMs: NOW });
  assert.deepEqual(again.tracks.map((t) => t.id), lib.tracks.map((t) => t.id)); // deterministic
});

test('range bounds', () => {
  assert.deepEqual(rangeToBounds('all', null, null, NOW), { sinceMs: 0, untilMs: Infinity });
  const r = rangeToBounds('3m', null, null, NOW);
  assert.ok(r.sinceMs < NOW && r.sinceMs > NOW - 100 * 86400000);
  const c = rangeToBounds('custom', '2026-01-01', '2026-01-31', NOW);
  assert.equal(c.sinceMs, Date.parse('2026-01-01'));
  assert.ok(c.untilMs >= Date.parse('2026-01-31') + 86399000);
});

test('playlist names are descriptive and unique per minute', () => {
  const d = new Date('2026-12-22T17:05:00');
  assert.equal(playlistName({ mode: 'cycle', zone: 2, durationMin: 60 }, d), 'Ride Mix · Z2 · 60 min · 22 Dec 17:05');
  assert.equal(playlistName({ mode: 'run', spm: 170, cadenceMode: 'both', durationMin: 45 }, d), 'Run Mix · 170 spm · 45 min · 22 Dec 17:05');
});

test('end to end (cycling): playlist is created, in planned order, inside the time window', async () => {
  const f = fixture();
  const out = await runGenerate({ ...f, params: cycle(), now: () => NOW });
  const created = f.services.created.get(out.playlist.id);
  assert.deepEqual(created.uris, out.plan.tracks.map((t) => t.uri)); // exact order
  assert.equal(out.playlist.orderOk, true);
  assert.ok(out.plan.totalMs >= 60 * MIN && out.plan.totalMs <= 65 * MIN, `${out.plan.totalMs / MIN} min`);
  assert.ok(out.plan.tracks.every((t) => t.durationMs <= 12 * MIN), 'no hour-long DJ mixes');
  assert.match(created.name, /^Ride Mix · Z2 · 60 min/);
  assert.match(created.description, /shuffle/i);
});

test('every run creates a NEW playlist and never touches an earlier one', async () => {
  const f = fixture();
  const a = await runGenerate({ ...f, params: cycle(), now: () => NOW, seed: 1 });
  const snapshot = [...f.services.created.get(a.playlist.id).uris];
  const b = await runGenerate({ ...f, params: cycle(), now: () => NOW, seed: 2 });
  assert.notEqual(a.playlist.id, b.playlist.id);
  assert.equal(f.services.created.size, 2);
  assert.deepEqual(f.services.created.get(a.playlist.id).uris, snapshot);
});

test('second run uses the cache: zero provider calls, fast (the under-30-second path)', async () => {
  const f = fixture({ count: 1900 }); // his library size
  let reccoCalls = 0;
  const origRecco = f.services.recco.fetchAudioFeatures;
  f.services.recco.fetchAudioFeatures = async (...a) => (reccoCalls++, origRecco(...a));
  const first = await runGenerate({ ...f, params: cycle(), now: () => NOW });
  assert.ok(reccoCalls > 0);
  assert.ok(first.stats.ms < 5000, `cold run took ${first.stats.ms} ms`);
  const calls = reccoCalls;
  const t0 = performance.now();
  const second = await runGenerate({ ...f, params: cycle({ zone: 4 }), now: () => NOW });
  assert.equal(reccoCalls, calls, 'no new lookups on the warm run');
  assert.equal(second.stats.cacheHits, second.stats.libraryCount);
  assert.ok(performance.now() - t0 < 3000);
});

test('fallback: tracks ReccoBeats lacks are resolved by Sonovault; tracks nobody has are skipped and reported', async () => {
  const f = fixture();
  const out = await runGenerate({ ...f, params: cycle(), now: () => NOW });
  assert.ok(out.stats.fromSono > 0, 'sonovault used');
  assert.ok(out.stats.unresolved > 0);
  assert.ok(out.warnings.some((w) => /no BPM data and were skipped/.test(w)));
  const sonoIds = [...f.lib.sonoOnly];
  assert.ok(sonoIds.some((id) => f.cache.get(id)?.src === 'sonovault'));
});

test('without a Sonovault key the fallback is skipped but nothing breaks', async () => {
  const f = fixture();
  const out = await runGenerate({ ...f, services: { ...f.services, sonovault: null }, params: cycle(), now: () => NOW });
  assert.equal(out.stats.fromSono, 0);
  assert.ok(out.playlist);
});

test('Sonovault running out of credits stops fallback lookups and warns', async () => {
  const f = fixture();
  let n = 0;
  const sonovault = { lookupByIsrc: async () => { if (++n > 2) throw new Error('Sonovault monthly credits used up'); return null; } };
  const out = await runGenerate({ ...f, services: { ...f.services, sonovault }, params: cycle(), now: () => NOW });
  assert.equal(n, 3);
  assert.ok(out.warnings.some((w) => /Fallback lookups stopped/.test(w)));
});

test('lookup outage: nothing is created without asking, and failures are NOT cached as permanent misses', async () => {
  const f = fixture();
  const recco = { fetchAudioFeatures: async (ids) => ({ features: new Map(), missing: ids, errors: ['ReccoBeats 503'] }) };
  const out = await runGenerate({ ...f, services: { ...f.services, recco }, params: cycle(), now: () => NOW });
  assert.equal(out.short, true);
  assert.equal(out.playlist, null);
  assert.equal(f.services.created.size, 0);
  assert.ok(out.warnings.some((w) => /lookups failed/.test(w)));
  assert.ok(out.warnings.some((w) => /no playlist was created yet/.test(w)));
  assert.equal(f.cache.stats().misses, 0, 'an outage must not poison the cache');
  // the user can still choose to create the short playlist
  const forced = await runGenerate({ ...f, services: { ...f.services, recco }, params: cycle(), now: () => NOW, allowShort: true });
  assert.ok(forced.playlist);
  assert.equal(f.services.created.size, 1);
});

test('date range narrows the library; a range with no songs gives a clear error', async () => {
  const f = fixture();
  const all = await runGenerate({ ...f, params: cycle(), dryRun: true, now: () => NOW });
  const recent = await runGenerate({ ...f, params: cycle({ range: '3m' }), dryRun: true, now: () => NOW });
  assert.ok(recent.stats.libraryCount < all.stats.libraryCount);
  await assert.rejects(runGenerate({ ...f, params: cycle({ range: 'custom', from: '2030-01-01', to: '2030-02-01' }), now: () => NOW }), /No tracks found/);
});

test('playlist as source, and dry run creates nothing', async () => {
  const f = fixture();
  const pl = f.lib.playlists[0];
  const out = await runGenerate({ ...f, params: cycle({ source: 'playlist', playlistId: pl.id, durationMin: 30 }), dryRun: true, now: () => NOW });
  assert.equal(out.playlist, null);
  assert.equal(f.services.created.size, 0);
  assert.ok(out.plan.tracks.every((t) => pl.ids.includes(t.id)));
});

test('running mode: cadence drives the tempo window and half-time tracks are accepted', async () => {
  const f = fixture({ count: 400 });
  const out = await runGenerate({ ...f, params: { mode: 'run', zone: 3, spm: 170, cadenceMode: 'both', durationMin: 45, source: 'liked', range: 'all' }, now: () => NOW });
  const windows = out.windowInfo;
  assert.ok(Array.isArray(windows) && windows.length === 2);
  assert.ok(out.plan.tracks.length >= 5);
  assert.match(f.services.created.get(out.playlist.id).name, /^Run Mix · 170 spm/);
});

test('a thin library widens the tempo window and tells you', async () => {
  const f = fixture({ count: 300 });
  const out = await runGenerate({ ...f, params: cycle({ zone: 5, durationMin: 30 }), dryRun: true, now: () => NOW });
  assert.ok(out.windowInfo.main.widened >= 0);
  if (out.windowInfo.main.widened) assert.ok(out.warnings.some((w) => /widened/.test(w)));
});

test('a playlist that comes back in a different order is flagged', async () => {
  const f = fixture();
  const orig = f.services.spotify.getPlaylistUris;
  f.services.spotify.getPlaylistUris = async (id) => (await orig(id)).reverse();
  const out = await runGenerate({ ...f, params: cycle(), now: () => NOW });
  assert.equal(out.playlist.orderOk, false);
  assert.ok(out.warnings.some((w) => /different order/.test(w)));
});

test('progress events cover each stage in order', async () => {
  const f = fixture();
  const stages = [];
  await runGenerate({ ...f, params: cycle(), now: () => NOW, onProgress: (p) => (stages.at(-1) !== p.stage ? stages.push(p.stage) : null) });
  assert.deepEqual(stages.filter((s, i) => stages.indexOf(s) === i), ['library', 'lookup', 'fallback', 'plan', 'sync']);
});

test('tempo honesty: 170 spm against a house-tempo library warns that few tracks are close', async () => {
  const f = fixture({ count: 400 });
  for (const [id, ft] of f.lib.features) if (ft.bpm > 160) f.lib.features.delete(id); // a house/melodic library has no drum & bass
  const out = await runGenerate({ ...f, params: { mode: 'run', zone: 3, spm: 170, cadenceMode: 'both', durationMin: 45, source: 'liked', range: 'all' }, dryRun: true, now: () => NOW });
  assert.ok(out.tempoFit.near / out.tempoFit.total < 0.6, JSON.stringify(out.tempoFit));
  assert.ok(out.warnings.some((w) => /close to the target tempo for 170 spm/.test(w)));
});

test('tempo honesty: cadence matching is clean when the library does have tracks there', async () => {
  const f = fixture({ count: 400 });
  const out = await runGenerate({ ...f, params: { mode: 'run', zone: 3, spm: 124, cadenceMode: 'match', durationMin: 45, source: 'liked', range: 'all' }, dryRun: true, now: () => NOW });
  assert.ok(out.tempoFit.near / out.tempoFit.total >= 0.8, JSON.stringify(out.tempoFit));
  assert.ok(!out.warnings.some((w) => /close to the target tempo/.test(w)));
});

test('cycling on the demo library stays mostly on target', async () => {
  const f = fixture({ count: 400 });
  const out = await runGenerate({ ...f, params: cycle({ zone: 3 }), dryRun: true, now: () => NOW });
  assert.ok(out.tempoFit.near / out.tempoFit.total >= 0.6, JSON.stringify(out.tempoFit));
});

test('a mix that is far off the target tempo is held back until the user confirms', async () => {
  const f = fixture({ count: 400 });
  for (const [id, ft] of f.lib.features) if (ft.bpm > 160) f.lib.features.delete(id);
  const params = { mode: 'run', zone: 3, spm: 170, cadenceMode: 'both', durationMin: 45, source: 'liked', range: 'all' };
  const held = await runGenerate({ ...f, params, now: () => NOW });
  assert.equal(held.short, true);
  assert.equal(held.playlist, null);
  assert.equal(f.services.created.size, 0);
  assert.ok(held.warnings.some((w) => /far from the target tempo/.test(w)));
  const forced = await runGenerate({ ...f, params, now: () => NOW, allowShort: true });
  assert.ok(forced.playlist);
  assert.equal(f.services.created.size, 1);
});

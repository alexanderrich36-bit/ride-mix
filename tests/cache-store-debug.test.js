import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache, memoryStorage } from '../src/cache.js';
import { defaultSettings, loadSettings, saveSettings, exportCode, importCode, setPath } from '../src/store.js';
import { createLogger, redact, buildReport, reportSettings } from '../src/debug.js';
import { readFileSync } from 'node:fs';

test('cache: set, get, flush, and reload from storage', () => {
  const storage = memoryStorage();
  const c = createCache(storage);
  c.set('a', { bpm: 124, camelot: '8A', energy: 0.5 });
  assert.equal(c.get('a').bpm, 124);
  assert.equal(c.get('missing'), null);
  assert.equal(c.flush(), true);
  const c2 = createCache(storage);
  assert.equal(c2.get('a').camelot, '8A');
  assert.equal(c2.stats().resolved, 1);
});

test('cache: misses are remembered, then retried after the TTL', () => {
  let t = 1000;
  const c = createCache(memoryStorage(), { missTtlMs: 5000, now: () => t });
  c.setMiss('x');
  assert.equal(c.get('x').miss, true);
  t += 6000;
  assert.equal(c.get('x'), null);
  assert.equal(c.stats().misses, 1);
  assert.equal(c.values().length, 0);
});

test('cache: a full storage does not crash, work continues from memory', () => {
  const storage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); }, removeItem: () => {} };
  const c = createCache(storage);
  c.set('a', { bpm: 120 });
  assert.equal(c.flush(), false);
  assert.equal(c.get('a').bpm, 120);
});

test('cache: corrupt storage is ignored and clear() empties it', () => {
  const storage = memoryStorage();
  storage.setItem('ridemix:v1:features', '{not json');
  const c = createCache(storage);
  assert.equal(c.stats().total, 0);
  c.set('a', { bpm: 1 });
  c.flush();
  c.clear();
  assert.equal(createCache(storage).stats().total, 0);
});

test('settings: defaults, partial stored values merge over defaults', () => {
  const storage = memoryStorage();
  assert.deepEqual(loadSettings(storage), defaultSettings());
  storage.setItem('ridemix:v1:settings', JSON.stringify({ maxHr: 185, last: { zone: 4 } }));
  const s = loadSettings(storage);
  assert.equal(s.maxHr, 185);
  assert.equal(s.last.zone, 4);
  assert.equal(s.last.durationMin, 60); // default survives
  assert.deepEqual(s.zoneBpm[2], [125, 131]);
  assert.equal(s.maxTrackMin, 12);
});

test('settings: save and load round trip; setPath handles nested fields', () => {
  const storage = memoryStorage();
  const s = defaultSettings();
  setPath(s, 'zoneBpm.3.0', 127);
  setPath(s, 'last.zone', 5);
  assert.equal(saveSettings(storage, s), true);
  const back = loadSettings(storage);
  assert.equal(back.zoneBpm[3][0], 127);
  assert.equal(back.last.zone, 5);
});

test('setup code: round trip, history stays local, junk is rejected', () => {
  const s = defaultSettings();
  s.maxHr = 183;
  s.sonovaultKey = 'sv_test_123';
  s.recentMixIds = ['a', 'b'];
  s.clientId = 'abc';
  const code = exportCode(s);
  assert.match(code, /^RM1:/);
  const back = importCode(code);
  assert.equal(back.maxHr, 183);
  assert.equal(back.sonovaultKey, 'sv_test_123');
  assert.equal(back.clientId, 'abc');
  assert.deepEqual(back.recentMixIds, []);
  assert.throws(() => importCode('hello'), /not a Ride Mix/);
  assert.throws(() => importCode('RM1:@@@'), /not a Ride Mix|damaged/);
  assert.throws(() => importCode('RM1:' + btoa('not json')), /damaged/);
});

test('debug: redaction hides keys and tokens but keeps useful context', () => {
  const r = redact({ sonovaultKey: 'secret123', accessToken: 'tok', clientId: 'public-id', maxHr: 180, nested: { api_key: 'k', ok: 1 } });
  assert.equal(r.sonovaultKey, '[redacted]');
  assert.equal(r.accessToken, '[redacted]');
  assert.equal(r.nested.api_key, '[redacted]');
  assert.equal(r.clientId, 'public-id');
  assert.equal(r.maxHr, 180);
  assert.equal(r.nested.ok, 1);
});

test('debug: log is a ring buffer and the report contains no secrets', () => {
  const log = createLogger(3);
  for (let i = 0; i < 5; i++) log.info(`m${i}`, { token: 'abc', i });
  assert.equal(log.entries().length, 3);
  assert.equal(log.entries()[0].msg, 'm2');
  const settings = { sonovaultKey: 'topsecret', maxHr: 181 };
  const report = buildReport({ version: '0.1.0', settings, logger: log, url: 'http://127.0.0.1:5500/?demo=1&code=zzz' });
  assert.ok(!report.includes('topsecret'));
  assert.ok(!report.includes('abc'));
  assert.ok(!report.includes('zzz'));
  const parsed = JSON.parse(report);
  assert.equal(parsed.version, '0.1.0');
  assert.equal(parsed.settings.maxHr, '[set, left out]'); // health numbers are left out on purpose
});

test('debug report: age, heart rates, manual zones and the Strava summary are left out, other settings stay', () => {
  const s = defaultSettings();
  Object.assign(s, { age: 43, maxHr: 187, restingHr: 49, hrMethod: 'karvonen', clientId: 'public-id', sonovaultKey: 'topsecret' });
  s.manualZones = [[100, 110], [111, 120], [121, 130], [131, 140], [141, 150]];
  s.strava = { counts: { rides: 777, runs: 5, other: 0 }, maxHrEstimate: 191 };
  const r = JSON.parse(buildReport({ version: 't', settings: s, logger: createLogger() })).settings;
  for (const k of ['age', 'maxHr', 'restingHr', 'manualZones']) assert.equal(r[k], '[set, left out]', k);
  assert.equal(r.strava, '[imported, left out]');
  // still useful for debugging
  assert.equal(r.hrMethod, 'karvonen');
  assert.equal(r.clientId, 'public-id');
  assert.deepEqual(r.zoneBpm[2], [125, 131]);
  assert.equal(r.sonovaultKey, '[redacted]');
  // unset values stay visibly unset, so "no max heart rate" bugs can still be seen
  const blank = reportSettings(defaultSettings());
  assert.equal(blank.maxHr, null);
  assert.equal(blank.strava, null);
  // and the original settings object is not changed by building a report
  assert.equal(s.maxHr, 187);
});

// ---- setup code import: nothing pasted is trusted -------------------------------------------------
const codeFrom = (obj) => 'RM1:' + Buffer.from(typeof obj === 'string' ? obj : JSON.stringify(obj)).toString('base64');
const HOSTILE = '"><img src=x onerror=alert(1)>';

test('setup code: a code made from default settings imports back unchanged', () => {
  assert.deepEqual(importCode(exportCode(defaultSettings())), defaultSettings());
});

test('setup code: hostile or wrong-typed numbers are replaced by defaults, never kept', () => {
  const s = importCode(
    codeFrom({
      age: 'abc',
      maxHr: HOSTILE,
      restingHr: 9999,
      maxTrackMin: '60', // a string, not a number
      zoneBpm: { 1: [HOSTILE, 130], 2: [126, 132], 3: [140, 130] /* low above high */, 4: 'x' },
      warmBpm: [HOSTILE, HOSTILE],
      manualZones: [[HOSTILE, 120], [100, 'x'], ['', 130], [101, 102], [103, 104]],
      last: { mode: 'swim', zone: 9, durationMin: 99999, range: HOSTILE, from: 'javascript:alert(1)', to: '2026-12-31', spmOverride: HOSTILE, pace: 'fast', cycleSpeed: -5, cadenceMode: HOSTILE },
    }),
  );
  const d = defaultSettings();
  assert.equal(s.age, null);
  assert.equal(s.maxHr, null);
  assert.equal(s.restingHr, null);
  assert.equal(s.maxTrackMin, d.maxTrackMin);
  assert.deepEqual(s.zoneBpm[1], d.zoneBpm[1]);
  assert.deepEqual(s.zoneBpm[2], [126, 132]); // a good value in the same object survives
  assert.deepEqual(s.zoneBpm[3], d.zoneBpm[3]);
  assert.deepEqual(s.zoneBpm[4], d.zoneBpm[4]);
  assert.deepEqual(s.warmBpm, d.warmBpm);
  assert.deepEqual(s.manualZones[0], ['', 120]); // blanks are allowed, junk becomes blank
  assert.deepEqual(s.manualZones[1], [100, '']);
  assert.equal(s.last.mode, 'cycle');
  assert.equal(s.last.zone, 2);
  assert.equal(s.last.durationMin, 60);
  assert.equal(s.last.range, '12m');
  assert.equal(s.last.from, null);
  assert.equal(s.last.to, '2026-12-31');
  assert.equal(s.last.spmOverride, null);
  assert.equal(s.last.pace, d.last.pace);
  assert.equal(s.last.cycleSpeed, d.last.cycleSpeed);
  assert.equal(s.last.cadenceMode, 'both');
  // nothing hostile survives anywhere in the numbers and choices
  const json = JSON.stringify(s);
  assert.ok(!json.includes('<') && !json.includes('onerror'), json);
});

test('setup code: good values are kept, numbers are rounded, and text is length-limited', () => {
  const s = importCode(codeFrom({ age: 41, maxHr: 185.6, hrMethod: 'karvonen', restingHr: 52, appearance: 'light', typeface: 'condensed', clientId: 'x'.repeat(500), last: { mode: 'run', zone: 4, durationMin: 95, range: 'custom', from: '2026-01-02', cadenceMode: 'half' } }));
  assert.equal(s.maxHr, 186);
  assert.equal(s.age, 41);
  assert.equal(s.hrMethod, 'karvonen');
  assert.equal(s.appearance, 'light');
  assert.equal(s.typeface, 'condensed');
  assert.equal(s.clientId.length, 200);
  assert.deepEqual([s.last.mode, s.last.zone, s.last.durationMin, s.last.range, s.last.from, s.last.cadenceMode], ['run', 4, 95, 'custom', '2026-01-02', 'half']);
});

test('setup code: unknown fields are dropped and __proto__ cannot change anything', () => {
  const s = importCode(codeFrom('{"evil":"<b>","__proto__":{"polluted":true},"last":{"__proto__":{"polluted":true},"extra":1}}'));
  assert.equal(s.evil, undefined);
  assert.equal(s.last.extra, undefined);
  assert.equal(s.polluted, undefined);
  assert.equal({}.polluted, undefined);
  assert.equal(Object.getPrototypeOf(s), Object.prototype);
});

test('setup code: history is never imported, and a code that is not an object is damaged', () => {
  assert.deepEqual(importCode(codeFrom({ recentMixIds: ['a'] })).recentMixIds, []);
  for (const bad of ['[1,2]', 'null', '42', '"text"']) assert.throws(() => importCode(codeFrom(bad)), /damaged/, bad);
});

test('setup code: the Strava summary keeps real numbers and loses anything else', () => {
  const good = { counts: { rides: 3, runs: 4, other: 1 }, maxHrEstimate: 188, medianRideMin: 75, medianRunMin: 42, medianRunPace: 5.6, cadenceModel: { a: 120, b: 3.2, source: 'strava', n: 14 }, hrModel: { a: 60, b: 12, n: 20, r2: 0.4, xmin: 9, xmax: 14 }, importedAt: 1767000000000 };
  const kept = importCode(codeFrom({ strava: good })).strava;
  assert.deepEqual(kept.counts, good.counts);
  assert.equal(kept.maxHrEstimate, 188);
  assert.deepEqual(kept.cadenceModel, good.cadenceModel);
  assert.deepEqual(kept.hrModel, good.hrModel);
  assert.equal(kept.rideHrModel, null);
  const bad = importCode(codeFrom({ strava: { counts: { rides: HOSTILE }, maxHrEstimate: HOSTILE, medianRunPace: '5', cadenceModel: { a: HOSTILE, b: 3 }, hrModel: { a: 1, b: 1e9 }, extra: HOSTILE } })).strava;
  assert.equal(bad.counts.rides, 0);
  assert.equal(bad.maxHrEstimate, null);
  assert.equal(bad.medianRunPace, null);
  assert.equal(bad.cadenceModel, null);
  assert.equal(bad.hrModel, null);
  assert.equal(bad.extra, undefined);
  assert.equal(importCode(codeFrom({ strava: 'yes' })).strava, null);
});

test('settings form: app.js prints every setting value through esc()', () => {
  // app.js only draws, so guard the pattern that caused the risk: a raw setting inside value="..."
  const src = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const raw = src.match(/value="\$\{(?!esc\()(?:s|l|m)[.[][^}]*\}"/g);
  assert.equal(raw, null, `unescaped values: ${raw}`);
});

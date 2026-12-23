import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCache, memoryStorage } from '../src/cache.js';
import { defaultSettings, loadSettings, saveSettings, exportCode, importCode, setPath } from '../src/store.js';
import { createLogger, redact, buildReport } from '../src/debug.js';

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
  assert.ok(report.includes('"maxHr": 181'));
  const parsed = JSON.parse(report);
  assert.equal(parsed.version, '0.1.0');
});

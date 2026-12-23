import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePace, spmFromPace, cadenceWindows, effectiveBpm, windowDistance } from '../src/cadence.js';
import { estimateMaxHr, hrZones, zoneForHr, fitWindow, DEFAULT_ZONE_BPM } from '../src/zones.js';

test('pace parsing', () => {
  assert.equal(parsePace('5:30'), 5.5);
  assert.equal(parsePace('6'), 6);
  assert.equal(parsePace(4.75), 4.75);
  assert.equal(parsePace('abc'), null);
  assert.equal(parsePace(''), null);
});

test('steps per minute from pace and stride', () => {
  // 5:30/km = 181.8 m/min; stride 1.0 m -> 182 spm
  assert.equal(spmFromPace(5.5, 1.0), 182);
  assert.equal(spmFromPace(6, 1.0), 167);
  assert.equal(spmFromPace(0, 1), null);
  assert.equal(spmFromPace(5, 0), null);
});

test('cadence windows: 1:1, half-time, both', () => {
  const both = cadenceWindows(170, { mode: 'both' });
  assert.equal(both.length, 2);
  assert.ok(both[0].lo <= 170 && both[0].hi >= 170);
  assert.ok(both[1].lo <= 85 && both[1].hi >= 85);
  assert.equal(cadenceWindows(170, { mode: 'match' }).length, 1);
  const half = cadenceWindows(170, { mode: 'half' });
  assert.equal(half.length, 1);
  assert.ok(half[0].lo <= 85 && half[0].hi >= 85);
});

test('half-time matching: an 85 BPM song matches 170 spm', () => {
  const w = cadenceWindows(170, { mode: 'both' });
  const half = effectiveBpm(85, w);
  assert.equal(half.dist, 0);
  assert.equal(half.factor, 1); // already inside the half-time window, no folding needed
  const direct = effectiveBpm(170, w);
  assert.equal(direct.dist, 0);
  assert.equal(direct.factor, 1);
  assert.equal(direct.cost, 0);
});

test('analyser half/double errors are folded back, with a small penalty', () => {
  const w = [{ lo: 125, hi: 131 }];
  const doubled = effectiveBpm(64, w);
  assert.equal(doubled.factor, 2);
  assert.equal(doubled.bpm, 128);
  assert.ok(doubled.cost > 0 && doubled.cost < 1);
  const halved = effectiveBpm(256, w);
  assert.equal(halved.factor, 0.5);
  assert.equal(effectiveBpm(128, w).cost, 0); // direct match wins
  assert.equal(windowDistance(120, w[0]), 5);
});

test('max HR estimate and zones', () => {
  assert.equal(estimateMaxHr(40), 180);
  assert.equal(estimateMaxHr(0), null);
  const z = hrZones({ maxHr: 190 });
  assert.equal(z.length, 5);
  assert.deepEqual([z[1].lo, z[1].hi], [114, 133]);
  assert.equal(z[4].hi, 190);
  assert.equal(hrZones({}), null);
});

test('Karvonen uses resting HR; falls back without it', () => {
  const k = hrZones({ maxHr: 190, restingHr: 50, method: 'karvonen' });
  assert.deepEqual([k[1].lo, k[1].hi], [134, 148]);
  const fallback = hrZones({ maxHr: 190, method: 'karvonen' });
  assert.deepEqual([fallback[1].lo, fallback[1].hi], [114, 133]);
});

test('manual zones pass through unchanged (copied from Strava/Garmin)', () => {
  const manual = [[100, 120], [121, 140], [141, 155], [156, 170], [171, 190]];
  const z = hrZones({ method: 'manual', manual });
  assert.deepEqual([z[2].lo, z[2].hi], [141, 155]);
  assert.equal(zoneForHr(z, 150), 3);
  assert.equal(zoneForHr(z, 200), 5);
  assert.equal(zoneForHr(z, 50), null);
});

test('default zone windows sit inside the sourced 125-140 band, ascending', () => {
  for (const z of [1, 2, 3, 4, 5]) {
    const [lo, hi] = DEFAULT_ZONE_BPM[z];
    assert.ok(lo >= 125 && hi <= 140, `zone ${z}`);
  }
  assert.ok(DEFAULT_ZONE_BPM[5][0] >= DEFAULT_ZONE_BPM[3][0]);
});

test('fitWindow widens only as far as needed', () => {
  const bpms = Array(5).fill(120);
  const f = fitWindow([125, 131], bpms, { minTracks: 3, maxWiden: 12 });
  assert.equal(f.lo, 120);
  assert.equal(f.widened, 5);
  assert.equal(f.count, 5);
  const enough = fitWindow([125, 131], Array(20).fill(128), { minTracks: 12 });
  assert.equal(enough.widened, 0);
  const capped = fitWindow([125, 131], [60], { minTracks: 12, maxWiden: 3 });
  assert.equal(capped.widened, 3);
});

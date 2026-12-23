import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planPlaylist, profileLevel, ZONE_ENERGY } from '../src/planner.js';
import { cadenceWindows } from '../src/cadence.js';
import { makePool } from './helpers.js';

const RAMP = { type: 'ramp', warm: { lo: 115, hi: 124 }, main: { lo: 128, hi: 135 } };
const MIN = 60000;

test('profile: warm-up ramps up, main holds, cool-down ramps down', () => {
  assert.equal(profileLevel(0), 0);
  assert.equal(profileLevel(0.15), 1);
  assert.equal(profileLevel(0.5), 1);
  assert.equal(profileLevel(0.8), 1);
  assert.equal(profileLevel(1), 0);
  assert.ok(profileLevel(0.07) > 0 && profileLevel(0.07) < 1);
  assert.ok(profileLevel(0.9) > 0 && profileLevel(0.9) < 1);
});

test('length lands between target and target + 5 min for common durations and seeds', () => {
  const pool = makePool(160);
  for (const durationMin of [30, 45, 60, 90]) {
    for (const seed of [1, 2, 3]) {
      const plan = planPlaylist(pool, { durationMin, zone: 3, bpm: RAMP, seed });
      assert.ok(plan.totalMs >= durationMin * MIN, `${durationMin}m seed ${seed}: ${plan.totalMs / MIN}`);
      assert.ok(plan.totalMs <= (durationMin + 5) * MIN, `${durationMin}m seed ${seed}: ${plan.totalMs / MIN}`);
      assert.equal(plan.withinWindow, true);
    }
  }
});

test('no duplicate tracks, and tracks over the cap are excluded', () => {
  const pool = makePool(120);
  pool.push({ ...pool[0], id: 'mix', uri: 'spotify:track:mix', durationMs: 60 * MIN, name: 'Hour long DJ mix' });
  const plan = planPlaylist(pool, { durationMin: 60, zone: 2, bpm: RAMP, maxTrackMin: 12 });
  const ids = plan.tracks.map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(!ids.includes('mix'));
  assert.ok(plan.tracks.every((t) => t.durationMs <= 12 * MIN));
});

test('same seed gives the same mix; a different seed gives a different one', () => {
  const pool = makePool(150);
  const a = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed: 5 }).tracks.map((t) => t.id);
  const b = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed: 5 }).tracks.map((t) => t.id);
  const c = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed: 6 }).tracks.map((t) => t.id);
  assert.deepEqual(a, b);
  assert.notDeepEqual(a, c);
});

test('harmonic flow: most transitions follow the DJ rules when the library allows', () => {
  const pool = makePool(200);
  for (const seed of [1, 2, 3]) {
    const plan = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed });
    const t = plan.transitions;
    const total = t.same + t.smooth + t.boost + t.clash + t.unknown;
    const good = t.same + t.smooth + t.boost;
    assert.ok(good / total >= 0.8, `seed ${seed}: ${JSON.stringify(t)}`);
  }
});

test('energy arc: peak section is higher than the opening and the closing', () => {
  const pool = makePool(300);
  const plan = planPlaylist(pool, { durationMin: 90, zone: 4, bpm: RAMP, seed: 2 });
  const total = plan.totalMs;
  const avg = (xs) => xs.reduce((s, x) => s + x.ep, 0) / xs.length;
  const open = plan.tracks.filter((t) => t.startMs < total * 0.12);
  const peak = plan.tracks.filter((t) => t.startMs > total * 0.3 && t.startMs < total * 0.7);
  const close = plan.tracks.filter((t) => t.startMs > total * 0.9);
  assert.ok(open.length && peak.length && close.length);
  assert.ok(avg(peak) > avg(open) + 0.15, `peak ${avg(peak)} open ${avg(open)}`);
  assert.ok(avg(peak) > avg(close) + 0.1, `peak ${avg(peak)} close ${avg(close)}`);
});

test('higher zone picks higher-energy music than a lower zone', () => {
  const pool = makePool(300);
  const mean = (plan) => plan.tracks.reduce((s, t) => s + t.ep, 0) / plan.tracks.length;
  const z1 = planPlaylist(pool, { durationMin: 60, zone: 1, bpm: RAMP, seed: 1 });
  const z5 = planPlaylist(pool, { durationMin: 60, zone: 5, bpm: RAMP, seed: 1 });
  assert.ok(ZONE_ENERGY[5] > ZONE_ENERGY[1]);
  assert.ok(mean(z5) > mean(z1) + 0.15, `z5 ${mean(z5)} z1 ${mean(z1)}`);
});

test('main section tracks sit inside the BPM window', () => {
  const pool = makePool(300);
  const plan = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed: 1 });
  const main = plan.tracks.filter((t) => t.startMs > plan.totalMs * 0.2 && t.startMs < plan.totalMs * 0.7);
  const inside = main.filter((t) => t.ebpm >= RAMP.main.lo - 3 && t.ebpm <= RAMP.main.hi + 3);
  assert.ok(inside.length / main.length >= 0.8, `${inside.length}/${main.length}`);
});

test('running mode: cadence windows incl. half-time are respected', () => {
  const pool = makePool(300, { bpmLo: 80, bpmHi: 175 });
  const windows = cadenceWindows(170, { mode: 'both' });
  const plan = planPlaylist(pool, { durationMin: 45, zone: 2, bpm: { type: 'fixed', windows }, seed: 1 });
  const ok = plan.tracks.filter((t) => windows.some((w) => t.ebpm >= w.lo - 1 && t.ebpm <= w.hi + 1));
  assert.ok(ok.length / plan.tracks.length >= 0.8, `${ok.length}/${plan.tracks.length}`);
});

test('avoids back-to-back tracks by the same artist where it can', () => {
  const pool = makePool(200);
  const plan = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed: 1 });
  let same = 0;
  for (let i = 1; i < plan.tracks.length; i++) if (plan.tracks[i].artists === plan.tracks[i - 1].artists) same++;
  assert.ok(same <= 1, `${same} same-artist neighbours`);
});

test('recent-mix tracks are avoided when there is a choice', () => {
  const pool = makePool(200).map((t, i) => ({ ...t, avoid: i % 2 === 0 }));
  const plan = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP, seed: 1 });
  const avoided = plan.tracks.filter((t) => t.avoid).length;
  assert.ok(avoided / plan.tracks.length <= 0.25, `${avoided}/${plan.tracks.length}`);
});

test('too small a pool: returns what exists and warns', () => {
  const pool = makePool(4);
  const plan = planPlaylist(pool, { durationMin: 60, zone: 2, bpm: RAMP });
  assert.ok(plan.tracks.length > 0);
  assert.equal(plan.withinWindow, false);
  assert.ok(plan.warnings.some((w) => /usable music|usable tracks/.test(w)));
});

test('empty or BPM-less pool: empty plan with a clear warning', () => {
  assert.equal(planPlaylist([], { durationMin: 60, zone: 2, bpm: RAMP }).tracks.length, 0);
  const noBpm = makePool(10).map((t) => ({ ...t, bpm: null }));
  const plan = planPlaylist(noBpm, { durationMin: 60, zone: 2, bpm: RAMP });
  assert.equal(plan.tracks.length, 0);
  assert.match(plan.warnings[0], /No tracks with BPM/);
});

test('missing energy and missing key do not crash the planner', () => {
  const pool = makePool(80).map((t, i) => ({ ...t, energy: i % 3 ? t.energy : null, camelot: i % 4 ? t.camelot : null }));
  const plan = planPlaylist(pool, { durationMin: 45, zone: 3, bpm: RAMP });
  assert.ok(plan.tracks.length > 0);
});

test('performance: a 1,500 track pool plans in under 2.5 seconds', () => {
  const pool = makePool(1500);
  const t0 = performance.now();
  const plan = planPlaylist(pool, { durationMin: 60, zone: 3, bpm: RAMP });
  const ms = performance.now() - t0;
  assert.ok(plan.tracks.length > 0);
  assert.ok(ms < 2500, `took ${Math.round(ms)} ms`);
});

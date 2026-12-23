import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseCsv, parseStravaCsv, summarizeStrava, linfit, paceForHr, speedForHr } from '../src/strava.js';
import { cadenceFromPace, formatPace, DEFAULT_CADENCE_MODEL } from '../src/cadence.js';
import { readFileSync } from 'node:fs';
import { DIAL, DIAL_VIEW, dialHitBox, dialPointerAngle, valueToAngle, angleToValue, polar, arcPath, springStep, springDone } from '../src/ui-kit.js';
import { playlistName } from '../src/pipeline.js';
import { defaultSettings, exportCode, importCode } from '../src/store.js';

// A synthetic export in the shape Strava uses (column names unverified against a real file).
// Real exports repeat some names (Elapsed Time, Distance), so we repeat them too.
const HEADER = 'Activity ID,Activity Date,Activity Name,Activity Type,Elapsed Time,Distance,Max Heart Rate,Elapsed Time,Moving Time,Distance,Max Speed,Average Speed,Average Cadence,Average Heart Rate';
function row(id, date, type, secs, km, maxHr, avgKmh, cad, avgHr) {
  return `${id},"${date}","Morning, ""fast"" one",${type},${secs},${km},${maxHr},${secs},${secs},${km * 1000},${(avgKmh / 3.6) * 1.2},${avgKmh / 3.6},${cad},${avgHr}`;
}
function makeExport() {
  const lines = [HEADER];
  // 20 runs: speed 9..14 km/h, cadence stored as strides (half of steps), HR rises with speed
  for (let i = 0; i < 20; i++) {
    const kmh = 9 + (i % 10) * 0.5;
    const steps = 130 + 3.4 * kmh;
    lines.push(row(100 + i, 'Oct 9, 2026, 3:53:00 PM', 'Run', 3000 + i * 30, (kmh * 50) / 60, 168 + (i % 6), kmh, steps / 2, 100 + 5 * kmh));
  }
  // 15 rides: 24..34 km/h, 60..90 minutes
  for (let i = 0; i < 15; i++) {
    const kmh = 24 + (i % 6) * 2;
    lines.push(row(200 + i, 'Oct 12, 2026, 7:00:00 AM', i % 3 ? 'Ride' : 'Virtual Ride', (60 + (i % 4) * 10) * 60, (kmh * (60 + (i % 4) * 10)) / 60, 176 + (i % 5), kmh, 88, 95 + 2.5 * kmh));
  }
  lines.push(row(300, 'Oct 13, 2026', 'Yoga', 1800, 0, 90, 0, 0, 80));
  return lines.join('\r\n');
}
const NOW = Date.parse('2026-12-22');

test('csv: quotes, doubled quotes and commas inside fields', () => {
  const rows = parseCsv('a,b\n"x, y","say ""hi"""\n');
  assert.deepEqual(rows, [['a', 'b'], ['x, y', 'say "hi"']]);
});

test('strava: parses rides and runs, ignores other sports, doubles running strides to steps', () => {
  const acts = parseStravaCsv(makeExport());
  assert.equal(acts.filter((a) => a.kind === 'run').length, 20);
  assert.equal(acts.filter((a) => a.kind === 'ride').length, 15);
  assert.equal(acts.filter((a) => a.kind === 'other').length, 1);
  const run = acts.find((a) => a.kind === 'run');
  assert.ok(run.cadence > 150 && run.cadence < 190, `cadence ${run.cadence}`); // steps, not strides
  assert.ok(Math.abs(run.speedKmh - 9) < 0.01);
  assert.ok(run.minutes > 49);
});

test('strava: missing columns and empty input do not crash', () => {
  assert.deepEqual(parseStravaCsv(''), []);
  assert.deepEqual(parseStravaCsv('Foo,Bar\n1,2'), []);
  const thin = parseStravaCsv('Activity Type,Moving Time\nRun,1800\nRide,3600');
  assert.equal(thin.length, 2);
  assert.equal(thin[0].cadence, null);
});

test('strava summary: counts, max heart rate, usual lengths', () => {
  const s = summarizeStrava(parseStravaCsv(makeExport()), { now: NOW });
  assert.equal(s.counts.runs, 20);
  assert.equal(s.counts.rides, 15);
  assert.ok(s.maxHrEstimate >= 170 && s.maxHrEstimate <= 182, `max ${s.maxHrEstimate}`);
  assert.ok(s.medianRideMin >= 60 && s.medianRideMin <= 90);
  assert.ok(s.medianRunMin >= 49 && s.medianRunMin <= 55);
});

test('strava summary: recovers the cadence line and the heart rate lines it was generated from', () => {
  const s = summarizeStrava(parseStravaCsv(makeExport()), { now: NOW });
  assert.ok(s.cadenceModel && s.cadenceModel.source === 'strava');
  assert.ok(Math.abs(s.cadenceModel.b - 3.4) < 0.3, `slope ${s.cadenceModel.b}`);
  assert.ok(Math.abs(cadenceFromPace(60 / 12, s.cadenceModel) - (130 + 3.4 * 12)) <= 2);
  assert.ok(s.hrModel && Math.abs(s.hrModel.b - 5) < 0.3);
  // pace at 150 bpm: HR = 100 + 5 * kmh  ->  10 km/h  ->  6:00 per km
  assert.ok(Math.abs(paceForHr(s.hrModel, 150) - 6) < 0.15);
  assert.ok(s.rideHrModel && Math.abs(speedForHr(s.rideHrModel, 95 + 2.5 * 30) - 30) < 1.5);
});

test('strava summary: suggestions never extrapolate beyond the speeds actually ridden or run', () => {
  const s = summarizeStrava(parseStravaCsv(makeExport()), { now: NOW });
  assert.equal(paceForHr(s.hrModel, 110), null); // the model would say 2 km/h
  assert.equal(paceForHr(s.hrModel, 190), null); // far faster than any run in the data
  assert.equal(speedForHr(s.rideHrModel, 100), null);
  assert.equal(speedForHr(s.rideHrModel, 210), null); // 46 km/h, well past the fastest ride
  assert.ok(speedForHr(s.rideHrModel, 190) > 0); // 38 km/h is inside the 15% margin
  assert.ok(paceForHr(s.hrModel, 150) > 0);
  assert.ok(s.hrModel.xmin >= 9 && s.hrModel.xmax <= 13.6);
});

test('strava summary: too little data gives no model rather than a bad one', () => {
  const few = makeExport().split('\r\n').slice(0, 6).join('\r\n');
  const s = summarizeStrava(parseStravaCsv(few), { now: NOW });
  assert.equal(s.cadenceModel, null);
  assert.equal(s.hrModel, null);
  assert.equal(paceForHr(null, 150), null);
  assert.equal(speedForHr(null, 150), null);
});

test('linfit finds a line and rejects a flat x', () => {
  const f = linfit([1, 2, 3, 4], [3, 5, 7, 9]);
  assert.ok(Math.abs(f.b - 2) < 1e-9 && Math.abs(f.a - 1) < 1e-9 && f.r2 > 0.999);
  assert.equal(linfit([2, 2, 2], [1, 2, 3]), null);
});

test('cadence from pace: sensible defaults, clamped, and per-runner models win', () => {
  assert.equal(DEFAULT_CADENCE_MODEL.source, 'default');
  const c530 = cadenceFromPace(5.5);
  assert.ok(c530 >= 160 && c530 <= 172, `5:30 -> ${c530}`);
  assert.ok(cadenceFromPace(4.5) > cadenceFromPace(6.5)); // faster pace, higher cadence
  assert.equal(cadenceFromPace(0), null);
  assert.equal(cadenceFromPace(5.5, { a: 100, b: 5 }), Math.round(100 + 5 * (60 / 5.5)));
  assert.ok(cadenceFromPace(1) <= 210 && cadenceFromPace(30) >= 120);
});

test('format pace', () => {
  assert.equal(formatPace(5.5), '5:30');
  assert.equal(formatPace(5 + 59.7 / 60), '6:00'); // rounds up across the minute
  assert.equal(formatPace(4.25), '4:15');
  assert.equal(formatPace(0), '–');
});

test('running playlists are named by pace; old settings without pace still work', () => {
  const d = new Date('2026-12-22T17:05:00');
  assert.equal(playlistName({ mode: 'run', pace: 5.5, spm: 166, cadenceMode: 'both', durationMin: 45 }, d), 'Run Mix · 5:30/km · 45 min · 22 Dec 17:05');
  assert.equal(playlistName({ mode: 'run', spm: 170, cadenceMode: 'both', durationMin: 45 }, d), 'Run Mix · 170 spm · 45 min · 22 Dec 17:05');
});

test('new settings have defaults and survive the setup code', () => {
  const s = defaultSettings();
  assert.equal(s.last.pace, 5.5);
  assert.equal(s.last.cycleSpeed, 28);
  assert.equal(s.last.spmOverride, null);
  assert.equal(s.typeface, 'montserrat');
  assert.equal(s.strava, null);
  s.strava = { counts: { rides: 3 } };
  assert.equal(importCode(exportCode(s)).strava.counts.rides, 3);
});

test('dial maths: ends, snapping, and no jump across the gap', () => {
  assert.equal(valueToAngle(DIAL.min), 135);
  assert.equal(valueToAngle(DIAL.max), 405);
  assert.equal(valueToAngle(1000), 405);
  assert.equal(angleToValue(135), DIAL.min);
  assert.equal(angleToValue(405 % 360), DIAL.max); // 45 degrees
  assert.equal(angleToValue(270), 95); // top of the dial is the middle of the range
  assert.equal(angleToValue(271) % DIAL.step, 0);
  // finger crosses the bottom gap: from near max it must stay at max, not wrap to min
  assert.equal(angleToValue(100, 175), DIAL.max);
  assert.equal(angleToValue(80, 175), DIAL.max);
  assert.equal(angleToValue(100, 15), DIAL.min);
  // a fast swipe across the dial (not through the gap) is allowed to jump a long way
  assert.equal(angleToValue(180, 160), 40);
  assert.equal(angleToValue(0, 40), 150);
  for (let a = 0; a < 360; a += 7) {
    const v = angleToValue(a);
    assert.ok(v >= DIAL.min && v <= DIAL.max && v % DIAL.step === 0);
  }
});

test('dial geometry helpers', () => {
  const [x, y] = polar(100, 100, 50, 0);
  assert.ok(Math.abs(x - 150) < 1e-9 && Math.abs(y - 100) < 1e-9);
  const [x2, y2] = polar(100, 100, 50, 90);
  assert.ok(Math.abs(x2 - 100) < 1e-9 && Math.abs(y2 - 150) < 1e-9);
  assert.match(arcPath(100, 100, 50, 135, 405), /^M.*A50 50 0 1 1 /); // 270 degrees is a large arc
  assert.match(arcPath(100, 100, 50, 135, 200), /A50 50 0 0 1 /);
});

test('dial touch area stays inside the drawing, so it never covers the quick-length buttons below it', () => {
  const box = dialHitBox();
  assert.ok(box.x >= 0 && box.y >= 0, 'starts inside the box');
  assert.ok(box.x + box.width <= DIAL_VIEW.w, 'not wider than the box');
  assert.ok(box.y + box.height <= DIAL_VIEW.h, 'not taller than the box (the old circle spilled 44 units below)');
  // the arc itself (its two lowest points are its ends) plus the 17 unit knob must sit inside the box, or
  // the touch area would not cover the knob. The empty bottom of the full circle may pass the box edge.
  const lowest = Math.max(polar(DIAL_VIEW.c, DIAL_VIEW.c, DIAL_VIEW.r, DIAL.startDeg)[1], polar(DIAL_VIEW.c, DIAL_VIEW.c, DIAL_VIEW.r, DIAL.startDeg + DIAL.sweepDeg)[1]);
  assert.ok(lowest + 17 <= DIAL_VIEW.h, `arc ends at ${lowest}`);
  assert.ok(DIAL_VIEW.c - DIAL_VIEW.r - 17 >= 0 && DIAL_VIEW.c + DIAL_VIEW.r + 17 <= DIAL_VIEW.w);
  // app.js only draws, so guard the one line that caused the bug: the touch area must be the box, not a circle
  const src = readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  assert.match(src, /<rect class="dial-hit"/);
  assert.doesNotMatch(src, /<circle class="dial-hit"/);
});

test('dial pointer angle is measured from the gauge centre, not the middle of the box', () => {
  const rect = { left: 10, top: 20, width: 280, height: 236 }; // 1 unit = 1 pixel
  // three o'clock, level with the gauge centre (140, 140 in the drawing)
  assert.equal(dialPointerAngle(rect, 10 + 140 + 80, 20 + 140), 0);
  // straight above the gauge centre is -90 degrees, which angleToValue maps to the middle of the range
  assert.equal(dialPointerAngle(rect, 10 + 140, 20 + 40), -90);
  assert.equal(angleToValue(-90), 95);
  // the same spots on a dial drawn twice as big
  const big = { left: 0, top: 0, width: 560, height: 472 };
  assert.equal(dialPointerAngle(big, 280 + 160, 280), 0);
  assert.equal(dialPointerAngle(big, 280, 280 - 160), -90);
});

test('spring settles on its target, with a small overshoot', () => {
  let st = { x: 0, v: 0 };
  let peak = 0;
  let steps = 0;
  while (!springDone(st, 100) && steps < 2000) {
    st = springStep(st, 100, 1 / 60);
    peak = Math.max(peak, st.x);
    steps++;
  }
  assert.ok(springDone(st, 100), 'did not settle');
  assert.ok(steps < 240, `took ${steps} frames`); // about 4 seconds at most
  assert.ok(peak > 100 && peak < 110, `overshoot peak ${peak}`);
});

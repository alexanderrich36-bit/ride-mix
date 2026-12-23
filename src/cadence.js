/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: running cadence (steps per minute) is matched to music tempo directly, 1:1 or at half-time (85 BPM for 170 spm). Analysers often misread tempo by a factor of two, so effectiveBpm tries x1, x2 and x0.5 and keeps the best fit with a small penalty for folding.
 * CHANGE: tolerance (tol) controls how close counts as a match. Keep folding penalties small but non-zero so direct matches always win ties.
 */
// Running cadence and BPM-window matching. No DOM, pure functions.

// "5:30" -> 5.5 (minutes per km). Numbers pass through.
export function parsePace(input) {
  if (typeof input === 'number') return input > 0 ? input : null;
  const m = /^\s*(\d{1,2})(?::([0-5]?\d))?\s*$/.exec(String(input ?? ''));
  if (!m) return null;
  const mins = Number(m[1]) + (m[2] ? Number(m[2]) / 60 : 0);
  return mins > 0 ? mins : null;
}

// Steps per minute from pace (min/km) and stride length (metres).
export function spmFromPace(paceMinPerKm, strideM) {
  if (!(paceMinPerKm > 0) || !(strideM > 0)) return null;
  const metresPerMin = 1000 / paceMinPerKm;
  return Math.round(metresPerMin / strideM);
}

// mode: 'match' (music BPM = cadence), 'half' (music BPM = cadence / 2), 'both'
export function cadenceWindows(spm, { mode = 'both', tol = 3 } = {}) {
  const out = [];
  if (mode === 'match' || mode === 'both') out.push({ lo: spm - tol, hi: spm + tol, label: '1:1' });
  if (mode === 'half' || mode === 'both') {
    const half = spm / 2;
    const t = Math.max(1.5, tol / 2);
    out.push({ lo: half - t, hi: half + t, label: 'half-time' });
  }
  return out;
}

export function windowDistance(bpm, w) {
  if (bpm < w.lo) return w.lo - bpm;
  if (bpm > w.hi) return bpm - w.hi;
  return 0;
}

// Pick the reading of a track's BPM (as-is, doubled, or halved) that fits the windows best.
// Analysers often report half or double time, so a 64 BPM track may really be a 128 BPM track.
// Folded readings carry a small penalty so a direct match always wins a tie.
export function effectiveBpm(bpm, windows, { foldPenalty = 0.8 } = {}) {
  let best = null;
  for (const factor of [1, 2, 0.5]) {
    const b = bpm * factor;
    const penalty = factor === 1 ? 0 : foldPenalty;
    let dist = Infinity;
    for (const w of windows) dist = Math.min(dist, windowDistance(b, w));
    const cost = dist + penalty;
    if (!best || cost < best.cost) best = { bpm: b, factor, dist, cost };
  }
  return best;
}

// ---- pace and cadence ------------------------------------------------------------------------
// Runners think in pace and heart rate, not steps per minute. We estimate cadence from pace instead.
// WHY a straight line: across recreational runners, cadence rises slowly with speed (about 160 spm at
// 9 km/h up to about 180 at 15 km/h). Once a Strava export is imported, the line is refitted to the
// runner's own data (see src/strava.js), which is far more accurate than this default.
export const DEFAULT_CADENCE_MODEL = { a: 130, b: 3.33, source: 'default' }; // spm = a + b * speed_km_per_h

export function cadenceFromPace(paceMinPerKm, model = DEFAULT_CADENCE_MODEL) {
  if (!(paceMinPerKm > 0)) return null;
  const m = model || DEFAULT_CADENCE_MODEL;
  const kmh = 60 / paceMinPerKm;
  return Math.round(Math.min(210, Math.max(120, m.a + m.b * kmh)));
}

// 5.5 -> "5:30"
export function formatPace(minPerKm) {
  if (!(minPerKm > 0)) return '–';
  let m = Math.floor(minPerKm);
  let s = Math.round((minPerKm - m) * 60);
  if (s === 60) {
    m += 1;
    s = 0;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

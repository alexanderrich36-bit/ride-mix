/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: converts heart rate settings into five zones (standard %, Karvonen, or manual from Strava/Garmin) and holds the default music-tempo window for each zone. fitWindow widens a window when the library is thin there, so the app can still build a mix and says it did.
 * CHANGE: DEFAULT_ZONE_BPM are starting points inside a researched 125-140 BPM band, not measurements (see docs/DECISIONS.md).
 */
// Heart rate zones and the music-tempo windows that go with them.
//
// Evidence note: the sourced finding is one broad band (about 125-140 BPM suits exercise at
// roughly 40-90% of heart rate reserve, music not synced to movement; Karageorghis et al. review).
// The splits inside that band, and the warm-up range, are interpolations, not measurements.
// They are labelled "starting points" in the UI and editable.

import { effectiveBpm } from './cadence.js';

export const DEFAULT_ZONE_BPM = {
  1: [125, 131],
  2: [125, 131],
  3: [128, 135],
  4: [134, 140],
  5: [134, 140],
};
export const DEFAULT_WARM_BPM = [115, 124];

const BANDS = [
  [0.5, 0.6],
  [0.6, 0.7],
  [0.7, 0.8],
  [0.8, 0.9],
  [0.9, 1.0],
];

// Tanaka formula, a better fit than 220 - age.
export function estimateMaxHr(age) {
  if (!(age > 0)) return null;
  return Math.round(208 - 0.7 * age);
}

// method: 'percentMax' | 'karvonen' | 'manual'. manual is [[lo,hi] x5] copied from Strava/Garmin.
export function hrZones({ maxHr, restingHr = null, method = 'percentMax', manual = null }) {
  if (method === 'manual' && Array.isArray(manual) && manual.length === 5) {
    return manual.map(([lo, hi], i) => ({ zone: i + 1, lo, hi }));
  }
  if (!(maxHr > 0)) return null;
  const useKarvonen = method === 'karvonen' && restingHr > 0 && restingHr < maxHr;
  return BANDS.map(([p0, p1], i) => {
    const f = (p) => (useKarvonen ? Math.round(restingHr + p * (maxHr - restingHr)) : Math.round(maxHr * p));
    return { zone: i + 1, lo: f(p0), hi: f(p1) };
  });
}

export function zoneForHr(zones, hr) {
  if (!zones) return null;
  const hit = zones.find((z) => hr >= z.lo && hr <= z.hi);
  if (hit) return hit.zone;
  return hr > zones[zones.length - 1].hi ? zones.length : null;
}

// Widen [lo, hi] one BPM each side until at least `minTracks` tracks fit, up to `maxWiden`.
export function fitWindow(window, bpms, { minTracks = 12, maxWiden = 12 } = {}) {
  let [lo, hi] = window;
  let widened = 0;
  const count = () => {
    const w = [{ lo, hi }];
    let n = 0;
    for (const b of bpms) if (effectiveBpm(b, w).dist === 0) n++;
    return n;
  };
  let n = count();
  while (n < minTracks && widened < maxWiden) {
    lo -= 1;
    hi += 1;
    widened += 1;
    n = count();
  }
  return { lo, hi, widened, count: n };
}

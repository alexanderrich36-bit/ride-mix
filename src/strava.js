/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: turns a Strava data export (activities.csv) into a personal baseline: real max heart rate, usual
 *   ride and run lengths, the runner's own pace-to-cadence line, and the pace they run at each heart rate.
 *   All of it is computed in the browser from a file the user picks. Nothing is uploaded anywhere.
 * WHY THE EXPORT AND NOT THE STRAVA API: Strava's token exchange needs a client secret (so a server or
 *   proxy), and its API terms (2024, tightened 2026) restrict how API data may be processed. The export is
 *   the user's own data, needs no account linking and no server. See docs/DECISIONS.md.
 * UNVERIFIED: the exact column names in a real export. The parser looks columns up by name, tolerates
 *   duplicates and missing columns, and is tested on a synthetic file. Check it against a real activities.csv.
 * CHANGE: add a new column to read in parseStravaCsv; add a new statistic in summarizeStrava.
 */

// Minimal CSV parser: quoted fields, doubled quotes, newlines inside quotes.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQ = false;
      } else field += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

const RIDE = new Set(['ride', 'virtual ride', 'e-bike ride', 'mountain bike ride', 'gravel ride', 'ebike ride', 'handcycle']);
const RUN = new Set(['run', 'virtual run', 'trail run']);

const num = (v) => {
  if (v == null) return null;
  const n = parseFloat(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : null;
};

export function parseStravaCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) return [];
  const header = rows[0].map((h) => h.trim().toLowerCase());
  const idxs = (name) => header.flatMap((h, i) => (h === name.toLowerCase() ? [i] : []));
  const first = (r, name) => {
    for (const i of idxs(name)) {
      const v = num(r[i]);
      if (v != null) return v;
    }
    return null;
  };
  const cols = { type: idxs('activity type')[0], date: idxs('activity date')[0] };
  if (cols.type == null) return [];

  const out = [];
  for (const r of rows.slice(1)) {
    const type = (r[cols.type] || '').trim().toLowerCase();
    const kind = RIDE.has(type) ? 'ride' : RUN.has(type) ? 'run' : 'other';
    // Moving time in seconds. Prefer "Moving Time", else the largest "Elapsed Time" column.
    let secs = first(r, 'moving time');
    if (!(secs > 0)) secs = Math.max(0, ...idxs('elapsed time').map((i) => num(r[i]) || 0));
    // Distance appears twice in real exports (kilometres, then metres). Values above 500 are metres.
    let distKm = null;
    for (const i of idxs('distance')) {
      const v = num(r[i]);
      if (v != null && v > 0) distKm = v > 500 ? v / 1000 : v;
    }
    let speedKmh = null;
    const avgSpeed = first(r, 'average speed'); // metres per second
    if (avgSpeed > 0) speedKmh = avgSpeed * 3.6;
    else if (distKm > 0 && secs > 0) speedKmh = distKm / (secs / 3600);
    let cad = first(r, 'average cadence');
    // Strava stores running cadence as strides per minute (about 85). Runners think in steps (about 170).
    if (kind === 'run' && cad > 0 && cad < 135) cad *= 2;
    const date = cols.date != null ? Date.parse(r[cols.date]) : NaN;
    out.push({
      kind,
      type,
      date: Number.isFinite(date) ? date : null,
      minutes: secs > 0 ? secs / 60 : null,
      distKm,
      speedKmh,
      avgHr: first(r, 'average heart rate'),
      maxHr: first(r, 'max heart rate'),
      cadence: cad > 0 ? cad : null,
    });
  }
  return out;
}

export function linfit(xs, ys) {
  const n = xs.length;
  if (n < 2) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    sxx += (xs[i] - mx) ** 2;
    sxy += (xs[i] - mx) * (ys[i] - my);
    syy += (ys[i] - my) ** 2;
  }
  if (sxx === 0) return null;
  const b = sxy / sxx;
  const a = my - b * mx;
  return { a, b, r2: syy === 0 ? 0 : (sxy * sxy) / (sxx * syy), n };
}

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const percentile = (xs, p) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1) + 0.5))];
};

// Everything the app needs from the export, small enough to keep in localStorage.
export function summarizeStrava(activities, { now = Date.now(), minFit = 8 } = {}) {
  const rides = activities.filter((a) => a.kind === 'ride' && a.minutes > 10);
  const runs = activities.filter((a) => a.kind === 'run' && a.minutes > 10);
  const twoYears = now - 2 * 365 * 86400000;
  const recent = (xs) => {
    const r = xs.filter((a) => a.date != null && a.date >= twoYears);
    return r.length >= 5 ? r : xs;
  };

  const maxHrs = recent(activities.filter((a) => a.kind !== 'other')).map((a) => a.maxHr).filter((h) => h >= 120 && h <= 225);
  const maxHrEstimate = maxHrs.length >= 5 ? Math.round(percentile(maxHrs, 0.98)) : null;

  // pace-to-cadence line from runs with real cadence data and sensible speeds
  const cadRuns = runs.filter((a) => a.cadence >= 130 && a.cadence <= 220 && a.speedKmh >= 6 && a.speedKmh <= 22);
  let cadenceModel = null;
  if (cadRuns.length >= minFit) {
    const f = linfit(cadRuns.map((a) => a.speedKmh), cadRuns.map((a) => a.cadence));
    if (f && f.b >= 0 && f.b <= 8 && f.r2 >= 0.05) cadenceModel = { a: f.a, b: f.b, source: 'strava', n: f.n };
    else cadenceModel = { a: median(cadRuns.map((a) => a.cadence)) - 3.33 * median(cadRuns.map((a) => a.speedKmh)), b: 3.33, source: 'strava-median', n: cadRuns.length };
  }

  // heart rate as a function of running speed, to suggest "your usual pace at this heart rate"
  const hrRuns = runs.filter((a) => a.avgHr >= 90 && a.avgHr <= 210 && a.speedKmh >= 6 && a.speedKmh <= 22);
  let hrModel = null;
  if (hrRuns.length >= minFit) {
    const f = linfit(hrRuns.map((a) => a.speedKmh), hrRuns.map((a) => a.avgHr));
    if (f && f.b > 0.5 && f.r2 >= 0.1) hrModel = { a: f.a, b: f.b, n: f.n, r2: f.r2, xmin: percentile(hrRuns.map((r) => r.speedKmh), 0.05), xmax: percentile(hrRuns.map((r) => r.speedKmh), 0.95) };
  }

  // the same idea for rides: heart rate against speed, to suggest a speed for a chosen zone
  const hrRides = rides.filter((a) => a.avgHr >= 80 && a.avgHr <= 200 && a.speedKmh >= 10 && a.speedKmh <= 50);
  let rideHrModel = null;
  if (hrRides.length >= minFit) {
    const f = linfit(hrRides.map((a) => a.speedKmh), hrRides.map((a) => a.avgHr));
    if (f && f.b > 0.2 && f.r2 >= 0.1) rideHrModel = { a: f.a, b: f.b, n: f.n, r2: f.r2, xmin: percentile(hrRides.map((r) => r.speedKmh), 0.05), xmax: percentile(hrRides.map((r) => r.speedKmh), 0.95) };
  }

  const runSpeed = median(runs.map((a) => a.speedKmh).filter(Boolean));
  const rideSpeed = median(rides.map((a) => a.speedKmh).filter(Boolean));
  return {
    counts: { rides: rides.length, runs: runs.length, other: activities.length - rides.length - runs.length },
    maxHrEstimate,
    medianRideMin: rides.length ? Math.round(median(recent(rides).map((a) => a.minutes))) : null,
    medianRunMin: runs.length ? Math.round(median(recent(runs).map((a) => a.minutes))) : null,
    medianRunPace: runSpeed ? 60 / runSpeed : null,
    medianRideSpeed: rideSpeed || null,
    cadenceModel,
    hrModel,
    rideHrModel,
    importedAt: now,
  };
}

// Speed (km/h) a rider usually holds at a given average heart rate, from their own history.
export function speedForHr(model, hr) {
  if (!model || !(hr > 0)) return null;
  const kmh = (hr - model.a) / model.b;
  if (!(kmh > 5)) return null;
  if (model.xmin != null && (kmh < model.xmin * 0.85 || kmh > model.xmax * 1.15)) return null; // never extrapolate
  return Math.min(50, kmh);
}

// Pace (min/km) a runner usually holds at a given average heart rate, from their own history.
export function paceForHr(hrModel, hr) {
  if (!hrModel || !(hr > 0)) return null;
  const kmh = (hr - hrModel.a) / hrModel.b;
  if (!(kmh > 4)) return null;
  // Never extrapolate: only suggest speeds the runner has actually run (with a little margin).
  if (hrModel.xmin != null && (kmh < hrModel.xmin * 0.85 || kmh > hrModel.xmax * 1.15)) return null;
  const pace = 60 / kmh;
  return Math.min(10, Math.max(3, pace));
}

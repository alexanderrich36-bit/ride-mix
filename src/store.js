/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: user settings in localStorage, plus an export/import code to move setup between devices (localStorage is per device and per browser).
 * CHANGE: add new settings to defaultSettings(); merge() keeps old saved settings working when new fields appear.
 * IMPORT: a pasted setup code goes through cleanSettings(), which checks every field (see the comment above it).
 *   Add a check there for every new setting, or imports will silently reset it to its default.
 */
// Settings persistence plus the export/import code used to move setup between devices.

import { DEFAULT_ZONE_BPM, DEFAULT_WARM_BPM } from './zones.js';
import { DIAL } from './ui-kit.js';

const KEY = 'ridemix:v1:settings';

export function defaultSettings() {
  return {
    version: 1,
    setupDone: false,
    age: null,
    maxHr: null,
    restingHr: null,
    hrMethod: 'percentMax',
    manualZones: null,
    zoneBpm: JSON.parse(JSON.stringify(DEFAULT_ZONE_BPM)),
    warmBpm: [...DEFAULT_WARM_BPM],
    maxTrackMin: 12,
    clientId: '',
    sonovaultKey: '',
    appearance: 'dark', // 'dark' | 'light' | 'system'
    typeface: 'montserrat', // 'montserrat' | 'system' | 'condensed'
    strava: null, // summary computed from an imported Strava export (see src/strava.js)
    avoidRecentMixes: false,
    recentMixIds: [],
    last: {
      mode: 'cycle',
      zone: 2,
      durationMin: 60,
      source: 'liked',
      playlistId: null,
      range: '12m',
      from: null,
      to: null,
      spm: 170,
      pace: 5.5, // running target pace, minutes per km
      cycleSpeed: 28, // cycling target speed, km/h
      spmOverride: null, // set only when the user types a cadence by hand
      cadenceMode: 'both',
    },
  };
}

function merge(base, over) {
  if (!over || typeof over !== 'object') return base;
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const k of Object.keys(over)) {
    const b = base[k];
    if (b && typeof b === 'object' && !Array.isArray(b) && over[k] && typeof over[k] === 'object') out[k] = merge(b, over[k]);
    else out[k] = over[k];
  }
  return out;
}

export function loadSettings(storage) {
  try {
    const raw = storage.getItem(KEY);
    if (raw) return merge(defaultSettings(), JSON.parse(raw));
  } catch {
    /* fall through to defaults */
  }
  return defaultSettings();
}

export function saveSettings(storage, settings) {
  try {
    storage.setItem(KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

export function setPath(obj, path, value) {
  const parts = path.split('.');
  let o = obj;
  for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]];
  o[parts[parts.length - 1]] = value;
}

const toB64 = (s) => {
  const bytes = new TextEncoder().encode(s);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
};
const fromB64 = (s) => {
  const bin = atob(s);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
};

// Setup transfer code. Contains the Sonovault key if set, so treat it like a password.
export function exportCode(settings) {
  const { recentMixIds, ...rest } = settings; // history stays on the device
  return 'RM1:' + toB64(JSON.stringify(rest));
}

// ---- checking an imported setup code ------------------------------------------------------------------
// WHY: a setup code is pasted text, so nothing in it can be trusted. app.js prints settings values into
// HTML (form boxes, labels), so a bad value could break the page or inject markup. Instead of merging the
// pasted JSON as it is, we build a fresh settings object and copy across only the fields we know, only if
// they have the right type and a sensible range. Anything else falls back to the default for that field.
// This also drops unknown keys, including "__proto__". A bad field never blocks the import; it is replaced.
// CHANGE: when you add a setting to defaultSettings(), add its check to cleanSettings() below, and its
// test in tests/cache-store-debug.test.js. The allowed text values (RANGES etc.) must match the options in app.js.

const finite = (v) => typeof v === 'number' && Number.isFinite(v);
const int = (v, lo, hi, fb) => (finite(v) && v >= lo && v <= hi ? Math.round(v) : fb);
const dec = (v, lo, hi, fb) => (finite(v) && v >= lo && v <= hi ? v : fb);
const pick = (v, list, fb) => (list.includes(v) ? v : fb);
const bool = (v, fb) => (typeof v === 'boolean' ? v : fb);
const text = (v, max, fb = '') => (typeof v === 'string' ? v.slice(0, max).trim() : fb);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
// A [low, high] pair of whole numbers with low <= high, inside lo..hi.
const pair = (v, lo, hi, fb) => (Array.isArray(v) && v.length === 2 && finite(v[0]) && finite(v[1]) && v[0] >= lo && v[1] <= hi && v[0] <= v[1] ? [Math.round(v[0]), Math.round(v[1])] : fb);
const isoDay = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);

const RANGES = ['all', '3m', '6m', '12m', '24m', 'custom']; // same keys as RANGE_LABEL in app.js
const HR_METHODS = ['percentMax', 'karvonen', 'manual'];

// Manual heart rate zones: five [low, high] pairs. A box the user left blank is saved as '' (see app.js), so
// blanks are allowed; anything else must be a whole number.
function cleanManualZones(v) {
  if (!Array.isArray(v) || v.length !== 5) return null;
  const cell = (x) => (x === '' ? '' : int(x, 30, 250, ''));
  const rows = v.map((r) => (Array.isArray(r) && r.length === 2 ? [cell(r[0]), cell(r[1])] : ['', '']));
  return rows;
}

// A straight-line fit (a + b * x) from the Strava import. Null unless a and b are sane numbers.
function cleanFit(v, { bMax, withSpread }) {
  if (!isObj(v) || !finite(v.a) || !finite(v.b) || Math.abs(v.a) > 1000 || v.b < 0 || v.b > bMax) return null;
  const out = { a: v.a, b: v.b, n: int(v.n, 0, 1e6, 0) };
  if (withSpread) {
    out.r2 = dec(v.r2, 0, 1, 0);
    out.xmin = dec(v.xmin, 0, 200, null);
    out.xmax = dec(v.xmax, 0, 200, null);
  } else {
    out.source = pick(v.source, ['strava', 'strava-median'], 'strava');
  }
  return out;
}

// The Strava summary (see summarizeStrava in src/strava.js). Numbers only, every one range-checked.
function cleanStrava(v) {
  if (!isObj(v)) return null;
  const c = isObj(v.counts) ? v.counts : {};
  return {
    counts: { rides: int(c.rides, 0, 1e6, 0), runs: int(c.runs, 0, 1e6, 0), other: int(c.other, 0, 1e6, 0) },
    maxHrEstimate: dec(v.maxHrEstimate, 100, 230, null),
    medianRideMin: dec(v.medianRideMin, 0, 2000, null),
    medianRunMin: dec(v.medianRunMin, 0, 2000, null),
    medianRunPace: dec(v.medianRunPace, 1, 60, null),
    medianRideSpeed: dec(v.medianRideSpeed, 0, 120, null),
    cadenceModel: cleanFit(v.cadenceModel, { bMax: 10, withSpread: false }),
    hrModel: cleanFit(v.hrModel, { bMax: 100, withSpread: true }),
    rideHrModel: cleanFit(v.rideHrModel, { bMax: 100, withSpread: true }),
    importedAt: dec(v.importedAt, 0, 8.64e15, 0),
  };
}

export function cleanSettings(p) {
  const d = defaultSettings();
  if (!isObj(p)) return d;
  const l = isObj(p.last) ? p.last : {};
  const zoneBpm = {};
  for (let z = 1; z <= 5; z++) zoneBpm[z] = pair(isObj(p.zoneBpm) ? p.zoneBpm[z] : null, 40, 240, d.zoneBpm[z]);
  return {
    version: 1,
    setupDone: bool(p.setupDone, d.setupDone),
    age: int(p.age, 5, 120, null),
    maxHr: int(p.maxHr, 100, 230, null),
    restingHr: int(p.restingHr, 25, 130, null),
    hrMethod: pick(p.hrMethod, HR_METHODS, d.hrMethod),
    manualZones: cleanManualZones(p.manualZones),
    zoneBpm,
    warmBpm: pair(p.warmBpm, 40, 240, d.warmBpm),
    maxTrackMin: int(p.maxTrackMin, 3, 60, d.maxTrackMin),
    clientId: text(p.clientId, 200),
    sonovaultKey: text(p.sonovaultKey, 200),
    appearance: pick(p.appearance, ['dark', 'light', 'system'], d.appearance),
    typeface: pick(p.typeface, ['montserrat', 'system', 'condensed'], d.typeface),
    strava: cleanStrava(p.strava),
    avoidRecentMixes: bool(p.avoidRecentMixes, d.avoidRecentMixes),
    recentMixIds: [], // history stays on the device, never imported
    last: {
      mode: pick(l.mode, ['cycle', 'run'], d.last.mode),
      zone: int(l.zone, 1, 5, d.last.zone),
      durationMin: int(l.durationMin, DIAL.min, DIAL.max, d.last.durationMin),
      source: pick(l.source, ['liked', 'playlist'], d.last.source),
      playlistId: text(l.playlistId, 100, '') || null,
      range: pick(l.range, RANGES, d.last.range),
      from: isoDay(l.from),
      to: isoDay(l.to),
      spm: int(l.spm, 100, 240, d.last.spm),
      pace: dec(l.pace, 3, 15, d.last.pace),
      cycleSpeed: dec(l.cycleSpeed, 5, 80, d.last.cycleSpeed),
      spmOverride: int(l.spmOverride, 100, 220, null),
      cadenceMode: pick(l.cadenceMode, ['match', 'half', 'both'], d.last.cadenceMode),
    },
  };
}

export function importCode(code) {
  const m = /^\s*RM1:([A-Za-z0-9+/=]+)\s*$/.exec(code || '');
  if (!m) throw new Error('That is not a Ride Mix setup code.');
  let parsed;
  try {
    parsed = JSON.parse(fromB64(m[1]));
  } catch {
    throw new Error('The setup code is damaged.');
  }
  if (!isObj(parsed)) throw new Error('The setup code is damaged.');
  return cleanSettings(parsed);
}

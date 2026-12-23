/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: user settings in localStorage, plus an export/import code to move setup between devices (localStorage is per device and per browser).
 * CHANGE: add new settings to defaultSettings(); merge() keeps old saved settings working when new fields appear.
 */
// Settings persistence plus the export/import code used to move setup between devices.

import { DEFAULT_ZONE_BPM, DEFAULT_WARM_BPM } from './zones.js';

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

export function importCode(code) {
  const m = /^\s*RM1:([A-Za-z0-9+/=]+)\s*$/.exec(code || '');
  if (!m) throw new Error('That is not a Ride Mix setup code.');
  let parsed;
  try {
    parsed = JSON.parse(fromB64(m[1]));
  } catch {
    throw new Error('The setup code is damaged.');
  }
  return merge(defaultSettings(), parsed);
}

/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: a made-up library and fake services with the same interface as the real ones, so the UI and tests run with no accounts or network. Names are fictional. The library includes deliberate awkward cases: hour-long mixes, half-time readings, tracks missing from one or both sources.
 * CHANGE: keep the shapes identical to the real services, or the tests stop being meaningful.
 */
// Demo mode: a fake library and fake services that follow the same interfaces as the real ones,
// so the whole app runs with no accounts, keys, or network. Fictional names only.

import { camelotFromKey } from './camelot.js';
import { mulberry32, sleep } from './util.js';

const ADJ = ['Midnight', 'Slow', 'Glass', 'Northern', 'Paper', 'Velvet', 'Distant', 'Amber', 'Hollow', 'Static', 'Lunar', 'Faded', 'Open', 'Silent', 'Golden', 'Low'];
const NOUN = ['Signal', 'Horizon', 'Tide', 'Frequency', 'Orbit', 'Canyon', 'Bloom', 'Harbor', 'Echo', 'Drift', 'Atlas', 'Current', 'Ember', 'Mirage', 'Skyline', 'Static'];
const ARTISTS = ['Aurel Voss', 'Nine Lanterns', 'Kestrel & Moon', 'Halden', 'Mira Sol', 'Parallel Coast', 'Tove Lind', 'Echo Basin', 'Rue Valent', 'Oskar Wynn', 'Lowlight', 'North Arcade', 'Isa Marlow', 'Dune Theory'];

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const id22 = (rng) => {
  const c = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let s = '';
  for (let i = 0; i < 22; i++) s += c[Math.floor(rng() * c.length)];
  return s;
};

function bpmFor(rng) {
  const r = rng();
  if (r < 0.7) return 119 + rng() * 9; // house / melodic house core
  if (r < 0.8) return 128 + rng() * 7;
  if (r < 0.88) return 110 + rng() * 9;
  if (r < 0.94) return 62 + rng() * 4; // half-time readings
  if (r < 0.97) return 170 + rng() * 6; // drum & bass
  return 138 + rng() * 8;
}

export function makeDemoLibrary({ seed = 7, count = 300, nowMs = Date.now() } = {}) {
  const rng = mulberry32(seed);
  const tracks = [];
  const features = new Map();
  const sonoOnly = new Set();
  const nowhere = new Set();
  for (let i = 0; i < count; i++) {
    const id = id22(rng);
    const bpm = bpmFor(rng);
    const isMix = rng() < 0.03;
    const durationMs = isMix ? (45 + Math.floor(rng() * 30)) * 60000 : Math.round((3.2 + rng() * 5.3) * 60000);
    const key = Math.floor(rng() * 12);
    const mode = rng() < 0.45 ? 1 : 0;
    const base = bpm < 90 ? bpm * 2 : bpm;
    const energy = Math.min(0.98, Math.max(0.05, 0.3 + (base - 112) * 0.014 + (rng() - 0.5) * 0.35));
    const t = {
      id,
      uri: `spotify:track:${id}`,
      name: `${pick(rng, ADJ)} ${pick(rng, NOUN)}${isMix ? ' (Live Mix)' : rng() < 0.3 ? ' (Extended Mix)' : ''}`,
      artists: pick(rng, ARTISTS),
      durationMs,
      isrc: `DEMO${String(i).padStart(8, '0')}`,
      addedAt: new Date(nowMs - Math.floor(rng() * 730) * 86400000).toISOString(),
    };
    tracks.push(t);
    const roll = rng();
    const f = { id, bpm: Math.round(bpm * 1000) / 1000, key, mode, energy: Math.round(energy * 1000) / 1000, valence: rng() };
    if (roll < 0.04) {
      sonoOnly.add(id);
      features.set(id, { ...f, sonoOnly: true });
    } else if (roll < 0.07) {
      nowhere.add(id);
    } else {
      features.set(id, f);
    }
  }
  tracks.sort((a, b) => Date.parse(b.addedAt) - Date.parse(a.addedAt));
  const playlists = [
    { id: 'demo-pl-anj', name: 'Anjunadeep Favourites', owner: 'You', ids: tracks.slice(0, 90).map((t) => t.id) },
    { id: 'demo-pl-long', name: 'Long Rides', owner: 'You', ids: tracks.filter((_, i) => i % 3 === 0).map((t) => t.id) },
    { id: 'demo-pl-run', name: 'Running Cadence', owner: 'You', ids: tracks.filter((_, i) => i % 5 === 1).map((t) => t.id) },
  ];
  return { tracks, features, sonoOnly, nowhere, playlists };
}

export function makeDemoServices({ lib = makeDemoLibrary(), latency = 0 } = {}) {
  const delay = () => (latency ? sleep(latency) : Promise.resolve());
  const created = new Map();
  let n = 0;
  const byId = new Map(lib.tracks.map((t) => [t.id, t]));

  const spotify = {
    async getLikedTracks({ sinceMs = 0, untilMs = Infinity, onProgress } = {}) {
      await delay();
      const out = lib.tracks.filter((t) => {
        const a = Date.parse(t.addedAt);
        return a >= sinceMs && a <= untilMs;
      });
      onProgress?.(out.length, out.length);
      return out.map((t) => ({ ...t }));
    },
    async getMyPlaylists() {
      await delay();
      return lib.playlists.map((p) => ({ id: p.id, name: p.name, owner: p.owner, total: p.ids.length }));
    },
    async getPlaylistTracks(id, { onProgress } = {}) {
      await delay();
      const p = lib.playlists.find((x) => x.id === id);
      const out = (p ? p.ids : []).map((i) => ({ ...byId.get(i) }));
      onProgress?.(out.length, out.length);
      return out;
    },
    async createPlaylist({ name, description }) {
      await delay();
      const id = `demo-created-${++n}`;
      created.set(id, { name, description, uris: [] });
      return { id, url: `#${id}` };
    },
    async addItems(id, uris) {
      await delay();
      created.get(id).uris.push(...uris);
    },
    async getPlaylistUris(id) {
      await delay();
      return [...created.get(id).uris];
    },
  };

  const recco = {
    async fetchAudioFeatures(ids, { onProgress } = {}) {
      const features = new Map();
      const step = 40;
      for (let i = 0; i < ids.length; i += step) {
        await delay();
        for (const id of ids.slice(i, i + step)) {
          const f = lib.features.get(id);
          if (f && !f.sonoOnly) features.set(id, f);
        }
        onProgress?.(Math.min(i + step, ids.length), ids.length);
      }
      return { features, missing: ids.filter((id) => !features.has(id)), errors: [] };
    },
  };

  const isrcToId = new Map(lib.tracks.map((t) => [t.isrc, t.id]));
  const sonovault = {
    async lookupByIsrc(isrc) {
      await delay();
      const id = isrcToId.get(isrc);
      const f = id && lib.features.get(id);
      if (!f || !f.sonoOnly) return null;
      return { bpm: f.bpm, camelot: camelotFromKey(f.key, f.mode) };
    },
  };

  return { spotify, recco, sonovault, created, lib };
}

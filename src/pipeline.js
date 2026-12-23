/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: the whole Generate & Sync run with no DOM, so it can be tested end to end with fake services (tests/pipeline.test.js). The UI only calls runGenerate.
 * CHANGE: order of steps matters: library, lookups (cache first), pool, tempo windows, plan, honesty checks, create playlist, verify order. A short or off-tempo mix is held back until the user confirms.
 */
// The whole "Generate & Sync" run, free of any DOM so it can be tested end to end with fake services.
//
// services = {
//   spotify:   { getLikedTracks, getPlaylistTracks, createPlaylist, addItems, getPlaylistUris },
//   recco:     { fetchAudioFeatures(ids, { onProgress }) -> { features: Map, missing, errors } },
//   sonovault: { lookupByIsrc(isrc) -> { bpm, camelot } | null }   // optional
// }

import { camelotFromKey } from './camelot.js';
import { cadenceWindows, formatPace } from './cadence.js';
import { fitWindow } from './zones.js';
import { planPlaylist } from './planner.js';
import { formatStamp } from './util.js';

const RANGE_MONTHS = { '3m': 3, '6m': 6, '12m': 12, '24m': 24 };

export function rangeToBounds(range, from, to, nowMs) {
  if (range === 'all') return { sinceMs: 0, untilMs: Infinity };
  if (range === 'custom') {
    return {
      sinceMs: from ? Date.parse(from) : 0,
      untilMs: to ? Date.parse(to) + 86400000 - 1 : Infinity,
    };
  }
  const d = new Date(nowMs);
  d.setMonth(d.getMonth() - (RANGE_MONTHS[range] ?? 12));
  return { sinceMs: d.getTime(), untilMs: Infinity };
}

export function playlistName(params, nowDate) {
  const stamp = formatStamp(nowDate);
  if (params.mode === 'run') {
    const tag = params.pace > 0 ? `${formatPace(params.pace)}/km` : params.cadenceMode === 'half' ? `${params.spm / 2} bpm` : `${params.spm} spm`;
    return `Run Mix · ${tag} · ${params.durationMin} min · ${stamp}`;
  }
  return `Ride Mix · Z${params.zone} · ${params.durationMin} min · ${stamp}`;
}

export async function runGenerate({
  services,
  settings,
  params,
  cache,
  onProgress = () => {},
  logger = null,
  now = () => Date.now(),
  dryRun = false,
  seed = 1,
  sonovaultLimit = 120,
  allowShort = false,
}) {
  const t0 = now();
  const log = (m, d) => logger?.info(m, d);
  const stage = (name, detail = {}) => onProgress({ stage: name, ...detail });
  const warnings = [];

  // 1. Library
  stage('library');
  const { sinceMs, untilMs } = rangeToBounds(params.range, params.from, params.to, now());
  const raw =
    params.source === 'liked'
      ? await services.spotify.getLikedTracks({ sinceMs, untilMs, onProgress: (l, t) => stage('library', { loaded: l, total: t }) })
      : await services.spotify.getPlaylistTracks(params.playlistId, { onProgress: (l, t) => stage('library', { loaded: l, total: t }) });
  const seen = new Set();
  const library = raw.filter((t) => (seen.has(t.id) ? false : (seen.add(t.id), true)));
  log('library loaded', { count: library.length });
  if (!library.length) throw new Error('No tracks found for that source and date range.');

  // 2. BPM + key lookups (cache first)
  const need = library.filter((t) => !cache.get(t.id));
  const cacheHits = library.length - need.length;
  let fromRecco = 0;
  let fromSono = 0;
  if (need.length) {
    stage('lookup', { loaded: 0, total: need.length });
    const r = await services.recco.fetchAudioFeatures(
      need.map((t) => t.id),
      { onProgress: (l, t) => stage('lookup', { loaded: l, total: t }) },
    );
    for (const f of r.features.values()) {
      cache.set(f.id, { bpm: f.bpm, key: f.key, mode: f.mode, camelot: camelotFromKey(f.key, f.mode), energy: f.energy, src: 'recco' });
      fromRecco++;
    }
    if (r.errors.length) {
      warnings.push(`Some BPM lookups failed (${r.errors[0]}). Those tracks were skipped; try again in a minute.`);
      log('recco errors', r.errors);
    }
    const missing = need.filter((t) => !r.features.has(t.id));
    let credits = 0;
    let sonoStopped = false;
    if (services.sonovault) {
      stage('fallback', { loaded: 0, total: Math.min(missing.length, sonovaultLimit) });
      for (const t of missing) {
        if (sonoStopped || credits >= sonovaultLimit || !t.isrc) {
          if (r.errors.length === 0) cache.setMiss(t.id);
          continue;
        }
        try {
          credits++;
          const s = await services.sonovault.lookupByIsrc(t.isrc);
          if (s) {
            cache.set(t.id, { bpm: s.bpm, key: null, mode: null, camelot: s.camelot, energy: null, src: 'sonovault' });
            fromSono++;
          } else if (!r.errors.length) cache.setMiss(t.id); // never cache a miss that an outage may have caused
        } catch (e) {
          sonoStopped = true;
          warnings.push(`Fallback lookups stopped: ${e.message}.`);
          log('sonovault stopped', { message: e.message });
        }
        stage('fallback', { loaded: credits, total: Math.min(missing.length, sonovaultLimit) });
      }
    } else if (r.errors.length === 0) {
      for (const t of missing) cache.setMiss(t.id);
    }
    cache.flush();
  }

  // 3. Build the pool
  const recent = new Set(settings.recentMixIds || []);
  const pool = [];
  let unresolved = 0;
  for (const t of library) {
    const f = cache.get(t.id);
    if (!f || f.miss || !(f.bpm > 0)) {
      unresolved++;
      continue;
    }
    pool.push({ ...t, bpm: f.bpm, camelot: f.camelot, energy: f.energy, src: f.src, avoid: settings.avoidRecentMixes && recent.has(t.id) });
  }
  const maxMs = (settings.maxTrackMin ?? 12) * 60000;
  const tooLong = pool.filter((t) => t.durationMs > maxMs).length;
  if (unresolved) warnings.push(`${unresolved} track${unresolved > 1 ? 's' : ''} had no BPM data and were skipped.`);
  log('pool built', { pool: pool.length, unresolved, tooLong });

  // 4. Tempo windows
  stage('plan');
  const bpms = pool.filter((t) => t.durationMs <= maxMs).map((t) => t.bpm);
  let bpmPlan;
  let windowInfo;
  if (params.mode === 'run') {
    const base = cadenceWindows(params.spm, { mode: params.cadenceMode });
    const fitted = base.map((w) => {
      const f = fitWindow([w.lo, w.hi], bpms, { minTracks: 10, maxWiden: 4 });
      return { lo: f.lo, hi: f.hi, label: w.label, widened: f.widened };
    });
    bpmPlan = { type: 'fixed', windows: fitted };
    windowInfo = fitted;
    if (fitted.some((w) => w.widened)) warnings.push('Few tracks at that exact cadence, so the tempo window was widened slightly.');
  } else {
    const mainBase = settings.zoneBpm[params.zone];
    const main = fitWindow(mainBase, bpms, { minTracks: 12, maxWiden: 12 });
    const warm = fitWindow(settings.warmBpm, bpms, { minTracks: 4, maxWiden: 12 });
    bpmPlan = { type: 'ramp', warm: { lo: warm.lo, hi: warm.hi }, main: { lo: main.lo, hi: main.hi } };
    windowInfo = { main: { ...bpmPlan.main, base: mainBase, widened: main.widened, count: main.count }, warm: { ...bpmPlan.warm, widened: warm.widened } };
    if (main.widened) {
      warnings.push(`Only ${main.count} tracks at ${mainBase[0]}-${mainBase[1]} BPM, so the window was widened to ${main.lo}-${main.hi}.`);
    }
  }

  // 5. Plan
  const plan = planPlaylist(pool, {
    durationMin: params.durationMin,
    zone: params.zone,
    bpm: bpmPlan,
    maxTrackMin: settings.maxTrackMin,
    seed,
  });
  warnings.push(...plan.warnings);
  if (!plan.tracks.length) throw new Error(plan.warnings[0] || 'Could not build a playlist from this selection.');

  // How many chosen tracks are actually near the target tempo? Say so plainly when the library cannot deliver.
  const fitWins =
    bpmPlan.type === 'fixed'
      ? bpmPlan.windows
      : [{ lo: Math.min(bpmPlan.warm.lo, bpmPlan.main.lo), hi: Math.max(bpmPlan.warm.hi, bpmPlan.main.hi) }];
  const near = plan.tracks.filter((t) => fitWins.some((w) => t.ebpm >= w.lo - 4 && t.ebpm <= w.hi + 4)).length;
  const tempoFit = { near, total: plan.tracks.length };
  if (near / plan.tracks.length < 0.6) {
    const label = params.mode === 'run' ? `${params.spm} spm` : 'this zone';
    warnings.push(
      `Only ${near} of ${plan.tracks.length} tracks are close to the target tempo for ${label}. Your library has few tracks there, so the mix drifts from it.`,
    );
  }

  // 6. Create the playlist in Spotify (always a new one) and verify the order
  let playlist = null;
  const tooShort = plan.totalMs < plan.targetMs;
  const offTarget = near / plan.tracks.length < 0.3;
  const short = tooShort || offTarget; // 'short' = held back until the user confirms
  if (!dryRun && short && !allowShort) {
    // Do not leave a half-length or off-tempo playlist in his Spotify without asking first.
    warnings.push(
      tooShort
        ? `Only ${Math.round(plan.totalMs / 60000)} of ${params.durationMin} min available, so no playlist was created yet.`
        : 'Most of this mix is far from the target tempo, so no playlist was created yet.',
    );
  } else if (!dryRun) {
    stage('sync');
    const name = playlistName(params, new Date(now()));
    const description = `Made by Ride Mix. ${plan.tracks.length} tracks in planned order. Turn shuffle off; do not use Smart Reorder.`;
    const created = await services.spotify.createPlaylist({ name, description });
    const uris = plan.tracks.map((t) => t.uri);
    await services.spotify.addItems(created.id, uris);
    const back = await services.spotify.getPlaylistUris(created.id);
    let orderOk = back.length === uris.length && back.every((u, i) => u === uris[i]);
    if (!orderOk) warnings.push('Spotify returned the tracks in a different order than planned. Check the playlist before riding.');
    playlist = { id: created.id, url: created.url, name, orderOk };
    log('playlist created', { id: created.id, tracks: uris.length, orderOk });
  }

  return {
    plan,
    playlist,
    short,
    tempoFit,
    windowInfo,
    warnings,
    stats: {
      libraryCount: library.length,
      poolCount: pool.length,
      unresolved,
      tooLong,
      cacheHits,
      fromRecco,
      fromSono,
      ms: now() - t0,
    },
  };
}

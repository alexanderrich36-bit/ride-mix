/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: builds the actual playlist. Beam search (not greedy) so the last track can land the total inside target..target+5 minutes while keeping key flow and the energy arc. Scores are in localCost; lower is better.
 * CHANGE: weights live in localCost (tempo distance x1, energy x6, key x1.5, tempo jump x0.4, same artist 1.5, recent mix 2). "variety" adds noise so Different mix differs. Run tests/planner.test.js after any change.
 */
// Playlist planner: builds ONE continuous playlist with an energy arc, harmonic (Camelot) flow,
// and a total length between the target and target + 5 minutes. Uses a small beam search.
//
// pool track shape: { id, uri, name, artists, durationMs, bpm, camelot, energy|null, avoid?: bool }

import { camelotDistance, transitionKind } from './camelot.js';
import { effectiveBpm } from './cadence.js';
import { mulberry32 } from './util.js';

export const ZONE_ENERGY = { 1: 0.3, 2: 0.5, 3: 0.65, 4: 0.8, 5: 0.92 };
export const ENERGY_LOW = 0.12;
export const WARM_FRAC = 0.15;
export const COOL_START = 0.8;

const smooth = (x) => x * x * (3 - 2 * x);

// 0 at the start, ramps to 1 by the end of the warm-up, holds, then falls back to 0 for the cool-down.
export function profileLevel(f) {
  if (f <= 0) return 0;
  if (f < WARM_FRAC) return smooth(f / WARM_FRAC);
  if (f <= COOL_START) return 1;
  if (f >= 1) return 0;
  return smooth((1 - f) / (1 - COOL_START));
}

// bpm plan is either { type: 'ramp', warm: {lo,hi}, main: {lo,hi} } (cycling)
// or { type: 'fixed', windows: [{lo,hi}] } (running, cadence matching)
export function targetsAt(f, ctx) {
  const level = profileLevel(f);
  const energyT = ENERGY_LOW + level * (ctx.zoneEnergy - ENERGY_LOW);
  let windows;
  if (ctx.bpm.type === 'fixed') {
    windows = ctx.bpm.windows;
  } else {
    const { warm, main } = ctx.bpm;
    const wc = (warm.lo + warm.hi) / 2;
    const mc = (main.lo + main.hi) / 2;
    const c = wc + level * (mc - wc);
    const half = Math.max(2.5, (main.hi - main.lo) / 2);
    windows = [{ lo: c - half, hi: c + half }];
  }
  return { level, energyT, windows };
}

function prepare(pool, maxTrackMs) {
  const usable = pool.filter(
    (t) => Number.isFinite(t.bpm) && t.bpm > 0 && t.durationMs > 0 && t.durationMs <= maxTrackMs,
  );
  // Energy as a percentile inside the pool, so the arc works whatever scale the provider uses.
  const withE = usable.filter((t) => Number.isFinite(t.energy)).sort((a, b) => a.energy - b.energy);
  const rank = new Map();
  withE.forEach((t, i) => rank.set(t.id, withE.length > 1 ? i / (withE.length - 1) : 0.5));
  return usable.map((t) => ({ ...t, ep: rank.has(t.id) ? rank.get(t.id) : 0.5 }));
}

function localCost(c, prev, startMs, T, ctx) {
  const f = Math.min(1, (startMs + c.durationMs / 2) / T);
  const { windows, energyT } = targetsAt(f, ctx);
  const eb = effectiveBpm(c.bpm, windows);
  let cost = eb.cost;
  cost += Math.abs(c.ep - energyT) * 6;
  if (prev) {
    cost += camelotDistance(prev.track.camelot, c.camelot) * 1.5;
    cost += Math.max(0, Math.abs(eb.bpm - prev.ebpm) - 4) * 0.4;
    if (prev.track.artists && prev.track.artists === c.artists) cost += 1.5;
  }
  if (c.avoid) cost += 2;
  return { cost, ebpm: eb.bpm, factor: eb.factor, energyT };
}

function search(tracks, T, overshootMs, ctx, rng, { beamWidth, perStep, variety }) {
  let beam = [{ seq: [], elapsed: 0, cost: 0 }];
  const done = [];
  let bestPartial = null;
  for (let depth = 0; depth < 80 && beam.length; depth++) {
    const next = [];
    for (const st of beam) {
      const prev = st.seq[st.seq.length - 1] || null;
      const used = new Set(st.seq.map((s) => s.track.id));
      const cands = [];
      for (const c of tracks) {
        if (used.has(c.id)) continue;
        const end = st.elapsed + c.durationMs;
        if (end > T + overshootMs) continue;
        const lc = localCost(c, prev, st.elapsed, T, ctx);
        const jit = rng() * variety;
        cands.push({ c, lc, end, jit, score: lc.cost + jit });
      }
      cands.sort((a, b) => a.score - b.score);
      for (const { c, lc, end, jit } of cands.slice(0, perStep)) {
        const ns = {
          seq: [...st.seq, { track: c, startMs: st.elapsed, ebpm: lc.ebpm, factor: lc.factor, energyT: lc.energyT }],
          elapsed: end,
          cost: st.cost + lc.cost + jit,
        };
        if (end >= T) done.push(ns);
        else next.push(ns);
      }
    }
    for (const s of next) if (!bestPartial || s.elapsed > bestPartial.elapsed) bestPartial = s;
    next.sort((a, b) => a.cost / a.elapsed - b.cost / b.elapsed);
    beam = next.slice(0, beamWidth);
  }
  return { done, bestPartial };
}

export function planPlaylist(pool, p) {
  const T = p.durationMin * 60000;
  const rng = mulberry32(p.seed ?? 1);
  const maxTrackMs = (p.maxTrackMin ?? 12) * 60000;
  const overshootMs = p.overshootMs ?? 5 * 60000;
  const warnings = [];
  const tracks = prepare(pool, maxTrackMs);
  const ctx = { zoneEnergy: ZONE_ENERGY[p.zone] ?? 0.5, bpm: p.bpm };
  const opts = { beamWidth: p.beamWidth ?? 8, perStep: p.perStep ?? 14, variety: p.variety ?? 1.5 };

  const empty = {
    tracks: [],
    totalMs: 0,
    targetMs: T,
    withinWindow: false,
    transitions: { same: 0, smooth: 0, boost: 0, clash: 0, unknown: 0 },
    warnings,
  };
  if (!tracks.length) {
    warnings.push('No tracks with BPM data in this selection.');
    return empty;
  }
  if (tracks.length < 8) warnings.push(`Only ${tracks.length} usable tracks, so the mix may repeat feel or fall short.`);

  let { done, bestPartial } = search(tracks, T, overshootMs, ctx, rng, opts);
  let relaxed = false;
  if (!done.length) {
    ({ done, bestPartial } = search(tracks, T, Infinity, ctx, rng, opts));
    relaxed = done.length > 0;
  }

  let best = null;
  if (done.length) {
    let bestScore = Infinity;
    for (const s of done) {
      const score = s.cost / (s.elapsed / 60000) + ((s.elapsed - T) / 60000) * 0.1;
      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }
    if (relaxed) warnings.push('Could not land inside the +5 minute window with this selection; the mix runs longer.');
  } else if (bestPartial) {
    best = bestPartial;
    warnings.push(
      `This selection only has ${Math.round(best.elapsed / 60000)} min of usable music, short of the ${p.durationMin} min target.`,
    );
  }
  if (!best) return empty;

  const out = best.seq.map((s, i) => ({
    ...s.track,
    startMs: s.startMs,
    ebpm: s.ebpm,
    factor: s.factor,
    energyT: s.energyT,
    transition: i === 0 ? null : transitionKind(best.seq[i - 1].track.camelot, s.track.camelot),
  }));
  const transitions = { same: 0, smooth: 0, boost: 0, clash: 0, unknown: 0 };
  for (const t of out) if (t.transition) transitions[t.transition]++;
  const folded = out.filter((t) => t.factor !== 1).length;
  if (folded) warnings.push(`${folded} track${folded > 1 ? 's' : ''} read at double or half tempo to fit the target.`);
  if (transitions.clash) warnings.push(`${transitions.clash} key clash${transitions.clash > 1 ? 'es' : ''} (the library had no closer match).`);

  return {
    tracks: out,
    totalMs: best.elapsed,
    targetMs: T,
    withinWindow: best.elapsed >= T && best.elapsed <= T + overshootMs,
    transitions,
    warnings,
  };
}

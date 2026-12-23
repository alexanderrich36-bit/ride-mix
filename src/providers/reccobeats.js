/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: primary tempo/key/energy source. Needs no key, allows browser requests, accepts Spotify IDs. Retries on 429, splits a chunk on 400, and reports errors without throwing so one bad chunk does not lose the rest.
 * CHANGE: chunk size and concurrency are arguments. Real-library results are in docs/DECISIONS.md.
 * TRUST: tempo is reliable (matched Spotify's analysis on 18 of 18 tracks). KEY AND MODE ARE OFTEN WRONG
 *   (compatible with Spotify's key on only 9 of 16 tracks), so do not present them as verified. See
 *   "Key accuracy and the planned Sonovault relay" in docs/DECISIONS.md.
 */
// ReccoBeats audio features: keyless, browser-friendly, accepts Spotify track IDs.
// Verified live (Dec 2026) on about 1,300 tracks: returns tempo, key (pitch class 0-11), mode, energy.
// Batches of 40 IDs work with no rate limiting seen. Coverage was 70% of a whole library but 29% of recent
// likes. A track it does not know comes back as HTTP 200 with nothing for that ID, not as an error.
// Chunk size is a setting; a 400/414 splits the chunk.

import { sleep as defaultSleep } from '../util.js';

export const RECCO_BASE = 'https://api.reccobeats.com/v1';

export function spotifyIdFromHref(href) {
  const m = /track\/([A-Za-z0-9]{22})/.exec(href || '');
  return m ? m[1] : null;
}

export function normalizeFeature(item) {
  const id = spotifyIdFromHref(item?.href);
  if (!id || !(item.tempo > 0)) return null;
  return {
    id,
    bpm: item.tempo,
    key: Number.isInteger(item.key) && item.key >= 0 ? item.key : null,
    mode: item.mode === 0 || item.mode === 1 ? item.mode : null,
    energy: typeof item.energy === 'number' ? item.energy : null,
    valence: typeof item.valence === 'number' ? item.valence : null,
  };
}

async function fetchChunk(ids, ctx, attempt = 0) {
  const url = `${RECCO_BASE}/audio-features?ids=${ids.join(',')}`;
  let res;
  try {
    res = await ctx.fetchImpl(url, { signal: ctx.signal, headers: { Accept: 'application/json' } });
  } catch (e) {
    if (attempt < 2 && !ctx.signal?.aborted) {
      await ctx.sleep(500 * 2 ** attempt);
      return fetchChunk(ids, ctx, attempt + 1);
    }
    throw e;
  }
  if (res.status === 429) {
    if (attempt < 4) {
      const ra = Number(res.headers.get('retry-after'));
      await ctx.sleep(ra > 0 ? Math.min(ra * 1000, 20000) : 1500 * 2 ** attempt);
      return fetchChunk(ids, ctx, attempt + 1);
    }
    throw new Error('ReccoBeats rate limit');
  }
  if ((res.status === 400 || res.status === 414 || res.status === 422) && ids.length > 1) {
    const mid = Math.ceil(ids.length / 2);
    const a = await fetchChunk(ids.slice(0, mid), ctx);
    const b = await fetchChunk(ids.slice(mid), ctx);
    return a.concat(b);
  }
  if (res.status >= 500 && attempt < 2) {
    await ctx.sleep(800 * 2 ** attempt);
    return fetchChunk(ids, ctx, attempt + 1);
  }
  if (!res.ok) throw new Error(`ReccoBeats ${res.status}`);
  const body = await res.json();
  return (body.content ?? []).map(normalizeFeature).filter(Boolean);
}

// Returns { features: Map(id -> feature), missing: [ids], errors: [messages] }
export async function fetchAudioFeatures(
  ids,
  { fetchImpl = (...a) => globalThis.fetch(...a), chunk = 40, concurrency = 3, sleep = defaultSleep, onProgress, signal } = {},
) {
  const features = new Map();
  const errors = [];
  const chunks = [];
  for (let i = 0; i < ids.length; i += chunk) chunks.push(ids.slice(i, i + chunk));
  let next = 0;
  let doneCount = 0;
  const ctx = { fetchImpl, sleep, signal };
  const worker = async () => {
    while (next < chunks.length) {
      const mine = chunks[next++];
      try {
        for (const f of await fetchChunk(mine, ctx)) features.set(f.id, f);
      } catch (e) {
        errors.push(e.message);
      }
      doneCount += mine.length;
      onProgress?.(Math.min(doneCount, ids.length), ids.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, chunks.length) }, worker));
  return { features, missing: ids.filter((id) => !features.has(id)), errors };
}

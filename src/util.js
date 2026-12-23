/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: tiny shared helpers (seeded random, time formatting). Seeded random matters: the same seed gives the same mix, which makes tests reliable and lets "Different mix" vary on purpose.
 * CHANGE: add generic helpers here only. Anything about music belongs in its own module.
 */
// Small shared helpers. No DOM access, so everything here runs in Node tests too.

export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

const pad = (n) => String(n).padStart(2, '0');

export function fmtDuration(ms) {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h ? `${h}:${pad(m)}:${pad(sec)}` : `${m}:${pad(sec)}`;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "22 Dec 17:05"
export function formatStamp(d) {
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

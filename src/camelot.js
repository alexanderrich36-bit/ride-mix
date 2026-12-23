/*
 * HANDOFF NOTES (for the next person or LLM)
 * WHY: DJs mix by musical key using the Camelot wheel. Tracks whose keys are neighbours blend without clashing. This module converts a key (pitch class + major/minor, as ReccoBeats reports it) to a Camelot code and scores how well two codes mix.
 * CHANGE: to make key matching stricter or looser, edit camelotDistance. The planner multiplies this cost, so check tests/camelot.test.js and tests/planner.test.js after.
 */
// Camelot wheel helpers. Pitch class 0 = C, 1 = C#/Db ... 11 = B. mode 1 = major, 0 = minor.

const MAJOR = ['8B', '3B', '10B', '5B', '12B', '7B', '2B', '9B', '4B', '11B', '6B', '1B'];
const MINOR = ['5A', '12A', '7A', '2A', '9A', '4A', '11A', '6A', '1A', '8A', '3A', '10A'];

export const UNKNOWN_COST = 3;

export function camelotFromKey(pitchClass, mode) {
  if (!Number.isInteger(pitchClass) || pitchClass < 0 || pitchClass > 11) return null;
  if (mode === 1) return MAJOR[pitchClass];
  if (mode === 0) return MINOR[pitchClass];
  return null;
}

export function parseCamelot(code) {
  const m = /^\s*(\d{1,2})\s*([ABab])\s*$/.exec(String(code ?? ''));
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n > 12) return null;
  return { n, letter: m[2].toUpperCase() };
}

export function normalizeCamelot(code) {
  const p = parseCamelot(code);
  return p ? `${p.n}${p.letter}` : null;
}

// Cost of moving from key a to key b. Lower is smoother.
//   0  same key
//   1  +/-1 on the wheel (same letter) or relative major/minor (same number, A<->B)
//   2  +/-2 on the wheel: an "energy boost", acceptable
//   4+ everything else (clash)
export function camelotDistance(a, b) {
  const pa = parseCamelot(a);
  const pb = parseCamelot(b);
  if (!pa || !pb) return UNKNOWN_COST;
  const raw = Math.abs(pa.n - pb.n);
  const d = Math.min(raw, 12 - raw);
  if (pa.letter === pb.letter) {
    if (d <= 2) return d;
    return 3 + d;
  }
  if (d === 0) return 1;
  if (d === 1) return 4;
  return 5 + d;
}

// 'same' | 'smooth' | 'boost' | 'clash' | 'unknown'
export function transitionKind(a, b) {
  if (!parseCamelot(a) || !parseCamelot(b)) return 'unknown';
  const c = camelotDistance(a, b);
  if (c === 0) return 'same';
  if (c === 1) return 'smooth';
  if (c === 2) return 'boost';
  return 'clash';
}

// Keys that mix cleanly with `code`: same, +/-1, relative.
export function neighbors(code) {
  const p = parseCamelot(code);
  if (!p) return [];
  const wrap = (n) => ((n - 1 + 12) % 12) + 1;
  const other = p.letter === 'A' ? 'B' : 'A';
  return [`${p.n}${p.letter}`, `${wrap(p.n + 1)}${p.letter}`, `${wrap(p.n - 1)}${p.letter}`, `${p.n}${other}`];
}

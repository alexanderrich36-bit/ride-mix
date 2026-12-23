import { test } from 'node:test';
import assert from 'node:assert/strict';
import { camelotFromKey, camelotDistance, transitionKind, neighbors, parseCamelot, normalizeCamelot } from '../src/camelot.js';

test('pitch class + mode map to the right Camelot codes', () => {
  assert.equal(camelotFromKey(0, 1), '8B'); // C major
  assert.equal(camelotFromKey(9, 0), '8A'); // A minor (relative of C major)
  assert.equal(camelotFromKey(7, 1), '9B'); // G major
  assert.equal(camelotFromKey(2, 0), '7A'); // D minor
  assert.equal(camelotFromKey(6, 1), '2B'); // F# major
  assert.equal(camelotFromKey(1, 0), '12A'); // C# minor
  assert.equal(camelotFromKey(-1, 1), null);
  assert.equal(camelotFromKey(3, null), null);
});

test('all 24 keys are distinct and relative major/minor pairs share a number', () => {
  const all = new Set();
  for (let pc = 0; pc < 12; pc++) for (const m of [0, 1]) all.add(camelotFromKey(pc, m));
  assert.equal(all.size, 24);
  // relative minor of a major key is 3 semitones below
  for (let pc = 0; pc < 12; pc++) {
    const major = parseCamelot(camelotFromKey(pc, 1));
    const minor = parseCamelot(camelotFromKey((pc + 9) % 12, 0));
    assert.equal(major.n, minor.n);
  }
});

test('parse and normalize', () => {
  assert.deepEqual(parseCamelot(' 8a '), { n: 8, letter: 'A' });
  assert.equal(normalizeCamelot('10b'), '10B');
  assert.equal(parseCamelot('13A'), null);
  assert.equal(parseCamelot('0B'), null);
  assert.equal(parseCamelot(null), null);
});

test('DJ rules: same, +/-1, relative are smooth; +/-2 is a boost; others clash', () => {
  assert.equal(transitionKind('8A', '8A'), 'same');
  assert.equal(transitionKind('8A', '9A'), 'smooth');
  assert.equal(transitionKind('8A', '7A'), 'smooth');
  assert.equal(transitionKind('8A', '8B'), 'smooth');
  assert.equal(transitionKind('8A', '10A'), 'boost');
  assert.equal(transitionKind('8A', '3A'), 'clash');
  assert.equal(transitionKind('8A', '9B'), 'clash'); // diagonal
  assert.equal(transitionKind('8A', null), 'unknown');
});

test('the wheel wraps: 12 and 1 are neighbours', () => {
  assert.equal(transitionKind('12A', '1A'), 'smooth');
  assert.equal(transitionKind('1B', '12B'), 'smooth');
  assert.equal(transitionKind('12A', '2A'), 'boost');
  assert.ok(neighbors('1A').includes('12A'));
  assert.ok(neighbors('12B').includes('1B'));
  assert.deepEqual(new Set(neighbors('8A')), new Set(['8A', '9A', '7A', '8B']));
});

test('distance is symmetric and ordered sensibly', () => {
  const codes = [];
  for (let n = 1; n <= 12; n++) codes.push(`${n}A`, `${n}B`);
  for (const a of codes) for (const b of codes) assert.equal(camelotDistance(a, b), camelotDistance(b, a));
  assert.ok(camelotDistance('8A', '8A') < camelotDistance('8A', '9A'));
  assert.ok(camelotDistance('8A', '9A') <= camelotDistance('8A', '10A'));
  assert.ok(camelotDistance('8A', '10A') < camelotDistance('8A', '2A'));
});

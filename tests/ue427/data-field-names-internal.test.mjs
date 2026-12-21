import test from 'node:test';
import assert from 'node:assert/strict';
import { isAsciiName, uniqueNames, sameNames } from '../../tools/ue427/src/data/data-field-names-internal.mjs';

test('ASCII names preserve original None, whitespace and Unicode rules', () => {
  for (const value of ['None', 'none', 'NONE', '', ' ', '\t', 'é', '例', null, 1]) assert.equal(isAsciiName(value), false);
  for (const value of ['Name', ' none ', ' A ', 'A B', '~']) assert.equal(isAsciiName(value), true);
});

test('unique names are case-insensitive without trimming', () => {
  assert.equal(uniqueNames([]), true);
  assert.equal(uniqueNames(['Speed', 'speed']), false);
  assert.equal(uniqueNames(['Speed', ' Speed ']), true);
  assert.equal(uniqueNames(['None']), false);
  assert.equal(uniqueNames(['例']), false);
});

test('same names requires exact case and spaces but ignores order', () => {
  assert.equal(sameNames(['A', ' B '], [' B ', 'A']), true);
  assert.equal(sameNames(['A'], ['a']), false);
  assert.equal(sameNames(['A'], [' A ']), false);
  assert.equal(sameNames(['A'], ['A', 'B']), false);
  assert.equal(sameNames(['A', 'A'], ['A', 'B']), false);
  assert.equal(sameNames(['A', 'B'], ['A', 'A']), false);
  assert.equal(sameNames(['A', 'A'], ['A', 'A']), false);
  assert.equal(sameNames([], []), true);
});

test('holes are rejected even when an index is inherited', () => {
  const hole = Array(1);
  const inherited = Array(1);
  Object.setPrototypeOf(inherited, Object.assign(Object.create(Array.prototype), { 0: 'A' }));
  assert.equal(uniqueNames(hole), false);
  assert.equal(uniqueNames([undefined]), false);
  assert.equal(uniqueNames(inherited), false);
  assert.equal(sameNames(hole, [undefined]), false);
  assert.equal(sameNames([undefined], hole), false);
  assert.equal(sameNames([undefined], [undefined]), true);
  assert.equal(sameNames(inherited, ['A']), false);
  assert.equal(sameNames(['A'], inherited), false);
});

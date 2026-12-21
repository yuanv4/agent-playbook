import test from 'node:test';
import assert from 'node:assert/strict';
import { projectionSchema, validateProjection, projectFacts, projectionHints } from '../../tools/ue427/src/read-projection.mjs';

test('70KB Material override is recovered exactly through UTF16 windows', () => {
  const text = `${'x'.repeat(4095)}😀${'材'.repeat(70000)}\ud800end\udfff`;
  const payload = { material: { overrides: text } };
  let projection = { pointer: '/material/overrides', offset: 0, limit: 4096 };
  let recovered = '';
  let pages = 0;
  do {
    const result = projectFacts(payload, projection);
    assert.equal(result.facts.selection.state, 'present');
    assert.equal(result.facts.selection.window.unit, 'utf16_code_units');
    assert.equal(result.facts.selection.window.total, text.length);
    assert.ok(result.facts.selection.window.returned <= 4096);
    assert.equal(result.facts.notSelected, true);
    recovered += result.facts.value;
    pages++;
    projection = result.nextProjection;
    assert.equal(result.facts.selection.window.complete, projection === undefined);
  } while (projection);
  assert.ok(pages > 1);
  assert.equal(recovered, text);
  assert.equal(recovered.charCodeAt(4095), 0xd83d);
  assert.equal(recovered.charCodeAt(4096), 0xde00);
});

test('array pages preserve false, zero, null and exact integer strings', () => {
  const values = [false, 0, null, '18446744073709551615', '-9223372036854775808'];
  const first = projectFacts({ values }, { pointer: '/values', offset: 0, limit: 3 });
  assert.deepEqual(first.facts.value, [false, 0, null]);
  assert.deepEqual(first.nextProjection, { pointer: '/values', offset: 3, limit: 3 });
  assert.deepEqual(first.facts.selection.window, { offset: 0, limit: 3, returned: 3, total: 5, unit: 'items', complete: false });
  const last = projectFacts({ values }, first.nextProjection);
  assert.deepEqual(last.facts.value, values.slice(3));
  assert.equal(last.nextProjection, undefined);
  for (let index = 0; index < values.length; index++) assert.equal(projectFacts({ values }, { pointer: `/values/${index}` }).facts.value, values[index]);
});

test('RFC6901 escaped names, empty keys and root retain exact values', () => {
  const payload = { 'a/b': { '~key': { '': false } }, '~1': 0 };
  assert.equal(projectFacts(payload, { pointer: '/a~1b/~0key/' }).facts.value, false);
  assert.equal(projectFacts(payload, { pointer: '/~01' }).facts.value, 0);
  const root = projectFacts(payload, { pointer: '' });
  assert.equal(root.facts.value, payload);
  assert.equal(root.facts.notSelected, false);
});

test('missing paths describe source recording, and exact end is a valid empty window', () => {
  const missing = projectFacts({ exists: null }, { pointer: '/missing' });
  assert.deepEqual(missing, { facts: { selection: { pointer: '/missing', state: 'not_recorded', reason: 'path_not_in_source_payload' }, notSelected: true } });
  assert.equal(projectFacts({ exists: null }, { pointer: '/exists' }).facts.value, null);
  for (const value of ['abc', [1, 2, 3]]) {
    const result = projectFacts(value, { pointer: '', offset: 3, limit: 2 });
    assert.deepEqual(result.facts.value, typeof value === 'string' ? '' : []);
    assert.equal(result.facts.selection.window.complete, true);
    assert.equal(result.facts.selection.window.returned, 0);
    assert.equal(result.nextProjection, undefined);
    assert.throws(() => projectFacts(value, { pointer: '', offset: 4, limit: 1 }), RangeError);
  }
  assert.equal(projectFacts('', { pointer: '', offset: 0, limit: 1 }).facts.notSelected, false);
});

test('validation rejects malformed pointers and windows with an exact public schema', () => {
  assert.equal(projectionSchema.additionalProperties, false);
  assert.deepEqual(projectionSchema.required, ['pointer']);
  assert.deepEqual(projectionSchema.dependentRequired, { offset: ['limit'], limit: ['offset'] });
  const valid = [{ pointer: '' }, { pointer: '/~0/~1' }, { pointer: '/'.repeat(32) }, { pointer: `/${'a'.repeat(2047)}` }, { pointer: '', offset: Number.MAX_SAFE_INTEGER, limit: 4096 }];
  for (const value of valid) assert.deepEqual(validateProjection(value), value);
  const invalid = [null, [], {}, { pointer: 0 }, { pointer: 'root' }, { pointer: '\n' }, { pointer: '/~' }, { pointer: '/~2' }, { pointer: '/'.repeat(33) }, { pointer: `/${'a'.repeat(2048)}` }, { pointer: '', extra: 1 }, { pointer: '', offset: 0 }, { pointer: '', limit: 1 }, { pointer: '', offset: -1, limit: 1 }, { pointer: '', offset: 0.1, limit: 1 }, { pointer: '', offset: Number.MAX_SAFE_INTEGER + 1, limit: 1 }, { pointer: '', offset: 0, limit: 0 }, { pointer: '', offset: 0, limit: 4097 }, { pointer: '', offset: 0, limit: 1.5 }, { pointer: '', offset: NaN, limit: 1 }];
  for (const value of invalid) assert.throws(() => validateProjection(value), TypeError);
  for (const value of [{}, null, false, 0]) assert.throws(() => projectFacts(value, { pointer: '', offset: 0, limit: 1 }), TypeError);
  for (const token of ['-', '01', '-1', '1.0', '', '0\n', '9007199254740992']) assert.throws(() => projectFacts([1], { pointer: `/${token}` }), TypeError);
});

test('own __proto__ is selectable while inherited properties and getters are never read', () => {
  let calls = 0;
  const payload = Object.create({ inherited: 42, get hidden() { calls++; return 'bad'; } });
  Object.defineProperty(payload, '__proto__', { value: { retained: false }, enumerable: true });
  Object.defineProperty(payload, 'getter', { get() { calls++; throw new Error('getter called'); }, enumerable: true });
  assert.equal(projectFacts(payload, { pointer: '/__proto__/retained' }).facts.value, false);
  for (const pointer of ['/inherited', '/hidden', '/getter', '/constructor']) assert.equal(projectFacts(payload, { pointer }).facts.selection.state, 'not_recorded');
  const projection = Object.defineProperty({}, 'pointer', { get() { calls++; return ''; } });
  assert.throws(() => validateProjection(projection), TypeError);
  const array = [1];
  Object.defineProperty(array, '0', { get() { calls++; return 5; }, enumerable: true });
  assert.equal(projectFacts(array, { pointer: '/0' }).facts.selection.state, 'not_recorded');
  assert.throws(() => projectFacts(array, { pointer: '', offset: 0, limit: 1 }), TypeError);
  projectionHints(payload);
  projectionHints(array);
  assert.equal(calls, 0);
});

test('nearest native descriptor context retains type and provenance without its value', () => {
  const inner = { name: 'Element', type: 'Int64Property', declaration_owner: '/Script/Test.Inner', array_dim: 1, state: 'present', value: '9223372036854775807' };
  const outer = { name: 'Overrides', type: 'ArrayProperty', declaration_owner: '/Script/Test.Material', array_dim: 1, state: 'present', partial: true, unordered: false, value: [inner] };
  const result = projectFacts({ fields: [outer] }, { pointer: '/fields/0/value/0/value' });
  assert.equal(result.facts.value, inner.value);
  assert.deepEqual(result.facts.context, { name: 'Element', type: 'Int64Property', declaration_owner: '/Script/Test.Inner', array_dim: 1, state: 'present' });
  assert.equal(Object.hasOwn(result.facts.context, 'value'), false);
  const outerResult = projectFacts({ fields: [outer] }, { pointer: '/fields/0/value', offset: 0, limit: 1 });
  assert.deepEqual(outerResult.facts.context, { name: 'Overrides', type: 'ArrayProperty', declaration_owner: '/Script/Test.Material', array_dim: 1, state: 'present', partial: true, unordered: false });
  assert.equal(projectFacts({ fields: [outer] }, { pointer: '/fields/0/value/0/missing' }).facts.selection.state, 'not_recorded');
});

test('recovery hints use existing escaped pointers and fit their count and byte budget', () => {
  const payload = { 'a/b': { '~key': 'x'.repeat(70000) }, values: [false, 0, null], ignored: { deep: { leaf: true } } };
  const hints = projectionHints(payload);
  assert.ok(hints.length <= 8);
  assert.ok(Buffer.byteLength(JSON.stringify(hints), 'utf8') <= 1024);
  assert.ok(hints.some(hint => hint.pointer === '/a~1b/~0key' && hint.type === 'string' && hint.length === 70000));
  for (const hint of hints) assert.equal(projectFacts(payload, { pointer: hint.pointer }).facts.selection.state, 'present');
  const enormousNames = Object.fromEntries(Array.from({ length: 20 }, (_, index) => [`${index}${'材'.repeat(300)}`, 'long']));
  const bounded = projectionHints(enormousNames);
  assert.ok(bounded.length <= 8);
  assert.ok(Buffer.byteLength(JSON.stringify(bounded), 'utf8') <= 1024);
});

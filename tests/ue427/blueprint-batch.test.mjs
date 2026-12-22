import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEditBatch, batchEffects } from '../../tools/ue427/src/blueprint/blueprint-batch.mjs';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { resolve } from 'node:path';
import { BLUEPRINT_DELETE_NODES_CAPABILITY, BLUEPRINT_UNLUA_BIND_CAPABILITY, WIDGET_SET_VARIABLE_CAPABILITY, WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY, BUILD_ID, OPERATION_CAPABILITIES } from '../../tools/ue427/src/contract/wire.mjs';

const ref = (opId, field) => ({ $ref: { opId, field } });
const fixture = () => ({ expectedDirty: false, operations: [
  { opId: 'var1', op: 'add_variable', name: 'Score', type: { category: 'int', container: 'none' } },
  { opId: 'fn1', op: 'add_function', name: 'DoWork' },
  { opId: 'get1', op: 'add_getter', graph: { name: 'EventGraph' }, variable: ref('var1', 'variable'), x: 100, y: 200 },
  { opId: 'call1', op: 'add_call', graph: { name: 'EventGraph' }, function: { local: ref('fn1', 'graph') }, x: 200, y: 200 },
  { opId: 'link1', op: 'connect', graph: { name: 'EventGraph' }, a: { node: ref('get1', 'node'), name: 'Score', direction: 'output' }, b: { node: ref('call1', 'node'), name: 'execute', direction: 'input' } },
] });

test('batch freezes a single snapshot and includes actual effects', () => {
  const input = fixture(); const batch = parseEditBatch(input); input.operations[0].name = 'Changed';
  assert.equal(batch.operations[0].name, 'Score'); assert.equal(batch.compileAfter, true);
  assert.deepEqual(batchEffects(batch), { loadTarget: true, loadDependenciesAndPostLoad: true, modify: true, widgetCreationCallbacks: false, implicitStructuralCompile: true, explicitCompile: true, save: false });
  const noCompile = fixture(); noCompile.compileAfter = false;
  assert.equal(batchEffects(parseEditBatch(noCompile)).implicitStructuralCompile, true);
  assert.equal(batchEffects(parseEditBatch(noCompile)).explicitCompile, false);
});

test('references must name a previous operation and its published identity', () => {
  for (const value of [ref('missing', 'variable'), ref('fn1', 'variable'), ref('var1', 'graph'), { $ref: { opId: 'var1', field: 'variable', path: '$.anything' } }]) {
    const input = fixture(); input.operations[2].variable = value;
    assert.throws(() => parseEditBatch(input), TypeError);
  }
  const forward = fixture(); forward.operations[0] = { ...forward.operations[2], opId: 'first' }; assert.throws(() => parseEditBatch(forward), TypeError);
  const duplicate = fixture(); duplicate.operations[1].opId = 'var1'; assert.throws(() => parseEditBatch(duplicate), TypeError);
});

test('batch authorization sees the same immutable snapshot and implicit compile', async () => {
  const args = { action: 'batch', project: resolve('Fixture.uproject'), session: 'session-1', asset: '/Game/BP', batch: fixture() }; args.batch.compileAfter = false;
  let approved, calls = 0;
  const service = createUE427Service({ policy: { assertWritable: () => true, authorize: context => { approved = context; args.batch.operations[0].name = 'Changed'; return false; } }, editorRequest: () => { calls++; } });
  await assert.rejects(service.execute('ue427_edit', args));
  assert.equal(calls, 0); assert.equal(approved.request.batch.operations[0].name, 'Score'); assert.equal(approved.effects.implicitStructuralCompile, true); assert.equal(approved.effects.explicitCompile, false); assert.equal(approved.effects.save, false);
  assert.equal(publicRequest('ue427_edit', { ...args, batch: fixture() }).batch.operations.length, 5);
});

test('batch preflight bounds nested data without invoking accessors', () => {
  const tooMany = fixture(); tooMany.operations = Array(65).fill({}); assert.throws(() => parseEditBatch(tooMany), TypeError);
  const bad = fixture(); let invoked = false; Object.defineProperty(bad.operations[0], 'extra', { enumerable: true, get() { invoked = true; return []; } }); assert.throws(() => parseEditBatch(bad), TypeError); assert.equal(invoked, false);
  const nested = fixture(); nested.operations[0].extra = Array(1000000); assert.throws(() => parseEditBatch(nested), TypeError);
});

test('unsupported variable flags reject before publication', () => {
  for (const flag of ['isConst', 'isWeakPointer', 'isReference', 'isUObjectWrapper']) {
    const input = fixture(); input.operations[0].type[flag] = true;
    assert.throws(() => parseEditBatch(input), TypeError);
  }
  const input = fixture(); input.operations[0].type = { category: 'string', container: 'map', valueType: { category: 'int', isUObjectWrapper: true } };
  assert.throws(() => parseEditBatch(input), TypeError);
  for (const type of [{ category: 'bool', container: 'set' }, { category: 'int', object: '/Script/Engine.Actor', container: 'none' }, { category: 'int', subcategory: 'None', container: 'none' }]) {
    const invalid = fixture(); invalid.operations[0].type = type; assert.throws(() => parseEditBatch(invalid), TypeError);
  }
});

test('creation names stop at 100 characters without limiting existing selectors', () => {
  for (const index of [0, 1]) {
    const input = fixture(); input.operations[index].name = 'x'.repeat(100);
    assert.doesNotThrow(() => parseEditBatch(input));
    input.operations[index].name += 'x';
    assert.throws(() => parseEditBatch(input), TypeError);
  }
  const input = fixture(); input.operations[2].graph.name = 'x'.repeat(256);
  assert.doesNotThrow(() => parseEditBatch(input));
});

test('operation discriminators and selector shapes are closed', () => {
  const extra = fixture(); extra.operations[0].arbitrary = true; assert.throws(() => parseEditBatch(extra), TypeError);
  const ambiguous = fixture(); ambiguous.operations[2].graph.guid = '12345678901234567890123456789012'; assert.throws(() => parseEditBatch(ambiguous), TypeError);
  const map = fixture(); map.operations[0].type = { category: 'object', object: '/Script/Engine.Actor', container: 'map', valueType: { category: 'struct', object: '/Script/CoreUObject.Vector' } }; assert.doesNotThrow(() => parseEditBatch(map));
  delete map.operations[0].type.valueType; assert.throws(() => parseEditBatch(map), TypeError);
  const external = fixture(); external.operations[3].function = { external: { owner: '/Script/Engine.KismetSystemLibrary', name: 'PrintString' } }; assert.doesNotThrow(() => parseEditBatch(external));
  external.operations[3].function.external.owner = 'KismetSystemLibrary'; assert.throws(() => parseEditBatch(external), TypeError);
});

test('widget batch references are scoped and placement is explicit', () => {
  const batch = { expectedDirty: false, operations: [
    { opId: 'root', op: 'widget_add', name: 'Root', class: '/Script/UMG.CanvasPanel' },
    { opId: 'child', op: 'widget_add', name: 'Child', class: '/Script/UMG.Button', parent: ref('root', 'widget'), index: 0 },
    { opId: 'detach', op: 'widget_detach', widget: ref('child', 'widget'), expectedParent: ref('root', 'widget') },
  ] };
  assert.equal(parseEditBatch(batch).operations.length, 3);
  const missingIndex = structuredClone(batch); delete missingIndex.operations[1].index; assert.throws(() => parseEditBatch(missingIndex));
  const wrongRef = structuredClone(batch); wrongRef.operations[1].parent = ref('root', 'node'); assert.throws(() => parseEditBatch(wrongRef));
  const foreignRef = structuredClone(batch); foreignRef.operations[1].parent = ref('child', 'widget'); assert.throws(() => parseEditBatch(foreignRef));
  const indexWithoutParent = structuredClone(batch); indexWithoutParent.operations[0].index = 0; assert.throws(() => parseEditBatch(indexWithoutParent));
});

test('named slot batches require compile and explicit prior content for clear', () => {
  const refWidget = ref('host', 'widget');
  const batch = { expectedDirty: false, operations: [
    { opId: 'host', op: 'widget_add', name: 'Host', class: '/Game/Nested.Nested_C' },
    { opId: 'first', op: 'widget_slot_add', host: refWidget, slot: 'Body', name: 'First', class: '/Script/UMG.Button' },
    { opId: 'next', op: 'widget_slot_add', host: refWidget, slot: 'Body', name: 'Next', class: '/Script/UMG.Button', expectedContent: ref('first', 'widget') },
    { opId: 'clear', op: 'widget_slot_clear', host: refWidget, slot: 'Body', expectedContent: ref('next', 'widget') },
  ] };
  assert.equal(parseEditBatch(batch).compileAfter, true);
  assert.equal(batchEffects(parseEditBatch(batch)).explicitCompile, true);
  assert.throws(() => parseEditBatch({ ...batch, compileAfter: false }), TypeError);
  const missing = structuredClone(batch); delete missing.operations[3].expectedContent; assert.throws(() => parseEditBatch(missing), TypeError);
  const forward = structuredClone(batch); forward.operations[1].expectedContent = ref('next', 'widget'); assert.throws(() => parseEditBatch(forward), TypeError);
});

test('widget move requires source, destination, and bounded index', () => {
  const operation = { opId: 'move', op: 'widget_move', widget: { name: 'Child' }, expectedParent: { name: 'Old' }, parent: { name: 'New' }, index: 0 };
  assert.equal(parseEditBatch({ expectedDirty: false, operations: [operation] }).operations[0].op, 'widget_move');
  for (const key of ['widget', 'expectedParent', 'parent', 'index']) { const missing = { ...operation }; delete missing[key]; assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [missing] })); }
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...operation, index: -1 }] }));
});

test('component writes require matching typed scalar values', () => {
  const operation = { opId: 'set', op: 'component_set', component: { guid: '0123456789abcdef0123456789abcdef' }, property: 'RelativeLocation.X', expected: { type: 'float', value: 0 }, value: { type: 'float', value: 1.25 } };
  assert.equal(parseEditBatch({ expectedDirty: false, operations: [operation] }).operations[0].op, 'component_set');
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...operation, value: { type: 'int', value: 1 } }] }));
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...operation, value: { type: 'float', value: 1e300 } }] }));
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...operation, value: { type: 'object', value: '/Game/X' } }] }));
});

test('component add publishes a GUID reference for later operations', () => {
  const operations = [ { opId: 'add', op: 'component_add', name: 'Scene', class: '/Script/Engine.SceneComponent' }, { opId: 'set', op: 'component_set', component: ref('add', 'component'), property: 'Mobility', expected: { type: 'enum', enumPath: '/Script/Engine.EComponentMobility', value: 'Movable' }, value: { type: 'enum', enumPath: '/Script/Engine.EComponentMobility', value: 'Static' } } ];
  assert.equal(parseEditBatch({ expectedDirty: false, operations }).operations.length, 2);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [operations[1], operations[0]] }));
});

test('widget padding needs four finite sides and expected parent', () => {
  const margin = { left: 0, top: 0, right: 0, bottom: 0 }; const operation = { opId: 'pad', op: 'widget_slot_padding', widget: { name: 'Child' }, expectedParent: { name: 'Parent' }, expected: margin, value: { ...margin, left: 2 } };
  assert.equal(parseEditBatch({ expectedDirty: false, operations: [operation] }).operations[0].op, 'widget_slot_padding');
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...operation, value: { ...margin, left: 1e300 } }] }));
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...operation, value: { left: 1 } }] }));
});

test('UnLua binding validates the expected and new module names', () => {
  const operation = { opId: 'bind', op: 'unlua_bind', expectedModule: '', module: 'Game._Flight2' };
  const parse = change => parseEditBatch({ expectedDirty: false, compileAfter: false, operations: [{ ...operation, ...change }] });
  assert.deepEqual({ ...parse().operations[0] }, operation);
  assert.equal(batchEffects(parse()).implicitStructuralCompile, true);
  assert.equal(batchEffects(parse()).explicitCompile, false);
  assert.equal(parse({ expectedModule: 'Game.Previous', module: 'a'.repeat(256) }).operations[0].module.length, 256);
  for (const module of ['', '.Flight', 'Flight.', 'Game..Flight', 'Game.2Flight', '../Flight', 'Game/Flight', 'Game.飞行', 'Game.Core\n', 'a'.repeat(257)]) {
    assert.throws(() => parse({ module }), TypeError);
  }
  for (const expectedModule of [undefined, null, 'Game..Previous', 'a'.repeat(257), operation.module]) {
    assert.throws(() => parse({ expectedModule }), TypeError);
  }
  assert.throws(() => parse({ save: true }), TypeError);
});

test('batch dispatch requires the capabilities of every requested operation', async () => {
  const args = { action: 'batch', project: resolve('Fixture.uproject'), session: 'session-1', asset: '/Game/BP' };
  const operation = { opId: 'bind', op: 'unlua_bind', expectedModule: '', module: 'Game.Flight' };
  const bindingArgs = { ...args, batch: { expectedDirty: false, operations: [operation] } };
  const calls = [], capabilities = [OPERATION_CAPABILITIES.blueprint_batch];
  const service = createUE427Service({
    policy: { assertWritable: () => true, authorize: () => true },
    editorRequest: async request => {
      calls.push(request);
      return { report: request.operation === 'status' ? { status: 'ready', build_id: BUILD_ID, session: args.session, capabilities } : { status: 'ok' } };
    },
  });
  await assert.rejects(service.execute('ue427_edit', bindingArgs), /capability mismatch/);
  assert.deepEqual(calls.map(request => request.operation), ['status']);
  await service.execute('ue427_edit', { ...args, batch: fixture() });
  capabilities.push(BLUEPRINT_UNLUA_BIND_CAPABILITY);
  await service.execute('ue427_edit', bindingArgs);
  assert.deepEqual(calls.map(request => request.operation), ['status', 'status', 'blueprint_batch', 'status', 'blueprint_batch']);
  assert.deepEqual({ ...calls.at(-1).batch.operations[0] }, operation);
  const deletion = { opId: 'remove', op: 'delete_nodes', graph: { name: 'EventGraph' }, expectedNodeCount: 1, nodeGuids: ['a'.repeat(32)] };
  assert.equal(batchEffects(parseEditBatch({ expectedDirty: false, operations: [deletion] })).implicitStructuralCompile, true);
  const mixed = { ...args, batch: { expectedDirty: false, operations: [operation, deletion] } };
  await assert.rejects(service.execute('ue427_edit', mixed), /capability mismatch/);
  assert.equal(calls.at(-1).operation, 'status');
  capabilities.push(BLUEPRINT_DELETE_NODES_CAPABILITY);
  await service.execute('ue427_edit', mixed);
  assert.equal(calls.at(-1).operation, 'blueprint_batch');
  assert.deepEqual(calls.at(-1).batch.operations[1].nodeGuids, deletion.nodeGuids);

  const setVar = { opId: 'sv', op: 'widget_set_variable', widget: { name: 'Img' }, expected: true, value: false };
  const animRange = {
    opId: 'ar', op: 'widget_animation_playback_range', animation: { name: 'animClose' },
    expected: { lower: { type: 'inclusive', frame: -254 }, upper: { type: 'exclusive', frame: 120001 } },
    value: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'exclusive', frame: 120001 } },
  };
  assert.equal(batchEffects(parseEditBatch({ expectedDirty: false, operations: [setVar] })).implicitStructuralCompile, true);
  assert.equal(batchEffects(parseEditBatch({ expectedDirty: false, operations: [animRange] })).implicitStructuralCompile, false);
  assert.throws(() => parseEditBatch({ expectedDirty: false, compileAfter: false, operations: [setVar] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, compileAfter: false, operations: [animRange] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...setVar, value: true }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: animRange.expected }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: { lower: { type: 'open' }, upper: { type: 'exclusive', frame: 10 } } }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: { lower: { type: 'inclusive', frame: 10 }, upper: { type: 'exclusive', frame: 10 } } }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: { lower: { type: 'exclusive', frame: 10 }, upper: { type: 'inclusive', frame: 10 } } }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, animation: { guid: 'a'.repeat(32) } }] }), TypeError);
  assert.doesNotThrow(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, expected: { lower: { type: 'open' }, upper: { type: 'exclusive', frame: 10 } } }] }));
  assert.doesNotThrow(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, expected: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'inclusive', frame: 10 } } }] }));
  assert.doesNotThrow(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, expected: { lower: { type: 'exclusive', frame: 0 }, upper: { type: 'exclusive', frame: 10 } } }] }));
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: { lower: { type: 'inclusive', frame: 10 }, upper: { type: 'inclusive', frame: 10 } } }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'inclusive', frame: 10 } } }] }), TypeError);
  assert.throws(() => parseEditBatch({ expectedDirty: false, operations: [{ ...animRange, value: { lower: { type: 'exclusive', frame: 0 }, upper: { type: 'exclusive', frame: 10 } } }] }), TypeError);
  const widgetMixed = { ...args, batch: { expectedDirty: false, operations: [setVar, animRange] } };
  await assert.rejects(service.execute('ue427_edit', widgetMixed), /capability mismatch/);
  capabilities.push(WIDGET_SET_VARIABLE_CAPABILITY);
  await assert.rejects(service.execute('ue427_edit', widgetMixed), /capability mismatch/);
  capabilities.push(WIDGET_ANIMATION_PLAYBACK_RANGE_CAPABILITY);
  await service.execute('ue427_edit', widgetMixed);
  assert.equal(calls.at(-1).operation, 'blueprint_batch');
});

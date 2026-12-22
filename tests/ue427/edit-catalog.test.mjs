import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { MAX_REQUEST_BYTES, REQUEST_SCHEMA } from '../../tools/ue427/src/contract/wire.mjs';
import { resolve } from 'node:path';
import test from 'node:test';
import { batchSchemas } from '../../tools/ue427/src/edit-catalog.mjs';
import { createUE427Service, toolDefinitions } from '../../tools/ue427/src/core/index.js';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { callTool, toolDefinitions as mcp } from '../../tools/ue427/mcp/ue427/run.mjs';

const forbidden = () => assert.fail('offline discovery or validation attempted approval or I/O');
const service = createUE427Service({ policy: { authorize: forbidden, assertWritable: forbidden },
  readReceipt: forbidden, editorRequest: forbidden, manageBridge: forbidden, prepareQuery: forbidden });
const read = args => service.execute('ue427_read', args);
const project = resolve('Example.uproject');
const common = { project, asset: '/Game/Test', session: 's' };
const variable = { opId: 'health', op: 'add_variable', name: 'Health', type: { category: 'int', container: 'none' } };
const edit = { ...common, action: 'batch', batch: { expectedDirty: false, operations: [variable] } };

test('discovery lists all public read contents at both budget limits', async () => {
  const { content } = toolDefinitions.find(d => d.name === 'ue427_read').parameters.properties;
  for (const maxOutputBytes of [4096, 16384, 65536]) {
    const catalog = await read({ action: 'discover', maxOutputBytes });
    assert.deepEqual(catalog.contents.map(c => c.id), content.enum);
    assert.ok(Buffer.byteLength(JSON.stringify(catalog)) <= maxOutputBytes);
    if (maxOutputBytes === 65536) assert.deepEqual(catalog.common.content.enum, content.enum);
  }
});

test('preview counts normalized paths, UTF-8 data and wire metadata against the publication limit', async () => {
  const operations = Array.from({ length: 33 }, (_, i) => ({ opId: `v${i}`, op: 'set_scalar',
    target: { owner: '/Script/Test.Data', field: `Label${i}` }, expected: { type: 'string', value: '背包'.repeat(150) }, value: { type: 'string', value: '' } }));
  const batch = { expectedDirty: false, operations };
  const wire = { schema: REQUEST_SCHEMA, request_id: '0'.repeat(36), operation: 'data_batch', ...common, project: project.replaceAll('\\', '/'), batch };
  const left = MAX_REQUEST_BYTES - Buffer.byteLength(JSON.stringify(wire));
  for (const op of operations) op.value.value = 'x'.repeat(Math.floor(left / operations.length));
  function preview(delta) {
    operations[0].value.value = 'x'.repeat(Math.floor(left / operations.length) + left % operations.length + delta);
    assert.equal(Buffer.byteLength(JSON.stringify(wire)), MAX_REQUEST_BYTES + delta);
    return read({ action: 'validate_edit', edit: { ...common, action: 'data_batch', batch } });
  }
  for (const delta of [-1, 0]) assert.equal((await preview(delta)).status, 'valid');
  await assert.rejects(preview(1), /65536 UTF-8 bytes/);
  assert.equal((await read({ action: 'discover', editAction: 'data_batch' })).maxRequestBytes, MAX_REQUEST_BYTES);
});

test('preview refuses an explicit null Blueprint kind', async () => {
  await assert.rejects(read({ action: 'validate_edit', edit: { ...common, action: 'create_blueprint', parentClass: '/Script/Engine.Actor', kind: null } }), /kind/);
});

const Ajv = createRequire(new URL('../../tools/ue427/mcp/package.json', import.meta.url))('ajv/dist/2019.js').default;
async function operationValidator(editAction, op) {
  const { operationSchema } = await read({ action: 'discover', editAction, op });
  return new Ajv({ strict: false, ownProperties: true }).compile(operationSchema);
}

test('delete_nodes discovers and validates a full event graph without publishing', async () => {
  const validate = await operationValidator('batch', 'delete_nodes');
  const nodeGuids = Array.from({ length: 67 }, (_, i) => (i + 1).toString(16).padStart(32, '0'));
  const operation = { opId: 'clear', op: 'delete_nodes', graph: { name: 'EventGraph' }, expectedNodeCount: 67, nodeGuids };
  const args = (change, compileAfter) => ({ ...edit, batch: { ...edit.batch, ...(compileAfter === undefined ? {} : { compileAfter }), operations: [{ ...operation, ...change }] } });
  const preview = (change, compileAfter) => read({ action: 'validate_edit', edit: args(change, compileAfter) });
  assert.equal(validate(operation), true);
  const result = await preview();
  assert.equal(result.status, 'valid');
  assert.equal(result.published, false);
  assert.equal(result.compileAfter, true);
  assert.equal((await preview({ graph: { guid: 'a'.repeat(32) }, nodeGuids: [nodeGuids[0]] })).status, 'valid');
  const parsed = publicRequest('ue427_edit', args()).batch.operations[0];
  assert.ok(Object.isFrozen(parsed.nodeGuids));
  assert.deepEqual(parsed.nodeGuids, nodeGuids);
  for (const change of [{ graph: {} }, { graph: { name: 'EventGraph', guid: 'a'.repeat(32) } }, { graph: { guid: 'bad' } },
    { nodeGuids: [] }, { nodeGuids: ['0'.repeat(32)] }, { nodeGuids: [nodeGuids[0], nodeGuids[0]] }, { nodeGuids: ['bad'] },
    { expectedNodeCount: 0 }, { expectedNodeCount: 257 }, { expectedNodeCount: 67.5 }, { deleteAll: true }]) {
    assert.equal(validate({ ...operation, ...change }), false);
    await assert.rejects(preview(change));
  }
  await assert.rejects(preview({ expectedNodeCount: 66 }));
  await assert.rejects(preview({ nodeGuids: ['a'.repeat(32), 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA'] }));
  await assert.rejects(preview({}, false), /compileAfter/);
});

test('discovered map types enforce the same value type and key restrictions as editing', async () => {
  const validate = await operationValidator('batch', 'add_variable');
  assert.equal(validate({ ...variable, opId: 'bad id' }), false);
  assert.equal(validate({ ...variable, opId: 'a'.repeat(100) }), true);
  assert.equal(validate({ ...variable, opId: 'a'.repeat(101) }), false);
  const map = { category: 'int', container: 'map', valueType: { category: 'string' } };
  for (const type of [map, variable.type, { category: 'int', container: 'map' }, { ...map, container: 'array' }, { ...map, category: 'bool' }]) {
    const op = { ...variable, type };
    const parse = () => publicRequest('ue427_edit', { ...edit, batch: { ...edit.batch, operations: [op] } });
    if (type === map || type === variable.type) { assert.doesNotThrow(parse); assert.equal(validate(op), true); }
    else { assert.throws(parse); assert.equal(validate(op), false); }
  }
});

test('discovered struct depth counts the leaf just as the edit parser does', async () => {
  const validate = await operationValidator('data_batch', 'set_struct');
  const owner = '/Script/Test.Struct';
  const struct = n => n ? { type: 'struct', structPath: owner, fields: { X: { owner, value: struct(n - 1) } } } : { type: 'int', value: 1 };
  for (const depth of [3, 4, 5]) {
    const op = { opId: 'set', op: 'set_struct', target: { owner, field: 'X' }, expected: struct(depth), value: struct(depth) };
    const preview = read({ action: 'validate_edit', edit: { ...common, action: 'data_batch', batch: { expectedDirty: false, operations: [op] } } });
    if (depth > 4) await assert.rejects(preview, /data structure/);
    else assert.equal((await preview).status, 'valid');
    assert.equal(validate(op), depth <= 4);
  }
});

test('every read content returns a focused, usable offline schema in the default budget', async () => {
  const { parameters } = toolDefinitions.find(d => d.name === 'ue427_read');
  for (const content of parameters.properties.content.enum) {
    const result = await read({ action: 'discover', content });
    assert.equal(result.freshness, 'offline_catalog');
    assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16384, content);
    assert.deepEqual(result.contents.map(c => c.id), [content]);
    assert.ok(result.contents[0].examples.length);
    assert.ok(Object.values(result.recipes ?? {}).every(recipe => recipe.content === content));
    for (const [key, property] of Object.entries(result.contents[0].parameters.properties)) {
      if (property.$ref) assert.ok(result.common[key], `${content}.${key}`);
    }
  }
  assert.equal((await read({ action: 'discover', recipe: 'texture.settings' })).contents[0].id, 'properties');
});

test('all operation schemas expand to the original contract and fit the default budget', async () => {
  const published = mcp.find(d => d.name === 'ue427_edit').parameters;
  assert.ok(Buffer.byteLength(JSON.stringify(published)) < 4096);
  const listed = [];
  for (const [editAction, schema] of Object.entries(batchSchemas)) {
    const args = { action: 'discover', editAction };
    const catalog = await read(args);
    const items = schema.properties.operations.items;
    const branches = items.oneOf ?? [items];
    assert.equal(catalog.batch.maxOperations, schema.properties.operations.maxItems);
    for (const item of branches) {
      const op = item.properties.op?.enum[0];
      if (op) {
        listed.push(op);
        assert.deepEqual(catalog.operations.find(x => x.op === op).required, item.required);
      }
      const result = op ? await read({ ...args, op }) : catalog;
      assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16384);
      const { $defs, ...root } = result.operationSchema;
      const expanded = JSON.parse(JSON.stringify(root, (_, value) => typeof value?.$ref === 'string' ? $defs[value.$ref.split('/').at(-1)] : value));
      assert.deepEqual(expanded, item);
    }
  }
  assert.deepEqual(listed, published.properties.batch.properties.operations.items.properties.op.enum);
  const small = await read({ action: 'discover', editAction: 'data_batch', op: 'add_row', maxOutputBytes: 4096 });
  assert.equal(small.output.complete, false);
  assert.ok(small.output.requiredBytes > 4096 && small.output.requiredBytes <= 16384);
});

test('offline edits use the same strict parser without publishing or validating live observations', async () => {
  const examples = [edit, { ...common, action: 'create_blueprint', parentClass: '/Script/Engine.Actor' },
    { project, session: 's', action: 'save', packages: ['/Game/Test'] },
    { ...common, action: 'actor_batch', batch: { expectedDirty: true, operations: [{ opId: 'spawn', op: 'spawn_actor', classPath: '/Script/Engine.StaticMeshActor' }] } },
    { ...common, action: 'data_batch', batch: { expectedDirty: false, operations: [{ opId: 'price', op: 'set_scalar', target: { field: 'Price', owner: '/Script/Test.Data' }, expected: { type: 'int', value: 1 }, value: { type: 'int', value: 2 } }] } },
    { ...common, action: 'material_batch', batch: { expectedDirty: false, operations: [{ opId: 'amount', value: 1, expected: { kind: 'scalar', name: 'Amount', association: 'global', index: -1, base: '/Game/M.M', effective: 0, sources: [{ guid: '1'.repeat(32), owner: '/Game/M.M', default: 0 }], functions: [], levels: [{ path: '/Game/Test.Test', local: false }] } }] } },
  ];
  for (const payload of examples) {
    const result = await read({ action: 'validate_edit', edit: payload });
    assert.equal(result.status, 'valid');
    assert.equal(result.editAction, payload.action);
    assert.equal(result.liveStateChecked, false);
    assert.equal(result.published, false);
    assert.equal(result.compileAfter, publicRequest('ue427_edit', payload).batch?.compileAfter);
  }
  for (const bad of [{ ...edit, session: '' }, { ...edit, action: 'data_batch' }, { ...edit, batch: { expectedDirty: false, operations: [variable, variable] } },
    { ...edit, batch: { ...edit.batch, operations: [{ ...variable, type: { category: 'int' } }] } }]) {
    assert.throws(() => publicRequest('ue427_edit', bad));
    await assert.rejects(read({ action: 'validate_edit', edit: bad }));
  }
  for (const invalid of [{ edit }, { action: 'validate_edit', edit, target: '/Game/Test' }, { action: 'discover', op: 'connect' },
    { action: 'discover', editAction: 'batch', op: 'delete_row' }, { action: 'discover', editAction: '__proto__' },
    { action: 'discover', content: 'data.structure', target: '/Game/Test' }, { action: 'discover', editAction: 'actor_batch', content: 'blueprint' }]) {
    await assert.rejects(read(invalid));
  }
  const result = await callTool('ue427_read', { action: 'validate_edit', edit }, { ipc: false, confirm: forbidden });
  assert.equal(result.category, 'ok', result.json);
});

test('offline errors identify the exact Blueprint operation before a live edit', async () => {
  const validate = second => read({ action: 'validate_edit', edit: { ...edit, batch: { expectedDirty: false, operations: [variable, second] } } });
  await assert.rejects(validate(variable), /operations\[1\].*Duplicate opId/);
  await assert.rejects(validate({ ...variable, opId: 'second', op: ['add_variable'] }), /invalid edit batch data/);
  await assert.rejects(validate({ ...variable, opId: 'second', op: 'unknown_operation' }), /operations\[1\].*supported operations/);
  await assert.rejects(validate({ op: 'connect', opId: 'wire' }), /operations\[1\].*op=connect/);
});

test('widget_set_variable and widget_animation_playback_range discover and validate via Ajv', async () => {
  const validateVar = await operationValidator('batch', 'widget_set_variable');
  const setVar = { opId: 'set_var', op: 'widget_set_variable', widget: { name: 'Img' }, expected: true, value: false };
  assert.equal(validateVar(setVar), true);
  assert.equal(validateVar({ ...setVar, extra: 1 }), false);
  assert.equal((await read({ action: 'validate_edit', edit: { ...edit, batch: { expectedDirty: false, operations: [setVar] } } })).status, 'valid');
  await assert.rejects(read({ action: 'validate_edit', edit: { ...edit, batch: { expectedDirty: false, compileAfter: false, operations: [setVar] } } }), /compileAfter/);

  const validateRange = await operationValidator('batch', 'widget_animation_playback_range');
  const rangeOp = {
    opId: 'set_range', op: 'widget_animation_playback_range', animation: { name: 'animClose' },
    expected: { lower: { type: 'inclusive', frame: -254 }, upper: { type: 'exclusive', frame: 120001 } },
    value: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'exclusive', frame: 120001 } },
  };
  assert.equal(validateRange(rangeOp), true);
  assert.equal(validateRange({ ...rangeOp, value: { lower: { type: 'open' }, upper: { type: 'exclusive', frame: 10 } } }), false);
  assert.equal(validateRange({ ...rangeOp, value: { lower: { type: 'inclusive', frame: 0 }, upper: { type: 'inclusive', frame: 10 } } }), false);
  assert.equal(validateRange({ ...rangeOp, value: { lower: { type: 'exclusive', frame: 0 }, upper: { type: 'exclusive', frame: 10 } } }), false);
  assert.equal((await read({ action: 'validate_edit', edit: { ...edit, batch: { expectedDirty: false, operations: [rangeOp] } } })).status, 'valid');
  await assert.rejects(read({ action: 'validate_edit', edit: { ...edit, batch: { expectedDirty: false, compileAfter: false, operations: [rangeOp] } } }), /compileAfter/);
});

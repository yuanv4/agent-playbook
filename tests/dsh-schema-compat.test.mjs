import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { rawToolDefinitions } from '../src/core/tools.js';
import { toolDefinitions } from '../adapters/dsh/core.js';
import { assertDshSupportedSchema, toDshSupportedSchema } from '../adapters/dsh/dsh-schema.mjs';

test('all 8 ue427_* tool schemas satisfy DSH PTC JSON Schema subset', () => {
  assert.equal(toolDefinitions.length, 8);
  assert.deepEqual(toolDefinitions.map(d => d.name), rawToolDefinitions.map(d => d.name));
  for (const [i, def] of rawToolDefinitions.entries()) {
    assert.equal(toolDefinitions[i].description, def.description);
    assert.deepEqual(toolDefinitions[i].parameters, toDshSupportedSchema(def.parameters));
  }
  for (const def of toolDefinitions) {
    assert.doesNotThrow(
      () => assertDshSupportedSchema(def.parameters, `${def.name}.parameters`),
      `${def.name}.parameters must be DSH PTC compatible`,
    );
    if (def.output?.schema) {
      assert.doesNotThrow(
        () => assertDshSupportedSchema(def.output.schema, `${def.name}.output.schema`),
        `${def.name}.output.schema must be DSH PTC compatible`,
      );
    }
  }
});

test('toDshSupportedSchema normalizes unsupported keywords, untyped enum/const, object additionalProperties, and type+oneOf', () => {
  const raw = {
    type: 'object',
    properties: {
      text: { type: 'string', minLength: 1, maxLength: 64, pattern: '^[a-z]+$' },
      count: { type: 'integer', minimum: 1, maximum: 10 },
      mode: { enum: ['a', 'b'] },
      tag: { const: 'fixed' },
      bag: { type: 'object', additionalProperties: { type: 'string' } },
      selector: {
        type: 'object',
        oneOf: [
          { properties: { id: { type: 'string', minLength: 1 } }, required: ['id'], additionalProperties: false },
          { properties: { name: { type: 'string', maxLength: 32 } }, required: ['name'], additionalProperties: false },
        ],
      },
    },
    required: ['text', 'mode'],
    additionalProperties: false,
  };

  const normalized = toDshSupportedSchema(raw);
  assert.doesNotThrow(() => assertDshSupportedSchema(normalized));
  assert.equal(normalized.properties.text.minLength, undefined);
  assert.equal(normalized.properties.text.pattern, undefined);
  assert.equal(normalized.properties.count.minimum, undefined);
  assert.equal(normalized.properties.mode.type, 'string');
  assert.equal(normalized.properties.tag.type, 'string');
  assert.equal(normalized.properties.bag.additionalProperties, true);
  assert.equal(normalized.properties.selector.type, undefined);
  assert.equal(normalized.properties.selector.oneOf[0].type, 'object');
  assert.equal(normalized.properties.selector.oneOf[1].type, 'object');
});

test('assertDshSupportedSchema rejects scalar enum/const type mismatches and non-string annotations', () => {
  assert.throws(() => assertDshSupportedSchema({ type: 'string', enum: [1] }), /enum must be a non-empty array of string values/);
  assert.throws(() => assertDshSupportedSchema({ type: 'object', enum: ['a'] }), /enum is not supported on type "object"/);
  assert.throws(() => assertDshSupportedSchema({ type: 'string', const: 123 }), /const must be a string value/);
  assert.throws(() => assertDshSupportedSchema({ type: 'string', description: 42 }), /description must be a string/);
});

test('installed DSH PTC renders concrete UE tool argument types', { skip: !process.env.DSH_INSTALL_DIR }, async () => {
  const requireInstalled = createRequire(join(process.env.DSH_INSTALL_DIR, 'package.json'));
  const dshTools = await import(pathToFileURL(requireInstalled.resolve('@deepseek-ai/dsh-tools')));
  const ptc = await import(pathToFileURL(requireInstalled.resolve('@deepseek-ai/dsh-tool-registry-ptc')));
  for (const def of toolDefinitions) {
    assert.doesNotThrow(() => dshTools.assertSupportedJsonSchema(def.parameters), `DSH rejected ${def.name}`);
    const ts = ptc.jsonSchemaToTs(def.parameters, 1);
    assert.notEqual(ts, 'unknown', `${def.name} must not degrade to unknown`);
    assert.match(ts, /project\??:/, `${def.name} TS binding should expose concrete properties`);
  }
});

import { compileQuery, QueryError, QUERY_VERSION } from './compiler.mjs';
import { queryLimits } from './generator.mjs';

function freeze(value) { if (value && typeof value === 'object') { Object.values(value).forEach(freeze); Object.freeze(value); } return value; }
export const APPROVED_UE_POLICY = freeze({
  id: 'ue427-resident-scalar-reads', version: '1', engineVersion: '4.27.2',
  requirements: ['game-thread', 'resident-target', 'strong-target-lifetime', 'non-reentrant', 'no-load', 'disabled-domains-refused'],
  types: {
    UTexture2D: {
      cppType: 'UTexture2D', header: 'Engine/Texture2D.h',
      members: {
        GetSizeX: { kind: 'method', result: 'number', cppResult: 'int32', parameters: [], audited: true, audit: { file: 'Engine/Source/Runtime/Engine/Classes/Engine/Texture2D.h', lines: [134, 141], effects: 'stored platform dimensions, null returns zero' } },
        GetSizeY: { kind: 'method', result: 'number', cppResult: 'int32', parameters: [], audited: true, audit: { file: 'Engine/Source/Runtime/Engine/Classes/Engine/Texture2D.h', lines: [142, 149], effects: 'stored platform dimensions, null returns zero' } },
        bHasBeenPaintedInEditor: { kind: 'field', result: 'number', cppResult: 'uint8', parameters: [], audited: true, audit: { file: 'Engine/Source/Runtime/Engine/Classes/Engine/Texture2D.h', lines: [59, 63], effects: 'stored editor-only bitfield read' } },
      },
    },
  },
});
export const QUERY_SPEC_SCHEMA = freeze({
  type: 'object', additionalProperties: false, required: ['version', 'source', 'target'],
  properties: {
    version: { type: 'string', const: QUERY_VERSION },
    source: { type: 'string', minLength: 1, maxLength: 65536 },
    target: { type: 'object', additionalProperties: false, required: ['type'], properties: { type: { type: 'string', enum: ['UTexture2D'] }, objectPath: { type: 'string', minLength: 1, maxLength: 4096 } } },
    parameters: { type: 'object', additionalProperties: true },
    limits: { type: 'object', additionalProperties: false, properties: {
      maxOperations: { type: 'integer', minimum: 1, maximum: 1000000 }, maxOutputBytes: { type: 'integer', minimum: 1, maximum: 16777216 }, maxInputBytes: { type: 'integer', minimum: 1, maximum: 16777216 }, compileTimeoutMs: { type: 'integer', minimum: 1, maximum: 120000 }, executionTimeoutMs: { type: 'integer', minimum: 1, maximum: 30000 },
    } },
    expectedRuntime: { type: 'object', additionalProperties: false, properties: Object.fromEntries(['engine', 'bridge', 'toolchain', 'policy', 'session'].map(key => [key, { type: 'string', minLength: 1, maxLength: 4096 }])) },
  },
});
export const publicQuerySchema = QUERY_SPEC_SCHEMA;
function object(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
export function validateQuerySpec(spec) {
  const invalid = message => { throw new QueryError('policy', 'invalid_query_spec', message); };
  if (!object(spec)) invalid('QuerySpec must be an object');
  for (const key of Object.keys(spec)) if (!Object.hasOwn(QUERY_SPEC_SCHEMA.properties, key)) invalid(`Unknown public query field ${key}`);
  if (!object(spec.target) || typeof spec.target.type !== 'string') invalid('target.type is required');
  for (const key of Object.keys(spec.target)) if (!['type', 'objectPath'].includes(key)) invalid(`Unknown target field ${key}`);
  if (spec.target.objectPath !== undefined && (typeof spec.target.objectPath !== 'string' || !spec.target.objectPath.length || spec.target.objectPath.length > 4096)) invalid('target.objectPath must contain 1..4096 characters');
  for (const key of ['parameters', 'expectedRuntime', 'limits']) if (spec[key] !== undefined && !object(spec[key])) invalid(`${key} must be an object`);
  for (const [key, value] of Object.entries(spec.expectedRuntime ?? {})) if (!Object.hasOwn(QUERY_SPEC_SCHEMA.properties.expectedRuntime.properties, key) || typeof value !== 'string' || !value.length || value.length > 4096 || value.trim() !== value || /[\x00-\x1f\x7f]/.test(value)) invalid(`Invalid runtime identity ${key}`);
  for (const key of Object.keys(spec.limits ?? {})) if (!Object.hasOwn(QUERY_SPEC_SCHEMA.properties.limits.properties, key)) invalid(`Unknown limit ${key}`);
  let encoded;
  try { encoded = JSON.stringify(spec); } catch { invalid('QuerySpec must be JSON serializable'); }
  if (Buffer.byteLength(encoded, 'utf8') > 262144) invalid('QuerySpec exceeds 262144 UTF-8 bytes');
  queryLimits(spec);
  return compileQuery(spec, APPROVED_UE_POLICY);
}

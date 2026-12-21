import { batchSchema, opId } from './blueprint/blueprint-batch-schema.mjs';
import { dataBatchSchema, dataOperationSchema } from './data/data-batch-schema.mjs';
import { materialBatchSchema } from './material/material-batch-schema.mjs';
import { actorBatchSchema } from './actor/actor-batch-schema.mjs';
import { MAX_REQUEST_BYTES } from './contract/wire.mjs';

export const batchSchemas = Object.freeze({ batch: batchSchema, data_batch: dataBatchSchema, material_batch: materialBatchSchema, actor_batch: actorBatchSchema });
const operations = schema => schema.properties.operations.items.oneOf ?? [schema.properties.operations.items];
const nameOf = item => item.properties.op?.enum[0];

// Keep the initial prompt small. The executor still parses the full action-specific request.
export const batchParameters = {
  type: 'object', additionalProperties: false, required: ['expectedDirty', 'operations'],
  properties: {
    expectedDirty: { type: 'boolean', description: 'Copy the observed package dirty flag.' },
    compileAfter: { type: 'boolean', description: 'Blueprint batch only. Defaults to true.' },
    operations: { type: 'array', minItems: 1, maxItems: 64, description: 'Ordered, unique opId. Material takes up to 16 items with opId, expected and value only. Get exact fields with ue427_read({action:"discover",editAction,op}).',
      items: { type: 'object', additionalProperties: true, required: ['opId'], properties: {
        opId,
        op: { type: 'string', enum: Object.values(batchSchemas).flatMap(operations).map(nameOf).filter(Boolean) },
      } },
    },
  },
};

const observation = {
  batch: 'Read blueprint.structure for graph, component and widget identity. Use $ref only for outputs of earlier operations in the same batch.',
  data_batch: 'Read data.structure for the exact field owner, row identity and expected typed value. Matching struct and field GUIDs are required for user-defined structs.',
  material_batch: 'Read material.structure for the named parameter. Copy the complete observation to expected. Omit op.',
  actor_batch: 'Read world.actors for the active Editor World. Use the exact actor path when available.',
};

export function discoverEdit({ editAction, op, maxOutputBytes }) {
  const batch = batchSchemas[editAction];
  const items = operations(batch);
  const result = { action: 'discover', freshness: 'offline_catalog', editAction, maxRequestBytes: MAX_REQUEST_BYTES, observation: observation[editAction],
    required: ['project', 'session', 'asset', 'action', 'batch'], batch: { required: batch.required, maxOperations: batch.properties.operations.maxItems,
      ...(editAction === 'batch' ? { compileAfter: true } : {}) } };
  if (op === undefined && items.length > 1) {
    result.operations = items.map(item => ({ op: nameOf(item), required: item.required,
      optional: Object.keys(item.properties).filter(k => !item.required.includes(k)) }));
    result.nextAction = 'Repeat discover with the same editAction and one op for its complete operation schema.';
  } else {
    const item = items.find(item => nameOf(item) === op);
    if (!item) throw new TypeError(`Unknown op for ${editAction}. Omit op to discover supported operations.`);
    result.operationSchema = editAction === 'data_batch' ? dataOperationSchema(item) : item;
  }
  const size = Buffer.byteLength(JSON.stringify(result));
  if (size > maxOutputBytes) return { action: 'discover', freshness: 'offline_catalog', editAction, output: { complete: false, requiredBytes: size },
    recovery: { automaticRetry: false, nextAction: `Repeat this discovery with maxOutputBytes set to ${size}.` } };
  return structuredClone(result);
}

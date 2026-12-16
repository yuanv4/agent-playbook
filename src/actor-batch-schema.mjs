const selector = {
  oneOf: [
    { type: 'object', properties: { objectPath: { type: 'string', minLength: 3, maxLength: 1024 } }, required: ['objectPath'], additionalProperties: false },
    { type: 'object', properties: { label: { type: 'string', minLength: 1, maxLength: 256 } }, required: ['label'], additionalProperties: false },
  ],
};
const vec3 = { type: 'array', items: { type: 'number' }, minItems: 3, maxItems: 3 };
const transform = { type: 'object', properties: { location: vec3, rotation: vec3, scale: vec3 }, required: ['location', 'rotation', 'scale'], additionalProperties: false };
const scalar = {
  oneOf: [
    { type: 'object', properties: { type: { type: 'string', enum: ['bool'] }, value: { type: 'boolean' } }, required: ['type', 'value'], additionalProperties: false },
    { type: 'object', properties: { type: { type: 'string', enum: ['int'] }, value: { type: 'integer' } }, required: ['type', 'value'], additionalProperties: false },
    { type: 'object', properties: { type: { type: 'string', enum: ['float'] }, value: { type: 'number' } }, required: ['type', 'value'], additionalProperties: false },
    { type: 'object', properties: { type: { type: 'string', enum: ['name', 'string'] }, value: { type: 'string', maxLength: 1024 } }, required: ['type', 'value'], additionalProperties: false },
    { type: 'object', properties: { type: { type: 'string', enum: ['enum'] }, enumPath: { type: 'string', minLength: 2, maxLength: 1024 }, value: { type: 'string', minLength: 1, maxLength: 256 } }, required: ['type', 'enumPath', 'value'], additionalProperties: false },
  ],
};
const opId = { type: 'string', minLength: 1, maxLength: 100, pattern: '^[A-Za-z_][A-Za-z0-9_]{0,99}$', description: 'Identifier matching ^[A-Za-z_][A-Za-z0-9_]{0,99}$ (underscores only, no hyphens).' };

export const actorBatchSchema = Object.freeze({
  type: 'object',
  properties: {
    expectedDirty: { type: 'boolean' },
    operations: {
      type: 'array', minItems: 1, maxItems: 64,
      items: {
        discriminator: { propertyName: 'op' },
        oneOf: [
          { type: 'object', properties: { opId, op: { enum: ['set_transform'] }, actor: selector, space: { enum: ['relative', 'world'] }, expected: transform, value: transform }, required: ['opId', 'op', 'actor', 'space', 'expected', 'value'], additionalProperties: false },
          { type: 'object', properties: { opId, op: { enum: ['set_property'] }, actor: selector, component: { type: 'string', minLength: 1, maxLength: 1024 }, property: { type: 'string', minLength: 1, maxLength: 256 }, expected: scalar, value: scalar }, required: ['opId', 'op', 'actor', 'property', 'expected', 'value'], additionalProperties: false },
          { type: 'object', properties: { opId, op: { enum: ['set_attachment'] }, actor: selector, expectedParent: { oneOf: [selector, { type: 'null' }] }, parent: { oneOf: [selector, { type: 'null' }] }, expectedSocket: { type: 'string', maxLength: 256 }, socket: { type: 'string', maxLength: 256 }, keepWorldTransform: { type: 'boolean' } }, required: ['opId', 'op', 'actor'], additionalProperties: false },
          { type: 'object', properties: { opId, op: { enum: ['spawn_actor'] }, classPath: { type: 'string', minLength: 2, maxLength: 1024 }, label: { type: 'string', minLength: 1, maxLength: 256 }, transform, folder: { type: 'string', minLength: 1, maxLength: 256 } }, required: ['opId', 'op', 'classPath'], additionalProperties: false },
          { type: 'object', properties: { opId, op: { enum: ['delete_actor'] }, actor: selector, expectedClass: { type: 'string', minLength: 2, maxLength: 1024 } }, required: ['opId', 'op', 'actor'], additionalProperties: false },
        ],
      },
    },
  },
  required: ['expectedDirty', 'operations'],
  additionalProperties: false,
});

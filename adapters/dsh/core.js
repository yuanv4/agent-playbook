import { rawToolDefinitions } from '../../src/core/tools.js';
import { toDshSupportedSchema } from './dsh-schema.mjs';

export * from '../../src/core/index.js';

export const toolDefinitions = Object.freeze(rawToolDefinitions.map((def) => Object.freeze({
  ...def,
  parameters: toDshSupportedSchema(def.parameters),
  output: def.output?.schema ? Object.freeze({ ...def.output, schema: toDshSupportedSchema(def.output.schema) }) : def.output,
})));

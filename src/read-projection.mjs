import { Buffer } from 'node:buffer';

const pointerPattern = '^(?:/(?:[^~/]|~[01])*){0,32}(?![\\s\\S])';
export const projectionSchema = {
  type: 'object', additionalProperties: false, required: ['pointer'],
  description: 'Select output within facts after content and domain selection. This does not change acquisition. Copy nextProjection to continue with the same source and selections.',
  properties: {
    pointer: { type: 'string', maxLength: 2048, pattern: pointerPattern, description: 'RFC6901 pointer within selected facts. Empty selects the root; ~0 and ~1 encode tilde and slash.' },
    offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Window start in UTF-16 code units for strings or items for arrays. Requires limit.' },
    limit: { type: 'integer', minimum: 1, maximum: 4096, description: 'Maximum UTF-16 code units or array items in this window. Requires offset.' },
  },
  dependentRequired: { offset: ['limit'], limit: ['offset'] },
};
const metadataKeys = ['name', 'type', 'declaration_owner', 'array_dim', 'state', 'partial', 'unordered'];
const record = value => value !== null && typeof value === 'object';
const data = (value, key) => record(value) ? Object.getOwnPropertyDescriptor(value, key) : undefined;
const hasValue = descriptor => descriptor !== undefined && Object.hasOwn(descriptor, 'value');

export function validateProjection(value) {
  if (!record(value) || Array.isArray(value)) throw new TypeError('projection must be an object');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(descriptors).some(key => !['pointer', 'offset', 'limit'].includes(key) || !hasValue(descriptors[key]))) throw new TypeError('invalid projection properties');
  const pointer = descriptors.pointer?.value;
  if (typeof pointer !== 'string' || pointer.length > 2048 || !new RegExp(pointerPattern, 'u').test(pointer)) throw new TypeError('invalid projection pointer');
  const windowed = Object.hasOwn(descriptors, 'offset');
  if (windowed !== Object.hasOwn(descriptors, 'limit')) throw new TypeError('projection offset and limit are required together');
  if (!windowed) return { pointer };
  const offset = descriptors.offset.value;
  const limit = descriptors.limit.value;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 4096) throw new TypeError('invalid projection window');
  return { pointer, offset, limit };
}

function descriptorContext(value) {
  if (!record(value) || Array.isArray(value)) return undefined;
  const properties = Object.getOwnPropertyDescriptors(value);
  if (!['name', 'type', 'declaration_owner'].every(key => hasValue(properties[key]) && typeof properties[key].value === 'string')) return undefined;
  return Object.fromEntries(metadataKeys.filter(key => hasValue(properties[key])).map(key => [key, properties[key].value]));
}

export function projectFacts(payload, projection) {
  const selected = validateProjection(projection);
  const tokens = selected.pointer === '' ? [] : selected.pointer.slice(1).split('/').map(token => token.replace(/~1/g, '/').replace(/~0/g, '~'));
  let value = payload;
  let context = descriptorContext(value);
  for (const token of tokens) {
    if (Array.isArray(value) && (!/^(0|[1-9][0-9]*)(?![\s\S])/.test(token) || !Number.isSafeInteger(Number(token)))) throw new TypeError('projection array token must be a safe nonnegative integer');
    const property = data(value, token);
    if (!hasValue(property)) return { facts: { selection: { pointer: selected.pointer, state: 'not_recorded', reason: 'path_not_in_source_payload' }, notSelected: true, ...(context ? { context } : {}) } };
    value = property.value;
    context = descriptorContext(value) ?? context;
  }
  const selection = { pointer: selected.pointer, state: 'present' };
  const facts = { value, selection, notSelected: tokens.length > 0, ...(context ? { context } : {}) };
  if (selected.offset === undefined) return { facts };
  if (typeof value !== 'string' && !Array.isArray(value)) throw new TypeError('projection window requires a string or array');
  const total = value.length;
  if (selected.offset > total) throw new RangeError('projection offset exceeds source length');
  const returned = Math.min(selected.limit, total - selected.offset);
  if (typeof value === 'string') facts.value = value.slice(selected.offset, selected.offset + returned);
  else {
    facts.value = new Array(returned);
    for (let index = 0; index < returned; index++) {
      const property = data(value, String(selected.offset + index));
      if (property && !hasValue(property)) throw new TypeError('projection cannot read an array accessor');
      if (property) facts.value[index] = property.value;
    }
  }
  const complete = selected.offset + returned === total;
  selection.window = { offset: selected.offset, limit: selected.limit, returned, total, unit: typeof value === 'string' ? 'utf16_code_units' : 'items', complete };
  facts.notSelected ||= selected.offset > 0 || returned < total;
  return { facts, ...(!complete ? { nextProjection: { pointer: selected.pointer, offset: selected.offset + returned, limit: selected.limit } } : {}) };
}

export function projectionHints(payload) {
  const hints = [];
  function visit(value, pointer, depth) {
    if (hints.length >= 8 || pointer.length > 2048) return;
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (!['null', 'array', 'object', 'string', 'number', 'boolean'].includes(type)) return;
    const properties = record(value) ? Object.getOwnPropertyDescriptors(value) : undefined;
    const keys = properties ? Object.keys(properties).filter(key => hasValue(properties[key]) && properties[key].enumerable) : [];
    const hint = { pointer, type, ...(['string', 'array'].includes(type) ? { length: value.length } : type === 'object' ? { length: keys.length } : {}) };
    if (Buffer.byteLength(JSON.stringify([...hints, hint]), 'utf8') > 1024) return;
    hints.push(hint);
    if (depth === 2 || !properties) return;
    for (const key of keys) {
      if (Array.isArray(value) && !/^(0|[1-9][0-9]*)(?![\s\S])/.test(key)) continue;
      visit(properties[key].value, `${pointer}/${key.replace(/~/g, '~0').replace(/\//g, '~1')}`, depth + 1);
      if (hints.length === 8) break;
    }
  }
  visit(payload, '', 0);
  return hints;
}

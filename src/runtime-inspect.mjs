import { isAbsolute } from 'node:path';
import { snapshot } from './edit-operations.mjs';

const VERBOSITIES = Object.freeze(['fatal', 'error', 'warning', 'display', 'log', 'verbose', 'very_verbose', 'all']);
const LOG_VERBOSITIES = Object.freeze(['fatal', 'error', 'warning', 'display', 'log', 'verbose', 'very_verbose']);
const BP_STATUSES = Object.freeze(['unknown', 'dirty', 'error', 'up_to_date', 'being_created', 'up_to_date_with_warnings']);
const CONTROL_C0 = /[\x00-\x1f\x7f-\x9f]/;

const isObject = (value) => value && typeof value === 'object' && !Array.isArray(value);
const isNonNegInt = (value, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(value) && value >= 0 && value <= max;
const fail = (msg) => { throw new TypeError(msg); };

export const runtimeInspectSchema = Object.freeze({
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['logs', 'state', 'screenshot'] },
    cursor: { type: 'integer', minimum: 0 },
    max_entries: { type: 'integer', minimum: 1, maximum: 500 },
    max_bytes: { type: 'integer', minimum: 256, maximum: 262144 },
    min_verbosity: { type: 'string', enum: [...VERBOSITIES] },
    categories: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 128 } },
    contains: { type: 'string', maxLength: 256 },
    package_prefix: { type: 'string', minLength: 1, maxLength: 512 },
    max_blueprints: { type: 'integer', minimum: 1, maximum: 200 },
    only_with_issues: { type: 'boolean' },
    output_path: { type: 'string', minLength: 5, maxLength: 512, description: 'Explicit absolute .png file path where the screenshot will be written.' },
    target: { type: 'string', enum: ['auto', 'editor', 'pie'] },
    overwrite: { type: 'boolean' },
  },
  required: ['action'],
  additionalProperties: false,
});

export function parseRuntimeInspectParams(input) {
  const value = snapshot(input, 0, 'runtime inspect params', 16);
  if (!isObject(value) || typeof value.action !== 'string') {
    fail(`invalid runtime inspect params: action is required (one of logs, state, screenshot; got ${JSON.stringify(value?.action)})`);
  }

  if (value.action === 'logs') {
    const allowed = ['action', 'cursor', 'max_entries', 'max_bytes', 'min_verbosity', 'categories', 'contains'];
    const extra = Object.keys(value).filter((k) => !allowed.includes(k));
    if (extra.length > 0) fail(`invalid runtime inspect logs fields: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
    if (value.cursor !== undefined && !isNonNegInt(value.cursor)) fail('invalid runtime inspect cursor: must be a non-negative integer');
    if (value.max_entries !== undefined && (!Number.isInteger(value.max_entries) || value.max_entries < 1 || value.max_entries > 500)) fail('invalid runtime inspect max_entries: must be an integer 1..500');
    if (value.max_bytes !== undefined && (!Number.isInteger(value.max_bytes) || value.max_bytes < 256 || value.max_bytes > 262144)) fail('invalid runtime inspect max_bytes: must be an integer 256..262144');
    if (value.min_verbosity !== undefined && !VERBOSITIES.includes(value.min_verbosity)) fail(`invalid runtime inspect min_verbosity: got ${JSON.stringify(value.min_verbosity)}; expected one of ${VERBOSITIES.join(', ')}`);
    if (value.categories !== undefined) {
      if (!Array.isArray(value.categories) || value.categories.length > 32 || value.categories.some((c) => typeof c !== 'string' || !c || c.length > 128 || CONTROL_C0.test(c))) {
        fail('invalid runtime inspect categories: must be an array of up to 32 non-empty strings');
      }
    }
    if (value.contains !== undefined && (typeof value.contains !== 'string' || value.contains.length > 256 || CONTROL_C0.test(value.contains))) {
      fail('invalid runtime inspect contains: must be a string up to 256 chars');
    }
    return value;
  }

  if (value.action === 'state') {
    const allowed = ['action', 'package_prefix', 'max_blueprints', 'only_with_issues'];
    const extra = Object.keys(value).filter((k) => !allowed.includes(k));
    if (extra.length > 0) fail(`invalid runtime inspect state fields: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
    if (value.package_prefix !== undefined && (typeof value.package_prefix !== 'string' || !value.package_prefix.startsWith('/') || value.package_prefix.length > 512 || CONTROL_C0.test(value.package_prefix))) {
      fail('invalid runtime inspect package_prefix: must start with "/" (max 512 chars)');
    }
    if (value.max_blueprints !== undefined && (!Number.isInteger(value.max_blueprints) || value.max_blueprints < 1 || value.max_blueprints > 200)) {
      fail('invalid runtime inspect max_blueprints: must be an integer 1..200');
    }
    if (value.only_with_issues !== undefined && typeof value.only_with_issues !== 'boolean') {
      fail('invalid runtime inspect only_with_issues: must be a boolean');
    }
    return value;
  }

  if (value.action === 'screenshot') {
    const allowed = ['action', 'output_path', 'target', 'overwrite'];
    const extra = Object.keys(value).filter((k) => !allowed.includes(k));
    if (extra.length > 0) fail(`invalid runtime inspect screenshot fields: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
    const strictAbs = typeof value.output_path === 'string' && (process.platform === 'win32' ? /^[a-z]:[\\/]/i.test(value.output_path) && !value.output_path.slice(2).includes(':') : isAbsolute(value.output_path));
    if (typeof value.output_path !== 'string' || !value.output_path || value.output_path.length > 512 || !strictAbs || !value.output_path.toLowerCase().endsWith('.png') || CONTROL_C0.test(value.output_path)) {
      fail(`invalid runtime inspect output_path: must be an absolute .png file path (got ${JSON.stringify(value.output_path)})`);
    }
    if (value.target !== undefined && !['auto', 'editor', 'pie'].includes(value.target)) {
      fail(`invalid runtime inspect target: got ${JSON.stringify(value.target)}; expected one of auto, editor, pie`);
    }
    if (value.overwrite !== undefined && typeof value.overwrite !== 'boolean') {
      fail('invalid runtime inspect overwrite: must be a boolean');
    }
    return value;
  }

  fail(`unsupported runtime inspect action: got ${JSON.stringify(value.action)}; expected one of logs, state, screenshot`);
}

export function assertRuntimeInspectReceipt(value, request) {
  if (!isObject(value)) throw new Error('invalid runtime inspect receipt');
  if (value.compiled_by_request !== false || value.loaded_by_request !== false || value.pie_started_by_request !== false) {
    throw new Error('runtime inspect receipt must report zero implicit compile/load/PIE side effects');
  }
  if (value.action !== request.runtime.action) {
    throw new Error('runtime inspect receipt action mismatch');
  }

  if (value.action === 'logs') {
    if (!isNonNegInt(value.cursor_in) || !isNonNegInt(value.next_cursor) || !isNonNegInt(value.head_seq) || !isNonNegInt(value.earliest_seq)) {
      throw new Error('invalid runtime inspect logs cursors');
    }
    if (typeof value.cursor_gap !== 'boolean' || typeof value.truncated !== 'boolean' || !['none', 'max_entries', 'max_bytes'].includes(value.truncated_reason) || !isNonNegInt(value.returned_bytes)) {
      throw new Error('invalid runtime inspect logs metadata');
    }
    if (!Array.isArray(value.entries)) throw new Error('invalid runtime inspect logs entries');
    for (const entry of value.entries) {
      if (!isObject(entry) || !isNonNegInt(entry.seq) || entry.seq <= 0 || typeof entry.timestamp !== 'string' || typeof entry.category !== 'string' || !LOG_VERBOSITIES.includes(entry.verbosity) || typeof entry.message !== 'string') {
        throw new Error('invalid runtime inspect log entry');
      }
    }
    return;
  }

  if (value.action === 'state') {
    if (typeof value.editor_busy !== 'boolean' || typeof value.busy_reason !== 'string') {
      throw new Error('invalid runtime inspect busy state');
    }
    if (!isObject(value.pie) || typeof value.pie.active !== 'boolean' || typeof value.pie.simulating !== 'boolean' || typeof value.pie.paused !== 'boolean' || typeof value.pie.world_name !== 'string' || typeof value.pie.owned_by_bridge !== 'boolean' || typeof value.pie.run_id !== 'string') {
      throw new Error('invalid runtime inspect pie state');
    }
    if (!isObject(value.editor_world) || typeof value.editor_world.valid !== 'boolean' || typeof value.editor_world.name !== 'string' || typeof value.editor_world.package !== 'string' || typeof value.editor_world.dirty !== 'boolean') {
      throw new Error('invalid runtime inspect editor_world state');
    }
    if (!isObject(value.log_buffer) || !isNonNegInt(value.log_buffer.earliest_seq) || !isNonNegInt(value.log_buffer.head_seq) || !isNonNegInt(value.log_buffer.buffered_entries) || !isNonNegInt(value.log_buffer.buffered_bytes)) {
      throw new Error('invalid runtime inspect log_buffer state');
    }
    const diag = value.compile_diagnostics;
    if (!isObject(diag) || typeof diag.package_prefix !== 'string' || typeof diag.only_with_issues !== 'boolean' || !isNonNegInt(diag.total_loaded_matching) || !isNonNegInt(diag.returned_blueprints) || typeof diag.truncated !== 'boolean' || !Array.isArray(diag.blueprints)) {
      throw new Error('invalid runtime inspect compile_diagnostics');
    }
    for (const bp of diag.blueprints) {
      if (!isObject(bp) || typeof bp.asset !== 'string' || typeof bp.name !== 'string' || !BP_STATUSES.includes(bp.status) || typeof bp.dirty !== 'boolean' || typeof bp.being_compiled !== 'boolean' || !isNonNegInt(bp.total_node_messages) || typeof bp.node_messages_truncated !== 'boolean' || !Array.isArray(bp.node_messages)) {
        throw new Error('invalid runtime inspect blueprint diagnostic');
      }
    }
    return;
  }

  if (value.action === 'screenshot') {
    if (value.wrote_file !== true || typeof value.output_path !== 'string' || !value.output_path || !['editor', 'pie'].includes(value.captured_target) || (value.capture_source !== undefined && !['slate_viewport', 'scene_viewport'].includes(value.capture_source)) || !Number.isInteger(value.width) || value.width <= 0 || !Number.isInteger(value.height) || value.height <= 0 || !Number.isInteger(value.bytes) || value.bytes < 24 || value.format !== 'png') {
      throw new Error('invalid runtime inspect screenshot receipt');
    }
    return;
  }

  throw new Error('unsupported runtime inspect receipt action');
}

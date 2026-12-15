import { snapshot } from './edit-operations.mjs';

const ACTIONS = Object.freeze(['pie_start', 'pie_status', 'pie_stop', 'automation_list', 'automation_run', 'automation_status', 'automation_stop']);
const PIE_STATES = Object.freeze(['idle', 'starting', 'running', 'stopping']);
const AUTO_STATES = Object.freeze(['idle', 'running', 'completed', 'cancelled']);
const CONTROL_C0 = /[\x00-\x1f\x7f-\x9f]/;

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const isNonNegInt = (v, max = Number.MAX_SAFE_INTEGER) => Number.isInteger(v) && v >= 0 && v <= max;
const fail = (msg) => { throw new TypeError(msg); };

export const PLAY_MUTATING_ACTIONS = Object.freeze(['pie_start', 'pie_stop', 'automation_run', 'automation_stop']);

export const playControlSchema = Object.freeze({
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...ACTIONS] },
    simulate: { type: 'boolean' },
    run_id: { type: 'string', minLength: 1, maxLength: 128 },
    filter: { type: 'string', maxLength: 256 },
    limit: { type: 'integer', minimum: 1, maximum: 500 },
    tests: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 256 } },
    match_prefix: { type: 'boolean' },
  },
  required: ['action'],
  additionalProperties: false,
});

export function parsePlayControlParams(input) {
  const value = snapshot(input, 0, 'play control params', 16);
  if (!isObject(value) || typeof value.action !== 'string' || !ACTIONS.includes(value.action)) {
    fail(`invalid play control action: got ${JSON.stringify(value?.action)}; expected one of ${ACTIONS.join(', ')}`);
  }
  const checkKeys = (allowed, label) => {
    const extra = Object.keys(value).filter((k) => !allowed.includes(k));
    if (extra.length > 0) fail(`${label}: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
  };

  if (value.action === 'pie_start') {
    checkKeys(['action', 'simulate'], 'invalid pie_start fields');
    if (value.simulate !== undefined && typeof value.simulate !== 'boolean') fail('invalid pie_start simulate: must be a boolean');
    return value;
  }
  if (value.action === 'pie_status' || value.action === 'automation_status') {
    checkKeys(['action'], `invalid ${value.action} fields`);
    return value;
  }
  if (value.action === 'pie_stop' || value.action === 'automation_stop') {
    checkKeys(['action', 'run_id'], `invalid ${value.action} fields`);
    if (value.run_id !== undefined && (typeof value.run_id !== 'string' || !value.run_id || value.run_id.length > 128 || CONTROL_C0.test(value.run_id))) fail('invalid run_id: must be a non-empty string (max 128 chars)');
    return value;
  }
  if (value.action === 'automation_list') {
    checkKeys(['action', 'filter', 'limit'], 'invalid automation_list fields');
    if (value.filter !== undefined && (typeof value.filter !== 'string' || value.filter.length > 256 || CONTROL_C0.test(value.filter))) fail('invalid automation_list filter: must be a string up to 256 chars');
    if (value.limit !== undefined && (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 500)) fail('invalid automation_list limit: must be an integer 1..500');
    return value;
  }
  if (value.action === 'automation_run') {
    checkKeys(['action', 'tests', 'match_prefix'], 'invalid automation_run fields');
    if (!Array.isArray(value.tests) || value.tests.length < 1 || value.tests.length > 32 || value.tests.some((t) => typeof t !== 'string' || !t || t.length > 256 || CONTROL_C0.test(t))) fail('invalid automation_run tests: must be a non-empty array of up to 32 test name strings');
    if (value.match_prefix !== undefined && typeof value.match_prefix !== 'boolean') fail('invalid automation_run match_prefix: must be a boolean');
    return value;
  }
  fail('unsupported play control action');
}

function assertPieShape(pie) {
  if (!isObject(pie) || typeof pie.active !== 'boolean' || typeof pie.simulating !== 'boolean' || typeof pie.paused !== 'boolean' || typeof pie.world_name !== 'string' || !PIE_STATES.includes(pie.state) || typeof pie.owned_by_bridge !== 'boolean' || typeof pie.run_id !== 'string' || typeof pie.stop_requested !== 'boolean') {
    throw new Error('invalid play control pie state');
  }
}

function assertAutomationShape(auto) {
  if (!isObject(auto) || typeof auto.run_id !== 'string' || !AUTO_STATES.includes(auto.state) || typeof auto.cancel_requested !== 'boolean' || !isNonNegInt(auto.total_tests) || !isNonNegInt(auto.completed_tests) || !isNonNegInt(auto.passed_tests) || !isNonNegInt(auto.failed_tests) || typeof auto.current_test !== 'string' || !Array.isArray(auto.results)) {
    throw new Error('invalid play control automation state');
  }
  for (const r of auto.results) {
    if (!isObject(r) || typeof r.test_name !== 'string' || typeof r.full_path !== 'string' || typeof r.passed !== 'boolean' || !isNonNegInt(r.errors) || !isNonNegInt(r.warnings) || !isNonNegInt(r.total_events) || !Array.isArray(r.events)) {
      throw new Error('invalid play control automation test result');
    }
  }
}

export function assertPlayControlReceipt(value, request) {
  if (!isObject(value) || value.action !== request.play.action) throw new Error('play control receipt action mismatch');
  if (value.action === 'pie_start') {
    assertPieShape(value.pie);
    if (value.started_requested !== true) throw new Error('invalid pie_start receipt');
    return;
  }
  if (value.action === 'pie_status') {
    assertPieShape(value.pie);
    return;
  }
  if (value.action === 'pie_stop') {
    assertPieShape(value.pie);
    if (typeof value.stop_requested !== 'boolean' || typeof value.stopped !== 'boolean') throw new Error('invalid pie_stop receipt');
    if ((value.pie.active || value.pie.state !== 'idle') && value.stopped === true) throw new Error('pie_stop cannot report stopped=true while PIE is active or not idle');
    return;
  }
  if (value.action === 'automation_list') {
    if (!isNonNegInt(value.total_matching) || typeof value.truncated !== 'boolean' || !Array.isArray(value.tests)) throw new Error('invalid automation_list receipt');
    return;
  }
  if (value.action === 'automation_run' || value.action === 'automation_status') {
    assertAutomationShape(value.automation);
    return;
  }
  if (value.action === 'automation_stop') {
    assertAutomationShape(value.automation);
    if (typeof value.stop_requested !== 'boolean' || typeof value.stopped !== 'boolean') throw new Error('invalid automation_stop receipt');
    if (value.automation.state === 'running' && value.stopped === true) throw new Error('automation_stop cannot report stopped=true while running');
    return;
  }
  throw new Error('unsupported play control receipt action');
}

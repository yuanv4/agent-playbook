import { snapshot } from './edit-operations.mjs';

const EXEC_MODES = Object.freeze(['execute_statement', 'evaluate_statement', 'execute_file']);
const FILE_SCOPES = Object.freeze(['private', 'public']);
const LOG_TYPES = Object.freeze(['info', 'warning', 'error']);
const CONTROL_C0_NO_WS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;

const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v);
const fail = (msg) => { throw new TypeError(msg); };

export const pythonExecSchema = Object.freeze({
  type: 'object',
  properties: {
    code: { type: 'string', minLength: 1, maxLength: 32768, description: 'Python statement, expression, or file path/command to execute in the Editor.' },
    execution_mode: { type: 'string', enum: [...EXEC_MODES] },
    file_execution_scope: { type: 'string', enum: [...FILE_SCOPES] },
    unattended: { type: 'boolean' },
    undo_group: { type: 'boolean', description: 'Wrap execution in one Editor Undo transaction (default true; does not guarantee rollback of disk/external/non-transactional side effects).' },
    undo_description: { type: 'string', minLength: 1, maxLength: 128 },
  },
  required: ['code'],
  additionalProperties: false,
});

export function parsePythonExecParams(input) {
  const value = snapshot(input, 0, 'python exec params', 16);
  const allowed = ['code', 'execution_mode', 'file_execution_scope', 'unattended', 'undo_group', 'undo_description'];
  if (!isObject(value)) fail(`invalid python exec fields: expected an object; allowed keys: ${allowed.join(', ')}`);
  const extra = Object.keys(value).filter((k) => !allowed.includes(k));
  if (extra.length > 0) fail(`invalid python exec fields: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
  if (typeof value.code !== 'string' || !value.code || value.code.length > 32768 || CONTROL_C0_NO_WS.test(value.code)) {
    fail('invalid python code: required non-empty string (max 32768 chars, no control chars)');
  }
  if (value.execution_mode !== undefined && !EXEC_MODES.includes(value.execution_mode)) {
    fail(`invalid python execution_mode: got ${JSON.stringify(value.execution_mode)}; expected one of ${EXEC_MODES.join(', ')}`);
  }
  if (value.file_execution_scope !== undefined && !FILE_SCOPES.includes(value.file_execution_scope)) {
    fail(`invalid python file_execution_scope: got ${JSON.stringify(value.file_execution_scope)}; expected one of ${FILE_SCOPES.join(', ')}`);
  }
  if (value.unattended !== undefined && typeof value.unattended !== 'boolean') fail('invalid python unattended: must be a boolean');
  if (value.undo_group !== undefined && typeof value.undo_group !== 'boolean') fail('invalid python undo_group: must be a boolean');
  if (value.undo_description !== undefined && (typeof value.undo_description !== 'string' || !value.undo_description || value.undo_description.length > 128 || CONTROL_C0_NO_WS.test(value.undo_description))) {
    fail('invalid python undo_description: must be a non-empty string (max 128 chars)');
  }
  return value;
}

export function assertPythonExecReceipt(value) {
  if (!isObject(value)) throw new Error('invalid python exec receipt');
  if (value.sandboxed !== false || value.undo_guarantees_full_rollback !== false || value.may_have_external_or_disk_side_effects !== true || value.timeout_does_not_prove_stopped !== true) {
    throw new Error('python exec receipt missing required safety disclosures');
  }
  if (value.executed !== true || typeof value.succeeded !== 'boolean' || !EXEC_MODES.includes(value.execution_mode) || typeof value.undo_group_used !== 'boolean' || typeof value.command_result !== 'string' || typeof value.log_output_truncated !== 'boolean' || !Array.isArray(value.log_output)) {
    throw new Error('invalid python exec receipt payload');
  }
  for (const entry of value.log_output) {
    if (!isObject(entry) || !LOG_TYPES.includes(entry.type) || typeof entry.output !== 'string') {
      throw new Error('invalid python exec log entry');
    }
  }
}

import { createHash } from 'node:crypto';

export const QUERY_VERSION = 'ue427-cpp-query-v1';
export const QUERY_ABI = 'int UE427QueryRun(const char* inputUtf8, unsigned inputBytes, void* outputContext, void(*writeOutput)(void*,const char*,unsigned))';
export const QUERY_STATUS = Object.freeze({ success: 0, invalid_input: 1, budget: 2, cancelled: 3, execute: 4, serialization: 5 });
export class QueryError extends Error {
  constructor(stage, code, message, offset) {
    super(message); this.name = 'QueryError'; this.diagnostic = { stage, code, message, ...(offset === undefined ? {} : { offset }) };
  }
}
export function digest(value) { return createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex'); }
export function queryIdentity(spec) { return digest({ version: spec.version, target: spec.target, parameters: spec.parameters, source: spec.source, limits: spec.limits, expectedRuntime: spec.expectedRuntime }); }
function fail(code, message, offset) { throw new QueryError('policy', code, message, offset); }
const scalarTypes = new Set(['number', 'boolean', 'string']);
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function validatePolicy(policy) {
  if (!policy || typeof policy.id !== 'string' || !policy.id || typeof policy.version !== 'string' || !policy.types) fail('invalid_policy', 'A versioned trusted API policy is required');
  for (const [name, type] of Object.entries(policy.types)) {
    if (!identifier.test(name) || typeof type.cppType !== 'string' || !type.cppType || !type.members) fail('invalid_policy', `Invalid type ${name}`);
    for (const [member, signature] of Object.entries(type.members)) {
      if (!identifier.test(member) || !identifier.test(signature.cppName ?? member) || signature.audited !== true || !['method', 'field'].includes(signature.kind) || !scalarTypes.has(signature.result) || !Array.isArray(signature.parameters) || signature.parameters.some(p => !scalarTypes.has(p)) || (signature.kind === 'field' && signature.parameters.length)) fail('invalid_policy', `Member ${name}.${member} must have an audited scalar signature`);
    }
  }
  return policy;
}
function tokenize(source) {
  const tokens = []; let i = 0;
  while (i < source.length) {
    if (/\s/.test(source[i])) { i++; continue; }
    const offset = i; const rest = source.slice(i); let m;
    if ((m = /^(?:[A-Za-z_][A-Za-z0-9_]*)/.exec(rest))) tokens.push({ kind: 'id', value: m[0], offset });
    else if ((m = /^(?:\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(rest))) {
      const value = Number(m[0]); if (!Number.isFinite(value)) throw new QueryError('parse', 'number_range', 'Number must be finite', i);
      tokens.push({ kind: 'number', value, offset });
    } else if (source[i] === '"') {
      let end = i + 1; let escaped = false;
      for (; end < source.length; end++) { if (!escaped && source[end] === '"') break; if (!escaped && source[end] === '\\') escaped = true; else escaped = false; }
      if (end === source.length) throw new QueryError('parse', 'string', 'Unterminated string', i);
      const raw = source.slice(i, end + 1); let value;
      try { value = JSON.parse(raw); } catch { throw new QueryError('parse', 'string', 'Strings use JSON escaping', i); }
      tokens.push({ kind: 'string', value, offset }); i = end + 1; continue;
    } else if ((m = /^(?:&&|\|\||==|!=|<=|>=|[().,;!+*/%<>-])/.exec(rest))) tokens.push({ kind: m[0], value: m[0], offset });
    else throw new QueryError('parse', 'token', `Unexpected token ${JSON.stringify(source[i])}`, i);
    i += m[0].length;
  }
  tokens.push({ kind: 'eof', offset: i }); return tokens;
}
const precedence = { '||': 1, '&&': 2, '==': 3, '!=': 3, '<': 4, '>': 4, '<=': 4, '>=': 4, '+': 5, '-': 5, '*': 6, '/': 6, '%': 6 };
export function compileQuery(spec, policy) {
  validatePolicy(policy);
  if (!spec || spec.version !== QUERY_VERSION) fail('query_version', `Expected ${QUERY_VERSION}`);
  if (typeof spec.source !== 'string' || !spec.source.trim() || spec.source.length > 65536) fail('source_size', 'Source must contain 1..65536 characters');
  const type = typeof spec.target?.type === 'string' && Object.hasOwn(policy.types, spec.target.type) ? policy.types[spec.target.type] : null; if (!type) fail('target_type', 'Target type is not approved');
  const tokens = tokenize(spec.source); let index = 0, nodes = 0;
  const peek = () => tokens[index];
  function take(kind, value) { const t = peek(); if (t.kind !== kind || (value !== undefined && t.value !== value)) throw new QueryError('parse', 'expected_token', `Expected ${value ?? kind}`, t.offset); index++; return t; }
  function node(value) { if (++nodes > 2048) fail('complexity', 'Query exceeds 2048 expression nodes'); return value; }
  function expression(min = 0, depth = 0) {
    if (depth > 64) fail('complexity', 'Expression nesting exceeds 64');
    let left; const token = peek();
    if (['number', 'string'].includes(token.kind)) { index++; left = node({ kind: 'literal', type: token.kind, value: token.value }); }
    else if (token.kind === 'id' && ['true', 'false'].includes(token.value)) { index++; left = node({ kind: 'literal', type: 'boolean', value: token.value === 'true' }); }
    else if (token.kind === '(') { take('('); left = expression(0, depth + 1); take(')'); }
    else if (['!', '-', '+'].includes(token.kind)) {
      index++; const operand = expression(7, depth + 1); const expected = token.kind === '!' ? 'boolean' : 'number';
      if (operand.type !== expected) fail('operand_type', `${token.kind} requires ${expected}`, token.offset);
      left = node({ kind: 'unary', type: expected, op: token.kind, operand });
    } else if (token.kind === 'id' && token.value === 'target') {
      take('id', 'target'); take('.'); const member = take('id'); const signature = Object.hasOwn(type.members, member.value) ? type.members[member.value] : null;
      if (!signature) fail('unapproved_member', `Unapproved member ${member.value}`, member.offset);
      const args = [];
      if (signature.kind === 'method') {
        take('('); if (peek().kind !== ')') { do { if (args.length) take(','); args.push(expression(0, depth + 1)); } while (peek().kind === ','); } take(')');
      }
      if (args.length !== signature.parameters.length || args.some((a, i) => a.type !== signature.parameters[i])) fail('argument_type', `Invalid arguments to ${member.value}`, member.offset);
      left = node({ kind: 'member', type: signature.result, name: member.value, args });
    } else throw new QueryError('parse', 'expression', 'Expected a scalar literal, target member or scalar expression', token.offset);
    while (Object.hasOwn(precedence, peek().kind) && precedence[peek().kind] >= min) {
      const op = tokens[index++].kind; const right = expression(precedence[op] + 1, depth + 1);
      const logical = ['&&', '||'].includes(op); const equal = ['==', '!='].includes(op); const comparison = ['<', '>', '<=', '>='].includes(op);
      if (left.type !== right.type || (logical ? left.type !== 'boolean' : equal ? false : left.type !== 'number')) fail('operand_type', `Incompatible operands for ${op}`);
      left = node({ kind: 'binary', type: logical || equal || comparison ? 'boolean' : 'number', op, left, right });
    }
    return left;
  }
  const outputs = [], keys = new Set();
  while (peek().kind !== 'eof') {
    take('id', 'emit'); take('('); const key = take('string');
    if (keys.has(key.value) || key.value.length > 256) fail('output_key', 'Output keys must be unique and at most 256 characters', key.offset);
    keys.add(key.value); take(','); const value = expression(); take(')'); take(';'); outputs.push({ key: key.value, value });
    if (outputs.length > 256) fail('output_count', 'At most 256 output fields are allowed');
  }
  if (!outputs.length) fail('empty_query', 'At least one emit is required');
  return { version: QUERY_VERSION, queryHash: queryIdentity(spec), targetType: spec.target.type, policyId: policy.id, policyVersion: policy.version, policyHash: digest(policy), outputs, cost: nodes + outputs.length };
}
// Encode all bytes so no source character can become C++ syntax, including NUL and non-ASCII.
export function cppString(value) { const bytes = Buffer.from(value, 'utf8'); return `std::string(${[...bytes].map(b => `"\\x${b.toString(16).padStart(2, '0')}"`).join('') || '""'}, ${bytes.length})`; }
export function emitExpression(expr, type) {
  if (expr.kind === 'literal') return expr.type === 'string' ? cppString(expr.value) : expr.type === 'boolean' ? String(expr.value) : `double(${expr.value})`;
  if (expr.kind === 'member') {
    const sig = type.members[expr.name]; const access = `target.${sig.cppName ?? expr.name}${sig.kind === 'method' ? `(${expr.args.map(a => emitExpression(a, type)).join(', ')})` : ''}`;
    return `query_${sig.result}(${access})`;
  }
  if (expr.kind === 'unary') return `(${expr.op}${emitExpression(expr.operand, type)})`;
  const left = emitExpression(expr.left, type), right = emitExpression(expr.right, type);
  if (expr.op === '/' || expr.op === '%') return `query_${expr.op === '/' ? 'divide' : 'modulo'}(${left}, ${right})`;
  return `(${left} ${expr.op} ${right})`;
}

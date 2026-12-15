import { parseArgs } from 'node:util';
import { rawToolDefinitions } from '../core/tools.js';
import { localPath, readBytes, utf8 } from './files.mjs';

const names = { search: 'search', read: 'read', inspect: 'inspect_runtime', edit: 'edit', play: 'play', python: 'python', bridge: 'bridge', build: 'build' };
export const commands = new Map(Object.entries(names).map(([group, suffix]) => [group, rawToolDefinitions.find(def => def.name === 'ue427_' + suffix)]));
const path = { type: 'string' };
const size = { type: 'integer' };
const extra = {
  performance: { properties: { csv: path, log: path, metadata: path, observationLog: path, maxInputBytes: size, maxOutputBytes: size }, required: ['csv', 'log', 'metadata'] },
  lookup: { properties: { project: path, session: path, requestId: path }, required: ['project', 'session', 'requestId'] },
};
for (const [name, params] of Object.entries(extra)) commands.set(name, { name, parameters: { type: 'object', additionalProperties: false, ...params } });

const limit = 1024 * 1024;
const flag = key => key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()).replaceAll('_', '-');
const scalars = new Set(['string', 'integer', 'number', 'boolean']);

async function readInput(file, signal) {
  if (file !== '-') return utf8(await readBytes(await localPath(file), limit, signal));
  if (process.stdin.isTTY) throw new TypeError('--input - requires piped UTF-8 JSON');
  const chunks = [];
  let bytes = 0;
  const stop = () => process.stdin.destroy(signal.reason);
  signal.throwIfAborted();
  signal.addEventListener('abort', stop, { once: true });
  try {
    for await (const chunk of process.stdin) {
      bytes += chunk.length;
      if (bytes > limit) throw new RangeError(`Input exceeds ${limit} bytes`);
      chunks.push(chunk);
    }
    return utf8(Buffer.concat(chunks));
  } finally { signal.removeEventListener('abort', stop); }
}

function parseJSON(text) {
  try {
    return JSON.parse(text, (_, value) => {
      if (typeof value === 'number' && !Number.isFinite(value)) throw new TypeError('Expected finite JSON numbers');
      return value;
    });
  } catch (error) {
    if (error instanceof SyntaxError) throw new TypeError('Invalid JSON syntax');
    throw error;
  }
}

// Check keys before using the parser's last-value-wins result.
export function parseObject(text) {
  const value = parseJSON(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected a JSON object');
  const stack = [];
  for (const [token] of text.matchAll(/"(?:[^"\\]|\\.)*"\s*:?|[{}[\]]/g)) {
    if (token === '{' || token === '[') {
      if (stack.length >= 32) throw new RangeError('JSON exceeds 32 levels');
      stack.push(new Set());
    } else if (token === '}' || token === ']') stack.pop();
    else if (token.endsWith(':')) {
      const key = JSON.parse(token.slice(0, -1));
      const keys = stack.at(-1);
      if (keys.has(key)) throw new TypeError('Duplicate JSON field: ' + key);
      keys.add(key);
    }
  }
  return value;
}

function number(text, key, max) {
  const n = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(n) || n < 1 || n > max) throw new TypeError(`Expected ${key} in 1..${max}`);
  return n;
}

export function parseCommand(argv) {
  const [group, ...rest] = argv;
  const schema = group === 'schema';
  const command = schema ? rest[0] : group;
  const definition = commands.get(command);
  if (schema && rest.length === 0) return { schema, result: Object.fromEntries(commands) };
  if (!definition) throw new TypeError('Unknown command. Use ue427 --help');
  if (schema) {
    if (rest.length !== 1) throw new TypeError('Usage: ue427 schema [command]');
    return { schema, result: definition };
  }
  const { properties } = definition.parameters;
  const fields = new Map(Object.keys(properties).filter(k => k !== 'action' && k !== 'timeoutMs' && scalars.has(properties[k].type)).map(k => [flag(k), k]));
  const options = Object.fromEntries([...fields.keys(), 'input', 'timeout-ms', 'output-limit', ...(group === 'read' ? ['manifest', 'artifact-root'] : [])].map(k => [k, { type: 'string' }]));
  options.ipc = { type: 'boolean' };
  options.confirm = { type: 'boolean' };
  const { values, positionals, tokens } = parseArgs({ args: rest, options, allowPositionals: true, tokens: true });
  if (tokens.filter(t => t.kind === 'option').length !== Object.keys(values).length) throw new TypeError('Duplicate option');
  if (values['artifact-root'] !== undefined && !values.manifest) throw new TypeError('--artifact-root requires --manifest');
  if (positionals.length > 1 || (positionals.length && !properties.action)) throw new TypeError('Unexpected positional argument');
  return { group, definition, fields, values, action: positionals[0],
    timeout: number(values['timeout-ms'] ?? (group === 'build' || group === 'bridge' ? '1800000' : '150000'), '--timeout-ms', 3600000),
    outputLimit: number(values['output-limit'] ?? '1048576', '--output-limit', 16777216) };
}

export async function argumentsFor(command, signal) {
  const { group, definition, fields, values, action } = command;
  const { properties } = definition.parameters;
  if (values.confirm && values.input === '-') {
    throw Object.assign(new Error('Confirmation needs terminal input. Use --input with a file.'), { code: 'approval_denied' });
  }
  const args = values.input === undefined ? {} : parseObject(await readInput(values.input, signal));
  const set = (key, value) => {
    if (Object.hasOwn(args, key)) throw new TypeError('Conflicting field: ' + key);
    args[key] = value;
  };
  if (action !== undefined) set('action', action);
  for (const [option, key] of fields) {
    const value = values[option];
    if (value === undefined) continue;
    set(key, properties[key].type === 'string' ? value : parseJSON(value));
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(properties, key)) throw new TypeError('Unknown field: ' + key);
    const { type, enum: choices } = properties[key];
    const kind = Array.isArray(value) ? 'array' : typeof value;
    if (value === null || (type === 'integer' ? !Number.isSafeInteger(value) : type && type !== kind) || (choices && !choices.includes(value))) throw new TypeError('Invalid field: ' + key);
  }
  if (properties.action && group !== 'read' && !args.action) throw new TypeError(`Select an action: ${properties.action.enum.join(', ')}`);
  if (group === 'read' && args.asset !== undefined && (args.target !== undefined || args.action === 'discover')) throw new TypeError('Use target for discovery. Choose either asset or target for a structure read');
  if (group === 'read' && args.recipe === 'blueprint.structure' && args.content === undefined) args.content = args.recipe;
  if (group === 'performance' && definition.parameters.required.some(key => !args[key])) throw new TypeError('Performance requires csv, log and metadata');
  return args;
}

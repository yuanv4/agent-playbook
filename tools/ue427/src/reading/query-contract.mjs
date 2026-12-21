import path from 'node:path';
import { queryIdentity } from '../query/compiler.mjs';
import { createHash } from 'node:crypto';
import { snapshot } from '../edit-operations.mjs';
import { BUILD_ID, QUERY_READ_BUILDS } from '../contract/wire.mjs';

export const QUERY_VERSION = 'ue427-cpp-query-v1';
export const QUERY_CAPABILITY = 'cpp_query_v1';
export const QUERY_POLICY = 'ue427-read-policy-v1';
export { BUILD_ID as QUERY_BRIDGE_BUILD };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && value.trim() === value && !/[\x00-\x1f\x7f]/.test(value);
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function exact(value, keys, name) {
  if (!plain(value) || Object.keys(value).some(key => !keys.includes(key))) throw new TypeError(`Invalid ${name}`);
}
function ordered(value) {
  if (Array.isArray(value)) return value.map(ordered);
  if (plain(value)) return Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, ordered(value[key])]));
  return value;
}
export function queryDigest(value) { return createHash('sha256').update(JSON.stringify(ordered(value))).digest('hex'); }

export function recipeQueryPlan(recipeId) {
  return { version: QUERY_VERSION, recipeId, queryHash: queryDigest({ version: QUERY_VERSION, recipeId, policy: QUERY_POLICY }) };
}

export function queryArtifact(input, build = BUILD_ID) {
  const artifact = snapshot(input, 0, 'query artifact', 8);
  exact(artifact, ['path', 'sha256', 'engine', 'bridge', 'toolchain', 'policy'], 'query artifact');
  if (!text(artifact.path) || !path.isAbsolute(artifact.path) || !artifact.path.toLowerCase().endsWith('.dll') || !hash(artifact.sha256) || !text(artifact.engine) || !QUERY_READ_BUILDS.includes(build) || artifact.bridge !== build || !text(artifact.toolchain) || !text(artifact.policy)) throw new TypeError('Query artifact requires a complete approved runtime identity');
  return Object.freeze(artifact);
}

export function querySelection(input, build = BUILD_ID) {
  const query = snapshot(input, 0, 'query selection', 8);
  exact(query, ['version', 'recipeId', 'queryHash', 'artifact'], 'query selection');
  if (query.version !== QUERY_VERSION || !text(query.recipeId) || !hash(query.queryHash)) throw new TypeError('Invalid query identity');
  return Object.freeze({ ...query, artifact: queryArtifact(query.artifact, build) });
}

export function queryRequestData(input, build = BUILD_ID) {
  const value = snapshot(input, 0, 'query request', 10);
  exact(value, ['operation', 'view', 'project', 'asset', 'session', 'query', 'parameters', 'loadIfNeeded'], 'query request');
  if (value.operation !== 'query' || value.view !== 'query' || !text(value.project) || !path.isAbsolute(value.project) || !value.project.toLowerCase().endsWith('.uproject') || !text(value.asset) || !/^\/(?:[^\s./\\]+\/)*[^\s./\\]+$/.test(value.asset) || value.session !== undefined && !text(value.session) || value.loadIfNeeded !== undefined && value.loadIfNeeded !== false) throw new TypeError('Invalid resident query request');
  if (!plain(value.parameters)) throw new TypeError('Invalid query parameters');
  if (value.parameters.loadIfNeeded !== undefined && value.parameters.loadIfNeeded !== false) throw new TypeError('Queries never load assets');
  const query = querySelection(value.query, build);
  if (value.parameters.operation === 'cpp' && (!plain(value.parameters.querySpec) || query.recipeId !== 'cpp.query' || queryIdentity(value.parameters.querySpec) !== query.queryHash)) throw new TypeError('Constrained query source does not match its expected query identity');
  return { operation: 'query', view: 'query', project: value.project, asset: value.asset, session: value.session, loadIfNeeded: false, query, parameters: value.parameters };
}

export function queryEcho(query) {
  return { version: query.version, recipeId: query.recipeId, queryHash: query.queryHash, artifactSha256: query.artifact.sha256, policy: query.artifact.policy };
}
export function assertQueryEcho(actual, expected) {
  if (!plain(actual) || queryDigest(actual) !== queryDigest(queryEcho(expected))) throw new Error('Query receipt identity or policy mismatch');
}

export function logicalQueryRequest(request) {
  const parameters = request.parameters;
  if (!plain(parameters) || !['read', 'inspect', 'inspect_niagara', 'cpp'].includes(parameters.operation)) throw new TypeError('Invalid query result contract');
  if (parameters.operation === 'cpp') return { ...parameters, project: request.project, asset: request.asset, session: request.session };
  if (!['properties', 'full', 'functions', 'defaults', 'data', 'material', 'world'].includes(parameters.view)) throw new TypeError('Unsupported query result view');
  return { ...parameters, project: request.project, asset: request.asset, session: request.session, loadIfNeeded: false };
}

export function queryDiagnostic(phase, code, message, extra = {}) {
  return { phase, code, message, retryable: false, ...extra };
}

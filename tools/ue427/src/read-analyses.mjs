import path from 'node:path';
import { logicalQueryRequest, queryRequestData } from './reading/query-contract.mjs';
import { parseOfflineReceipt } from './protocol.mjs';
import { OFFLINE_READ_BUILDS, HISTORICAL_DATA_BUILD_ID } from './contract/wire.mjs';
import { OFFLINE_RECIPES } from './reading/recipes/offline/index.mjs';
import { executeOfflineRecipe } from './reading/recipes/offline/recipe.mjs';

const INPUT_BYTES = 16 * 1024 * 1024;
const TOTAL_BYTES = 64 * 1024 * 1024;

export const READ_ANALYSES = OFFLINE_RECIPES;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value);
const sourceKeys = ['receiptPath', 'project', 'asset', 'session', 'build', 'requestId', 'operation', 'view', 'selection'];
function logicalSource(source) {
  if (source.operation !== 'query') return source;
  const request = logicalQueryRequest({ ...source, parameters: source.selection.parameters });
  const selection = Object.fromEntries(Object.entries(source.selection.parameters).filter(([key]) => !['operation', 'view', 'project', 'asset', 'session', 'loadIfNeeded'].includes(key)));
  return { ...source, operation: request.operation, view: request.view, selection };
}
function validateSource(source, views, operation) {
  const logical = source && object(source.selection) ? logicalSource(source) : source;
  if (!object(source) || Object.keys(source).some(key => !sourceKeys.includes(key)) ||
      sourceKeys.filter(key => key !== 'selection').some(key => !text(source[key])) || !object(source.selection) ||
      !path.isAbsolute(source.receiptPath) || !views.includes(logical.view) || logical.operation !== operation ||
      !(OFFLINE_READ_BUILDS.includes(source.build) || source.build === HISTORICAL_DATA_BUILD_ID && source.view === 'data')) throw new TypeError('Analysis requires complete expected source references for its declared views');
  expectedRequest(source);
}
export function validateAnalysisSelection(args) {
  const spec = READ_ANALYSES[args.content];
  if (!spec) throw new TypeError('Unknown read analysis');
  if (args.action !== 'read' || !args.source || args.cursor !== undefined || args.fields !== undefined || args.rows !== undefined || args.subject !== undefined || args.budget !== undefined) throw new TypeError('Analysis requires receipt sources and does not accept live acquisition, property selection or cursors');
  validateSource(args.source, spec.sources.primary.views, spec.sources.primary.operation);
  const related = args.relatedSources ?? [];
  if (!Array.isArray(related) || related.length < spec.sources.related.minimum || related.length > spec.sources.related.maximum) throw new TypeError('Invalid number of related analysis sources');
  for (const source of related) validateSource(source, spec.sources.related.views, spec.sources.related.operation);
  const selector = args.selector ?? {};
  if (!object(selector) || Object.keys(selector).some(key => !Object.hasOwn(spec.selector.properties, key)) || (spec.selector.required ?? []).some(key => !Object.hasOwn(selector, key))) throw new TypeError('Invalid analysis selector');
  for (const [key, value] of Object.entries(selector)) {
    const schema = spec.selector.properties[key];
    if (schema.type === 'integer' ? !Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum : schema.enum ? !schema.enum.includes(value) : schema.type === 'array' ? !Array.isArray(value) || !value.length || value.length > 32 || value.some(item => !text(item)) : !text(value)) throw new TypeError(`Invalid analysis selector.${key}`);
  }
  for (const [view, maximum] of Object.entries(spec.sources.maxPerView)) {
    if ([args.source, ...related].filter(source => logicalSource(source).view === view).length > maximum) throw new TypeError(`Analysis accepts at most ${maximum} ${view} sources`);
  }
  return spec;
}
function expectedRequest(source) {
  if (source.operation === 'query') {
    if (Object.keys(source.selection).some(key => !['query', 'parameters'].includes(key))) throw new TypeError('Invalid original query analysis selection');
    return queryRequestData({ ...source.selection, operation: 'query', view: 'query', project: source.project, asset: source.asset.split('.')[0], session: source.session }, source.build);
  }
  const allowed = ['target', 'propertyNames', 'rowNames', 'sections', 'objectPaths', 'discover', 'readBudget', 'fieldSets'];
  if (Object.keys(source.selection).some(key => !allowed.includes(key))) throw new TypeError('Invalid original analysis source selection');
  return { ...source.selection, project: source.project, asset: source.asset, session: source.session, operation: source.operation, view: source.view };
}
export async function runReadAnalysis(args, { readReceipt, signal, primary } = {}) {
  const spec = validateAnalysisSelection(args);
  const refs = [args.source, ...(args.relatedSources ?? [])];
  const observations = [];
  let acceptedBytes = 0;
  for (let index = 0; index < refs.length; index++) {
    signal?.throwIfAborted();
    const source = refs[index];
    const raw = index === 0 && primary ? primary.text : await readReceipt(source.receiptPath, { signal, maxInputBytes: INPUT_BYTES });
    signal?.throwIfAborted();
    if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > INPUT_BYTES) throw new RangeError('Analysis source input byte budget exceeded');
    acceptedBytes += Buffer.byteLength(raw, 'utf8');
    if (acceptedBytes > TOTAL_BYTES) throw new RangeError('Analysis aggregate source byte budget exceeded');
    const report = index === 0 && primary ? primary.report : parseOfflineReceipt(raw, { request: expectedRequest(source), requestId: source.requestId, build: source.build });
    observations.push(source.operation === 'query' ? { source: logicalSource(source), text: JSON.stringify(report.result), report: report.result } : { source, text: raw, report });
  }
  return executeOfflineRecipe(spec, { args: { ...args, source: logicalSource(args.source), ...(args.relatedSources ? { relatedSources: args.relatedSources.map(logicalSource) } : {}) }, observations });
}

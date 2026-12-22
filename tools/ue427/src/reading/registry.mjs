import path from 'node:path';
import { publicQuerySchema, validateQuerySpec } from '../query/policy.mjs';
import { queryRequestData, logicalQueryRequest } from './query-contract.mjs';
import { createHash } from 'node:crypto';
import { snapshot } from '../edit-operations.mjs';
import { batchSchemas } from '../edit-catalog.mjs';
import { sameReadSelection, propertyReadSelection, domainFieldSets } from '../property-read-contract.mjs';
import { materialFieldSets, niagaraFieldSets } from './domain-fields.mjs';
import { READ_ANALYSES, validateAnalysisSelection } from '../read-analyses.mjs';
import { projectionSchema, validateProjection } from '../read-projection.mjs';
import { BUILD_ID, BLUEPRINT_RECEIPT_BUILDS, QUERY_READ_BUILDS, OFFLINE_READ_BUILDS, HISTORICAL_DATA_BUILD_ID } from '../contract/wire.mjs';

const string = { type: 'string', minLength: 1 };
const names = { type: 'array', minItems: 1, maxItems: 128, uniqueItems: true, items: { ...string, maxLength: 128 } };
const object = properties => ({ type: 'object', properties, additionalProperties: false });
const selectors = {
  graph: object({ graphPath: string, nodePath: string, pinId: string }),
  widget: object({ widgetPath: string }),
  animation: object({ animationPath: string }),
  niagara: object({ sections: { type: 'array', minItems: 1, uniqueItems: true, items: { type: 'string', enum: ['system', 'emitters', 'renderers', 'scripts', 'graphs'] } }, objectPaths: { type: 'array', minItems: 1, maxItems: 128, uniqueItems: true, items: string } }),
  world: object({ actorPath: string, componentPath: string, levelPath: string }),
};
const entry = (view, options = {}) => ({ operation: 'inspect', view, ...options });
export const contents = Object.freeze({
  ...READ_ANALYSES,
  'cpp.query': { operation: 'cpp', view: 'query', query: true },
  properties: { operation: 'read', view: 'properties', fields: true, subject: true },
  blueprint: entry('full'),
  'blueprint.structure': { operation: 'read_blueprint_structure', view: 'structure', native: true },
  'blueprint.graphs': entry('full', { selector: selectors.graph }),
  'blueprint.functions': entry('functions'),
  'blueprint.variables': entry('full'),
  'blueprint.defaults': entry('defaults', { fields: true }),
  'data.asset': entry('data', { fields: true }),
  'data.rows': entry('data', { fields: true, rows: true }),
  'material.graph': entry('material', { fieldSets: materialFieldSets }),
  'material.overrides': entry('material', { fieldSets: materialFieldSets }),
  'niagara.structure': { operation: 'inspect_niagara', view: 'full', selector: selectors.niagara, fieldSets: niagaraFieldSets },
  'widget.tree': entry('full', { selector: selectors.widget }),
  'widget.animations': entry('full', { selector: selectors.animation }),
  'world.actors': entry('world', { selector: selectors.world }),
  registry: entry('registry', { disabled: 'Registry live reads are disabled pending synchronization audit.' }),
  'registry.discovery': { operation: 'discover_registry', view: 'full', disabled: 'Registry live discovery is disabled pending synchronization audit.' },
  'registry.subpaths': { operation: 'cached_registry_subpaths', view: 'full', disabled: 'Registry live cached-path reads are disabled pending synchronization audit.' },
  'static_mesh': entry('static_mesh', { disabled: 'StaticMesh live reads are disabled pending render-data synchronization audit.' }),
});
export const recipes = Object.freeze({
  ...Object.fromEntries(Object.entries(contents).filter(([id]) => id !== 'cpp.query').map(([id, spec]) => [id, { content: id, version: 1, executor: spec.analysis ? 'offline_recipe' : spec.disabled ? 'historical_only' : spec.native ? 'native_fixed' : 'cpp_module', ...(spec.fieldSets ? { fieldSets: spec.fieldSets } : {}) }])),
  'texture.settings': { executor: 'cpp_module', version: 1, content: 'properties', fields: ['SRGB', 'LODBias', 'CompressionSettings'] },
  'material.structure': { executor: 'cpp_module', version: 1, content: 'material.graph', fieldSets: materialFieldSets },
  'material.local-overrides': { executor: 'cpp_module', version: 1, content: 'material.overrides', fieldSets: materialFieldSets },
  'niagara.structure': { executor: 'cpp_module', version: 1, content: 'niagara.structure', fieldSets: niagaraFieldSets },
});
// These fixed native reads have their own load authorization and no query recipe.
const structures = {
  'data.structure': { tool: 'ue427_data_inspect', required: [], optional: ['row'], example: { target: '/Game/DT_Example', row: 'Example' } },
  'material.structure': { tool: 'ue427_material_inspect', required: ['name', 'kind', 'association', 'index'], optional: [],
    example: { target: '/Game/MI_Example', name: 'Amount', kind: 'scalar', association: 'global', index: -1 } },
};
const catalogContents = { ...contents, ...structures };
const sourceReference = { ...object({ receiptPath: string, project: string, asset: string, session: string, build: string, requestId: string, operation: string, view: string, selection: { type: 'object' } }), required: ['receiptPath', 'project', 'asset', 'session', 'build', 'requestId', 'operation', 'view', 'selection'] };
export const readParameters = object({
  project: { ...string, description: 'Absolute .uproject identity. Optional with source or offline catalog discovery.' },
  target: { ...string, description: 'Asset long package path, for example /Game/Textures/T_Test.' },
  action: { type: 'string', enum: ['read', 'discover', 'validate_edit', 'validate_query'], default: 'read',
    description: 'validate_query checks the proposed resident read and configured query DLL against the local manifest using project, session and target. No Editor access, module load, build or deployment.' },
  editAction: { type: 'string', enum: Object.keys(batchSchemas), description: 'With discover, list a batch action’s operations offline.' },
  op: { ...string, description: 'With editAction, return the exact operation schema. Omit for material_batch.' },
  edit: { type: 'object', additionalProperties: true, description: 'For validate_edit only. Full ue427_edit arguments including project. Checks request syntax offline without testing live state, authorizing or publishing.' },
  content: { type: 'string', enum: Object.keys(contents), default: 'properties' },
  fields: names, rows: names,
  query: publicQuerySchema,
  subject: { oneOf: [
    { ...object({ kind: { type: 'string', const: 'object' }, objectPath: string, expectedClass: string }), required: ['kind'] },
    { ...object({ kind: { type: 'string', const: 'cdo' } }), required: ['kind'] },
    { ...object({ kind: { type: 'string', const: 'row' }, rowName: string }), required: ['kind', 'rowName'] },
  ] },
  selector: { type: 'object', description: 'Exact domain selector. Discover lists the schema for each content.' },
  projection: projectionSchema,
  recipe: { type: 'string', enum: Object.keys(recipes) },
  source: sourceReference,
  relatedSources: { type: 'array', maxItems: 31, items: sourceReference },
  maxOutputBytes: { type: 'integer', minimum: 4096, maximum: 65536, default: 16384 },
  cursor: { ...object({ content: string, offset: { type: 'integer', minimum: 0 }, requestId: string, receiptKey: string }), required: ['content', 'offset', 'requestId', 'receiptKey'] },
  budget: object({ maxDepth: { type: 'integer', minimum: 1, maximum: 32 }, maxElements: { type: 'integer', minimum: 1, maximum: 65536 }, maxBytes: { type: 'integer', minimum: 1024, maximum: 1048576 } }),
  session: string,
});
export const queryGapGuidance = Object.freeze({
  kind: 'reading.capability_gap',
  guidance: 'For a reading capability gap, preserve the task checkpoint, missing facts, source and original authorization. Classify the gap and discover and reuse existing queries or recipes first. If needed, make the smallest new query or recipe within the original authorization, verify it, obtain the facts and resume the task. If required capability or configuration is unavailable, report a configuration gap. Compilation and deployment require separate authorization.',
});
export const readToolDefinition = Object.freeze({
  name: 'ue427_read', effect: 'read',
  description: `Discover and run approved UE4.27 C++ query recipes over resident objects, or submit a constrained scalar C++ query. Discover without target returns an offline index. Set content to see its schema and examples. Fixed Blueprint structure reads can load the target and dependencies. Data and material structure reads can do the same. All three can run PostLoad and callbacks and require load authorization even for resident assets. Other live reads run a compiled native query DLL approved for the session or by static manifest. Returns typed facts, bounded output, diagnostics and the complete expected source. Pass source unchanged for offline analysis, selection and pagination. Does not compile code, deploy the bridge, save assets or retry. Registry and StaticMesh live reads remain disabled. ${queryGapGuidance.guidance}`,
  parameters: object({
    ...readParameters.properties,
    content: { type: 'string', enum: Object.keys(catalogContents), default: 'properties' },
    asset: { type: 'string', description: 'Asset long package path for data.structure or material.structure (alias for target).' },
    row: { type: 'string', minLength: 1, maxLength: 256, description: 'Optional DataTable row name for content=data.structure.' },
    name: { type: 'string', minLength: 1, maxLength: 128, description: 'Parameter name for content=material.structure.' },
    kind: { type: 'string', enum: ['scalar', 'vector', 'static_switch', 'texture'], description: 'Parameter kind for content=material.structure.' },
    association: { type: 'string', enum: ['global', 'layer'], description: 'Global takes index -1. Layers take 0..3 and cannot use static_switch.' },
    index: { type: 'integer', enum: [-1, 0, 1, 2, 3], description: 'Parameter layer index (-1 for global) for content=material.structure.' },
  }),
  output: { schema: { type: 'object', additionalProperties: true } },
});
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().filter(k => value[k] !== undefined).map(k => [k, canonical(value[k])]));
  return value;
}
export function receiptKey(args) { return createHash('sha256').update(JSON.stringify(canonical({ source: args.source, content: args.content, fields: args.fields, rows: args.rows, subject: args.subject, selector: args.selector }))).digest('hex'); }
function fail(message) { throw new TypeError(message); }
function plain(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function exact(value, allowed, label) {
  if (!plain(value)) fail(`Invalid ${label}: expected a plain object`);
  const extra = Object.keys(value).filter(k => !allowed.includes(k));
  if (extra.length) fail(`Invalid ${label}: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
}
function text(value) { return typeof value === 'string' && value.length > 0 && value.trim() === value && !/[\x00-\x1f\x7f-\x9f]/.test(value); }
function list(value, label) {
  if (!Array.isArray(value) || !value.length || value.length > 128 || value.some(v => !text(v) || v.length > 128) || new Set(value.map(v => v.toLowerCase())).size !== value.length) fail(`Invalid ${label}`);
}
function validateObjectPaths(value) {
  if (!Array.isArray(value) || !value.length || value.length > 128 || value.some(v => !text(v) || !v.startsWith('/') || !v.includes('.') || v.includes('\\')) || new Set(value.map(v => v.toLowerCase())).size !== value.length) fail('Invalid objectPaths');
}
export function readArguments(input) {
  const preview = input && typeof input === 'object' && Object.getOwnPropertyDescriptor(input, 'action')?.value === 'validate_edit';
  const args = snapshot(input, 0, 'read', preview ? 33 : 7);
  if (preview) {
    exact(args, ['action', 'edit'], 'validate_edit arguments');
    if (!plain(args.edit)) fail('validate_edit requires edit with complete ue427_edit arguments');
    return args;
  }
  const { maxOutputBytes = 16384 } = args ?? {};
  if (!Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 4096 || maxOutputBytes > 65536) fail('maxOutputBytes must be 4096..65536');
  if (typeof args?.content === 'string' && Object.hasOwn(structures, args.content)) {
    const { content, action = 'read', target, ...params } = args;
    const spec = structures[content];
    if (action === 'discover') {
      exact(args, ['action', 'content', 'maxOutputBytes'], 'structure discovery arguments');
      return { action, catalogContent: content, maxOutputBytes };
    }
    exact(args, ['content', 'project', 'session', 'asset', 'target', ...spec.required, ...spec.optional, 'action'], `${content} read arguments`);
    if (action !== 'read') fail('Structure reads accept action=read or discover');
    if (params.asset !== undefined && target !== undefined) fail('Choose either asset or target for a structure read');
    return { action, content, structureTool: spec.tool, params: { ...params, asset: target ?? params.asset } };
  }
  exact(args, Object.keys(readParameters.properties), 'read arguments');
  if (args.edit !== undefined) fail('edit requires action=validate_edit');
  if (args.editAction !== undefined || args.op !== undefined) {
    exact(args, ['action', 'editAction', 'op', 'maxOutputBytes'], 'edit discovery arguments');
    if (args.action !== 'discover' || !text(args.editAction) || !Object.hasOwn(batchSchemas, args.editAction)) fail('Edit discovery requires action=discover and a supported editAction');
    if (args.op !== undefined && !text(args.op)) fail('Invalid edit operation name');
    return { ...args, maxOutputBytes };
  }
  const recipe = typeof args.recipe === 'string' && Object.hasOwn(recipes, args.recipe) ? recipes[args.recipe] : undefined;
  if (args.recipe !== undefined && !recipe) fail('Unknown recipe');
  const cursorContent = args.source && args.content === undefined && args.recipe === undefined ? args.cursor?.content : undefined;
  const sourceContent = cursorContent ?? (args.source?.operation === 'read_blueprint_structure' ? 'blueprint.structure' : args.source?.operation === 'discover_registry' ? 'registry.discovery' : args.source?.operation === 'cached_registry_subpaths' ? 'registry.subpaths' : args.source?.operation === 'inspect_niagara' ? 'niagara.structure' : ({ full: 'blueprint', functions: 'blueprint.functions', defaults: 'blueprint.defaults', data: 'data.rows', material: 'material.graph', world: 'world.actors', registry: 'registry', static_mesh: 'static_mesh', properties: 'properties' })[args.source?.view]);
  const querySourceContent = args.source?.operation === 'query' ? (args.source.selection?.query?.recipeId === 'cpp.query' ? 'cpp.query' : recipes[args.source.selection?.query?.recipeId]?.content) : undefined;
  const original = args.source?.operation === 'query' ? args.source.selection?.parameters : args.source?.selection;
  const content = args.content ?? recipe?.content ?? querySourceContent ?? sourceContent ?? (args.query ? 'cpp.query' : 'properties');
  const action = args.action ?? (content === 'properties' && original?.discover === true ? 'discover' : 'read');
  if (!['read', 'discover', 'validate_query'].includes(action)) fail(`Unknown action: got ${JSON.stringify(action)}, expected read, discover, validate_query or validate_edit`);
  if (typeof content !== 'string' || !Object.hasOwn(contents, content)) fail(`Unknown content: got ${JSON.stringify(content)}; expected one of ${Object.keys(catalogContents).join(', ')}`);
  if (recipe && recipe.content !== content) fail('Recipe content mismatch');
  const spec = contents[content];
  if (action === 'validate_query' && (args.source !== undefined || spec.native || spec.analysis || !text(args.session))) {
    fail('validate_query requires a new resident query with an explicit session');
  }
  if (spec.native && ['cursor', 'selector', 'budget'].some(key => args[key] !== undefined)) fail('Blueprint structure reads support projection windows, not cursors, selectors or acquisition budgets');
  if (args.query !== undefined) {
    if (content !== 'cpp.query' || args.source || args.recipe || args.action === 'discover') fail('query source requires a new cpp.query read');
    validateQuerySpec(args.query);
    if (args.session !== undefined && args.query.expectedRuntime?.session !== undefined && args.session !== args.query.expectedRuntime.session) fail('Query runtime session conflicts with caller session');
  }
  if (content === 'cpp.query' && !args.query && !args.source && action !== 'discover') fail('cpp.query requires a constrained C++ query or its historical source');
  const sourceResultView = args.source?.operation === 'query' ? original?.view : args.source?.view;
  const inferContent = ['inspect', 'query'].includes(args.source?.operation) && ['data', 'material'].includes(sourceResultView) && args.content === undefined && args.recipe === undefined;
  const result = {
    ...args, ...(inferContent ? { inferContent: true } : {}), action, content,
    fields: args.fields ?? recipe?.fields ?? (spec.fields ? original?.propertyNames : undefined),
    rows: args.rows ?? (spec.rows ? original?.rowNames : undefined),
    maxOutputBytes,
  };
  if (args.project !== undefined && (!text(args.project) || !path.isAbsolute(args.project) || !args.project.toLowerCase().endsWith('.uproject'))) fail('project must be an absolute .uproject path');
  if (args.target !== undefined && (!text(args.target) || !/^\/(?:[^\s./\\]+\/)*[^\s./\\]+$/.test(args.target))) fail(`target must be a long package path (e.g. /Game/Folder/Asset without .ObjectName or :SubObject; got ${JSON.stringify(args.target)})`);
  if (args.session !== undefined && !text(args.session)) fail('Invalid session');
  for (const key of ['fields', 'rows']) if (result[key] !== undefined) { list(result[key], key); if (!spec[key]) fail(`${content} does not accept ${key}`); }
  if (args.subject !== undefined) {
    exact(args.subject, ['kind', 'objectPath', 'expectedClass', 'rowName'], 'subject');
    const s = args.subject;
    if (!spec.subject || !['object', 'cdo', 'row'].includes(s.kind)) fail('Invalid subject kind for content');
    if (s.kind === 'row' ? !text(s.rowName) || s.objectPath !== undefined || s.expectedClass !== undefined : s.rowName !== undefined) fail('Contradictory subject');
    if (s.kind === 'cdo' && Object.keys(s).length !== 1) fail('cdo accepts kind only');
    for (const key of ['objectPath', 'expectedClass']) if (s[key] !== undefined && (!text(s[key]) || !s[key].startsWith('/') || !s[key].includes('.'))) fail(`Invalid ${key}`);
  }
  if (args.selector !== undefined && !spec.analysis) {
    if (!spec.selector) fail(`${content} does not accept selector`);
    exact(args.selector, Object.keys(spec.selector.properties), 'selector');
    if (!Object.keys(args.selector).length) fail('Empty selector');
    for (const [key, value] of Object.entries(args.selector)) {
      if (key === 'sections') { list(value, key); if (value.some(v => !selectors.niagara.properties.sections.items.enum.includes(v))) fail('Invalid Niagara section'); }
      else if (key === 'objectPaths') validateObjectPaths(value);
      else if (!text(value)) fail(`Invalid ${key}`);
    }
    if (args.selector.pinId !== undefined && args.selector.nodePath === undefined || args.selector.nodePath !== undefined && args.selector.graphPath === undefined) fail('pinId requires nodePath and nodePath requires graphPath');
    if (args.selector.componentPath !== undefined && args.selector.actorPath === undefined) fail('componentPath requires actorPath');
  }
  if (args.projection !== undefined) {
    if (spec.analysis) fail('Analysis results are atomic; use algorithm selector budgets instead of projection');
    if (args.cursor !== undefined) fail('projection and cursor are mutually exclusive');
    result.projection = validateProjection(args.projection);
  }
  if (args.budget !== undefined) {
    exact(args.budget, ['maxDepth', 'maxElements', 'maxBytes'], 'budget');
    for (const [key, value] of Object.entries(args.budget)) { const p = readParameters.properties.budget.properties[key]; if (!Number.isSafeInteger(value) || value < p.minimum || value > p.maximum) fail(`Invalid budget.${key}`); }
    if (content !== 'properties') fail('Acquisition budget only applies to properties');
  }
  if (args.source !== undefined) {
    exact(args.source, Object.keys(readParameters.properties.source.properties), 'source');
    if (!['receiptPath', 'project', 'asset', 'session', 'build', 'requestId', 'operation', 'view'].every(k => text(args.source[k])) || !plain(args.source.selection) || !path.isAbsolute(args.source.receiptPath)) fail('Source requires complete expected receipt identity and native selection');
    const s = args.source;
    const historicalDirectory = ['discover_registry', 'cached_registry_subpaths'].includes(s.operation);
    const sourceSelectionKeys = s.operation === 'query' ? ['query', 'parameters'] : historicalDirectory ? ['packagePath', 'recursive', ...(s.operation === 'discover_registry' ? ['assetClass', 'tagNames'] : [])] : s.operation === 'read' ? ['target', 'propertyNames', 'discover', 'readBudget'] : s.operation === 'inspect_niagara' ? ['sections', 'objectPaths', 'fieldSets'] : s.view === 'data' ? ['propertyNames', 'rowNames'] : s.view === 'defaults' ? ['propertyNames'] : s.view === 'material' ? ['fieldSets'] : [];
    exact(s.selection, sourceSelectionKeys, 'original native selection');
    if (s.operation === 'read_blueprint_structure') {
      if (!BLUEPRINT_RECEIPT_BUILDS.includes(s.build) || s.view !== 'structure' || !spec.native || Object.keys(s.selection).length) fail('Blueprint structure requires its original view, supported build and empty selection');
    } else if (!['query', 'read', 'inspect', 'inspect_niagara', 'discover_registry', 'cached_registry_subpaths'].includes(s.operation)) fail('Unsupported source operation');
    let sourceContract = s;
    if (s.operation === 'query') {
      queryRequestData({ ...s.selection, operation: 'query', view: 'query', project: s.project, asset: s.asset.split('.')[0], session: s.session }, s.build);
      sourceContract = logicalQueryRequest({ project: s.project, asset: s.asset.split('.')[0], session: s.session, parameters: s.selection.parameters });
      if (s.view !== 'query' || !QUERY_READ_BUILDS.includes(s.build)) fail('Query source requires the exact query view and build');
    }
    if (historicalDirectory) {
      const selection = s.selection;
      if (selection.packagePath !== s.asset || !text(selection.packagePath) || !selection.packagePath.startsWith('/') || selection.packagePath.endsWith('/') || selection.packagePath.includes('//') || /[\\.*?:]/.test(selection.packagePath) || typeof selection.recursive !== 'boolean') fail('Invalid original Registry directory selection');
      if (selection.assetClass !== undefined && !text(selection.assetClass)) fail('Invalid original Registry class selection');
      if (selection.tagNames !== undefined) list(selection.tagNames, 'source.selection.tagNames');
    }
    if (s.operation === 'read') {
      if (!plain(s.selection.target) || typeof s.selection.discover !== 'boolean' || !plain(s.selection.readBudget)) fail('Incomplete original property selection');
      propertyReadSelection({ ...s.selection, asset: s.asset.split('.')[0], view: s.view, loadIfNeeded: false });
    }
    if (s.selection.fieldSets !== undefined) domainFieldSets(s.selection.fieldSets, s.operation === 'inspect_niagara' ? 'niagara' : s.view === 'material' ? 'material' : undefined);
    for (const key of ['propertyNames', 'rowNames']) if (s.selection[key] !== undefined) list(s.selection[key], `source.selection.${key}`);
    if (s.selection.objectPaths !== undefined) validateObjectPaths(s.selection.objectPaths);
    if (s.selection.sections !== undefined) { list(s.selection.sections, 'source.selection.sections'); if (s.selection.sections.some(section => !selectors.niagara.properties.sections.items.enum.includes(section))) fail('Invalid original Niagara sections'); }
    if (args.project !== undefined && args.project !== s.project || args.target !== undefined && args.target !== s.asset.split('.')[0] || args.session !== undefined && args.session !== s.session) fail('Source caller identity mismatch');
    if (!(OFFLINE_READ_BUILDS.includes(s.build) || s.build === HISTORICAL_DATA_BUILD_ID && s.view === 'data')) fail('Unsupported source build');
    if (spec.operation !== sourceContract.operation || spec.view !== sourceContract.view && !(content === 'blueprint.functions' && sourceContract.view === 'full')) fail('Source content is incompatible with acquired receipt');
    if (args.subject !== undefined) {
      const subject = { kind: args.subject.kind, ...(args.subject.objectPath === undefined ? {} : { object_path: args.subject.objectPath }), ...(args.subject.expectedClass === undefined ? {} : { expected_class: args.subject.expectedClass }), ...(args.subject.rowName === undefined ? {} : { row_name: args.subject.rowName }) };
      if (!sameReadSelection(subject, original.target)) fail('Source subject differs from original native target');
    }
    if (args.budget !== undefined) fail('source uses its original acquisition budget; select maxOutputBytes for offline output');
    result.project = s.project;
    result.target = s.asset.split('.')[0];
  }
  if (args.cursor !== undefined) {
    exact(args.cursor, ['content', 'offset', 'requestId', 'receiptKey'], 'cursor');
    if (!args.source || args.cursor.content !== content || args.cursor.requestId !== args.source.requestId || args.cursor.receiptKey !== receiptKey(result) || !Number.isSafeInteger(args.cursor.offset) || args.cursor.offset < 0) fail('cursor requires the same source receipt and content');
  }
  if (!args.source && spec.disabled && !(action === 'discover' && args.target === undefined)) fail(spec.disabled);
  if (action === 'discover' && args.target === undefined && args.source === undefined) {
    if (['fields', 'rows', 'subject', 'selector', 'projection', 'budget', 'cursor'].some(k => args[k] !== undefined)) fail('Catalog discovery accepts no target selection');
  } else {
    if (!result.project || !result.target) fail('project and target are required without source');
    if (action === 'discover' && content !== 'properties') fail('Target discovery supports properties only');
    if (content === 'properties' && action !== 'discover' && !result.fields) fail('properties read requires fields or a recipe');
  }
  if (spec.analysis && !(action === 'discover' && !result.target && !result.source)) validateAnalysisSelection(result);
  if (!spec.analysis && args.relatedSources !== undefined) fail('relatedSources requires analysis content');
  if (action === 'discover' && !result.target && !result.source) result.catalogContent = args.content ?? recipe?.content;
  return result;
}
export function isOfflineRead(args) { return ['validate_edit', 'validate_query'].includes(args.action) || args.source !== undefined || args.action === 'discover' && args.target === undefined; }
export function readCatalog(content) {
  const common = content === undefined ? readToolDefinition.parameters.properties : {};
  const selectedRecipes = content === undefined ? recipes : Object.fromEntries(Object.entries(recipes).filter(([, recipe]) => recipe.content === content));
  return { action: 'discover', freshness: 'offline_catalog', common, contents: Object.entries(catalogContents).filter(([id]) => content === undefined || content === id).map(([id, spec]) => {
    if (spec.tool) {
      const required = ['content', 'project', 'session', ...spec.required];
      const keys = [...required, ...spec.optional, 'target', 'asset'];
      const fields = Object.fromEntries(keys.map(k => [k, readToolDefinition.parameters.properties[k]]));
      const parameters = object({ ...fields, content: { const: id }, action: { const: 'read' } });
      const example = { project: 'C:/Demo/Demo.uproject', session: 'expected-session', content: id, ...spec.example };
      return { id, availability: 'enabled', mayLoad: true, examples: [example],
        parameters: { ...parameters, required, oneOf: [{ required: ['target'] }, { required: ['asset'] }] } };
    }
    const properties = { project: readParameters.properties.project, target: readParameters.properties.target, action: { type: 'string', enum: id === 'properties' ? ['read', 'discover'] : ['read'] }, content: { const: id }, source: readParameters.properties.source, maxOutputBytes: readParameters.properties.maxOutputBytes, cursor: readParameters.properties.cursor, session: string };
    if (!spec.native && !spec.disabled && !spec.analysis) properties.action.enum.push('validate_query');
    for (const key of ['fields', 'rows', 'subject', 'budget', 'query']) if (spec[key] || key === 'budget' && id === 'properties') properties[key] = readParameters.properties[key];
    if (spec.selector) properties.selector = spec.selector;
    if (!spec.analysis) properties.projection = projectionSchema;
    if (spec.analysis && spec.relatedSources) properties.relatedSources = readParameters.properties.relatedSources;
    const contentRecipes = Object.entries(selectedRecipes).filter(([, recipe]) => recipe.content === id).map(([name]) => name);
    if (contentRecipes.length) properties.recipe = { type: 'string', enum: contentRecipes };
    const exampleSource = { receiptPath: 'C:/Demo/Saved/UE427EditorBridge/example.json', project: 'C:/Demo/Demo.uproject', asset: '/Game/Example.Example', session: 'expected-session', build: BUILD_ID, requestId: 'expected-request-id', operation: spec.operation, view: spec.view, selection: {} };
    if (['discover_registry', 'cached_registry_subpaths'].includes(spec.operation)) Object.assign(exampleSource, { asset: '/Game/Example', selection: { packagePath: '/Game/Example', recursive: false } });
    const offlineExample = { content: id, source: exampleSource, ...(spec.mode === 'pair' ? { relatedSources: [{ ...exampleSource, receiptPath: 'C:/Demo/Saved/UE427EditorBridge/after.json', requestId: 'after-request-id' }] } : {}), ...(spec.requiredSelectors ? { selector: Object.fromEntries(spec.requiredSelectors.map(key => [key, 'Example'])) } : {}) };
    if (spec.native) delete properties.cursor;
    for (const key of Object.keys(properties)) {
      if (['content', 'action', 'selector', 'recipe'].includes(key)) continue;
      if (content !== undefined) common[key] = properties[key];
      properties[key] = { $ref: `#/common/${key}` };
    }
    return { id, availability: spec.disabled ? 'disabled_live_historical_only' : 'enabled', ...(spec.disabled ? { reason: spec.disabled } : {}), parameters: object(properties), examples: [spec.analysis || spec.disabled ? offlineExample : { project: 'C:/Demo/Demo.uproject', target: '/Game/Example', content: id, ...(id === 'properties' ? { fields: ['SRGB', 'LODBias'] } : id === 'cpp.query' ? { query: { version: 'ue427-cpp-query-v1', target: { type: 'UTexture2D' }, source: 'emit("width", target.GetSizeX());' } } : {}) }] };
  }), recipes: selectedRecipes };
}

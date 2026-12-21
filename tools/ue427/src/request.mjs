import { isAbsolute } from 'node:path';
import { queryRequestData } from './reading/query-contract.mjs';
import { rejectLive } from './live-policy.mjs';
import { propertyReadSelection, domainFieldSets } from './property-read-contract.mjs';
import { dataEdit } from './data/data-edit-operations.mjs';
import { parseDataBatch, preflightDataBatchInput } from './data/data-batch.mjs';
import { parseMaterialBatch, materialName } from './material/material-batch.mjs';
import { parseActorBatch } from './actor/actor-batch.mjs';
import { parseSavePackages } from './asset-save.mjs';
import { parseRuntimeInspectParams } from './runtime-inspect.mjs';
import { parsePlayControlParams } from './play-control.mjs';
import { parsePythonExecParams } from './python-exec.mjs';
import { validateEditOperation, snapshot, preflightEditRequest } from './edit-operations.mjs';
import { parseEditBatch, preflightBatchInput, parseGraphSelector } from './blueprint/blueprint-batch.mjs';
import {
  ACTION_SLOT, MAX_NAMES, MAX_NAME_LENGTH, NIAGARA_SECTIONS, OPERATIONS,
} from './contract/wire.mjs';

const REQUEST_BRAND = Symbol('ue427.request');
const REQUESTS = new WeakSet();
const brandRequest = (request) => {
  Object.defineProperty(request, REQUEST_BRAND, { value: true });
  Object.freeze(request);
  REQUESTS.add(request);
  return request;
};
const VIEW_NAMES = new Set(['full', 'functions', 'defaults', 'data', 'material', 'static_mesh', 'registry', 'world']);
const ASSET_PATH = /^\/(?:[^\s./\\\x00-\x1f]+\/)*[^\s./\\\x00-\x1f]+$/;
const CONTROL_C0 = /[\x00-\x1f]/;
const CONTROL_C0_C1 = /[\x00-\x1f\x7f-\x9f]/;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function assertAllowedKeys(value, allowed, label) {
  if (!isPlainObject(value)) throw new TypeError(`${label}: expected an object; allowed keys: ${allowed.join(', ')}`);
  const extra = Object.keys(value).filter((key) => !allowed.includes(key));
  if (extra.length > 0) throw new TypeError(`${label}: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
}

function assertProjectAndSession(value, label, { requireSession = true } = {}) {
  if (typeof value.project !== 'string' || !isAbsolute(value.project) || !value.project.toLowerCase().endsWith('.uproject') || CONTROL_C0.test(value.project)) {
    throw new TypeError(`${label}: project must be an absolute .uproject path`);
  }
  const hasSession = value.session !== undefined;
  if ((requireSession || hasSession) && (typeof value.session !== 'string' || !value.session || value.session.trim() !== value.session || CONTROL_C0.test(value.session))) {
    throw new TypeError(`${label}: session must be a non-empty string (obtain from ue427_bridge action="status")`);
  }
}

function assertGameAsset(value, label, { allowTemp = false } = {}) {
  const validPrefix = typeof value.asset === 'string' && (value.asset.startsWith('/Game/') || (allowTemp && value.asset.startsWith('/Temp/')));
  if (!validPrefix || value.asset.length > 512 || !ASSET_PATH.test(value.asset)) {
    throw new TypeError(`${label}: asset must be a ${allowTemp ? '/Game/... or /Temp/...' : '/Game/...'} long package path without .ObjectName or :SubObject`);
  }
}

// Bounds known selectors before cloning; this is not a total resource limit or Proxy defense.
function preflightSelectors(input, keys) {
  if (!input || typeof input !== 'object') return;
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !Array.isArray(descriptor.value)) continue;
    const length = Object.getOwnPropertyDescriptor(descriptor.value, 'length');
    if (length && Object.hasOwn(length, 'value') && length.value > (key === 'sections' ? NIAGARA_SECTIONS.length : MAX_NAMES)) throw new TypeError(`invalid ${key}`);
  }
}

function nameListError(names, control) {
  if (!Array.isArray(names) || names.length < 1 || names.length > MAX_NAMES) return true;
  if (Array.from(names).some((name) => typeof name !== 'string' || !name || name.length > MAX_NAME_LENGTH ||
      name.trim() !== name || control.test(name))) return true;
  return new Set(names.map((name) => name.toLowerCase())).size !== names.length;
}

/**
 * Create the immutable request value object shared by validation, transport,
 * receipt checking and the reading policy.
 */
export function createRequest(input) {
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'native_action') {
    const value = snapshot(input, 0, 'native action');
    assertAllowedKeys(value, ['operation', 'project', 'session', 'slot', 'manifest', 'input', 'sha256'], 'native action');
    assertProjectAndSession(value, 'native action');
    if (typeof value.slot !== 'string' || !ACTION_SLOT.test(value.slot) ||
        ![value.manifest, value.sha256].every(hash => typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)) ||
        typeof value.input !== 'string' || Buffer.byteLength(value.input) > 8192 || JSON.parse(value.input)?.slot !== value.slot) {
      throw new TypeError('Invalid native action identity or input (8 KiB maximum)');
    }
    return brandRequest({ ...value });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'query') return brandRequest(queryRequestData(input));
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'discover_blueprint_graph') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset', 'graph', 'owner', 'query', 'limit'], 'invalid Blueprint graph discovery');
    assertProjectAndSession(value, 'invalid Blueprint graph discovery');
    assertGameAsset(value, 'invalid Blueprint graph discovery');
    if (value.owner !== undefined && (typeof value.owner !== 'string' || !value.owner.startsWith('/') || value.owner.length > 1024 || value.owner.trim() !== value.owner || CONTROL_C0.test(value.owner))) {
      throw new TypeError('invalid Blueprint graph discovery: owner must be a reflected class path starting with "/"');
    }
    if (value.query !== undefined && (typeof value.query !== 'string' || value.query.length > 100 || CONTROL_C0.test(value.query))) {
      throw new TypeError('invalid Blueprint graph discovery: query must be a string up to 100 chars');
    }
    if (value.limit !== undefined && (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 100)) {
      throw new TypeError('invalid Blueprint graph discovery: limit must be an integer 1..100');
    }
    return brandRequest({ operation: 'discover_blueprint_graph', project: value.project, session: value.session, asset: value.asset, graph: parseGraphSelector(value.graph), ...(value.owner === undefined ? {} : { owner: value.owner }), query: value.query ?? '', limit: value.limit ?? 50 });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'read_blueprint_structure') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset'], 'invalid Blueprint structure target');
    assertProjectAndSession(value, 'invalid Blueprint structure target', { requireSession: false });
    assertGameAsset(value, 'invalid Blueprint structure target');
    return brandRequest({ operation: 'read_blueprint_structure', project: value.project, session: value.session, asset: value.asset });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'exec_python') {
    const value = snapshot(input, 0, 'python exec request', 16);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'python'], 'invalid python exec target');
    assertProjectAndSession(value, 'invalid python exec target');
    return brandRequest({ operation: 'exec_python', project: value.project, session: value.session, python: parsePythonExecParams(value.python) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'play_control') {
    const value = snapshot(input, 0, 'play control request', 16);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'play'], 'invalid play control target');
    assertProjectAndSession(value, 'invalid play control target');
    return brandRequest({ operation: 'play_control', project: value.project, session: value.session, play: parsePlayControlParams(value.play) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'inspect_runtime') {
    const value = snapshot(input, 0, 'runtime inspect request', 16);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'runtime'], 'invalid runtime inspect target');
    assertProjectAndSession(value, 'invalid runtime inspect target');
    return brandRequest({ operation: 'inspect_runtime', project: value.project, session: value.session, runtime: parseRuntimeInspectParams(value.runtime) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'live_coding') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'liveCoding'], 'invalid live_coding request');
    assertProjectAndSession(value, 'invalid live_coding request');
    assertAllowedKeys(value.liveCoding, ['action'], 'invalid live_coding parameters');
    if (!['status', 'compile'].includes(value.liveCoding.action)) throw new TypeError('invalid live_coding action');
    return brandRequest({ ...value });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'save_packages') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'packages'], 'invalid save_packages request');
    assertProjectAndSession(value, 'invalid save_packages request');
    return brandRequest({ operation: 'save_packages', project: value.project, session: value.session, packages: parseSavePackages(value.packages) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'actor_batch') {
    const rawBatch = Object.getOwnPropertyDescriptor(input, 'batch')?.value;
    if (rawBatch !== undefined) preflightDataBatchInput(rawBatch);
    const value = snapshot(input, 0, 'actor request', 32);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset', 'batch'], 'invalid actor batch target');
    assertProjectAndSession(value, 'invalid actor batch target');
    assertGameAsset(value, 'invalid actor batch target', { allowTemp: true });
    return brandRequest({ operation: 'actor_batch', project: value.project, session: value.session, asset: value.asset, batch: parseActorBatch(value.batch) });
  }
  if (input && ['read_material_structure','material_batch'].includes(Object.getOwnPropertyDescriptor(input, 'operation')?.value)) {
    const operation=Object.getOwnPropertyDescriptor(input,'operation').value;
    const rawBatch=Object.getOwnPropertyDescriptor(input,'batch')?.value; if (rawBatch !== undefined) preflightDataBatchInput(rawBatch);
    const value=snapshot(input,0,'material request',32), read=operation==='read_material_structure';
    const keys=read ? ['operation','project','session','asset','name','kind','association','index'] : ['operation','project','session','asset','batch'];
    assertAllowedKeys(value, keys, 'invalid material target');
    assertProjectAndSession(value, 'invalid material target');
    assertGameAsset(value, 'invalid material target');
    if (read) {
      if (!materialName(value.name)) throw new TypeError('invalid material target: name must be a non-empty parameter name (max 128 chars)');
      if (!['scalar','vector','static_switch','texture'].includes(value.kind)) throw new TypeError(`invalid material target: kind must be one of scalar, vector, static_switch, texture (got ${JSON.stringify(value.kind)})`);
      if (!(value.association==='global' && value.index===-1 || value.kind!=='static_switch' && value.association==='layer' && Number.isInteger(value.index) && value.index>=0 && value.index<4)) {
        throw new TypeError('invalid material target: use association="global" with index=-1, or association="layer" with index 0..3 (non-static_switch)');
      }
    }
    return brandRequest(read ? {operation,project:value.project,session:value.session,asset:value.asset,name:value.name,kind:value.kind,association:value.association,index:value.index} : {operation,project:value.project,session:value.session,asset:value.asset,batch:parseMaterialBatch(value.batch)});
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'read_data_structure') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset', 'row'], 'invalid data structure target');
    assertProjectAndSession(value, 'invalid data structure target');
    assertGameAsset(value, 'invalid data structure target');
    if (value.row !== undefined && (typeof value.row !== 'string' || !value.row || value.row.length > 256 || value.row.trim() !== value.row || CONTROL_C0_C1.test(value.row))) {
      throw new TypeError('invalid data structure target: row must be a trimmed non-empty string (max 256 chars)');
    }
    return brandRequest({ operation: 'read_data_structure', project: value.project, session: value.session, asset: value.asset, ...(value.row === undefined ? {} : { row: value.row }) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'data_batch') {
    const rawBatch = Object.getOwnPropertyDescriptor(input, 'batch')?.value;
    if (rawBatch !== undefined) preflightDataBatchInput(rawBatch);
    const value = snapshot(input, 0, 'request', 32);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset', 'batch'], 'invalid data batch target');
    assertProjectAndSession(value, 'invalid data batch target');
    assertGameAsset(value, 'invalid data batch target');
    return brandRequest({ operation: 'data_batch', project: value.project, session: value.session, asset: value.asset, batch: parseDataBatch(value.batch) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'blueprint_batch') {
    const rawBatch = Object.getOwnPropertyDescriptor(input, 'batch')?.value;
    if (rawBatch !== undefined) preflightBatchInput(rawBatch);
    const value = snapshot(input, 0, 'request', 16);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset', 'batch'], 'invalid Blueprint batch target');
    assertProjectAndSession(value, 'invalid Blueprint batch target');
    assertGameAsset(value, 'invalid Blueprint batch target');
    return brandRequest({ operation: 'blueprint_batch', project: value.project, session: value.session, asset: value.asset, batch: parseEditBatch(value.batch) });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'create_blueprint') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'asset', 'parentClass', 'kind'], 'invalid blueprint creation');
    assertProjectAndSession(value, 'invalid blueprint creation');
    assertGameAsset(value, 'invalid blueprint creation');
    if (typeof value.parentClass !== 'string' || value.parentClass.length > 1024 || !value.parentClass.startsWith('/') || value.parentClass.trim() !== value.parentClass || CONTROL_C0_C1.test(value.parentClass)) {
      throw new TypeError('invalid blueprint creation: parentClass must be a reflected class path starting with "/"');
    }
    const { kind = 'blueprint' } = value;
    if (!['blueprint', 'widget_blueprint'].includes(kind) || (kind === 'widget_blueprint' && value.parentClass !== '/Script/UMG.UserWidget') || (kind === 'blueprint' && value.parentClass === '/Script/UMG.UserWidget')) throw new TypeError('unsupported Blueprint kind or parent');
    return brandRequest({ operation: 'create_blueprint', project: value.project, session: value.session, asset: value.asset, parentClass: value.parentClass, kind });
  }
  if (input && Object.getOwnPropertyDescriptor(input, 'operation')?.value === 'search_assets') {
    const value = snapshot(input);
    assertAllowedKeys(value, ['operation', 'project', 'session', 'packagePath', 'recursive', 'limit'], 'invalid asset search');
    assertProjectAndSession(value, 'invalid asset search');
    if (typeof value.packagePath !== 'string' || value.packagePath.length > 512 || !/^\/(?:[^\s./\\*?\x00-\x1f\x7f-\x9f]+\/)*[^\s./\\*?\x00-\x1f\x7f-\x9f]+$/.test(value.packagePath) || /[:"<>|,;'\[\]{}()&!~@#%^=+]/.test(value.packagePath)) {
      throw new TypeError(`invalid asset search: packagePath must be a valid long package path like /Game/Folder (got ${JSON.stringify(value.packagePath)})`);
    }
    if (value.recursive !== undefined && typeof value.recursive !== 'boolean') throw new TypeError('invalid asset search: recursive must be a boolean');
    if (value.limit !== undefined && (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 100)) throw new TypeError('invalid asset search: limit must be an integer 1..100');
    return brandRequest({ operation: 'search_assets', project: value.project, session: value.session, packagePath: value.packagePath, recursive: value.recursive ?? false, limit: value.limit ?? 50 });
  }
  const operationDescriptor = input && typeof input === 'object' ? Object.getOwnPropertyDescriptor(input, 'operation') : undefined;
  const requestedOperation = operationDescriptor && Object.hasOwn(operationDescriptor, 'value') ? operationDescriptor.value : undefined;
  rejectLive('requestOperation', { operation: requestedOperation });
  const discovery = ['discover_registry', 'cached_registry_subpaths'].includes(requestedOperation);
  const keys = requestedOperation === 'read'
    ? ['operation', 'project', 'asset', 'session', 'view', 'loadIfNeeded', 'propertyNames', 'target', 'discover', 'readBudget']
    : discovery
      ? ['operation', 'project', 'packagePath', 'recursive', 'session', 'loadIfNeeded', ...(requestedOperation === 'discover_registry' ? ['assetClass', 'tagNames'] : [])]
      : ['operation', 'project', 'asset', 'session', 'view', 'loadIfNeeded', 'memberNames', 'propertyNames', 'rowNames', 'sections', 'objectPaths', 'operations', 'fieldSets'];
  preflightSelectors(input, discovery ? (requestedOperation === 'discover_registry' ? ['tagNames'] : []) : ['memberNames', 'propertyNames', 'rowNames', 'sections']);
  if (['edit_blueprint', 'edit_data_table'].includes(requestedOperation)) preflightEditRequest(input);
  if (isPlainObject(input) && [Object.prototype, null].includes(Object.getPrototypeOf(input))) {
    if (discovery && Object.keys(input).some(key => !keys.includes(key))) throw new TypeError('discovery does not accept asset, view, filters or loading');
    if (requestedOperation === 'read' && Object.keys(input).some(key => !keys.includes(key))) throw new TypeError('unsupported property read argument');
    const selected = Object.create(null);
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(input, key);
      if (descriptor) Object.defineProperty(selected, key, descriptor);
    }
    input = selected;
  }
  input = snapshot(input);
  if (!isPlainObject(input)) throw new TypeError('request must be an object');
  const operation = input.operation;
  if (!OPERATIONS.includes(operation)) throw new TypeError('unsupported bridge operation');
  if (operation === 'read') {
    const { project, asset, session } = input;
    if (typeof project !== 'string' || !isAbsolute(project) || !project.toLowerCase().endsWith('.uproject') || CONTROL_C0.test(project)) throw new TypeError('project must be an absolute .uproject path');
    if (typeof asset !== 'string' || !ASSET_PATH.test(asset)) throw new TypeError('asset must be a long package path');
    if (session !== undefined && (typeof session !== 'string' || !session || session.trim() !== session || CONTROL_C0.test(session))) throw new TypeError('invalid session');
    return brandRequest({ project, operation, asset, session, ...propertyReadSelection(input) });
  }
  if (['discover_registry', 'cached_registry_subpaths'].includes(operation)) {
    const allowed = ['operation', 'project', 'packagePath', 'recursive', 'session', 'loadIfNeeded', ...(operation === 'discover_registry' ? ['assetClass', 'tagNames'] : [])];
    if (Object.keys(input).some(key => !allowed.includes(key)) || (input.loadIfNeeded !== undefined && input.loadIfNeeded !== false)) throw new TypeError('discovery does not accept asset, view, filters or loading');
    if (typeof input.project !== 'string' || !isAbsolute(input.project) || !input.project.toLowerCase().endsWith('.uproject') || CONTROL_C0.test(input.project)) throw new TypeError('project must be an absolute .uproject path');
    if (typeof input.packagePath !== 'string' || !/^\/(?:[^\s./\\*?\x00-\x1f\x7f-\x9f]+\/)*[^\s./\\*?\x00-\x1f\x7f-\x9f]+$/.test(input.packagePath) || /[:"<>|,;'\[\]{}()&!~@#%^=+]/.test(input.packagePath)) throw new TypeError('packagePath must be a canonical package directory');
    if (input.recursive !== undefined && typeof input.recursive !== 'boolean') throw new TypeError('recursive must be a boolean');
    if (input.session !== undefined && (typeof input.session !== 'string' || !input.session || input.session.trim() !== input.session || CONTROL_C0.test(input.session))) throw new TypeError('invalid session');
    if (input.assetClass !== undefined && (typeof input.assetClass !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(input.assetClass))) throw new TypeError('assetClass must be an exact short class name');
    if (input.tagNames !== undefined && (nameListError(input.tagNames, CONTROL_C0_C1) || input.tagNames.some(name => !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name) || name.toLowerCase() === 'none'))) throw new TypeError('invalid tagNames');
    const request = { operation, ...(operation === 'discover_registry' ? { tagNames: input.tagNames === undefined ? undefined : Object.freeze([...input.tagNames]), assetClass: input.assetClass } : {}), project: input.project, packagePath: input.packagePath, recursive: input.recursive ?? false, session: input.session, loadIfNeeded: false };
    return brandRequest(request);
  }
  const view = input.view === undefined ? 'full' : input.view;
  rejectLive('requestView', { operation, view });
  if (typeof view !== 'string' || !VIEW_NAMES.has(view)) throw new TypeError('view must be full, functions, defaults, data, material, static_mesh, registry, or world');
  // status never loads, so the field is absent instead of a misleading true.
  if (['registry', 'world'].includes(view) && input.loadIfNeeded !== undefined && input.loadIfNeeded !== false) throw new TypeError(`${view} view never loads assets`);
  const edits = ['edit_blueprint', 'edit_data_table'];
  const loadIfNeeded = ['status', ...edits].includes(operation) ? undefined : ['registry', 'world'].includes(view) ? false : (input.loadIfNeeded === undefined ? false : input.loadIfNeeded);
  if (edits.includes(operation) && input.loadIfNeeded !== undefined) throw new TypeError('edit does not accept loadIfNeeded');
  if (!['status', ...edits].includes(operation) && typeof loadIfNeeded !== 'boolean') throw new TypeError('loadIfNeeded must be a boolean');

  const { project, asset, session, memberNames, propertyNames, rowNames, sections, objectPaths, operations } = input;
  let editOperations;
  if (operation === 'edit_data_table') {
    if (!session || view !== 'full' || memberNames !== undefined || propertyNames !== undefined || rowNames !== undefined || sections !== undefined || objectPaths !== undefined) throw new TypeError('edit requires session and accepts no read filters');
    if (!Array.isArray(operations) || operations.length !== 1) throw new TypeError('edit requires exactly one operation');
    editOperations = Object.freeze([dataEdit(operations[0])]);
  } else if (operation === 'edit_blueprint') {
    if (!session || view !== 'full' || memberNames !== undefined || propertyNames !== undefined || rowNames !== undefined || sections !== undefined || objectPaths !== undefined) throw new TypeError('edit requires session and accepts no read filters');
    if (!Array.isArray(operations) || operations.length !== 1 || !isPlainObject(operations[0])) throw new TypeError('edit requires exactly one operation');
    editOperations = Object.freeze([validateEditOperation(operations[0])]);
  } else if (operations !== undefined) throw new TypeError('operations are only accepted for edit');
  if (typeof project !== 'string' || !isAbsolute(project) || !project.toLowerCase().endsWith('.uproject') || CONTROL_C0.test(project)) {
    throw new TypeError('project must be an absolute .uproject path');
  }
  if ((asset !== undefined || operation !== 'status') && (typeof asset !== 'string' || !ASSET_PATH.test(asset))) {
    throw new TypeError('asset must be a long package path, e.g. /Game/Folder/BP_Example; object paths are not accepted');
  }
  if (session !== undefined && (typeof session !== 'string' || !session || session.trim() !== session || CONTROL_C0.test(session))) {
    throw new TypeError('session must be a non-empty string');
  }
  if (memberNames !== undefined && nameListError(memberNames, CONTROL_C0_C1)) {
    throw new TypeError('memberNames must contain 1-128 unique non-empty names of at most 128 characters');
  }
  if (propertyNames !== undefined && (operation !== 'inspect' || !['defaults', 'data'].includes(view) || nameListError(propertyNames, CONTROL_C0_C1))) {
    throw new TypeError('propertyNames requires defaults or data view and 1-128 unique names of at most 128 characters');
  }
  if (rowNames !== undefined && (operation !== 'inspect' || view !== 'data' || nameListError(rowNames, CONTROL_C0_C1))) {
    throw new TypeError('rowNames requires data view and 1-128 unique names of at most 128 characters');
  }
  if (['defaults', 'data', 'material', 'static_mesh', 'registry', 'world'].includes(view) && memberNames !== undefined) {
    throw new TypeError(`${view} does not accept memberNames`);
  }
  if (operation !== 'inspect_niagara' && (sections !== undefined || objectPaths !== undefined)) {
    throw new TypeError(`${operation} does not accept Niagara sections or objectPaths`);
  }
  if (sections !== undefined && (!Array.isArray(sections) || sections.length < 1 ||
      Array.from(sections).some((section) => !NIAGARA_SECTIONS.includes(section)) ||
      new Set(sections).size !== sections.length)) {
    throw new TypeError('sections must contain unique Niagara sections: system, emitters, renderers, scripts, graphs');
  }
  if (objectPaths !== undefined && (!Array.isArray(objectPaths) || objectPaths.length < 1 ||
      Array.from(objectPaths).some((path) => typeof path !== 'string' || path.trim() !== path ||
        !path.startsWith('/') || !path.includes('.') || /[\\\x00-\x1f\x7f-\x9f]/.test(path)) ||
      new Set(objectPaths.map((path) => path.toLowerCase())).size !== objectPaths.length)) {
    throw new TypeError('objectPaths must contain unique case-insensitive exact object paths starting with / and containing ., without surrounding whitespace, backslashes, or control characters');
  }
  if (operation === 'inspect_niagara' && (view !== 'full' || memberNames !== undefined)) {
    throw new TypeError('Niagara inspection accepts full view only and no memberNames');
  }
  if (operation === 'status' && (asset !== undefined || memberNames !== undefined || view !== 'full')) {
    throw new TypeError('status does not accept asset, memberNames, or a scoped view');
  }

  const request = {
    project,
    operation,
    view,
    asset,
    session,
    loadIfNeeded,
    memberNames: memberNames === undefined ? undefined : Object.freeze([...memberNames]),
    propertyNames: propertyNames === undefined ? undefined : Object.freeze([...propertyNames]),
    rowNames: rowNames === undefined ? undefined : Object.freeze([...rowNames]),
    sections: sections === undefined ? undefined : Object.freeze([...sections]),
    objectPaths: objectPaths === undefined ? undefined : Object.freeze([...objectPaths]),
    operations: editOperations,
    ...(input.fieldSets === undefined ? {} : { fieldSets: domainFieldSets(input.fieldSets, operation === 'inspect_niagara' ? 'niagara' : operation === 'inspect' && view === 'material' ? 'material' : undefined) }),
  };
  return brandRequest(request);
}

export function isRequest(value) {
  return REQUESTS.has(value);
}

/** A status handshake for the same project, optionally bound to an expected session. */
export function statusRequest(project, session) {
  return createRequest({ project, operation: 'status', session });
}

/** Bind a request to the session reported by a fresh handshake. */
export function withSession(request, session) {
  return createRequest({ ...request, session });
}

/** Public tool surface: reject unknown keys and internal-only views/parameters. */
const TOOL_REQUESTS = Object.freeze({
  ue427_editor_status: Object.freeze({ operation: 'status', keys: Object.freeze(['project']) }),
  ue427_editor_edit: Object.freeze({ operation: 'edit_blueprint', keys: Object.freeze(['project', 'asset', 'session', 'operations']) }),
  ue427_data_edit: Object.freeze({ operation: 'edit_data_table', keys: Object.freeze(['project', 'asset', 'session', 'operations']) }),
});

const EDIT_ACTION_SPECS = Object.freeze({
  create_blueprint: Object.freeze({ operation: 'create_blueprint', keys: Object.freeze(['action', 'project', 'session', 'asset', 'parentClass', 'kind']) }),
  batch: Object.freeze({ operation: 'blueprint_batch', keys: Object.freeze(['action', 'project', 'session', 'asset', 'batch']) }),
  data_batch: Object.freeze({ operation: 'data_batch', keys: Object.freeze(['action', 'project', 'session', 'asset', 'batch']) }),
  material_batch: Object.freeze({ operation: 'material_batch', keys: Object.freeze(['action', 'project', 'session', 'asset', 'batch']) }),
  actor_batch: Object.freeze({ operation: 'actor_batch', keys: Object.freeze(['action', 'project', 'session', 'asset', 'batch']) }),
  save: Object.freeze({ operation: 'save_packages', keys: Object.freeze(['action', 'project', 'session', 'packages']) }),
});

export function publicRequest(toolName, args) {
  if (toolName === 'ue427_python') {
    const value = snapshot(args, 0, 'python exec tool input', 16);
    assertAllowedKeys(value, ['project', 'session', 'code', 'execution_mode', 'file_execution_scope', 'unattended', 'undo_group', 'undo_description'], 'invalid python exec tool input');
    const { project, session, ...python } = value;
    return createRequest({ operation: 'exec_python', project, session, python });
  }
  if (toolName === 'ue427_play') {
    const value = snapshot(args, 0, 'play control tool input', 16);
    assertAllowedKeys(value, ['project', 'session', 'action', 'simulate', 'run_id', 'filter', 'limit', 'tests', 'match_prefix'], 'invalid play control tool input');
    const { project, session, ...play } = value;
    return createRequest({ operation: 'play_control', project, session, play });
  }
  if (toolName === 'ue427_inspect_runtime') {
    const value = snapshot(args, 0, 'runtime inspect tool input', 16);
    assertAllowedKeys(value, ['project', 'session', 'action', 'cursor', 'max_entries', 'max_bytes', 'min_verbosity', 'categories', 'contains', 'package_prefix', 'max_blueprints', 'only_with_issues', 'output_path', 'target', 'overwrite'], 'invalid runtime inspect tool input');
    const { project, session, ...runtime } = value;
    return createRequest({ operation: 'inspect_runtime', project, session, runtime });
  }
  if (toolName === 'ue427_actor_batch') {
    const raw = args && typeof args === 'object' ? Object.getOwnPropertyDescriptor(args, 'batch')?.value : undefined;
    if (raw !== undefined) preflightDataBatchInput(raw);
    const value = snapshot(args, 0, 'actor tool input', 32);
    assertAllowedKeys(value, ['project', 'session', 'asset', 'batch'], 'invalid actor tool input');
    return createRequest({ ...value, operation: 'actor_batch' });
  }
  if (toolName === 'ue427_material_inspect' || toolName === 'ue427_material_batch') {
    const rawBatch=args && typeof args==='object' ? Object.getOwnPropertyDescriptor(args,'batch')?.value : undefined; if (rawBatch!==undefined) preflightDataBatchInput(rawBatch);
    const input=snapshot(args,0,'material request',32), read=toolName==='ue427_material_inspect';
    assertAllowedKeys(input, read ? ['project','session','asset','name','kind','association','index'] : ['project','session','asset','batch'], 'invalid material input');
    return createRequest({...input,operation:read ? 'read_material_structure' : 'material_batch'});
  }
  if (toolName === 'ue427_data_inspect') {
    const input = snapshot(args);
    assertAllowedKeys(input, ['project', 'session', 'asset', 'row'], 'invalid data structure input');
    return createRequest({ ...input, operation: 'read_data_structure' });
  }
  if (toolName === 'ue427_data_batch') {
    const rawBatch = args && typeof args === 'object' ? Object.getOwnPropertyDescriptor(args, 'batch')?.value : undefined;
    if (rawBatch !== undefined) preflightDataBatchInput(rawBatch);
    const input = snapshot(args, 0, 'request', 32);
    assertAllowedKeys(input, ['project', 'session', 'asset', 'batch'], 'invalid data batch request');
    return createRequest({ ...input, operation: 'data_batch' });
  }
  if (toolName === 'ue427_search') {
    const input = snapshot(args);
    if (!isPlainObject(input)) throw new TypeError('invalid Blueprint search action: expected an object');
    const action = input.action ?? 'assets';
    if (action === 'graph') {
      assertAllowedKeys(input, ['action', 'project', 'session', 'asset', 'graph', 'owner', 'query', 'limit'], 'invalid Blueprint search fields for action "graph"');
      const { action: _a, ...rest } = input;
      return createRequest({ ...rest, operation: 'discover_blueprint_graph' });
    }
    if (action === 'assets') {
      assertAllowedKeys(input, ['action', 'project', 'session', 'packagePath', 'recursive', 'limit'], 'invalid Blueprint search fields for action "assets"');
      const { action: _a, ...rest } = input;
      return createRequest({ ...rest, operation: 'search_assets' });
    }
    throw new TypeError(`invalid Blueprint search action: got ${JSON.stringify(input.action)}; expected one of assets, graph, inventory`);
  }
  if (toolName === 'ue427_edit') {
    const rawAction = args && typeof args === 'object' ? Object.getOwnPropertyDescriptor(args, 'action')?.value : undefined;
    const rawBatch = args && typeof args === 'object' ? Object.getOwnPropertyDescriptor(args, 'batch')?.value : undefined;
    if (rawBatch !== undefined) {
      if (['data_batch', 'material_batch', 'actor_batch'].includes(rawAction)) preflightDataBatchInput(rawBatch);
      else if (rawAction === 'batch') preflightBatchInput(rawBatch);
    }
    const input = snapshot(args, 0, 'request', 32);
    if (!isPlainObject(input) || typeof input.action !== 'string' || !Object.hasOwn(EDIT_ACTION_SPECS, input.action)) {
      throw new TypeError(`invalid UE4.27 edit action: got ${JSON.stringify(input?.action)}; expected one of ${Object.keys(EDIT_ACTION_SPECS).join(', ')}`);
    }
    const actionSpec = EDIT_ACTION_SPECS[input.action];
    assertAllowedKeys(input, actionSpec.keys, `invalid UE4.27 edit fields for action "${input.action}"`);
    const { action: _a, ...rest } = input;
    return createRequest({ operation: actionSpec.operation, ...rest });
  }
  const spec = TOOL_REQUESTS[toolName];
  if (!spec) throw new TypeError(`Unsupported tool: ${toolName}`);
  rejectLive('publicOperation', { operation: spec.operation });
  if (args && typeof args === 'object' && !Array.isArray(args) && (Object.getPrototypeOf(args) === Object.prototype || Object.getPrototypeOf(args) === null)) {
    for (const key of Reflect.ownKeys(args)) {
      if (typeof key === 'string' && !spec.keys.includes(key)) throw new Error(`Unsupported argument: ${key}`);
    }
  }
  if (toolName === 'ue427_editor_edit' || toolName === 'ue427_data_edit') preflightEditRequest(args);
  args = snapshot(args);
  if (!args || typeof args.project !== 'string') throw new Error('project is required');
  for (const key of Object.keys(args)) {
    if (!spec.keys.includes(key)) throw new Error(`Unsupported argument: ${key}`);
  }
  return createRequest({ ...args, operation: spec.operation });
}

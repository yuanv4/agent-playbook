import path from 'node:path';
import { createQueryArtifactResolver } from '../reading/query-artifacts.mjs';
import { inventoryAssets } from '../asset-inventory.mjs';
export { inventoryAssets } from '../asset-inventory.mjs';

import { publicRequest, statusRequest, withSession } from '../request.mjs';
import { editorRequest as defaultEditorRequest } from '../client.js';
import { manageBridge as defaultManageBridge } from '../bridge-manager.js';
import { isCompatibleBridge } from '../bridge-compatibility.js';
import { createAutoMaintenance } from '../auto-maintenance.js';
import { runtimePreflight } from '../runtime-preflight.mjs';
import { assessRuntimeIdentity } from '../runtime-identity.mjs';
import { snapshot } from '../edit-operations.mjs';
import { editCapability, operationSchema } from '../edit-schemas.mjs';
import { rejectLive, liveRefusal } from '../live-policy.mjs';
import { CODES } from '../errors.mjs';
import { OPERATION_CAPABILITIES } from '../contract/wire.mjs';
import { PLAY_MUTATING_ACTIONS } from '../play-control.mjs';
import { BUILD_READ_ACTIONS, parseBuildParams, runBuildTool } from '../build-runner.mjs';
import { batchEffects, blueprintBatchCapabilities } from '../blueprint-batch.mjs';
import { planRead, executeRead } from '../reading/reader.mjs';
export { readArguments, isOfflineRead, planRead } from '../reading/reader.mjs';

export { toolDefinitions, renderToolResult } from './tools.js';

const receiptTools = new Map([
]);

/** Offline lookup for one edit operation: fields, guidance and current availability. */
export function editSchemaLookup(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length !== 1 || typeof args.op !== 'string') throw new TypeError('Expected one edit operation name');
  const schema = operationSchema(args.op);
  const refusal = liveRefusal('toolExecute', { operation: 'edit_blueprint', editOp: args.op }) ?? liveRefusal('publish', { operation: 'edit_blueprint', editOp: args.op });
  let instructions = 'Use ue427_read with content blueprint to obtain recent identity, exact session and observation.dirty. Expand its returned source offline when needed. Receipt identity does not prove freshness or edit safety.';
  if (args.op.startsWith('stage_')) instructions += ' Copy expected_pending_default exactly from facts.blueprint authored_variables, including empty text. Use ue427_read with content blueprint.defaults and fields containing the selected variable name to copy generated_class and the CDO value. The edit compares both pending text and the existing CDO value. Staging changes pending text only and does not immediately change the CDO; explicitly compile and read blueprint.defaults separately. For float, use the exact raw binary32 CDO value, not rounded display text.';
  if (args.op.startsWith('graph_')) instructions += ' Copy graph and node identifiers from the latest blueprint content. Copy pin IDs and the complete pin and link fields from that same inspection; do not substitute pin names for IDs.';
  if (args.op === 'widget_add') instructions += ' Resolve each direct child name in the parent children list to its exact widgets[].path from the same blueprint content, preserving order.';
  const observations = {
    requiredContents: refusal ? [] : args.op.startsWith('stage_') ? ['blueprint', 'blueprint.defaults'] : ['blueprint'],
    identity: ['identity.project', 'identity.asset', 'identity.session', 'identity.build'],
    blueprint: { required: ['observation.dirty'], selection: args.op.startsWith('graph_') ? 'Target graph and node identities, positions, and any pins or links required by the schema' : args.op === 'widget_add' ? 'Parent Widget path, class and ordered children resolved in the same receipt' : args.op.startsWith('stage_') || args.op === 'rename_variable' ? 'Variable GUID, name, type and exact pending default text' : 'Target identities and existing names required by the schema' },
    ...(args.op.startsWith('stage_') ? { 'blueprint.defaults': { required: ['facts["blueprint.defaults"].generated_class', 'facts["blueprint.defaults"].cdo.properties'], fields: 'Exact expected_name of the selected variable', atomicWithBlueprint: false } } : {}),
    nextAction: refusal ? 'stop_disabled' : 'read_required_contents',
  };
  return { op: args.op, schema, instructions, observations, availability: refusal ? { enabled: false, reason: refusal.message } : { enabled: true } };
}

/** Policy callbacks must return true to approve communication or writes. */
export function createUE427Service({ editorRequest = defaultEditorRequest, manageBridge = defaultManageBridge, readReceipt, listDirectory, policy, prepareQuery, queryManifestPath, buildDependencies } = {}) {
  if (typeof editorRequest !== 'function') throw new TypeError('editorRequest is required');
  if (typeof manageBridge !== 'function') throw new TypeError('manageBridge is required');
  if (!policy || typeof policy.authorize !== 'function' || typeof policy.assertWritable !== 'function') {
    throw new TypeError('policy.authorize and policy.assertWritable are required');
  }
  const autoMaintenance = createAutoMaintenance({ manageBridge, editorRequest });
  const resolveQuery = prepareQuery ?? createQueryArtifactResolver({ manifestPath: queryManifestPath, readText: readReceipt });

  async function authorize(context) {
    if (context.signal?.aborted) throw Object.assign(new Error('UE4.27 bridge operation cancelled'), { code: CODES.cancelled });
    const decision = await policy.authorize(Object.freeze(context));
    if (decision !== true) throw Object.assign(new Error(`${context.denial}: not authorized`), { code: CODES.approvalDenied });
    if (context.signal?.aborted) throw Object.assign(new Error('UE4.27 bridge operation cancelled'), { code: CODES.cancelled });
    return true;
  }

  async function assertWritable(context) {
    const decision = await policy.assertWritable(context);
    if (decision !== true) throw Object.assign(new Error('UE4.27 bridge writes are unavailable in the current permission policy.'), { code: CODES.approvalDenied });
    return true;
  }

  async function maintain(args, { signal }) {
    args = snapshot(args);
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TypeError('invalid maintenance arguments');
    for (const key of Object.keys(args)) {
      if (!['project', 'action', 'engineRoot', 'cacheRoot', 'closeEditor', 'reopenEditor'].includes(key)) throw new TypeError(`Unsupported argument: ${key}`);
    }
    const action = args.action ?? 'check';
    let error;
    if (!['check', 'prepare', 'deploy', 'verify'].includes(action)) error = 'action must be check, prepare, deploy, or verify';
    else if (typeof args.project !== 'string' || !path.isAbsolute(args.project) || path.extname(args.project).toLowerCase() !== '.uproject') error = 'project must be an absolute .uproject path';
    else for (const key of ['engineRoot', 'cacheRoot']) {
      if (args[key] !== undefined && (typeof args[key] !== 'string' || !path.isAbsolute(args[key]))) { error = key + ' must be absolute'; break; }
    }
    if (!error) for (const key of ['closeEditor', 'reopenEditor']) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') { error = key + ' must be boolean'; break; }
    }
    if (error) return { action, liveVerified: false, outcome: 'failed', errorCode: CODES.invalidArgs, error, nextAction: 'Resolve the error and run check again; retained build logs/backups are diagnostic evidence.' };
    const verifyRequest = action === 'verify' ? statusRequest(args.project) : undefined;
    if (action === 'prepare' || action === 'deploy') await assertWritable({ toolName: 'ue427_bridge_manage', operation: 'maintain', action });
    const approve = (reason, viewOnly = false) => authorize({ toolName: 'ue427_bridge_manage', operation: 'maintain', reason, denial: 'Bridge maintenance not approved', viewOnly, signal });
    if (action === 'verify') {
      await approve(`Verify the running UE4.27 bridge for ${args.project}. Write request/receipt communication files only; do not load or save assets.`, true);
      const result = await editorRequest(verifyRequest, { signal });
      const report = result.report;
      const compatible = isCompatibleBridge(report);
      return { status: compatible ? 'live_verified' : 'live_version_mismatch', project: args.project, buildId: report.build_id, session: report.session,
        receiptPath: result.receiptPath, nextAction: compatible ? 'inspect' : 'check' };
    }
    return manageBridge(args, { signal, approve });
  }

  /** Run one named tool. */
  async function execute(toolName, args, { signal } = {}) {
    if (toolName === 'ue427_build') {
      const parsed = parseBuildParams(args);
      const readOnly = BUILD_READ_ACTIONS.includes(parsed.action);
      if (!readOnly) await assertWritable({ toolName, operation: 'build', action: parsed.action });
      await authorize({
        toolName, operation: 'build', action: parsed.action, viewOnly: readOnly, signal,
        denial: 'UE4.27 build operation not approved',
        reason: readOnly
          ? `Inspect UE4.27 build configuration, static C++ invariants, or build logs (${parsed.action}). Read-only.`
          : `Compile UE4.27 project ${parsed.project} (target=${parsed.target ?? 'auto'}, platform=${parsed.platform}, config=${parsed.configuration}).` +
            (parsed.closeEditor ? ` Request a normal Editor exit before UBT${parsed.reopenEditor ? ' and reopen after success' : ''}.` : ''),
      });
      return runBuildTool(parsed, { ...buildDependencies, editorRequest }, { signal });
    }
    if (toolName === 'ue427_bridge') {
      const input = snapshot(args);
      if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('invalid bridge arguments');
      const action = input.action ?? 'status';
      if (action === 'status') {
        if (Object.keys(input).some(k => !['action', 'project'].includes(k))) throw new TypeError('invalid bridge status arguments');
        return execute('ue427_editor_status', { project: input.project }, { signal });
      }
      if (action === 'preflight') {
        if (Object.keys(input).some(k => !['action', 'project', 'session', 'expectedPluginPath'].includes(k))) throw new TypeError('invalid bridge preflight arguments');
        const { action: _a, ...rest } = input;
        return execute('ue427_runtime_preflight', rest, { signal });
      }
      if (['check', 'verify', 'prepare', 'deploy'].includes(action)) {
        return maintain({ ...input, action }, { signal });
      }
      throw new TypeError('invalid bridge action');
    }
    if (toolName === 'ue427_search' && args && typeof args === 'object' && Object.getOwnPropertyDescriptor(args, 'action')?.value === 'inventory') {
      const { action: _a, ...rest } = snapshot(args, 0, 'inventory request', 16);
      return inventoryAssets(rest, { readReceipt, listDirectory }, { signal });
    }
    if (toolName === 'ue427_read' && args && typeof args === 'object' && ['data.structure', 'material.structure'].includes(Object.getOwnPropertyDescriptor(args, 'content')?.value)) {
      const input = snapshot(args, 0, 'structure read request', 16);
      const asset = input.asset ?? input.target;
      if (input.content === 'data.structure') {
        const allowed = ['content', 'project', 'session', 'asset', 'target', 'row'];
        const extra = Object.keys(input).filter(k => !allowed.includes(k));
        if (extra.length > 0) throw new TypeError(`invalid data.structure read arguments: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
        return execute('ue427_data_inspect', { project: input.project, session: input.session, asset, ...(input.row !== undefined ? { row: input.row } : {}) }, { signal });
      }
      const allowed = ['content', 'project', 'session', 'asset', 'target', 'name', 'kind', 'association', 'index'];
      const extra = Object.keys(input).filter(k => !allowed.includes(k));
      if (extra.length > 0) throw new TypeError(`invalid material.structure read arguments: unexpected key(s) ${extra.join(', ')}; allowed keys: ${allowed.join(', ')}`);
      return execute('ue427_material_inspect', { project: input.project, session: input.session, asset, name: input.name, kind: input.kind, association: input.association, index: input.index }, { signal });
    }
    if (toolName === 'ue427_read') {
      let plan;
      try { plan = planRead(args); }
      catch (error) {
        if (error.name !== 'QueryError' || !error.diagnostic) throw error;
        return { content: 'cpp.query', status: 'failed', diagnostic: { ...error.diagnostic, message: String(error.diagnostic.message).slice(0, 2048) }, recovery: { automaticRetry: false, nextAction: 'Correct the constrained query at the reported source offset, then explicitly submit it again.' } };
      }
      return executeRead(plan, { readReceipt, prepareQuery: resolveQuery, async acquire(request) {
        await authorize({ toolName, request, signal, operation: request.operation, viewOnly: !plan.native, denial: 'Mailbox access not approved',
          reason: plan.native ? `Read authored Blueprint structure for ${request.project} (${request.asset}). The target and dependencies may load and run PostLoad or plugin callbacks, even if it is already resident. No save, bridge preparation, deployment or automatic retry.` : `Read resident UE4.27 facts for ${request.project} (${request.asset}). Write local communication files only. Never load, compile, save, prepare or deploy.`,
        });
        if (plan.native) {
          const runtime = await runtimePreflight(request, { editorRequest, signal });
          const live = runtime.receipt.report;
          const identity = assessRuntimeIdentity(live, { pluginPath: live.runtime_identity?.plugin_root });
          if (!runtime.compatible || identity.state !== 'matched') throw Object.assign(new Error('Running bridge identity or Blueprint structure capability could not be verified; update the bridge through ue427_bridge_manage before retrying; read not published'), { code: 'runtime_identity_unverified' });
          signal?.throwIfAborted();
          return editorRequest(withSession(request, request.session ?? live.session), { signal });
        }
        return autoMaintenance(request, { signal });
      } }, { signal });
    }
    if (toolName === 'ue427_asset_inventory') return inventoryAssets(args, { readReceipt, listDirectory }, { signal });
    const offline = receiptTools.get(toolName);
    if (offline) {
      const input = offline.arguments(args);
      signal?.throwIfAborted();
      if (typeof readReceipt !== 'function') throw new TypeError('Host readReceipt is required for receipt queries');
      const receipt = await readReceipt(input.receiptPath, { signal, maxInputBytes: offline.maxInputBytes });
      signal?.throwIfAborted();
      return offline.query(input, receipt);
    }
    if (toolName === 'ue427_runtime_preflight') {
      const input = snapshot(args);
      if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['project', 'session', 'expectedPluginPath'].includes(key))) throw new TypeError('invalid runtime preflight arguments');
      if (input.expectedPluginPath !== undefined && (typeof input.expectedPluginPath !== 'string' || !path.isAbsolute(input.expectedPluginPath))) throw new TypeError('expectedPluginPath must be absolute');
      const request = statusRequest(input.project, input.session);
      await authorize({ toolName, request, signal, operation: 'status', viewOnly: true, denial: 'Runtime handshake not approved',
        reason: `Read the running UE4.27 bridge for ${request.project}. Write status communication files only; no disk installation check, asset inspection, build or deployment.`,
      });
      const runtime = await runtimePreflight(request, { editorRequest, pluginPath: input.expectedPluginPath, signal });
      return { ...runtime.receipt, report: { ...runtime.receipt.report, runtimePreflight: {
        compatible: runtime.compatible, identity: runtime.identity, installationCheck: 'not_performed',
        limitations: ['Compatibility and path agreement do not prove the absence of duplicate plugins, on-disk bytes, freshness beyond this handshake, or authorization for an asset operation. Blueprint structure reads use runtime identity and capability checks; legacy query, source and editor status retain disk checks.'],
      } } };
    }
    if (toolName === 'ue427_editor_edit_schema') return editSchemaLookup(args);
    if (toolName === 'ue427_bridge_manage') return maintain(args, { signal });
    const request = publicRequest(toolName, args);
    if (request.operation === 'exec_python') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      await authorize({
        toolName, request, signal, operation: request.operation,
        effects: Object.freeze({ arbitraryCodeExecution: true, sandboxed: false, externalOrDiskSideEffects: true, undoGuaranteesFullRollback: false, disabledDuringPie: true }),
        denial: 'In-editor Python execution not approved',
        reason: 'Execute arbitrary Python code inside the UE4.27 Editor via IPythonScriptPlugin::ExecPythonCommandEx. Not sandboxed; may cause external, disk, or asset side effects. Default single Undo group does not guarantee full rollback. Disabled during PIE. Timeout or cancellation does not prove the script stopped.',
      });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.exec_python)) {
        throw new Error('Editor session or Python capability mismatch; request not published');
      }
      if (signal?.aborted) throw Object.assign(new Error('Python execution cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'play_control') {
      const mutating = PLAY_MUTATING_ACTIONS.includes(request.play.action);
      if (mutating) await assertWritable({ toolName, request, signal, operation: request.operation });
      await authorize({
        toolName, request, signal, operation: request.operation,
        effects: Object.freeze({ modify: mutating, executeGameplayOrTests: mutating, save: false }),
        denial: 'Play control not approved',
        reason: mutating
          ? `Execute ${request.play.action} in UE4.27 Editor. Bridge only stops PIE sessions it owns; cancellation or stop requests do not guarantee immediate termination.`
          : `Query UE4.27 Editor ${request.play.action} status without starting or stopping PIE or tests.`,
      });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.play_control)) {
        throw new Error('Editor session or play control capability mismatch; request not published');
      }
      if (signal?.aborted) throw Object.assign(new Error('Play control cancelled before publication; no stop claimed'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'inspect_runtime') {
      const isScreenshot = request.runtime.action === 'screenshot';
      if (isScreenshot) await assertWritable({ toolName, request, signal, operation: request.operation });
      await authorize({
        toolName, request, signal, operation: request.operation,
        viewOnly: !isScreenshot,
        effects: Object.freeze({
          loadTarget: false, modify: false, writeFile: isScreenshot,
          ...(isScreenshot ? { outputPath: request.runtime.output_path } : {}),
          compile: false, save: false,
        }),
        denial: 'Runtime inspection not approved',
        reason: isScreenshot
          ? `Capture a PNG screenshot of the UE4.27 ${request.runtime.target ?? 'auto'} viewport and write it to ${request.runtime.output_path} (disk write side effect; does not compile, load assets, or start PIE).`
          : request.runtime.action === 'logs'
            ? 'Read bounded Editor output log entries using an explicit cursor without loading assets, compiling, or starting PIE.'
            : 'Read current Editor runtime state and existing in-memory Blueprint compile diagnostics without loading assets, compiling, or starting PIE.',
      });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.inspect_runtime)) {
        throw new Error('Editor session or runtime inspect capability mismatch; request not published');
      }
      if (signal?.aborted) throw Object.assign(new Error('Runtime inspection cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'save_packages') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      await authorize({
        toolName, request, signal, operation: request.operation,
        effects: Object.freeze({ save: true, packages: request.packages, disabledDuringPie: true }),
        denial: 'Explicit asset save not approved',
        reason: `Save ${request.packages.length} explicitly listed UE4.27 package(s) to disk (${request.packages.join(', ')}). Disabled during PIE; never performs blind save_all.`,
      });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.save_packages)) {
        throw new Error('Editor session or explicit save capability mismatch; request not published');
      }
      if (signal?.aborted) throw Object.assign(new Error('Explicit save cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'actor_batch') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      const effects = Object.freeze({ loadTarget: false, loadDependenciesAndPostLoad: false, modify: true, editorCallbacks: true, save: false });
      const reason = `Edit actors in active Editor World ${request.asset} in one Undo group when the transaction remains active. Does not load worlds or save. Editor callbacks may alter state or cancel the transaction. First failure stops later operations; partial changes remain. No automatic retry.`;
      await authorize({ toolName, request, signal, operation: request.operation, effects, denial: 'Actor batch not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.actor_batch)) throw new Error('Editor session or actor batch capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Actor batch cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'read_material_structure' || request.operation === 'material_batch') {
      const write=request.operation==='material_batch'; if (write) await assertWritable({toolName,request,signal,operation:request.operation});
      const reason=write ? 'Edit material instance ' + request.asset + ' in one Undo group when its transaction remains active. Target and dependencies may load and run PostLoad; static switches update permutation resources, and callbacks may alter state or cancel the transaction. First failure stops later operations; partial changes remain. Undo does not unload dependencies or reverse all callbacks. No save or retry.' : 'Read material parameter ' + request.name + ' in ' + request.asset + '. Target and dependencies may load and run PostLoad, which can modify other assets or state. No save or retry.';
      const effects=Object.freeze({loadTarget:true,loadDependenciesAndPostLoad:true,modify:write,editorCallbacks:true,save:false});
      await authorize({toolName,request,signal,operation:request.operation,effects,denial:'Material operation not approved',reason});
      const live=(await editorRequest(statusRequest(request.project,request.session),{signal})).report;
      if (!isCompatibleBridge(live) || live.session!==request.session || !live.capabilities.includes(OPERATION_CAPABILITIES[request.operation])) throw new Error('Editor session or material capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Material operation cancelled before publication'),{code:CODES.cancelled});
      return editorRequest(request,{signal});
    }
    if (request.operation === 'read_data_structure') {
      await authorize({ toolName, request, signal, operation: request.operation, denial: 'Data inspection not approved', reason: `Read reflected fields and current values from data asset ${request.asset}. The target and dependencies may load and run PostLoad, which can modify other assets or state.` });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.read_data_structure)) throw new Error('Editor session or data structure capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Data inspection cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'data_batch') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      const effects = Object.freeze({ loadTarget: true, loadDependenciesAndPostLoad: true, modify: true, editorCallbacks: true, save: false });
      const reason = `Edit data asset ${request.asset} in one Undo group when the transaction remains active. The target and dependencies may load and run PostLoad, which can modify other assets or state. Editor callbacks may change state or cancel the transaction, including on failure. The first failure stops the batch; partial changes remain. Undo does not reverse loading or all callback effects. No save or automatic retry.`;
      await authorize({ toolName, request, signal, operation: request.operation, effects, denial: 'Data batch not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.data_batch)) throw new Error('Editor session or data batch capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Data batch cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'blueprint_batch') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      const effects = batchEffects(request.batch);
      const reason = `Edit Blueprint ${request.asset} in one Undo group. Target and type dependencies may load and run PostLoad. ${effects.widgetCreationCallbacks ? 'Widget creation runs palette callbacks. ' : ''}Structural edits can compile implicitly${effects.explicitCompile ? ' and an explicit compile follows' : ''}. Compilation can reinstance objects and callbacks can modify state. The first failure stops later operations; dependency loading may have side effects even before any edit. Partial edits remain; Undo does not reverse loading or all compilation effects. No save and no automatic retry.`;
      await authorize({ toolName, request, signal, operation: request.operation, effects, denial: 'Blueprint batch not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !blueprintBatchCapabilities(request.batch).every(capability => live.capabilities.includes(capability))) throw new Error('Editor session or Blueprint batch capability mismatch; update the bridge through ue427_bridge_manage before retrying; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Blueprint batch cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'create_blueprint') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      const reason = `Create ${request.kind} ${request.asset} with parent ${request.parentClass}. The parent class and its dependencies may be loaded, running PostLoad. Creation performs a full compile, may reinstance objects, and runs engine and plugin callbacks. No save; Undo does not guarantee removal of the new asset. A failure may still modify state; do not replay an unknown result.`;
      await authorize({ toolName, request, signal, operation: request.operation, denial: 'Blueprint creation not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.create_blueprint)) throw new Error('Editor session or Blueprint creation capability mismatch; update the bridge through ue427_bridge_manage before retrying; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Blueprint creation cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'discover_blueprint_graph') {
      await authorize({ toolName, request, signal, operation: request.operation, denial: 'Blueprint graph discovery not approved', reason: `Discover up to ${request.limit} nodes or functions in ${request.asset}, graph ${request.graph.name ?? request.graph.guid}, owner ${request.owner ?? 'self'}, matching ${request.query || 'all'}. The Blueprint, owner and dependencies may load and run PostLoad or compilation callbacks. No save or automatic retry.` });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.discover_blueprint_graph)) throw new Error('Editor session or graph discovery capability mismatch; update the bridge through ue427_bridge_manage before retrying; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Blueprint graph discovery cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'search_assets') {
      const reason = `Search the UE4.27 AssetRegistry disk index under ${request.packagePath}. The result may be incomplete or stale. No asset is loaded or saved.`;
      await authorize({ toolName, request, signal, operation: request.operation, viewOnly: true, denial: 'Asset search not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.search_assets)) throw new Error('Editor session or asset search capability mismatch; request not published');
      return editorRequest(request, { signal });
    }
    if (request.operation === 'edit_data_table') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      rejectLive('toolExecute', { operation: request.operation });
      throw new Error('DataTable write approval is not implemented; edit not published');
    }
    if (request.operation === 'edit_blueprint') {
      await assertWritable({ toolName, request, signal, operation: request.operation });
      rejectLive('toolExecute', { operation: request.operation, editOp: request.operations[0].op });
      const details = JSON.stringify({ project: request.project, asset: request.asset, session: request.session, operations: request.operations });
      const reason = `Edit UE4.27 Blueprint: ${details}. Only an already-loaded asset matching expected_dirty may be edited; additions require the target name to be absent. expected_dirty=true modifies existing unsaved work. This is not a full-asset version check. Structural changes may compile the skeleton and affect child Blueprints and instances. Explicit compile may reinstance objects and execute Blueprint side effects. Renaming may affect references in other Blueprints, cause broken links or data loss. Graph connection, disconnection and pin changes may invoke node callbacks and modify other state. No save or reload; failure may still modify the asset and rollback is not guaranteed. Do not retry an unknown result.`;
      await authorize({ toolName, request, signal, operation: request.operation, denial: 'Blueprint edit not approved', reason, displayReason: { en: reason, zh: `编辑蓝图：${details}。仅已加载资产且 dirty 状态匹配时执行，新增要求目标名称不存在；expected_dirty=true 将修改现有未保存工作。条件不保证整个资产状态未变化。结构编辑可能编译骨架并影响子蓝图或重建实例；显式编译可能重建对象并触发蓝图副作用；重命名可能影响其他蓝图引用、造成断线或数据丢失；连线、断线和修改引脚可能调用节点回调并修改其他状态。不保存、不重载。失败可能仍有修改，不保证回滚；结果未知时不要重试。` } });
      if (signal?.aborted) throw Object.assign(new Error('Blueprint edit cancelled before publication'), { code: CODES.cancelled });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      const capability = editCapability(request.operations[0].op);
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(capability)) throw new Error(`Editor session or ${capability} capability mismatch; edit not published`);
      if (signal?.aborted) throw Object.assign(new Error('Blueprint edit cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation !== 'status') throw new TypeError('Unsupported operation');
    const policyEn = 'Read the Editor bridge status.';
    const policyZh = '读取编辑器桥接状态。';
    const maintenanceEn = 'The read checks the bridge but never automatically prepares or deploys it; maintenance requires a separate explicit tool call.';
    const maintenanceZh = '读取时会检查桥接，但绝不会自动准备或部署桥接；维护需要单独显式调用工具。';
    await authorize({ toolName, request, signal, operation: request.operation, viewOnly: true, denial: 'Mailbox access not approved',
      reason: `Read UE4.27 status for ${request.project}. ${policyEn} Write local bridge communication files; do not explicitly compile or save assets. ${maintenanceEn}`,
      displayReason: { en: `${policyEn} Project: ${request.project}. Write local bridge communication files; no explicit asset compile or save. ${maintenanceEn}`, zh: `${policyZh} 项目：${request.project}。写入本地桥接通信文件，不主动编译或保存资产。${maintenanceZh}` },
    });
    return autoMaintenance(request, { signal });
  }

  return { execute };
}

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
import { BUILD_ID, OPERATION_CAPABILITIES } from '../contract/wire.mjs';
import { PLAY_MUTATING_ACTIONS } from '../play-control.mjs';
import { BUILD_READ_ACTIONS, parseBuildParams, resolveBuildEngineRoot, runBuildTool } from '../build/build-runner.mjs';
import { batchEffects, blueprintBatchCapabilities } from '../blueprint/blueprint-batch.mjs';
import { planRead, executeRead } from '../reading/reader.mjs';
export { readArguments, isOfflineRead, planRead } from '../reading/reader.mjs';

import { OPERATIONS, MCP_TOOL_ANNOTATIONS, getOperation } from '../contract/operations.mjs';
export { rawToolDefinitions as toolDefinitions } from './tools.js';
export { OPERATIONS, MCP_TOOL_ANNOTATIONS, getOperation };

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
      if (!['project', 'action', 'engineRoot', 'cacheRoot', 'closeEditor', 'reopenEditor', 'enableProject'].includes(key)) throw new TypeError(`Unsupported argument: ${key}`);
    }
    const action = args.action ?? 'check';
    let error;
    if (!['check', 'prepare', 'deploy', 'verify'].includes(action)) error = 'action must be check, prepare, deploy, or verify';
    else if (typeof args.project !== 'string' || !path.isAbsolute(args.project) || path.extname(args.project).toLowerCase() !== '.uproject') error = 'project must be an absolute .uproject path';
    else for (const key of ['engineRoot', 'cacheRoot']) {
      if (args[key] !== undefined && (typeof args[key] !== 'string' || !path.isAbsolute(args[key]))) { error = key + ' must be absolute'; break; }
    }
    if (!error) for (const key of ['closeEditor', 'reopenEditor', 'enableProject']) {
      if (args[key] !== undefined && typeof args[key] !== 'boolean') { error = key + ' must be boolean'; break; }
    }
    if (error) return { action, liveVerified: false, outcome: 'failed', errorCode: CODES.invalidArgs, error, nextAction: 'Resolve the error and run check again; retained build logs/backups are diagnostic evidence.' };
    const ALLOWED_BRIDGE_STEPS = Object.freeze({
      verify: new Set(['verify']),
      prepare: new Set(['prepare']),
      deploy: new Set(['prepare', 'deploy', 'enable_project', 'reopen']),
    });
    const verifyRequest = action === 'verify' ? statusRequest(args.project) : undefined;
    if (action === 'prepare' || action === 'deploy') await assertWritable({ opId: `bridge.${action}`, toolName: 'ue427_bridge', operation: 'maintain', action });
    const approve = (reason, step, viewOnly = false) => {
      if (typeof step !== 'string' || !ALLOWED_BRIDGE_STEPS[action]?.has(step)) {
        throw Object.assign(new Error(`Invalid bridge approval step ${JSON.stringify(step)} for action ${action}`), { code: CODES.approvalDenied });
      }
      return authorize({
        opId: `bridge.${step}`,
        toolName: 'ue427_bridge',
        operation: 'maintain',
        action: step,
        reason,
        denial: 'Bridge maintenance not approved',
        viewOnly,
        signal,
      });
    };
    if (action === 'verify') {
      await approve(`Verify the running UE4.27 bridge for ${args.project}. Write request/receipt communication files only; do not load or save assets.`, 'verify', true);
      const result = await editorRequest(verifyRequest, { signal });
      const report = result.report;
      const compatible = isCompatibleBridge(report);
      return { status: compatible ? 'live_verified' : 'live_version_mismatch', project: args.project, buildId: report.build_id, expectedBuildId: BUILD_ID, session: report.session,
        receiptPath: result.receiptPath, installationCheck: 'not_performed', nextAction: compatible ? 'inspect' : 'check' };
    }
    const { enableProject: _enableProject, ...bridgeArgs } = args;
    return manageBridge(bridgeArgs, { signal, approve });
  }

  async function runStatus(args, { signal }) {
    const request = publicRequest('ue427_editor_status', args);
    await authorize({
      opId: 'bridge.status',
      toolName: 'ue427_bridge',
      request,
      signal,
      operation: 'status',
      viewOnly: true,
      denial: 'Mailbox access not approved',
      reason: `Read UE4.27 status for ${request.project}. Write local bridge communication files; never automatically prepare or deploy.`,
    });
    return autoMaintenance(request, { signal });
  }

  async function runPreflight(args, { signal }) {
    const input = snapshot(args);
    if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).some(key => !['project', 'session', 'expectedPluginPath'].includes(key))) throw new TypeError('invalid runtime preflight arguments');
    if (input.expectedPluginPath !== undefined && (typeof input.expectedPluginPath !== 'string' || !path.isAbsolute(input.expectedPluginPath))) throw new TypeError('expectedPluginPath must be absolute');
    const request = statusRequest(input.project, input.session);
    await authorize({
      opId: 'bridge.preflight',
      toolName: 'ue427_bridge',
      request,
      signal,
      operation: 'status',
      viewOnly: true,
      denial: 'Runtime handshake not approved',
      reason: `Read the running UE4.27 bridge for ${request.project}. Write status communication files only; no disk installation check, asset inspection, build or deployment.`,
    });
    const runtime = await runtimePreflight(request, { editorRequest, pluginPath: input.expectedPluginPath, signal });
    return { ...runtime.receipt, report: { ...runtime.receipt.report, runtimePreflight: {
      compatible: runtime.compatible, expectedBuildId: BUILD_ID, identity: runtime.identity, installationCheck: 'not_performed',
      limitations: ['Compatibility and path agreement do not prove the absence of duplicate plugins, on-disk bytes, freshness beyond this handshake, or authorization for an asset operation. Blueprint structure reads use runtime identity and capability checks; legacy query, source and editor status retain disk checks.'],
    } } };
  }

  /** Run one named tool or legacy core entry. */
  async function execute(toolName, args, { signal } = {}) {
    if (toolName === 'ue427_build') {
      const parsed = parseBuildParams(args);
      const readOnly = BUILD_READ_ACTIONS.includes(parsed.action);
      const opId = `build.${parsed.action}`;
      if (!readOnly) await assertWritable({ opId, toolName, operation: 'build', action: parsed.action });
      const enginePreview = !readOnly
        ? await resolveBuildEngineRoot(parsed, buildDependencies).catch(() => ({ engineRoot: null, buildBat: null, error: null }))
        : undefined;
      if (enginePreview?.error) {
        return { action: parsed.action, ok: false, stage: 'preflight', route: 'blocked', errorCode: enginePreview.error.code, message: enginePreview.error.message };
      }
      await authorize({
        opId, toolName, operation: 'build', action: parsed.action, viewOnly: readOnly, signal,
        ...(enginePreview ? { resolvedEngineRoot: enginePreview.engineRoot, buildBat: enginePreview.buildBat } : {}),
        denial: 'UE4.27 build operation not approved',
        reason: readOnly
          ? `Inspect UE4.27 build configuration, static C++ invariants, or build logs (${parsed.action}). Read-only.`
          : `Compile UE4.27 project ${parsed.project} (target=${parsed.target ?? 'auto'}, platform=${parsed.platform}, config=${parsed.configuration}, engine=${enginePreview?.engineRoot ?? 'unresolved'}).` +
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
        return runStatus({ project: input.project }, { signal });
      }
      if (action === 'preflight') {
        if (Object.keys(input).some(k => !['action', 'project', 'session', 'expectedPluginPath'].includes(k))) throw new TypeError('invalid bridge preflight arguments');
        const { action: _a, ...rest } = input;
        return runPreflight(rest, { signal });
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
    if (toolName === 'ue427_read') {
      let plan;
      try { plan = planRead(args); }
      catch (error) {
        if (error.name !== 'QueryError' || !error.diagnostic) throw error;
        return { content: 'cpp.query', status: 'failed', diagnostic: { ...error.diagnostic, message: String(error.diagnostic.message).slice(0, 2048) }, recovery: { automaticRetry: false, nextAction: 'Correct the constrained query at the reported source offset, then explicitly submit it again.' } };
      }
      if (plan.structureTool) return execute(plan.structureTool, plan.params, { signal });
      return executeRead(plan, { readReceipt, prepareQuery: resolveQuery, async acquire(request) {
        const opId = plan.native ? 'load.blueprint_structure' : 'native.query';
        await authorize({ opId, toolName, request, signal, operation: request.operation, viewOnly: !plan.native, denial: 'Mailbox access not approved',
          reason: plan.native ? `Read authored Blueprint structure for ${request.project} (${request.asset}). The target and dependencies may load and run PostLoad or plugin callbacks, even if it is already resident. No save, bridge preparation, deployment or automatic retry.` : `Read resident UE4.27 facts for ${request.project} (${request.asset}). Run an approved native query DLL. New session code requires separate host consent to stage and load it. Never load, compile, save, prepare or deploy project assets.`,
        });
        if (plan.native) {
          const runtime = await runtimePreflight(request, { editorRequest, signal });
          const live = runtime.receipt.report;
          const identity = assessRuntimeIdentity(live, { pluginPath: live.runtime_identity?.plugin_root });
          if (!runtime.compatible || identity.state !== 'matched') throw Object.assign(new Error('Running bridge identity or Blueprint structure capability could not be verified; update the bridge through ue427_bridge before retrying; read not published'), { code: 'runtime_identity_unverified' });
          signal?.throwIfAborted();
          return editorRequest(withSession(request, request.session ?? live.session), { signal });
        }
        return autoMaintenance(request, { signal });
      } }, { signal });
    }
    if (toolName === 'ue427_asset_inventory') return inventoryAssets(args, { readReceipt, listDirectory }, { signal });
    if (toolName === 'ue427_runtime_preflight') return runPreflight(args, { signal });
    if (toolName === 'ue427_editor_edit_schema') return editSchemaLookup(args);
    if (toolName === 'ue427_bridge_manage') return maintain(args, { signal });
    const request = publicRequest(toolName, args);
    if (request.operation === 'exec_python') {
      await assertWritable({ opId: 'python.exec', toolName, request, signal, operation: request.operation });
      await authorize({
        opId: 'python.exec', toolName, request, signal, operation: request.operation,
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
      const opId = `play.${request.play.action}`;
      if (mutating) await assertWritable({ opId, toolName, request, signal, operation: request.operation });
      await authorize({
        opId, toolName, request, signal, operation: request.operation,
        viewOnly: !mutating,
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
      const opId = `inspect.${request.runtime.action}`;
      if (isScreenshot) await assertWritable({ opId, toolName, request, signal, operation: request.operation });
      await authorize({
        opId, toolName, request, signal, operation: request.operation,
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
      await assertWritable({ opId: 'edit.save_packages', toolName, request, signal, operation: request.operation });
      await authorize({
        opId: 'edit.save_packages', toolName, request, signal, operation: request.operation,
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
      await assertWritable({ opId: 'edit.actor_batch', toolName, request, signal, operation: request.operation });
      const effects = Object.freeze({ loadTarget: false, loadDependenciesAndPostLoad: false, modify: true, editorCallbacks: true, save: false });
      const reason = `Edit actors in active Editor World ${request.asset} in one Undo group when the transaction remains active. Does not load worlds or save. Editor callbacks may alter state or cancel the transaction. First failure stops later operations; partial changes remain. No automatic retry.`;
      await authorize({ opId: 'edit.actor_batch', toolName, request, signal, operation: request.operation, effects, denial: 'Actor batch not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.actor_batch)) throw new Error('Editor session or actor batch capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Actor batch cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'read_material_structure' || request.operation === 'material_batch') {
      const write = request.operation === 'material_batch';
      const opId = write ? 'edit.material_batch' : 'load.material_structure';
      if (write) await assertWritable({ opId, toolName, request, signal, operation: request.operation });
      const reason = write ? 'Edit material instance ' + request.asset + ' in one Undo group when its transaction remains active. Target and dependencies may load and run PostLoad; static switches update permutation resources, and callbacks may alter state or cancel the transaction. First failure stops later operations; partial changes remain. Undo does not unload dependencies or reverse all callbacks. No save or retry.' : 'Read material parameter ' + request.name + ' in ' + request.asset + '. Target and dependencies may load and run PostLoad, which can modify other assets or state. No save or retry.';
      const effects = Object.freeze({ loadTarget: true, loadDependenciesAndPostLoad: true, modify: write, editorCallbacks: true, save: false });
      await authorize({ opId, toolName, request, signal, operation: request.operation, effects, denial: 'Material operation not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES[request.operation])) throw new Error('Editor session or material capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Material operation cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'read_data_structure') {
      await authorize({ opId: 'load.data_structure', toolName, request, signal, operation: request.operation, denial: 'Data inspection not approved', reason: `Read reflected fields and current values from data asset ${request.asset}. The target and dependencies may load and run PostLoad, which can modify other assets or state.` });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.read_data_structure)) throw new Error('Editor session or data structure capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Data inspection cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'data_batch') {
      await assertWritable({ opId: 'edit.data_batch', toolName, request, signal, operation: request.operation });
      const effects = Object.freeze({ loadTarget: true, loadDependenciesAndPostLoad: true, modify: true, editorCallbacks: true, save: false });
      const reason = `Edit data asset ${request.asset} in one Undo group when the transaction remains active. The target and dependencies may load and run PostLoad, which can modify other assets or state. Editor callbacks may change state or cancel the transaction, including on failure. The first failure stops the batch; partial changes remain. Undo does not reverse loading or all callback effects. No save or automatic retry.`;
      await authorize({ opId: 'edit.data_batch', toolName, request, signal, operation: request.operation, effects, denial: 'Data batch not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.data_batch)) throw new Error('Editor session or data batch capability mismatch; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Data batch cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'blueprint_batch') {
      await assertWritable({ opId: 'edit.blueprint_batch', toolName, request, signal, operation: request.operation });
      const effects = batchEffects(request.batch);
      const reason = `Edit Blueprint ${request.asset} in one Undo group. Target and type dependencies may load and run PostLoad. ${effects.widgetCreationCallbacks ? 'Widget creation runs palette callbacks. ' : ''}Structural edits can compile implicitly${effects.explicitCompile ? ' and an explicit compile follows' : ''}. Compilation can reinstance objects and callbacks can modify state. The first failure stops later operations; dependency loading may have side effects even before any edit. Partial edits remain; Undo does not reverse loading or all compilation effects. No save and no automatic retry.`;
      await authorize({ opId: 'edit.blueprint_batch', toolName, request, signal, operation: request.operation, effects, denial: 'Blueprint batch not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !blueprintBatchCapabilities(request.batch).every(capability => live.capabilities.includes(capability))) throw new Error('Editor session or Blueprint batch capability mismatch; update the bridge through ue427_bridge before retrying; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Blueprint batch cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'create_blueprint') {
      await assertWritable({ opId: 'edit.create_blueprint', toolName, request, signal, operation: request.operation });
      const reason = `Create ${request.kind} ${request.asset} with parent ${request.parentClass}. The parent class and its dependencies may be loaded, running PostLoad. Creation performs a full compile, may reinstance objects, and runs engine and plugin callbacks. No save; Undo does not guarantee removal of the new asset. A failure may still modify state; do not replay an unknown result.`;
      await authorize({ opId: 'edit.create_blueprint', toolName, request, signal, operation: request.operation, denial: 'Blueprint creation not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.create_blueprint)) throw new Error('Editor session or Blueprint creation capability mismatch; update the bridge through ue427_bridge before retrying; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Blueprint creation cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'discover_blueprint_graph') {
      await authorize({ opId: 'load.graph', toolName, request, signal, operation: request.operation, denial: 'Blueprint graph discovery not approved', reason: `Discover up to ${request.limit} nodes or functions in ${request.asset}, graph ${request.graph.name ?? request.graph.guid}, owner ${request.owner ?? 'self'}, matching ${request.query || 'all'}. The Blueprint, owner and dependencies may load and run PostLoad or compilation callbacks. No save or automatic retry.` });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.discover_blueprint_graph)) throw new Error('Editor session or graph discovery capability mismatch; update the bridge through ue427_bridge before retrying; request not published');
      if (signal?.aborted) throw Object.assign(new Error('Blueprint graph discovery cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation === 'search_assets') {
      const reason = `Search the UE4.27 AssetRegistry disk index under ${request.packagePath}. The result may be incomplete or stale. No asset is loaded or saved.`;
      await authorize({ opId: 'search.assets', toolName, request, signal, operation: request.operation, viewOnly: true, denial: 'Asset search not approved', reason });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(OPERATION_CAPABILITIES.search_assets)) throw new Error('Editor session or asset search capability mismatch; request not published');
      return editorRequest(request, { signal });
    }
    if (request.operation === 'edit_data_table') {
      await assertWritable({ opId: 'edit.legacy_data_table', toolName, request, signal, operation: request.operation });
      rejectLive('toolExecute', { operation: request.operation });
    }
    if (request.operation === 'edit_blueprint') {
      await assertWritable({ opId: 'edit.legacy_blueprint', toolName, request, signal, operation: request.operation });
      rejectLive('toolExecute', { operation: request.operation, editOp: request.operations[0].op });
      const details = JSON.stringify({ project: request.project, asset: request.asset, session: request.session, operations: request.operations });
      const reason = `Edit UE4.27 Blueprint: ${details}. Only an already-loaded asset matching expected_dirty may be edited; no save or automatic retry.`;
      await authorize({ opId: 'edit.legacy_blueprint', toolName, request, signal, operation: request.operation, denial: 'Blueprint edit not approved', reason });
      if (signal?.aborted) throw Object.assign(new Error('Blueprint edit cancelled before publication'), { code: CODES.cancelled });
      const live = (await editorRequest(statusRequest(request.project, request.session), { signal })).report;
      const capability = editCapability(request.operations[0].op);
      if (!isCompatibleBridge(live) || live.session !== request.session || !live.capabilities.includes(capability)) throw new Error(`Editor session or ${capability} capability mismatch; edit not published`);
      if (signal?.aborted) throw Object.assign(new Error('Blueprint edit cancelled before publication'), { code: CODES.cancelled });
      return editorRequest(request, { signal });
    }
    if (request.operation !== 'status') throw new TypeError('Unsupported operation');
    return runStatus(args, { signal });
  }

  /** Run a structured domain operation from OPERATIONS without legacy tool-name dispatch. */
  async function run(opId, args, { signal } = {}) {
    const opSpec = typeof opId === 'string' && Object.hasOwn(OPERATIONS, opId) && OPERATIONS[opId].layer === 'core' ? OPERATIONS[opId] : null;
    if (!opSpec) {
      throw new TypeError(`Unsupported domain operation: ${String(opId)}`);
    }
    const input = snapshot(args, 0, 'operation arguments', 32);
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new TypeError('Expected operation arguments object');
    }
    if (opSpec.requiresSession && (typeof input.session !== 'string' || !input.session.trim())) {
      throw new TypeError(`${opId} requires a non-empty session`);
    }
    const bindAction = (expectedAction) => {
      if (input.action !== undefined && input.action !== expectedAction) {
        throw new TypeError(`${opId} conflicts with action=${JSON.stringify(input.action)}`);
      }
      return { ...input, action: expectedAction };
    };
    const bindStructureLoad = (expectedContent) => {
      if (input.source !== undefined) throw new TypeError(`${opId} does not accept offline source`);
      if (input.action !== undefined && input.action !== 'read') throw new TypeError(`${opId} conflicts with action=${JSON.stringify(input.action)}`);
      if (input.content !== undefined && input.content !== expectedContent) {
        throw new TypeError(`${opId} conflicts with content=${JSON.stringify(input.content)}`);
      }
      return { ...input, content: expectedContent, action: 'read' };
    };
    switch (opId) {
      case 'read.offline': {
        let plan;
        try { plan = planRead(input); }
        catch (error) {
          if (error.name === 'QueryError' && error.diagnostic) return execute('ue427_read', input, { signal });
          throw error;
        }
        if (plan.structureTool || !plan.offline) {
          throw new TypeError('read.offline only accepts offline discovery, receipt expansion, validate_edit, or validate_query');
        }
        return execute('ue427_read', input, { signal });
      }
      case 'load.blueprint_structure':
        return execute('ue427_read', bindStructureLoad('blueprint.structure'), { signal });
      case 'load.data_structure':
        return execute('ue427_read', bindStructureLoad('data.structure'), { signal });
      case 'load.material_structure':
        return execute('ue427_read', bindStructureLoad('material.structure'), { signal });
      case 'native.query': {
        if (input.source !== undefined) throw new TypeError('native.query does not accept offline source');
        if (input.action !== undefined && !['read', 'discover'].includes(input.action)) {
          throw new TypeError(`native.query conflicts with action=${JSON.stringify(input.action)}`);
        }
        if (['blueprint.structure', 'data.structure', 'material.structure'].includes(input.content) || input.recipe === 'blueprint.structure') {
          throw new TypeError('native.query does not accept structure load contents');
        }
        if (input.target === undefined) throw new TypeError('native.query requires target');
        return execute('ue427_read', input, { signal });
      }
      case 'search.assets':
        return execute('ue427_search', bindAction('assets'), { signal });
      case 'search.inventory':
        return execute('ue427_search', bindAction('inventory'), { signal });
      case 'load.graph':
        return execute('ue427_search', bindAction('graph'), { signal });
      case 'inspect.logs':
      case 'inspect.state':
      case 'inspect.screenshot':
        return execute('ue427_inspect_runtime', bindAction(opId.slice('inspect.'.length)), { signal });
      case 'play.pie_status':
      case 'play.automation_list':
      case 'play.automation_status':
      case 'play.pie_start':
      case 'play.pie_stop':
      case 'play.automation_run':
      case 'play.automation_stop':
        return execute('ue427_play', bindAction(opId.slice('play.'.length)), { signal });
      case 'bridge.status': {
        const bound = bindAction('status');
        if (Object.keys(bound).some(k => !['action', 'project'].includes(k))) {
          throw new TypeError('invalid bridge status arguments');
        }
        return runStatus({ project: bound.project }, { signal });
      }
      case 'bridge.preflight': {
        const bound = bindAction('preflight');
        if (Object.keys(bound).some(k => !['action', 'project', 'session', 'expectedPluginPath'].includes(k))) {
          throw new TypeError('invalid bridge preflight arguments');
        }
        const { action: _a, ...rest } = bound;
        return runPreflight(rest, { signal });
      }
      case 'bridge.check':
      case 'bridge.verify':
      case 'bridge.prepare':
      case 'bridge.deploy':
        return maintain(bindAction(opId.slice('bridge.'.length)), { signal });
      case 'build.plan':
      case 'build.check':
      case 'build.compile':
      case 'build.diagnose_log':
        return execute('ue427_build', bindAction(opId.slice('build.'.length)), { signal });
      case 'edit.create_blueprint':
      case 'edit.data_batch':
      case 'edit.material_batch':
      case 'edit.actor_batch':
        return execute('ue427_edit', bindAction(opId.slice('edit.'.length)), { signal });
      case 'edit.blueprint_batch':
        return execute('ue427_edit', bindAction('batch'), { signal });
      case 'edit.save_packages':
        return execute('ue427_edit', bindAction('save'), { signal });
      case 'python.exec':
        if (input.action !== undefined) throw new TypeError(`python.exec conflicts with action=${JSON.stringify(input.action)}`);
        return execute('ue427_python', input, { signal });
      default:
        throw new TypeError(`Unsupported domain operation: ${String(opId)}`);
    }
  }

  return { execute, run };
}

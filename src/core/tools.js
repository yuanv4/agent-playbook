import { existsSync, readFileSync, statSync } from 'node:fs';
import { readToolDefinition, readParameters } from '../reading/registry.mjs';
import { summarize } from '../presentation.mjs';
import { INVENTORY_LIMITS } from '../asset-inventory.mjs';
import { batchSchema } from '../blueprint-batch-schema.mjs';
import { dataBatchSchema } from '../data-batch-schema.mjs';
import { materialBatchSchema } from '../material-batch-schema.mjs';
import { actorBatchSchema } from '../actor-batch-schema.mjs';
import { runtimeInspectSchema } from '../runtime-inspect.mjs';
import { playControlSchema } from '../play-control.mjs';
import { pythonExecSchema } from '../python-exec.mjs';
import { buildToolSchema } from '../build-runner.mjs';
import { toDshSupportedSchema } from './dsh-schema.mjs';

const project = { type: 'string', description: 'Absolute path to the active local .uproject.' };
const reportOutput = {
  schema: { type: 'object', properties: { report: { type: 'object', additionalProperties: true }, receiptPath: { type: 'string' }, elapsedMs: { type: 'number' } }, required: ['report', 'receiptPath', 'elapsedMs'], additionalProperties: false },
};
const jsonOutput = { schema: { type: 'object', additionalProperties: true } };

export function summaryHint(toolName, args) {
  if (toolName === 'ue427_bridge' && (args?.action === 'status' || args?.action === 'preflight')) return { operation: 'status', view: 'full' };
  if (toolName === 'ue427_editor_status' || toolName === 'ue427_runtime_preflight') return { operation: 'status', view: 'full' };

  return { operation: 'inspect', view: args?.view ?? 'full' };
}

export function renderToolResult(toolName, args, value) {
  if (toolName === 'ue427_bridge' && (args?.action === 'status' || args?.action === 'preflight')) {
    return [{ type: 'text', text: summarize(value, summaryHint(toolName, args)) }];
  }
  if (toolName === 'ue427_inspect_runtime' && args?.action === 'screenshot') {
    const parts = [{ type: 'text', text: JSON.stringify(value) }];
    const imgPath = value?.report?.output_path;
    if (value?.report?.status === 'ok' && typeof imgPath === 'string' && existsSync(imgPath)) {
      try {
        const st = statSync(imgPath);
        if (st.isFile() && st.size > 0 && st.size <= 8 * 1024 * 1024) {
          parts.push({ type: 'image', mimeType: 'image/png', data: readFileSync(imgPath).toString('base64') });
        }
      } catch {}
    }
    return parts;
  }
  if (toolName === 'ue427_search' || toolName === 'ue427_read' || toolName === 'ue427_inspect_runtime' || toolName === 'ue427_edit' || toolName === 'ue427_play' || toolName === 'ue427_python' || toolName === 'ue427_bridge' || toolName === 'ue427_build' || toolName === 'ue427_data_batch' || toolName === 'ue427_data_inspect' || toolName === 'ue427_material_inspect' || toolName === 'ue427_material_batch' || toolName === 'ue427_actor_batch' || toolName === 'ue427_asset_inventory' || toolName === 'ue427_editor_edit_draft' || toolName === 'ue427_editor_edit_schema' || toolName === 'ue427_bridge_manage') {
    return [{ type: 'text', text: JSON.stringify(value) }];
  }
  return [{ type: 'text', text: summarize(value, summaryHint(toolName, args)) }];
}

const convergedReadDefinition = Object.freeze({
  ...readToolDefinition,
  description: `${readToolDefinition.description} Also supports content='data.structure' (DataTable/DataAsset reflected structure and optional row snapshot; may load target) and content='material.structure' (MaterialInstanceConstant logical parameter inspection; may load target).`,
  parameters: {
    ...readParameters,
    properties: {
      ...readParameters.properties,
      content: { type: 'string', enum: [...readParameters.properties.content.enum, 'data.structure', 'material.structure'], default: 'properties' },
      asset: { type: 'string', description: 'Asset long package path for data.structure or material.structure (alias for target).' },
      row: { type: 'string', maxLength: 256, description: 'Optional DataTable row name for content=data.structure.' },
      name: { type: 'string', minLength: 1, maxLength: 128, description: 'Parameter name for content=material.structure.' },
      kind: { type: 'string', enum: ['scalar', 'vector', 'static_switch', 'texture'], description: 'Parameter kind for content=material.structure.' },
      association: { type: 'string', enum: ['global', 'layer'], description: 'Parameter association for content=material.structure.' },
      index: { type: 'integer', enum: [-1, 0, 1, 2, 3], description: 'Parameter layer index (-1 for global) for content=material.structure.' },
    },
  },
});

export const rawToolDefinitions = [
  {
    name: 'ue427_search', effect: 'read',
    description: 'Search the bounded AssetRegistry disk index (action=assets), discover callable functions and getter nodes for a Blueprint graph (action=graph; may load target/owner/dependencies), or enumerate offline .uasset/.umap inventory under explicit content roots with optional receipt matching (action=inventory; offline, no Editor IPC).',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['assets', 'graph', 'inventory'] },
        project,
        session: { type: 'string' },
        packagePath: { type: 'string' },
        recursive: { type: 'boolean' },
        asset: { type: 'string' },
        graph: { oneOf: [{ type: 'object', properties: { name: { type: 'string' } }, required: ['name'], additionalProperties: false }, { type: 'object', properties: { guid: { type: 'string' } }, required: ['guid'], additionalProperties: false }] },
        owner: { type: 'string', description: 'Optional exact reflected class path for action=graph.' },
        query: { type: 'string', maxLength: 100 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
        roots: { type: 'array', minItems: 1, maxItems: INVENTORY_LIMITS.maxRoots, items: { type: 'object', properties: { directory: { type: 'string' }, mountPath: { type: 'string' } }, required: ['directory', 'mountPath'], additionalProperties: false } },
        receipts: { type: 'array', maxItems: INVENTORY_LIMITS.maxReceipts, items: { type: 'object', properties: { receiptPath: { type: 'string' }, asset: { type: 'string' }, session: { type: 'string' }, build: { type: 'string' }, requestId: { type: 'string' }, view: { type: 'string', enum: ['full', 'defaults', 'data', 'material', 'world', 'niagara', 'properties'] }, source: readParameters.properties.source }, required: ['receiptPath', 'asset', 'session', 'build', 'requestId', 'view'], additionalProperties: false } },
        maxDepth: { type: 'integer', minimum: 1, maximum: INVENTORY_LIMITS.maxDepth },
        maxEntries: { type: 'integer', minimum: 1, maximum: INVENTORY_LIMITS.maxEntries },
        maxCandidates: { type: 'integer', minimum: 1, maximum: INVENTORY_LIMITS.maxCandidates },
        maxOutputBytes: { type: 'integer', minimum: INVENTORY_LIMITS.minOutputBytes, maximum: INVENTORY_LIMITS.maxOutputBytesCap },
      },
      required: ['project'],
      additionalProperties: false,
    },
    output: jsonOutput,
  },
  convergedReadDefinition,
  {
    name: 'ue427_inspect_runtime', effect: 'read',
    description: 'Read bounded Editor log entries with an explicit sequence cursor and byte/entry limits (action=logs), read current Editor runtime state, dirty_packages summary, and existing in-memory Blueprint compile diagnostics (action=state), or capture an Editor/PIE PNG screenshot to an explicit absolute output_path and return the PNG image inline alongside the receipt (action=screenshot; disk write side effect, unavailable under -NullRHI). Never implicitly compiles Blueprints, loads assets, or starts PIE. Safe to call while PIE is active.',
    parameters: {
      type: 'object',
      properties: {
        project,
        session: { type: 'string' },
        ...runtimeInspectSchema.properties,
      },
      required: ['project', 'session', 'action'],
      additionalProperties: false,
    },
    output: reportOutput,
  },
  {
    name: 'ue427_edit', effect: 'write',
    description: 'Create a Blueprint or WidgetBlueprint (action=create_blueprint), apply an ordered CAS-guarded edit batch without saving in one Undo group: Blueprint/UMG (action=batch), DataTable/DataAsset (action=data_batch), MaterialInstanceConstant (action=material_batch), or active Editor World Actors (action=actor_batch, including spawn_actor/delete_actor), or explicitly save specific dirty packages to disk (action=save with required packages[] list; blind save_all is forbidden; disabled during PIE). Blueprint stage_* ops edit pending defaults only and do not update the CDO until explicitly compiled (re-read blueprint.defaults after compile); float CAS expects the exact raw binary32 CDO value read back from ue427_read, not rounded display text or epsilon tolerance. Loading and compilation can run PostLoad and callbacks; first failure stops later operations and partial changes remain; Undo does not guarantee full rollback of loading, callbacks, or asset creation. No automatic save or retry.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['create_blueprint', 'batch', 'data_batch', 'material_batch', 'actor_batch', 'save'] },
        project,
        session: { type: 'string' },
        asset: { type: 'string', description: 'Required for create_blueprint, batch, data_batch, material_batch, and actor_batch (omit for action=save).' },
        parentClass: { type: 'string' },
        kind: { type: 'string', enum: ['blueprint', 'widget_blueprint'], default: 'blueprint' },
        batch: { oneOf: [batchSchema, dataBatchSchema, materialBatchSchema, actorBatchSchema] },
        packages: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string', minLength: 7, maxLength: 512 }, description: 'Explicit /Game/... long package paths to save for action=save (no blind save_all).' },
      },
      required: ['action', 'project', 'session'],
      additionalProperties: false,
    },
    output: reportOutput,
  },
  {
    name: 'ue427_play', effect: 'write',
    description: 'Control Play-In-Editor (PIE) sessions and in-editor Automation tests. Tracks bridge-owned PIE handles and refuses to start over or stop an existing user-owned PIE session. Stop/cancel requests report stop_requested and stopped honestly without claiming completion while PIE or Automation is still running. Automation completion is reported from real IAutomationControllerModule (OnTestsComplete and GetTestState) results, never inferred from process existence.',
    parameters: {
      type: 'object',
      properties: {
        project,
        session: { type: 'string' },
        ...playControlSchema.properties,
      },
      required: ['project', 'session', 'action'],
      additionalProperties: false,
    },
    output: reportOutput,
  },
  {
    name: 'ue427_python', effect: 'write',
    description: 'Optional in-editor Python execution via IPythonScriptPlugin::ExecPythonCommandEx. Requires PythonScriptPlugin to be enabled in the target project; returns python_plugin_unavailable when disabled. Arbitrary code execution boundary with NO security sandbox: scripts may modify assets, write files, or cause external side effects. Wraps execution in one Editor Undo transaction by default (undo_group=true), which does NOT guarantee full rollback. Disabled while PIE is active. Timeout or cancellation does NOT prove the script stopped.',
    parameters: {
      type: 'object',
      properties: {
        project,
        session: { type: 'string' },
        ...pythonExecSchema.properties,
      },
      required: ['project', 'session', 'code'],
      additionalProperties: false,
    },
    output: reportOutput,
  },
  {
    name: 'ue427_bridge', effect: 'write',
    description: 'Inspect or maintain the UE4.27 Editor bridge with per-action authorization: status (live Editor handshake), preflight (live runtime identity/capability check without disk checks), check (local installation check), verify (live compatibility check), prepare (build bridge into cache), or deploy (install engine-wide shared plugin affecting all projects using that engine). Status/preflight/check/verify never authorize prepare or deploy.',
    parameters: {
      type: 'object',
      properties: {
        project,
        action: { type: 'string', enum: ['status', 'preflight', 'check', 'verify', 'prepare', 'deploy'], default: 'status' },
        session: { type: 'string', description: 'Optional expected Editor session for action=preflight.' },
        expectedPluginPath: { type: 'string', description: 'Optional absolute plugin root for action=preflight path comparison.' },
        engineRoot: { type: 'string', description: 'Optional absolute UE4.27 engine root override for check/prepare/deploy.' },
        cacheRoot: { type: 'string', description: 'Optional absolute build cache directory for prepare/deploy.' },
        closeEditor: { type: 'boolean', description: 'Allow deploy to close the running Editor for this project.' },
        reopenEditor: { type: 'boolean', description: 'Allow deploy to reopen the project Editor after replacing the engine plugin.' },
      },
      required: ['project'],
      additionalProperties: false,
    },
    output: jsonOutput,
  },
  {
    name: 'ue427_build', effect: 'write',
    description: 'Plan, statically check, compile, or diagnose UE4.27 C++ builds: action=plan (read-only target/engine/Live Coding discovery), action=check (fast UE4.27 static C++ & Runtime module boundary preflight on project source), action=compile (project-locked UBT or native ILiveCodingModule build; refuses unsafe Hot Reload fallback; requires explicit closeEditor/reopenEditor to close a running Editor), or action=diagnose_log (offline structured first-causal-error extraction for UHT/UBT/MSVC/Clang/Linker/Cook/UAT/Gradle logs).',
    parameters: buildToolSchema,
    output: jsonOutput,
  },
];

export const toolDefinitions = Object.freeze(rawToolDefinitions.map((def) => Object.freeze({
  ...def,
  parameters: toDshSupportedSchema(def.parameters),
  output: def.output?.schema ? Object.freeze({ ...def.output, schema: toDshSupportedSchema(def.output.schema) }) : def.output,
})));

import { validateOpsArgs } from '../../src/ops/ops-contract.mjs';
import { dirname, relative } from 'node:path';
import { stat } from 'node:fs/promises';
import { createUE427Service, isOfflineRead, MCP_TOOL_ANNOTATIONS, toolDefinitions as coreDefinitions } from '../../src/core/index.js';
import { contents, recipes, readParameters } from '../../src/reading/registry.mjs';
import { snapshot } from '../../src/snapshot.mjs';
import { isStrictAbsolute, localPath, projectPath } from './files.mjs';
import { executeLive } from './live.mjs';
import { queryResolver } from './query.mjs';
import { offlineIO, performance } from './offline.mjs';
import { failure, formatResult, outcome, readInlineScreenshot } from './result.mjs';

const core = new Map(coreDefinitions.map(def => [def.name, def]));
const string = { type: 'string' };
const integer = { type: 'integer' };
const projectProp = description => ({ type: 'string', description });
const pick = (obj, keys) => Object.fromEntries(keys.filter(key => Object.hasOwn(obj, key)).map(key => [key, structuredClone(obj[key])]));
const annFor = name => MCP_TOOL_ANNOTATIONS[name];

const structureContents = ['blueprint.structure', 'data.structure', 'material.structure'];
const loadContents = [...structureContents, 'graph'];
const nativeQueryContents = Object.keys(contents).filter(id => !contents[id].native && !contents[id].analysis);
const nativeQueryRecipes = Object.keys(recipes).filter(id => recipes[id].executor === 'cpp_module');

const searchProps = core.get('ue427_search').parameters.properties;
const readProps = core.get('ue427_read').parameters.properties;
const inspectProps = core.get('ue427_inspect_runtime').parameters.properties;
const editProps = core.get('ue427_edit').parameters.properties;
const playProps = core.get('ue427_play').parameters.properties;
const pythonProps = core.get('ue427_python').parameters.properties;
const bridgeProps = core.get('ue427_bridge').parameters.properties;
const buildProps = core.get('ue427_build').parameters.properties;

export const toolDefinitions = [
  // 7 read-only / offline observation tools
  {
    name: 'ue427_read',
    annotations: annFor('ue427_read'),
    description: 'Pure offline UE4.27 read catalog discovery (action=discover without target), edit schema lookup (editAction/op), offline edit/query preflight (validate_edit/validate_query), and historical receipt expansion/analysis/projection (source). Does not access the Editor or execute native DLLs. Use ue427_load for fixed structure reads and ue427_native mode=query for live resident queries.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...pick(readParameters.properties, [
          'project', 'target', 'action', 'editAction', 'op', 'edit', 'content', 'fields', 'rows',
          'query', 'subject', 'selector', 'projection', 'recipe', 'source', 'relatedSources',
          'maxOutputBytes', 'cursor', 'budget', 'session',
        ]),
        project: projectProp('Absolute local .uproject path (optional for offline discover/validate_edit; required for validate_query).'),
        content: { type: 'string', enum: structuredClone(readProps.content.enum) },
      },
    },
  },
  {
    name: 'ue427_search',
    annotations: annFor('ue427_search'),
    description: 'Search the bounded AssetRegistry disk index (action=assets, live IPC read without loading assets) or enumerate offline .uasset/.umap inventory under explicit content roots with optional receipt matching (action=inventory; offline, no Editor IPC). Use ue427_load content=graph for Blueprint graph discovery.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project'],
      properties: {
        ...pick(searchProps, ['project', 'session', 'packagePath', 'recursive', 'limit', 'roots', 'receipts', 'maxDepth', 'maxEntries', 'maxCandidates', 'maxOutputBytes']),
        action: { type: 'string', enum: ['assets', 'inventory'] },
        project: projectProp('Absolute local .uproject path.'),
      },
    },
  },
  {
    name: 'ue427_inspect_runtime',
    annotations: annFor('ue427_inspect_runtime'),
    description: 'Read-only Editor runtime inspection: bounded log entries with sequence cursor (action=logs), runtime state with dirty_packages and existing in-memory Blueprint compile diagnostics (action=state), PIE status (action=pie_status), Automation test list (action=automation_list), and Automation status (action=automation_status). Never compiles, loads assets, or starts PIE. Safe while PIE is active. Use ue427_screenshot to capture PNGs and ue427_play to control PIE/Automation.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'session', 'action'],
      properties: {
        ...pick(inspectProps, ['project', 'session', 'cursor', 'max_entries', 'max_bytes', 'min_verbosity', 'categories', 'contains', 'package_prefix', 'max_blueprints', 'only_with_issues']),
        ...pick(playProps, ['filter', 'limit']),
        action: { type: 'string', enum: ['logs', 'state', 'pie_status', 'automation_list', 'automation_status'] },
        project: projectProp('Absolute local .uproject path.'),
      },
    },
  },
  {
    name: 'ue427_bridge',
    annotations: annFor('ue427_bridge'),
    description: 'Inspect the UE4.27 Editor bridge without modifying files: status (live Editor handshake), preflight (live runtime identity/capability check without disk checks), check (disk and Editor scope, no IPC required), or verify (live compatibility check). Use ue427_bridge_maintain for prepare or deploy.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project'],
      properties: {
        ...pick(bridgeProps, ['project', 'session', 'expectedPluginPath', 'engineRoot', 'cacheRoot']),
        action: { type: 'string', enum: ['status', 'preflight', 'check', 'verify'], default: 'status' },
        project: projectProp('Absolute local .uproject path.'),
        engineRoot: { ...structuredClone(bridgeProps.engineRoot), description: 'Optional absolute UE4.27 engine root override. Applies to check. Defaults to UE427_ROOT when configured, else EngineAssociation registry lookup.' },
      },
    },
  },
  {
    name: 'ue427_build',
    annotations: annFor('ue427_build'),
    description: 'Read-only UE4.27 build helpers: action=plan (offline target/engine/Live Coding discovery), action=check (fast static C++ and Runtime module boundary preflight on project source), or action=diagnose_log (offline structured first-causal-error extraction for UHT/UBT/MSVC/Clang/Linker/Cook/UAT/Gradle logs). Use ue427_compile to run a build.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action'],
      properties: {
        ...pick(buildProps, ['project', 'target', 'platform', 'configuration', 'mode', 'headerChanged', 'skipStaticCheck', 'closeEditor', 'reopenEditor', 'engineRoot', 'logPath', 'timeoutMs']),
        action: { type: 'string', enum: ['plan', 'check', 'diagnose_log'], default: 'plan' },
        project: projectProp('Absolute local .uproject path (required for plan and check).'),
        engineRoot: { ...structuredClone(buildProps.engineRoot), description: 'Optional absolute UE4.27 engine root override. Applies to plan. Defaults to UE427_ROOT when configured, else EngineAssociation registry lookup.' },
      },
      if: { required: ['action'], properties: { action: { const: 'diagnose_log' } } },
      then: { required: ['logPath'] },
      else: { required: ['project'] },
    },
  },
  {
    name: 'ue427_lookup',
    annotations: annFor('ue427_lookup'),
    description: 'Look up the state or retained receipt of an existing Editor request by its original project, session and requestId. Never replay the request.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'session', 'requestId'],
      properties: {
        project: projectProp('Absolute local .uproject path of the original request.'),
        session: string,
        requestId: string,
      },
    },
  },
  {
    name: 'ue427_performance',
    annotations: annFor('ue427_performance'),
    description: 'Verify existing local CSV, engine log and capture metadata, or summarize an existing frame CSV offline.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['csv'],
      properties: {
        action: { enum: ['verify', 'summarize'], default: 'verify' },
        csv: { type: 'string', description: 'Absolute local path to the frame-time CSV file.' },
        log: { type: 'string', description: 'Absolute local path to the UE4.27 engine log file (required for verify).' },
        metadata: { type: 'string', description: 'Absolute local path to the capture metadata JSON file (required for verify).' },
        observationLog: { type: 'string', description: 'Optional absolute local path to the observation log file (verify only).' },
        maxInputBytes: integer,
        maxOutputBytes: integer,
        trimEdgeMs: { type: 'number', minimum: 0, description: 'Milliseconds removed from each edge for summarize. Defaults to 1000.' },
      },
      if: { required: ['action'], properties: { action: { const: 'summarize' } } },
      then: { not: { anyOf: [{ required: ['log'] }, { required: ['metadata'] }, { required: ['observationLog'] }] } },
      else: { required: ['log', 'metadata'], not: { required: ['trimEdgeMs'] } },
    },
  },

  // 9 side-effect / loading / execution tools (truthful annotations; configure personal allowlists in host)
  {
    name: 'ue427_load',
    annotations: annFor('ue427_load'),
    description: 'Load-capable fixed native UE4.27 inspections: blueprint.structure, data.structure, material.structure, and Blueprint graph discovery (content=graph). May load targets/dependencies and trigger PostLoad, compilation, or plugin callbacks. Does not save assets or execute dynamic native query DLLs.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'session', 'content'],
      properties: {
        project: projectProp('Absolute local .uproject path.'),
        session: string,
        content: { type: 'string', enum: loadContents },
        target: { type: 'string', description: 'Asset long package path, e.g. /Game/BP_Demo.' },
        asset: { type: 'string', description: 'Alias for target.' },
        ...pick(readProps, ['projection', 'maxOutputBytes', 'row', 'name', 'kind', 'association', 'index']),
        ...pick(searchProps, ['graph', 'owner', 'query', 'limit']),
      },
    },
  },
  {
    name: 'ue427_screenshot',
    annotations: annFor('ue427_screenshot'),
    description: 'Capture an Editor or PIE PNG screenshot to an explicit absolute output_path inside the project directory and return its path in the receipt (set inlineImage=true to also attach the verified PNG as an MCP image content block). Disk write side effect; refuses symbolic links/junctions, refuses overwriting unless overwrite=true, and is unavailable under -NullRHI.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'session', 'output_path'],
      properties: {
        project: projectProp('Absolute local .uproject path.'),
        session: string,
        ...pick(inspectProps, ['output_path', 'target', 'overwrite']),
        inlineImage: { type: 'boolean', default: false, description: 'Optional. When true, attach the verified PNG as an MCP image content block (default false to save context tokens). Fails soft without retrying if omitted.' },
      },
    },
  },
  {
    name: 'ue427_edit',
    annotations: annFor('ue427_edit'),
    description: 'Create a Blueprint or apply one ordered in-memory undo group (batch for Blueprint/UMG, data_batch, material_batch or actor_batch) outside PIE. Does NOT save to disk — use ue427_save separately. Inspect first and copy exact expected values including raw binary32 floats. Blueprint compilation updates the CDO before defaults match. Loading and compilation may run callbacks. Failure stops later operations and may leave changes. No automatic save or retry. Use ue427_read action=validate_edit for offline checks.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'project', 'session', 'asset'],
      properties: {
        ...pick(editProps, ['project', 'session', 'asset', 'parentClass', 'kind', 'batch']),
        action: { type: 'string', enum: ['create_blueprint', 'batch', 'data_batch', 'material_batch', 'actor_batch'] },
        project: projectProp('Absolute local .uproject path.'),
        asset: { type: 'string', description: 'Target asset long package path.' },
      },
    },
  },
  {
    name: 'ue427_save',
    annotations: annFor('ue427_save'),
    description: 'Persist explicit /Game/... UE4.27 packages to disk outside PIE (no blind save_all). Always separate from ue427_edit; inspect dirty state and edit results before saving.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'session', 'packages'],
      properties: {
        project: projectProp('Absolute local .uproject path.'),
        session: string,
        packages: structuredClone(editProps.packages),
      },
    },
  },
  {
    name: 'ue427_play',
    annotations: annFor('ue427_play'),
    description: 'Control Play-In-Editor (PIE) sessions and Automation runs (pie_start, pie_stop, automation_run, automation_stop). Refuses to start over or stop a user-owned PIE session. Stop requests report stop_requested and stopped honestly. Use ue427_inspect_runtime for pie_status, automation_list and automation_status.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'project', 'session'],
      properties: {
        ...pick(playProps, ['project', 'session', 'simulate', 'run_id', 'tests', 'match_prefix']),
        action: { type: 'string', enum: ['pie_start', 'pie_stop', 'automation_run', 'automation_stop'] },
        project: projectProp('Absolute local .uproject path.'),
      },
    },
  },
  {
    name: 'ue427_compile',
    annotations: annFor('ue427_compile'),
    description: 'Run a project-locked UE4.27 UBT or native Live Coding compile. Refuses unsafe Hot Reload fallback and refuses Live Coding when headerChanged=true. Requires explicit closeEditor/reopenEditor to close or reopen a running Editor. Use ue427_build for plan, check or diagnose_log.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project'],
      properties: {
        ...pick(buildProps, ['project', 'session', 'target', 'platform', 'configuration', 'mode', 'headerChanged', 'skipStaticCheck', 'closeEditor', 'reopenEditor', 'engineRoot', 'timeoutMs']),
        project: projectProp('Absolute local .uproject path.'),
        engineRoot: { ...structuredClone(buildProps.engineRoot), description: 'Optional absolute UE4.27 engine root override. Defaults to UE427_ROOT when configured, else EngineAssociation registry lookup.' },
      },
    },
  },
  {
    name: 'ue427_bridge_maintain',
    annotations: annFor('ue427_bridge_maintain'),
    description: 'Build cached UE4.27 bridge binaries (action=prepare; running Editor may stay open) or deploy the prepared cache into the shared engine plugin directory affecting ALL projects using that engine (action=deploy; requires an already-prepared cache, refuses closeEditor, and requires explicit enableProject=true if the .uproject must be modified to enable the plugin). For an Ops-only deployment specify reloadOps=true, session, candidateManifestSha256 and approvedImports. Use recoverTransactionId alone to finish a verified activation. Use ue427_bridge for check/status/preflight/verify.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['action', 'project'],
      properties: {
        ...pick(bridgeProps, ['project', 'engineRoot', 'cacheRoot', 'reopenEditor', 'reloadOps', 'session', 'candidateManifestSha256', 'approvedImports', 'recoverTransactionId']),
        action: { type: 'string', enum: ['prepare', 'deploy'] },
        project: projectProp('Absolute local .uproject path.'),
        engineRoot: { ...structuredClone(bridgeProps.engineRoot), description: 'Optional absolute UE4.27 engine root override. Defaults to UE427_ROOT when configured, else EngineAssociation registry lookup.' },
        enableProject: { type: 'boolean', description: 'Explicitly authorize modifying the target .uproject to enable UE427EditorBridge when engine plugins are disabled by default or this plugin is explicitly disabled. Only applies to action=deploy.' },
      },
    },
  },
  {
    name: 'ue427_native',
    annotations: annFor('ue427_native'),
    description: 'Execute a compiled native UE4.27 DLL inside the Editor process (full Editor process privileges). mode=query runs a resident cpp_module query or constrained cpp.query (pass queryCandidate to stage/pin a new DLL, omit to reuse a session pin). mode=action runs a synchronous edit.*/write.*/control.* action DLL (pass actionCandidate to add/replace code, omit to reuse a session pin). No automatic compilation. Writes short-lived host grants verified by the C++ bridge.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['mode', 'project', 'session'],
      properties: {
        mode: { type: 'string', enum: ['query', 'action'] },
        project: projectProp('Absolute local .uproject path.'),
        session: string,
        action: { type: 'string', enum: ['read', 'discover'], default: 'read', description: 'mode=query only.' },
        target: { type: 'string', minLength: 1, maxLength: 512, description: 'Asset long package path (mode=query) or action target string (mode=action).' },
        content: { type: 'string', enum: nativeQueryContents, default: 'properties', description: 'mode=query only.' },
        recipe: { type: 'string', enum: nativeQueryRecipes, description: 'mode=query only.' },
        ...pick(readParameters.properties, ['fields', 'rows', 'query', 'subject', 'selector', 'projection', 'budget', 'maxOutputBytes']),
        queryCandidate: { type: 'string', description: 'mode=query only: absolute path to query-candidate.json for staging/pinning a new resident query DLL. Omit to reuse the session approval.' },
        slot: { type: 'string', pattern: '^(edit|write|control)\\.[a-z][a-z0-9_]{0,63}$', description: 'mode=action only: session action ID, e.g. edit.bounds, write.note or control.fps.' },
        params: { type: 'object', description: 'mode=action only: exact parameters for this invocation.' },
        actionCandidate: { type: 'string', description: 'mode=action only: absolute action-candidate.json path. Required to add or replace code.' },
      },
      if: { properties: { mode: { const: 'action' } } },
      then: { required: ['slot', 'target', 'params'] },
      else: { required: ['target'] },
    },
  },
  {
    name: 'ue427_python',
    annotations: annFor('ue427_python'),
    description: core.get('ue427_python').description,
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['project', 'session', 'code'],
      properties: {
        ...pick(pythonProps, ['project', 'session', 'code', 'execution_mode', 'undo_group', 'undo_label', 'max_output_bytes']),
        project: projectProp('Absolute local .uproject path.'),
      },
    },
  },
];

const toolNames = new Set(toolDefinitions.map(t => t.name));

const queryOnlyKeys = ['content', 'recipe', 'fields', 'rows', 'query', 'subject', 'selector', 'projection', 'budget', 'maxOutputBytes', 'queryCandidate', 'action'];
const actionOnlyKeys = ['slot', 'params', 'actionCandidate'];
const structureOnlyKeys = ['row', 'name', 'kind', 'association', 'index', 'projection', 'maxOutputBytes'];
const graphOnlyKeys = ['graph', 'owner', 'query', 'limit'];

function commandContext(name, args) {
  const map = {
    ue427_search: 'search',
    ue427_read: 'read',
    ue427_inspect_runtime: 'inspect',
    ue427_bridge: 'bridge',
    ue427_build: 'build',
    ue427_lookup: 'lookup',
    ue427_performance: 'performance',
    ue427_load: args.content === 'graph' ? 'search' : 'read',
    ue427_screenshot: 'inspect',
    ue427_edit: 'edit',
    ue427_save: 'edit',
    ue427_play: 'play',
    ue427_compile: 'build',
    ue427_bridge_maintain: 'bridge',
    ue427_native: args.mode === 'action' ? 'edit' : 'read',
    ue427_python: 'python',
  };
  return map[name] ?? name;
}

function rejectKeys(args, forbidden, label) {
  for (const key of forbidden) {
    if (args[key] !== undefined) throw new TypeError(`${label} does not accept ${key}`);
  }
}

function routeRequest(name, rawArgs, options) {
  const args = { ...rawArgs };
  let nextOptions = options;
  switch (name) {
    case 'ue427_read': {
      rejectKeys(args, ['queryCandidate', 'asset', 'row', 'name', 'kind', 'association', 'index'], 'ue427_read');
      if (args.recipe === 'blueprint.structure' && args.content === undefined) args.content = args.recipe;
      if (!isOfflineRead(args)) {
        throw new TypeError('ue427_read only supports offline discovery, receipt expansion, validate_edit and validate_query. Use ue427_load for structure reads or ue427_native mode=query for live resident queries.');
      }
      return { kind: 'offline', group: 'read', opId: 'read.offline', coreTool: 'ue427_read', args, options: nextOptions };
    }
    case 'ue427_search': {
      args.action ??= 'assets';
      if (!['assets', 'inventory'].includes(args.action)) {
        throw new TypeError('ue427_search only accepts action=assets or inventory. Use ue427_load content=graph for Blueprint graph discovery.');
      }
      rejectKeys(args, ['asset', 'graph', 'owner', 'query', ...(args.action === 'inventory' ? ['limit'] : [])], 'ue427_search');
      if (args.action === 'inventory') return { kind: 'offline', group: 'search', opId: 'search.inventory', coreTool: 'ue427_search', args, options: nextOptions };
      return { kind: 'live_read', group: 'search', opId: 'search.assets', coreTool: 'ue427_search', args, options: nextOptions };
    }
    case 'ue427_inspect_runtime': {
      if (['logs', 'state'].includes(args.action)) {
        rejectKeys(args, ['output_path', 'target', 'overwrite', 'filter', 'limit', 'simulate', 'run_id', 'tests', 'match_prefix'], 'ue427_inspect_runtime');
        return { kind: 'live_read', group: 'inspect', opId: `inspect.${args.action}`, coreTool: 'ue427_inspect_runtime', args, options: nextOptions };
      }
      if (['pie_status', 'automation_list', 'automation_status'].includes(args.action)) {
        rejectKeys(args, ['cursor', 'max_entries', 'max_bytes', 'min_verbosity', 'categories', 'contains', 'package_prefix', 'max_blueprints', 'only_with_issues', 'output_path', 'target', 'overwrite', 'simulate', 'run_id', 'tests', 'match_prefix'], 'ue427_inspect_runtime');
        return { kind: 'live_read', group: 'play', opId: `play.${args.action}`, coreTool: 'ue427_play', args, options: nextOptions };
      }
      throw new TypeError('ue427_inspect_runtime only accepts logs, state, pie_status, automation_list or automation_status. Use ue427_screenshot for screenshots.');
    }
    case 'ue427_bridge': {
      args.action ??= 'status';
      if (!['status', 'preflight', 'check', 'verify'].includes(args.action)) {
        throw new TypeError('ue427_bridge only accepts status, preflight, check or verify. Use ue427_bridge_maintain for prepare/deploy.');
      }
      rejectKeys(args, ['closeEditor', 'reopenEditor'], 'ue427_bridge');
      return { kind: args.action === 'check' ? 'disk' : 'live_read', group: 'bridge', opId: `bridge.${args.action}`, coreTool: 'ue427_bridge', args, options: nextOptions };
    }
    case 'ue427_build': {
      args.action ??= 'plan';
      if (!['plan', 'check', 'diagnose_log'].includes(args.action)) {
        throw new TypeError('ue427_build only accepts plan, check or diagnose_log. Use ue427_compile to compile.');
      }
      return { kind: 'local_build', group: 'build', opId: `build.${args.action}`, coreTool: 'ue427_build', args, options: nextOptions };
    }
    case 'ue427_lookup':
      return { kind: 'lookup', group: 'lookup', opId: 'lookup.request', coreTool: 'ue427_lookup', args, options: nextOptions };
    case 'ue427_performance':
      return { kind: 'performance', group: 'performance', opId: args.action === 'summarize' ? 'performance.summarize' : 'performance.verify', coreTool: 'ue427_performance', args, options: nextOptions };
    case 'ue427_load': {
      if (!loadContents.includes(args.content)) throw new TypeError('ue427_load requires content in blueprint.structure, data.structure, material.structure or graph');
      if (args.asset !== undefined && args.target !== undefined) throw new TypeError('Choose either asset or target for ue427_load');
      if (args.content === 'graph') {
        rejectKeys(args, structureOnlyKeys, 'ue427_load content=graph');
        const asset = args.asset ?? args.target;
        delete args.content;
        delete args.target;
        args.action = 'graph';
        if (asset !== undefined) args.asset = asset;
        return { kind: 'effect', group: 'load', opId: 'load.graph', coreTool: 'ue427_search', args: { ...args, content: 'graph' }, options: nextOptions, forwardArgs: args };
      }
      rejectKeys(args, graphOnlyKeys, 'ue427_load structure read');
      const loadOp = { 'blueprint.structure': 'load.blueprint_structure', 'data.structure': 'load.data_structure', 'material.structure': 'load.material_structure' }[args.content];
      if (args.content === 'blueprint.structure' && args.asset !== undefined) {
        args.target = args.asset;
        delete args.asset;
      }
      args.action = 'read';
      return { kind: 'effect', group: 'load', opId: loadOp, coreTool: 'ue427_read', args, options: nextOptions };
    }
    case 'ue427_screenshot': {
      rejectKeys(args, ['action'], 'ue427_screenshot');
      if (args.inlineImage !== undefined && typeof args.inlineImage !== 'boolean') {
        throw new TypeError('ue427_screenshot inlineImage must be a boolean');
      }
      const inlineImage = args.inlineImage === true;
      delete args.inlineImage;
      args.action = 'screenshot';
      return { kind: 'effect', group: 'screenshot', opId: 'inspect.screenshot', coreTool: 'ue427_inspect_runtime', args, options: nextOptions, inlineImage };
    }
    case 'ue427_edit': {
      if (!['create_blueprint', 'batch', 'data_batch', 'material_batch', 'actor_batch'].includes(args.action)) {
        throw new TypeError('ue427_edit does not accept save or native. Use ue427_save to save packages or ue427_native mode=action for native actions.');
      }
      rejectKeys(args, ['packages', 'slot', 'target', 'params', 'actionCandidate'], 'ue427_edit');
      const editOp = args.action === 'batch' ? 'edit.blueprint_batch' : `edit.${args.action}`;
      return { kind: 'effect', group: 'edit', opId: editOp, coreTool: 'ue427_edit', args, options: nextOptions };
    }
    case 'ue427_save': {
      rejectKeys(args, ['action', 'asset', 'parentClass', 'kind', 'batch', 'slot', 'target', 'params', 'actionCandidate'], 'ue427_save');
      args.action = 'save';
      return { kind: 'effect', group: 'save', opId: 'edit.save_packages', coreTool: 'ue427_edit', args, options: nextOptions };
    }
    case 'ue427_play': {
      if (!['pie_start', 'pie_stop', 'automation_run', 'automation_stop'].includes(args.action)) {
        throw new TypeError('ue427_play only accepts pie_start, pie_stop, automation_run or automation_stop. Use ue427_inspect_runtime for status/list or ue427_native mode=action for native control actions.');
      }
      rejectKeys(args, ['filter', 'limit', 'slot', 'target', 'params', 'actionCandidate'], 'ue427_play');
      return { kind: 'effect', group: 'play', opId: `play.${args.action}`, coreTool: 'ue427_play', args, options: nextOptions };
    }
    case 'ue427_compile': {
      rejectKeys(args, ['action', 'logPath'], 'ue427_compile');
      args.action = 'compile';
      return { kind: 'effect', group: 'compile', opId: 'build.compile', coreTool: 'ue427_build', args, options: nextOptions };
    }
    case 'ue427_bridge_maintain': {
      if (!['prepare', 'deploy'].includes(args.action)) {
        throw new TypeError('ue427_bridge_maintain only accepts prepare or deploy.');
      }
      validateOpsArgs(args);
      if ((args.reloadOps || args.recoverTransactionId) && options.ipc !== true)
        throw Object.assign(new Error('Ops activation and recovery require IPC'), { code: 'approval_denied' });
      if (args.closeEditor) throw new TypeError('Bridge deployment cannot close Editors');
      if (args.action === 'prepare') {
        rejectKeys(args, ['reopenEditor', 'enableProject'], 'ue427_bridge_maintain action=prepare');
      }
      return { kind: 'effect', group: 'bridge_maintain', opId: `bridge.${args.action}`, coreTool: 'ue427_bridge', args, options: nextOptions };
    }
    case 'ue427_native': {
      if (args.mode === 'action') {
        rejectKeys(args, queryOnlyKeys, 'ue427_native mode=action');
        delete args.mode;
        return { kind: 'native_action', group: 'native_action', opId: 'native.action', coreTool: 'ue427_native', args, options: nextOptions };
      }
      if (args.mode === 'query') {
        rejectKeys(args, [...actionOnlyKeys, 'source', 'edit', 'editAction', 'op', 'cursor', 'relatedSources'], 'ue427_native mode=query');
        if (args.action !== undefined && !['read', 'discover'].includes(args.action)) {
          throw new TypeError('ue427_native mode=query only accepts action=read or discover');
        }
        if (structureContents.includes(args.content) || args.recipe === 'blueprint.structure') {
          throw new TypeError('Use ue427_load for fixed structure reads');
        }
        if (args.target === undefined) throw new TypeError('ue427_native mode=query requires target');
        if (args.queryCandidate !== undefined) {
          if (!isStrictAbsolute(args.queryCandidate) || !args.queryCandidate.toLowerCase().endsWith('.json') || options.manifest) {
            throw new TypeError('queryCandidate requires an absolute JSON path without a static manifest');
          }
          nextOptions = { ...nextOptions, queryCandidate: args.queryCandidate };
          delete args.queryCandidate;
        }
        delete args.mode;
        return { kind: 'native_query', group: 'native_query', opId: 'native.query', coreTool: 'ue427_read', args, options: nextOptions };
      }
      throw new TypeError('ue427_native requires mode=query or action');
    }
    case 'ue427_python':
      return { kind: 'effect', group: 'python', opId: 'python.exec', coreTool: 'ue427_python', args, options: nextOptions };
    default:
      throw new TypeError('Unknown UE4.27 tool');
  }
}

function mcpCatalogToolFor(entry) {
  if (structureContents.includes(entry.id)) return 'ue427_load';
  if (entry.availability === 'disabled_live_historical_only' || contents[entry.id]?.analysis) return 'ue427_read';
  return 'ue427_native';
}

const mcpToolPropsByName = new Map(toolDefinitions.map(t => [t.name, t.parameters?.properties ?? {}]));

function projectCatalogParameters(tool, parameters) {
  if (!parameters || typeof parameters !== 'object') return parameters;
  const targetProps = mcpToolPropsByName.get(tool) ?? {};
  const props = {};
  for (const [key, schema] of Object.entries(parameters.properties ?? {})) {
    if (!Object.hasOwn(targetProps, key)) continue;
    if (key === 'action' && Array.isArray(schema?.enum) && Array.isArray(targetProps.action?.enum)) {
      const allowed = schema.enum.filter(v => targetProps.action.enum.includes(v));
      if (allowed.length) props[key] = { ...schema, enum: allowed };
      continue;
    }
    props[key] = schema;
  }
  let required = Array.isArray(parameters.required)
    ? parameters.required.filter(k => Object.hasOwn(props, k))
    : [];
  if (tool === 'ue427_native') {
    if (!required.includes('mode')) required = ['mode', ...required];
    return {
      ...parameters,
      required,
      properties: { mode: { const: 'query' }, ...props },
    };
  }
  return {
    ...parameters,
    ...(required.length ? { required } : {}),
    properties: props,
  };
}

function projectMcpDiscover(result, maxOutputBytes = 16384) {
  if (!result || result.action !== 'discover' || !Array.isArray(result.contents)) return result;
  const projectedContents = result.contents.map(entry => {
    const tool = mcpCatalogToolFor(entry);
    if (!Array.isArray(entry.examples)) return { ...entry, tool };
    return {
      ...entry,
      tool,
      ...(entry.parameters ? { parameters: projectCatalogParameters(tool, entry.parameters) } : {}),
      examples: entry.examples.map(example => tool === 'ue427_native' ? { mode: 'query', ...example } : example),
    };
  });
  const projected = { ...result, contents: projectedContents };
  const byteSize = value => Buffer.byteLength(JSON.stringify(value), 'utf8');
  if (byteSize(projected) <= maxOutputBytes) return projected;

  const omittedFields = ['parameter_schemas', 'examples', 'recipe_fields'];
  const summary = {
    action: 'discover',
    freshness: 'offline_catalog',
    contents: projectedContents.map(({ id, tool, availability }) => ({ id, tool, availability })),
    recipes: Array.isArray(result.recipes) ? result.recipes : Object.keys(result.recipes ?? {}),
    output: { complete: false, omissions: [{ state: 'omitted', reason: 'output_budget', fields: omittedFields }] },
    recovery: { automaticRetry: false, nextAction: 'Discover with a specific content and maxOutputBytes:65536 for its complete parameter schema and examples.' },
  };
  if (byteSize(summary) <= maxOutputBytes) return summary;

  summary.recipes = [];
  omittedFields.push('recipes');
  if (byteSize(summary) <= maxOutputBytes) return summary;

  omittedFields.push('contents_tail');
  while (summary.contents.length > 0 && byteSize(summary) > maxOutputBytes) {
    summary.contents.pop();
  }
  return summary;
}

async function execute(route, signal) {
  const { kind, group, coreTool, args, options } = route;
  const root = options.receiptRoot ?? (args.project ? dirname(args.project) : options.root);
  if (kind === 'performance') return performance(args, options.root, signal);
  if (coreTool === 'ue427_build' && args.action === 'diagnose_log') {
    if (Object.keys(args).some(key => !['logPath', 'action'].includes(key))) throw new TypeError('diagnose_log only accepts logPath');
    args.logPath = await localPath(args.logPath, options.root);
    if (!(await stat(args.logPath)).isFile()) throw new TypeError('Expected a regular build log file');
  }
  if (coreTool === 'ue427_build' && args.action === 'plan' && args.session !== undefined) throw new TypeError('Offline plan does not accept a session');
  if (kind === 'offline' || kind === 'local_build') {
    const io = kind === 'offline' && (args.source || group === 'search') ? offlineIO(root) : {};
    const policy = { authorize: req => kind === 'local_build' && req.opId === route.opId && req.viewOnly === true, assertWritable: () => false };
    const unavailable = () => { throw new Error('Offline operation attempted live access'); };
    const prepareQuery = route.opId === 'read.offline' && args.action === 'validate_query' ? queryResolver(options, args.session, args.project) : unavailable;
    const service = createUE427Service({ ...io, policy, editorRequest: unavailable, manageBridge: unavailable, prepareQuery, buildDependencies: options.buildDependencies });
    const value = await service.run(route.opId, args, { signal });
    return route.opId === 'read.offline' && args.action === 'discover' ? projectMcpDiscover(value, args.maxOutputBytes ?? 16384) : value;
  }
  if (group === 'load' && route.forwardArgs) {
    return executeLive(route, route.forwardArgs, signal, options, args);
  }
  return executeLive(route, args, signal, options);
}

export async function callTool(name, input, options = {}) {
  const context = {};
  let timer, signal, maxBytes;
  try {
    if (!toolNames.has(name)) throw new TypeError('Unknown UE4.27 tool');
    const isLong = ['ue427_build', 'ue427_compile', 'ue427_bridge', 'ue427_bridge_maintain'].includes(name);
    const { root, engineRoot, timeout = isLong ? 1800000 : 150000, outputLimit = 1048576, signal: interrupt } = options;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600000) throw new RangeError('timeout must be between 1 and 3600000 milliseconds');
    if (!Number.isSafeInteger(outputLimit) || outputLimit < 4096 || outputLimit > 16777216) throw new RangeError('outputLimit must be between 4096 and 16777216 bytes');
    if (options.artifactRoot !== undefined && !options.manifest) throw new TypeError('artifactRoot requires a manifest');
    maxBytes = outputLimit;
    const deadline = new AbortController();
    timer = setTimeout(() => deadline.abort(Object.assign(new Error('UE4.27 tool time limit exceeded'), { code: 'timeout' })), timeout);
    signal = interrupt ? AbortSignal.any([interrupt, deadline.signal]) : deadline.signal;
    signal.throwIfAborted();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected a tool arguments object');
    const rawArgs = { ...snapshot(input, 0, 'tool arguments', 32) };
    context.command = commandContext(name, rawArgs);
    const route = routeRequest(name, rawArgs, options);
    const { args } = route;
    const localRoot = root !== undefined ? await localPath(root) : undefined;
    if (localRoot !== undefined && !(await stat(localRoot)).isDirectory()) throw new TypeError('root must be a directory');
    const needsProject = !(name === 'ue427_read' && isOfflineRead(args) || name === 'ue427_build' && args.action === 'diagnose_log' || name === 'ue427_performance');
    let receiptRoot = localRoot;
    if (needsProject || args.project !== undefined) {
      const project = await projectPath(args.project, localRoot);
      receiptRoot = dirname(project);
      // Preserve a historical receipt’s exact project identity after validating the actual path.
      args.project = name === 'ue427_read' && typeof args.source?.project === 'string' && isStrictAbsolute(args.source.project) && !relative(project, args.source.project)
        ? args.source.project : project;
    } else if (name === 'ue427_read' && args.source !== undefined && localRoot === undefined) {
      const sourceProject = await projectPath(args.source?.project, undefined);
      receiptRoot = dirname(sourceProject);
    }
    const acceptsEngineRoot = (name === 'ue427_bridge' && args.action === 'check')
      || name === 'ue427_bridge_maintain'
      || (name === 'ue427_build' && args.action === 'plan')
      || name === 'ue427_compile';
    if (acceptsEngineRoot && args.engineRoot === undefined && engineRoot !== undefined) {
      args.engineRoot = engineRoot;
    }
    for (const key of ['engineRoot', 'cacheRoot', 'expectedPluginPath']) {
      if (args[key] === undefined) continue;
      if (!isStrictAbsolute(args[key])) throw new TypeError(`${key} must be an absolute local drive path`);
      args[key] = await localPath(args[key], undefined, { allowMissing: key !== 'engineRoot' });
      if (key === 'engineRoot' && !(await stat(args[key])).isDirectory()) throw new TypeError('engineRoot must be a directory');
    }
    if (args.project) context.project = args.project;
    if (args.session) context.session = args.session;
    if (args.action) context.action = args.action;
    if (args.asset ?? args.target) context.target = args.asset ?? args.target;
    if (args.requestId) context.requestId = args.requestId;
    signal.throwIfAborted();
    if (route.group === 'load' && route.forwardArgs) {
      route.forwardArgs.project = args.project;
      if (args.session !== undefined) route.forwardArgs.session = args.session;
      if (route.forwardArgs.asset === undefined && args.asset !== undefined) route.forwardArgs.asset = args.asset;
    }
    const activeRoute = { ...route, options: { ...route.options, root: localRoot, receiptRoot, engineRoot } };
    const result = await execute(activeRoute, signal);
    const status = outcome(result, context.command);
    let media = [];
    let finalResult = result;
    if (name === 'ue427_screenshot' && activeRoute.inlineImage === true && status.category === 'ok') {
      const inline = await readInlineScreenshot(result, { project: args.project, verifiedPath: activeRoute.verifiedScreenshot });
      media = inline.media;
      if (inline.omittedReason) {
        finalResult = { ...result, inlineImageOmitted: { reason: inline.omittedReason } };
      }
    }
    return formatResult(context, status, finalResult, maxBytes, media);
  } catch (error) {
    return formatResult(context, failure(error, signal), undefined, maxBytes);
  } finally { clearTimeout(timer); }
}

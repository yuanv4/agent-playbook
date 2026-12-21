import { dirname, relative } from 'node:path';
import { stat } from 'node:fs/promises';
import { createUE427Service, isOfflineRead, toolDefinitions as coreDefinitions } from '../../src/core/index.js';
import { snapshot } from '../../src/edit-operations.mjs';
import { isStrictAbsolute, localPath, projectPath } from './files.mjs';
import { executeLive } from './live.mjs';
import { queryResolver } from './query.mjs';
import { offlineIO, performance } from './offline.mjs';
import { failure, formatResult, outcome } from './result.mjs';

const groups = new Map([
  ['ue427_search', 'search'], ['ue427_read', 'read'], ['ue427_inspect_runtime', 'inspect'],
  ['ue427_edit', 'edit'], ['ue427_play', 'play'], ['ue427_python', 'python'],
  ['ue427_bridge', 'bridge'], ['ue427_build', 'build'], ['ue427_lookup', 'lookup'], ['ue427_performance', 'performance'],
]);
const path = { type: 'string' };
const integer = { type: 'integer' };
function mcpDefinition({ name, description, parameters }) {
  const schema = structuredClone(parameters);
  if (name === 'ue427_read') {
    schema.properties.queryCandidate = { type: 'string', description: 'Absolute path to a compiled query-candidate.json for this resident read. For new native code the host asks once before staging and loading. Omit to reuse the session approval. No automatic compilation.' };
    schema.properties.project.description = 'Absolute local .uproject path (required for live reads; omit for offline discover/validate_edit or pass source with a valid project).';
  } else if (name === 'ue427_build') {
    schema.properties.project.description = 'Absolute local .uproject path (required for plan, check, compile).';
    schema.if = { required: ['action'], properties: { action: { const: 'diagnose_log' } } };
    schema.then = { required: ['logPath'] };
    schema.else = { required: ['project'] };
  } else if (schema.properties.project) {
    schema.properties.project.description = 'Absolute local .uproject path.';
  }
  if (schema.properties.engineRoot) {
    const base = schema.properties.engineRoot.description ?? 'Optional absolute UE4.27 engine root override.';
    const actions = name === 'ue427_bridge' ? 'check/prepare/deploy' : name === 'ue427_build' ? 'plan/compile' : '';
    schema.properties.engineRoot.description = actions && !base.includes(actions)
      ? `${base} Applies to ${actions}. Defaults to UE427_ROOT when configured, else EngineAssociation registry lookup.`
      : `${base} Defaults to UE427_ROOT when configured, else EngineAssociation registry lookup.`;
  }
  if (name === 'ue427_edit' || name === 'ue427_play') {
    const kinds = name === 'ue427_edit' ? 'edit|write' : 'control';
    schema.properties.action.enum.push('native');
    Object.assign(schema.properties, {
      slot: { type: 'string', pattern: '^(' + kinds + ')\\.[a-z][a-z0-9_]{0,63}$', description: 'Session action ID, e.g. ' + (name === 'ue427_edit' ? 'edit.bounds or write.note' : 'control.fps') },
      target: { type: 'string', minLength: 1, maxLength: 512 },
      params: { type: 'object', description: 'Exact parameters for this invocation.' },
      actionCandidate: { type: 'string', description: 'Absolute action-candidate.json path. Required to add or replace code. Omit to invoke the pinned version.' },
    });
    schema.if = { properties: { action: { const: 'native' } } };
    schema.then = { required: ['slot', 'target', 'params'] };
    description += ' Use native for a trusted synchronous action DLL. Every invocation requires separate confirmation.';
  }
  if (name === 'ue427_bridge') delete schema.properties.closeEditor;
  return { name, description, parameters: schema };
}

export const toolDefinitions = [
  ...coreDefinitions.filter(definition => groups.has(definition.name)).map(mcpDefinition),
  {
    name: 'ue427_lookup',
    description: 'Look up the state or retained receipt of an existing Editor request by its original project, session and requestId. Never replay the request.',
    parameters: {
      type: 'object',
      properties: {
        project: { type: 'string', description: 'Absolute local .uproject path of the original request.' },
        session: path,
        requestId: path,
      },
      required: ['project', 'session', 'requestId'],
      additionalProperties: false,
    },
  },
  {
    name: 'ue427_performance',
    description: 'Verify existing local CSV, engine log and capture metadata, or summarize an existing frame CSV offline.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['csv'],
      properties: {
        action: { enum: ['verify', 'summarize'], default: 'verify' },
        csv: { type: 'string', description: 'Absolute local path to the frame-time CSV file.' },
        log: { type: 'string', description: 'Absolute local path to the UE4.27 engine log file (required for verify).' },
        metadata: { type: 'string', description: 'Absolute local path to the capture metadata JSON file (required for verify).' },
        observationLog: { type: 'string', description: 'Optional absolute local path to the observation log file (verify only).' },
        maxInputBytes: integer, maxOutputBytes: integer,
        trimEdgeMs: { type: 'number', minimum: 0, description: 'Milliseconds removed from each edge for summarize. Defaults to 1000.' },
      },
      if: { required: ['action'], properties: { action: { const: 'summarize' } } },
      then: { not: { anyOf: [{ required: ['log'] }, { required: ['metadata'] }, { required: ['observationLog'] }] } },
      else: { required: ['log', 'metadata'], not: { required: ['trimEdgeMs'] } },
    },
  },
];

async function execute(group, name, args, signal, options) {
  const offline = group === 'read' && isOfflineRead(args) || group === 'search' && args.action === 'inventory';
  const root = options.receiptRoot ?? (args.project ? dirname(args.project) : options.root);
  if (group === 'performance') return performance(args, options.root, signal);
  if (group === 'build' && args.action === 'diagnose_log') {
    if (Object.keys(args).some(key => !['logPath', 'action'].includes(key))) throw new TypeError('diagnose_log only accepts logPath');
    args.logPath = await localPath(args.logPath, options.root);
    if (!(await stat(args.logPath)).isFile()) throw new TypeError('Expected a regular build log file');
  }
  if (group === 'build' && args.action === 'plan' && args.session !== undefined) throw new TypeError('Offline plan does not accept a session');
  const localBuild = group === 'build' && ['plan', 'check', 'diagnose_log'].includes(args.action);
  if (offline || localBuild) {
    const io = offline && (args.source || group === 'search') ? offlineIO(root) : {};
    const policy = { authorize: req => localBuild && req.toolName === name && req.viewOnly === true, assertWritable: () => false };
    const unavailable = () => { throw new Error('Offline operation attempted live access'); };
    const prepareQuery = group === 'read' && args.action === 'validate_query' ? queryResolver(options, args.session, args.project) : unavailable;
    const service = createUE427Service({ ...io, policy, editorRequest: unavailable, manageBridge: unavailable, prepareQuery, buildDependencies: options.buildDependencies });
    return service.execute(name, args, { signal });
  }
  return executeLive(group, name, args, signal, options);
}

export async function callTool(name, input, options = {}) {
  const context = {};
  let timer, signal, maxBytes;
  try {
    const group = groups.get(name);
    if (!group) throw new TypeError('Unknown UE4.27 tool');
    context.command = group;
    const { root, engineRoot, timeout = group === 'build' || group === 'bridge' ? 1800000 : 150000, outputLimit = 1048576, signal: interrupt } = options;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 3600000) throw new RangeError('timeout must be between 1 and 3600000 milliseconds');
    if (!Number.isSafeInteger(outputLimit) || outputLimit < 4096 || outputLimit > 16777216) throw new RangeError('outputLimit must be between 4096 and 16777216 bytes');
    if (options.artifactRoot !== undefined && !options.manifest) throw new TypeError('artifactRoot requires a manifest');
    maxBytes = outputLimit;
    const deadline = new AbortController();
    timer = setTimeout(() => deadline.abort(Object.assign(new Error('UE4.27 tool time limit exceeded'), { code: 'timeout' })), timeout);
    signal = interrupt ? AbortSignal.any([interrupt, deadline.signal]) : deadline.signal;
    signal.throwIfAborted();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError('Expected a tool arguments object');
    const args = { ...snapshot(input, 0, 'tool arguments', 32) };
    if (group === 'read' && args.queryCandidate !== undefined) {
      if (!isStrictAbsolute(args.queryCandidate) || !args.queryCandidate.toLowerCase().endsWith('.json') ||
          isOfflineRead(args) || (args.action && args.action !== 'read') || args.recipe === 'blueprint.structure' ||
          ['data.structure', 'material.structure', 'blueprint.structure'].includes(args.content) ||
          options.manifest) throw new TypeError('queryCandidate requires an absolute JSON path and a new resident query without a static manifest');
      options = { ...options, queryCandidate: args.queryCandidate };
      delete args.queryCandidate;
    }
    if (group === 'bridge') args.action ??= 'status';
    if (group === 'search') args.action ??= 'assets';
    if (group === 'read' && args.asset !== undefined && (args.target !== undefined || args.action === 'discover')) throw new TypeError('Use target for discovery. Choose either asset or target for a structure read');
    if (group === 'read' && args.recipe === 'blueprint.structure' && args.content === undefined) args.content = args.recipe;
    const localRoot = root !== undefined ? await localPath(root) : undefined;
    if (localRoot !== undefined && !(await stat(localRoot)).isDirectory()) throw new TypeError('root must be a directory');
    const needsProject = !(group === 'read' && isOfflineRead(args) || group === 'build' && args.action === 'diagnose_log' || group === 'performance');
    let receiptRoot = localRoot;
    if (needsProject || args.project !== undefined) {
      const project = await projectPath(args.project, localRoot);
      receiptRoot = dirname(project);
      // Preserve a historical receipt’s exact project identity after validating the actual path.
      args.project = group === 'read' && typeof args.source?.project === 'string' && isStrictAbsolute(args.source.project) && !relative(project, args.source.project)
        ? args.source.project : project;
    } else if (group === 'read' && args.source !== undefined && localRoot === undefined) {
      const sourceProject = await projectPath(args.source?.project, undefined);
      receiptRoot = dirname(sourceProject);
    }
    const acceptsEngineRoot = group === 'bridge' && ['check', 'prepare', 'deploy'].includes(args.action)
      || group === 'build' && ['plan', 'compile'].includes(args.action);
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
    const result = await execute(group, name, args, signal, { ...options, root: localRoot, receiptRoot, engineRoot });
    return formatResult(context, outcome(result, group), result, maxBytes);
  } catch (error) {
    return formatResult(context, failure(error, signal), undefined, maxBytes);
  } finally { clearTimeout(timer); }
}

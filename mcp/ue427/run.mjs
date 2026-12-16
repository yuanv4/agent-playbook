import { dirname, relative, isAbsolute } from 'node:path';
import { stat } from 'node:fs/promises';
import { createUE427Service, isOfflineRead, toolDefinitions as coreDefinitions } from '../../src/core/index.js';
import { snapshot } from '../../src/edit-operations.mjs';
import { localPath, projectPath } from './files.mjs';
import { executeLive } from './live.mjs';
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
  if (schema.required) schema.required = schema.required.filter(key => key !== 'project');
  schema.properties.project.description = 'Local .uproject path. When needed, defaults to the only project directly under UE427_ROOT.';
  if (name === 'ue427_bridge') delete schema.properties.closeEditor;
  return { name, description, parameters: schema };
}

export const toolDefinitions = [
  ...coreDefinitions.filter(definition => groups.has(definition.name)).map(mcpDefinition),
  {
    name: 'ue427_lookup',
    description: 'Look up the state or retained receipt of an existing Editor request by its original project, session and requestId. Never replay the request.',
    parameters: { type: 'object', properties: { project: path, session: path, requestId: path }, required: ['project', 'session', 'requestId'], additionalProperties: false },
  },
  {
    name: 'ue427_performance',
    description: 'Verify existing local CSV, engine log and capture metadata, or summarize an existing frame CSV offline.',
    parameters: {
      type: 'object', additionalProperties: false, required: ['csv'],
      properties: {
        action: { enum: ['verify', 'summarize'], default: 'verify' },
        csv: path, log: path, metadata: path, observationLog: path, maxInputBytes: integer, maxOutputBytes: integer,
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
  const root = args.project ? dirname(args.project) : options.root;
  if (group === 'performance') return performance(args, root, signal);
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
    const service = createUE427Service({ ...io, policy, editorRequest: unavailable, manageBridge: unavailable, prepareQuery: unavailable, buildDependencies: options.buildDependencies });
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
    const { root = process.cwd(), timeout = group === 'build' || group === 'bridge' ? 1800000 : 150000, outputLimit = 1048576, signal: interrupt } = options;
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
    if (group === 'bridge') args.action ??= 'status';
    if (group === 'search') args.action ??= 'assets';
    if (group === 'read' && args.asset !== undefined && (args.target !== undefined || args.action === 'discover')) throw new TypeError('Use target for discovery. Choose either asset or target for a structure read');
    if (group === 'read' && args.recipe === 'blueprint.structure' && args.content === undefined) args.content = args.recipe;
    const localRoot = await localPath(root);
    if (!(await stat(localRoot)).isDirectory()) throw new TypeError('root must be a directory');
    const needsProject = !(group === 'read' && isOfflineRead(args) || group === 'build' && args.action === 'diagnose_log' || group === 'performance');
    if (needsProject || args.project !== undefined) {
      const project = await projectPath(args.project, localRoot);
      // Preserve a historical receipt’s exact project identity after validating the actual path.
      args.project = group === 'read' && typeof args.source?.project === 'string' && isAbsolute(args.source.project) && !relative(project, args.source.project)
        ? args.source.project : project;
    }
    for (const key of ['engineRoot', 'cacheRoot', 'expectedPluginPath']) {
      if (args[key] === undefined) continue;
      if (!isAbsolute(args[key])) throw new TypeError(`${key} must be an absolute path`);
      args[key] = await localPath(args[key], localRoot, { allowMissing: key !== 'engineRoot' });
    }
    if (args.project) context.project = args.project;
    if (args.session) context.session = args.session;
    if (args.action) context.action = args.action;
    if (args.asset ?? args.target) context.target = args.asset ?? args.target;
    if (args.requestId) context.requestId = args.requestId;
    signal.throwIfAborted();
    const result = await execute(group, name, args, signal, { ...options, root: localRoot });
    return formatResult(context, outcome(result, group), result, maxBytes);
  } catch (error) {
    return formatResult(context, failure(error, signal), undefined, maxBytes);
  } finally { clearTimeout(timer); }
}

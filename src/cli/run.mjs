import { createUE427Service, isOfflineRead } from '../core/index.js';
import { argumentsFor, commands, parseCommand } from './args.mjs';
import { dirname, relative, isAbsolute } from 'node:path';
import { localPath, projectPath } from './files.mjs';
import { executeLive } from './live.mjs';
import { offlineIO, performance } from './offline.mjs';
import { failure, formatResult, outcome } from './result.mjs';
import manifest from '../../package.json' with { type: 'json' };

export const help = [
  'ue427 <command> [action] [--project file.uproject] [--session id] [--input file|-]',
  'ue427 schema [command]  |  ue427 read discover  |  ue427 --version',
  ...Array.from(commands, ([name, def]) => {
    const args = name === 'read' ? '[discover] [--content name] [--target /Game/Asset]' : def.parameters.properties.action?.enum?.join(' | ');
    const tool = def.name === name ? '' : `  (${def.name})`;
    return `  ${name} ${args ?? ''}`.trimEnd() + tool;
  }),
  'Use --kebab-case value for scalar fields. Pass nested fields as UTF-8 JSON (1 MiB).',
  'Examples: ue427 schema read | ue427 build diagnose_log --log-path build.log',
  'Editor reads need --ipc and usually --session. Query reads also need --manifest file [--artifact-root dir].',
  'Loading, writes, control, compile and maintenance require --confirm and a human terminal. Use --input file for JSON.',
  'Use --timeout-ms N and --output-limit N (bytes). No automatic retry or implicit save.',
  'Exit: 0 OK, 2 input, 3 denied, 4 dependency, 5 failed, 6 unknown, 124 timeout, 130 cancelled.',
].join('\n');

async function execute(command, args, signal, deps) {
  const { group, definition, values } = command;
  const offline = group === 'read' && isOfflineRead(args) || group === 'search' && args.action === 'inventory';
  if (values.manifest !== undefined && (offline || ['data.structure', 'material.structure', 'blueprint.structure'].includes(args.content))) {
    throw new TypeError('--manifest is only valid for a live query');
  }
  const root = args.project ? dirname(args.project) : process.cwd();
  if (group === 'performance') return performance(args, root, signal);
  if (group === 'build' && args.action === 'diagnose_log') {
    if (Object.keys(args).some(k => !['logPath', 'action'].includes(k))) throw new TypeError('diagnose_log only accepts logPath');
    args.logPath = await localPath(args.logPath, process.cwd());
  }
  if (group === 'build' && args.action === 'plan' && args.session !== undefined) throw new TypeError('Offline plan does not accept a session');
  const localBuild = group === 'build' && ['plan', 'check', 'diagnose_log'].includes(args.action);
  if (offline || localBuild) {
    const io = offline && (args.source || group === 'search') ? offlineIO(root) : {};
    const policy = { authorize: req => localBuild && req.toolName === definition.name && req.viewOnly === true, assertWritable: () => false };
    const unavailable = () => { throw new Error('Offline operation attempted live access'); };
    const service = createUE427Service({ ...io, policy, editorRequest: unavailable, manageBridge: unavailable, prepareQuery: unavailable, buildDependencies: deps.buildDependencies });
    return service.execute(definition.name, args, { signal });
  }
  return executeLive(command, args, signal, deps);
}

export async function run(argv, { signal: interrupt, ...deps } = {}) {
  if (!argv.length || (argv.length === 1 && ['--help', '-h'].includes(argv[0]))) return { exitCode: 0, json: help };
  if (argv.length === 1 && argv[0] === '--version') return { exitCode: 0, json: manifest.version };
  const context = {};
  let timer, signal, maxBytes;
  try {
    const command = parseCommand(argv);
    if (command.schema) return formatResult({ command: 'schema' }, { exitCode: 0 }, command.result);
    context.command = command.group;
    if (command.outputLimit < 4096) throw new RangeError('--output-limit must be at least 4096 bytes');
    maxBytes = command.outputLimit;
    const timeout = new AbortController();
    timer = setTimeout(() => timeout.abort(Object.assign(new Error('CLI time limit exceeded'), { code: 'timeout' })), command.timeout);
    signal = interrupt ? AbortSignal.any([interrupt, timeout.signal]) : timeout.signal;
    signal.throwIfAborted();
    const args = await argumentsFor(command, signal);
    const { group } = command;
    const needsProject = !(group === 'read' && isOfflineRead(args) || group === 'build' && args.action === 'diagnose_log' || group === 'performance');
    if (needsProject || args.project !== undefined) {
      const project = await projectPath(args.project);
      // Keep the exact receipt identity after validating the local path.
      args.project = group === 'read' && typeof args.source?.project === 'string' && isAbsolute(args.source.project) && !relative(project, args.source.project)
        ? args.source.project : project;
    }
    if (args.project) context.project = args.project;
    if (args.session) context.session = args.session;
    if (args.action) context.action = args.action;
    if (args.asset ?? args.target) context.target = args.asset ?? args.target;
    if (args.requestId) context.requestId = args.requestId;
    signal.throwIfAborted();
    const result = await execute(command, args, signal, deps);
    return formatResult(context, outcome(result, group), result, maxBytes);
  } catch (error) {
    return formatResult(context, failure(error, signal), undefined, maxBytes);
  } finally { clearTimeout(timer); }
}

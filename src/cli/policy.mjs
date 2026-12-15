import { createInterface } from 'node:readline/promises';
import { isAbsolute, dirname } from 'node:path';
import { lstat } from 'node:fs/promises';
import { localPath, resolveLocal } from './files.mjs';

function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

export async function confirmTerminal({ phase, args, reason, effects }, signal, streams = { input: process.stdin, output: process.stderr }) {
  const rl = createInterface(streams);
  const stop = new AbortController();
  rl.once('SIGINT', () => stop.abort(Object.assign(new Error('Confirmation interrupted'), { code: 'cancelled' })));
  rl.once('close', () => stop.abort());
  const scope = JSON.stringify({ args, effects, reason }, null, 2).replace(/[\p{Cf}\x7f-\x9f]/gu, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
  try {
    const answer = await rl.question(`\n${scope}\nType ${phase} to authorize this step only: `, { signal: AbortSignal.any([signal, stop.signal]) });
    return answer === phase;
  } catch {
    signal.throwIfAborted();
    if (stop.signal.reason?.code === 'cancelled') throw stop.signal.reason;
    return false;
  } finally { rl.close(); }
}

async function screenshotPath(args) {
  const root = dirname(args.project);
  if (!args.output_path || !isAbsolute(args.output_path)) throw new TypeError('Screenshot requires an absolute PNG path within the project');
  const file = resolveLocal(args.output_path, root);
  let dir = file;
  for (;;) {
    const info = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info) {
      if (dir === file && (!args.overwrite || !info.isFile() || info.nlink > 1)) throw new TypeError('Refusing to replace screenshot target');
      if (dir !== file && !info.isDirectory()) throw new TypeError('Expected a project directory for the screenshot');
      await localPath(dir, root);
      return;
    }
    if (dirname(dir) === dir) throw new TypeError('Missing screenshot parent directory');
    dir = dirname(dir);
  }
}

export async function effectPolicy(command, args, signal, confirm) {
  const { group, values } = command;
  const { action } = args;
  if (!values.confirm || (!confirm && !(process.stdin.isTTY && process.stderr.isTTY))) {
    deny('Use --confirm in a human-controlled terminal with a file or explicit arguments. Non-interactive effects are disabled.');
  }
  if (group === 'play' && action.endsWith('_stop') && !args.run_id?.trim()) throw new TypeError('Stopping requires the original --run-id');
  if (group === 'inspect' && action === 'screenshot') await screenshotPath(args);
  if (group === 'bridge' && args.closeEditor) throw new TypeError('Bridge deployment cannot close Editors');
  const ask = async (phase, req) => {
    signal.throwIfAborted();
    const allowed = await (confirm ?? confirmTerminal)({ phase, args, reason: req.reason, effects: req.effects }, signal);
    signal.throwIfAborted();
    if (allowed !== true) deny(`Not authorized: ${phase}`);
  };
  const name = `${group}.${group === 'read' ? args.content : action ?? 'execute'}`;
  const tool = group === 'bridge' ? 'ue427_bridge_manage' : group === 'read' && args.content === 'data.structure' ? 'ue427_data_inspect'
    : group === 'read' && args.content === 'material.structure' ? 'ue427_material_inspect' : command.definition.name;
  const expected = {
    search: 'discover_blueprint_graph', inspect: 'inspect_runtime', play: 'play_control', python: 'exec_python',
    read: { 'blueprint.structure': 'read_blueprint_structure', 'material.structure': 'read_material_structure', 'data.structure': 'read_data_structure' }[args.content],
    edit: { batch: 'blueprint_batch', save: 'save_packages' }[action] ?? action, bridge: 'maintain', build: 'build',
  }[group];
  function matches(req) {
    if (!expected || req.toolName !== tool || req.operation !== expected || req.viewOnly) return false;
    if (group === 'bridge') return ['prepare', 'deploy'].includes(action) && (req.action === undefined || req.action === action);
    if (group === 'build') return action === 'compile' && req.action === action;
    const request = req.request;
    if (request?.project !== args.project || request.session !== args.session || request.operation !== expected) return false;
    if (group === 'play') return request.play.action === action;
    if (group === 'inspect') return request.runtime.action === action && action === 'screenshot';
    return true;
  }
  return {
    assertWritable: req => group !== 'read' && group !== 'search' && matches(req),
    async authorize(req) {
      if (!matches(req)) return false;
      // The manager asks separately for cache, engine, project override and reopen.
      await ask(name, req);
      if (req.operation === 'create_blueprint' || req.effects?.implicitStructuralCompile || req.effects?.explicitCompile) {
        await ask('blueprint.compile', req);
      }
      if (group === 'build') {
        if (args.skipStaticCheck) await ask('build.skipStaticCheck', req);
        if (args.closeEditor) await ask('editor.close', req);
        if (args.reopenEditor) await ask('editor.reopen', req);
      }
      return true;
    },
  };
}

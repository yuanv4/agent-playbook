import { dirname, join, relative } from 'node:path';
import { lstat } from 'node:fs/promises';
import { isStrictAbsolute, localPath, resolveLocal } from './files.mjs';

function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

async function screenshotPath(args) {
  const root = dirname(args.project);
  if (!args.output_path || !isStrictAbsolute(args.output_path)) throw new TypeError('Screenshot requires an absolute PNG path within the project');
  const file = resolveLocal(args.output_path, root);
  let dir = file;
  for (;;) {
    const info = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info) {
      if (dir === file && (!args.overwrite || !info.isFile() || info.nlink > 1)) throw new TypeError('Refusing to replace screenshot target');
      if (dir !== file && !info.isDirectory()) throw new TypeError('Expected a project directory for the screenshot');
      const verified = await localPath(dir, root);
      return dir === file ? verified : join(verified, relative(dir, file));
    }
    if (dirname(dir) === dir) throw new TypeError('Missing screenshot parent directory');
    dir = dirname(dir);
  }
}

export async function waitForDecision(signal, decide) {
  signal.throwIfAborted();
  let abort;
  const interrupted = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
  });
  try {
    const result = await Promise.race([interrupted, Promise.resolve().then(() => {
      signal.throwIfAborted();
      return decide();
    })]);
    signal.throwIfAborted();
    return result;
  } finally { signal.removeEventListener('abort', abort); }
}

export async function confirmNative(options, scope, signal) {
  try {
    if (typeof options.confirm !== 'function') return false;
    return await waitForDecision(signal, () => options.confirm(scope, signal)) === true;
  } catch (error) {
    signal.throwIfAborted();
    if (error?.code === 'approval_denied') throw error;
    deny('The host could not complete confirmation for ' + scope.phase + '.');
  }
}

export async function effectPolicy(group, toolName, args, signal, confirm) {
  const { action } = args;
  if (typeof confirm !== 'function') deny('This operation requires explicit confirmation');
  if (group === 'play' && action.endsWith('_stop') && !args.run_id?.trim()) throw new TypeError('Stopping requires the original run_id');
  let verifiedScreenshot;
  if (group === 'inspect' && action === 'screenshot') {
    verifiedScreenshot = await screenshotPath(args);
    args.output_path = verifiedScreenshot;
  }
  if (group === 'bridge' && args.closeEditor) throw new TypeError('Bridge deployment cannot close Editors');
  const ask = async (phase, req) => {
    const prompt = structuredClone({
      phase, args, reason: req.reason, effects: req.effects,
      ...(req.resolvedEngineRoot !== undefined ? { resolvedEngineRoot: req.resolvedEngineRoot } : {}),
      ...(req.buildBat !== undefined ? { buildBat: req.buildBat } : {}),
    });
    if (await waitForDecision(signal, () => confirm(prompt, signal)) !== true) deny(`Not authorized: ${phase}`);
  };
  const name = `${group}.${group === 'read' ? args.content : action ?? 'execute'}`;
  const tool = group === 'bridge' ? 'ue427_bridge_manage' : group === 'read' && args.content === 'data.structure' ? 'ue427_data_inspect'
    : group === 'read' && args.content === 'material.structure' ? 'ue427_material_inspect' : toolName;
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
      if (group === 'inspect' && action === 'screenshot') {
        const rechecked = await screenshotPath(args);
        if (relative(verifiedScreenshot, rechecked)) throw new TypeError('Screenshot path changed during confirmation');
        if (req.request?.runtime?.output_path && relative(rechecked, req.request.runtime.output_path)) {
          throw new TypeError('Screenshot request path does not match verified target');
        }
      }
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

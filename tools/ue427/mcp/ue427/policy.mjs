import { dirname, relative } from 'node:path';
import { lstat } from 'node:fs/promises';
import { isStrictAbsolute, localPath } from './files.mjs';

async function screenshotPath(args) {
  const root = dirname(args.project);
  if (!args.output_path || !isStrictAbsolute(args.output_path)) throw new TypeError('Screenshot requires an absolute PNG path within the project');
  const file = await localPath(args.output_path, root, { allowMissing: true });
  let dir = file;
  for (;;) {
    const info = await lstat(dir).catch(error => { if (error.code !== 'ENOENT') throw error; });
    if (info) {
      if (dir === file && (!args.overwrite || !info.isFile() || info.nlink > 1)) throw new TypeError('Refusing to replace screenshot target');
      if (dir !== file && !info.isDirectory()) throw new TypeError('Expected a project directory for the screenshot');
      return file;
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

export async function effectPolicy(group, coreToolName, args) {
  const { action } = args;
  if (group === 'play' && action.endsWith('_stop') && !args.run_id?.trim()) throw new TypeError('Stopping requires the original run_id');
  let verifiedScreenshot;
  if (group === 'screenshot') {
    verifiedScreenshot = await screenshotPath(args);
    args.output_path = verifiedScreenshot;
  }
  if (group === 'bridge_maintain' && args.closeEditor) throw new TypeError('Bridge deployment cannot close Editors');
  const tool = group === 'bridge_maintain' ? 'ue427_bridge_manage'
    : group === 'load' && args.content === 'data.structure' ? 'ue427_data_inspect'
    : group === 'load' && args.content === 'material.structure' ? 'ue427_material_inspect'
    : coreToolName;
  const expected = {
    load: {
      graph: 'discover_blueprint_graph',
      'blueprint.structure': 'read_blueprint_structure',
      'material.structure': 'read_material_structure',
      'data.structure': 'read_data_structure',
    }[args.content],
    screenshot: 'inspect_runtime',
    edit: { batch: 'blueprint_batch' }[action] ?? action,
    save: 'save_packages',
    play: 'play_control',
    compile: 'build',
    bridge_maintain: 'maintain',
    python: 'exec_python',
  }[group];
  function matches(req) {
    if (!expected || req.toolName !== tool || req.operation !== expected || req.viewOnly) return false;
    if (group === 'bridge_maintain') return ['prepare', 'deploy'].includes(action) && (req.action === undefined || req.action === action);
    if (group === 'compile') return action === 'compile' && req.action === action;
    const request = req.request;
    if (request?.project !== args.project || request.session !== args.session || request.operation !== expected) return false;
    if (group === 'play') return request.play.action === action;
    if (group === 'screenshot') return request.runtime.action === 'screenshot';
    return true;
  }
  return {
    assertWritable: req => group !== 'load' && matches(req),
    async authorize(req) {
      if (!matches(req)) return false;
      if (group === 'screenshot') {
        const rechecked = await screenshotPath(args);
        if (relative(verifiedScreenshot, rechecked)) throw new TypeError('Screenshot path changed before dispatch');
        if (req.request?.runtime?.output_path && relative(rechecked, req.request.runtime.output_path)) {
          throw new TypeError('Screenshot request path does not match verified target');
        }
      }
      return true;
    },
  };
}

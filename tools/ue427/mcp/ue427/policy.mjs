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

export async function effectPolicy(opId, args) {
  if ((opId === 'play.pie_stop' || opId === 'play.automation_stop') && !args.run_id?.trim()) {
    throw new TypeError('Stopping requires the original run_id');
  }
  let verifiedScreenshot;
  if (opId === 'inspect.screenshot') {
    verifiedScreenshot = await screenshotPath(args);
    args.output_path = verifiedScreenshot;
  }
  if ((opId === 'bridge.prepare' || opId === 'bridge.deploy') && args.closeEditor) {
    throw new TypeError('Bridge deployment cannot close Editors');
  }
  const allowedOpIds = new Set([opId]);
  if (opId === 'bridge.deploy') {
    if (args.reloadOps === true) allowedOpIds.add('bridge.ops_reload');
    if (args.enableProject === true) allowedOpIds.add('bridge.enable_project');
    if (args.reopenEditor === true) allowedOpIds.add('bridge.reopen');
  }
  const isLoad = opId.startsWith('load.');
  const isLocalMaintainOrBuild = opId === 'bridge.prepare' || opId === 'bridge.deploy' || opId === 'build.compile';

  function matches(req) {
    if (!allowedOpIds.has(req.opId) || req.viewOnly) return false;
    if (req.opId === 'bridge.ops_reload') return opId === 'bridge.deploy' && args.reloadOps === true &&
      req.request?.project === args.project && req.request?.session === args.session &&
      req.request?.manifestSha256 === args.candidateManifestSha256;
    if (isLocalMaintainOrBuild) return true;
    const request = req.request;
    return request?.project === args.project && request?.session === args.session;
  }

  return {
    verifiedScreenshot,
    assertWritable: req => !isLoad && matches(req),
    async authorize(req) {
      if (!matches(req)) return false;
      if (opId === 'inspect.screenshot') {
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

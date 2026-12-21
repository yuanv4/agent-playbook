import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { editorRequest } from '../../src/client.js';
import { createRequest } from '../../src/request.mjs';
import { isCompatibleBridge } from '../../src/bridge-compatibility.js';
import { assessRuntimeIdentity } from '../../src/runtime-identity.mjs';
import { ACTION_SLOT, ACTION_VERSION, BUILD_ID } from '../../src/contract/wire.mjs';
import { isStrictAbsolute, localPath, resolveLocal, readBytes, utf8 } from './files.mjs';
import { writeGrant } from './host-grant.mjs';
import { parseManifest, sessionModuleRoot } from './query.mjs';
import { confirmNative } from './policy.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const imageLimit = 128 * 1024 * 1024;
const manifestLimit = 1024 * 1024;
function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

function actionInput(group, args) {
  const { slot, target, params } = args;
  if (Object.keys(args).some(k => !['project', 'session', 'action', 'slot', 'target', 'params', 'actionCandidate'].includes(k)) ||
      typeof slot !== 'string' || !ACTION_SLOT.test(slot) || (group === 'play') !== slot.startsWith('control.') ||
      typeof target !== 'string' || !target.trim() || target.length > 512 || /[\x00-\x1f]/.test(target) ||
      !params || typeof params !== 'object' || Array.isArray(params)) throw new TypeError('Expected native action slot, target and params for this tool');
  const input = JSON.stringify({ slot, target, params }, (_, value) => {
    if (value === undefined || (typeof value === 'number' && !Number.isFinite(value))) throw new TypeError('Expected JSON action parameters');
    return value;
  });
  if (Buffer.byteLength(input) > 8192) throw new RangeError('Native action input exceeds 8 KiB');
  return input;
}

function verifyRuntime(report, session, root, slot) {
  const trust = report?.action_trust;
  if (!isCompatibleBridge(report, 'native_action') || report.session !== session ||
      assessRuntimeIdentity(report, { pluginPath: report.runtime_identity?.plugin_root }).state !== 'matched' ||
      trust?.version !== ACTION_VERSION || !/^[0-9a-f]{32}$/i.test(trust.epoch) ||
      !trust.engineBuildId || !/^4\.27\.\d+[^|]*\|.+$/.test(trust.engine) ||
      !isStrictAbsolute(trust.root) || relative(resolveLocal(trust.root), root) || !trust.pins || typeof trust.pins !== 'object' || Array.isArray(trust.pins)) {
    throw Object.assign(new Error('Verify the loaded bridge, action_trust and Editor session before running native actions'), { code: 'runtime_mismatch' });
  }
  const previousPin = trust.pins[slot] ?? '';
  if (previousPin && !hash(previousPin)) deny('Invalid action pin');
  if (!previousPin && Object.keys(trust.pins).length >= 128) deny('Action slots full. Revoke unused actions in the Editor.');
  return { epoch: trust.epoch, previousPin, engine: trust.engine, engineBuildId: trust.engineBuildId };
}

async function planAction(root, args, runtime, signal) {
  const { slot, session, actionCandidate } = args;
  const { engine, engineBuildId, previousPin } = runtime;
  const adding = actionCandidate !== undefined;
  if (!adding && !previousPin) deny('No active pin. Supply actionCandidate from prepare:action to request code approval.');
  const file = adding ? actionCandidate : join(root, previousPin + '.json');
  if (typeof file !== 'string' || !file.toLowerCase().endsWith('.json')) throw new TypeError('Expected an absolute action candidate JSON path');
  const bytes = await readBytes(await localPath(file), manifestLimit, signal);
  if (!adding && digest(bytes) !== previousPin) deny('Pinned action manifest changed');
  const record = parseManifest(utf8(bytes));
  const { version, bridge, sha256, toolchain, imports, sourceSha256, codeSha256 } = record;
  if (version !== ACTION_VERSION || bridge !== BUILD_ID || record.slot !== slot || record.engineBuildId !== engineBuildId ||
      ![sha256, sourceSha256, codeSha256].every(hash) || typeof toolchain !== 'string' || !toolchain.trim() || toolchain.length > 4096 ||
      !Array.isArray(imports) || !imports.length || imports.length > 4096 ||
      !imports.every(name => typeof name === 'string' && /^[\w.-]{1,255}\.dll$/i.test(name)) ||
      (adding ? record.status !== 'compiled' || record.entry !== 'UE427ActionRun' || record.machine !== 'x64' ||
        record.delayImports !== false || !engine.startsWith(record.engineVersion + '-') ||
        typeof record.path !== 'string' || !record.path.toLowerCase().endsWith('.dll')
        : record.session !== session || record.engine !== engine)) throw new TypeError('Action evidence or runtime mismatch');
  const data = JSON.stringify({ version, slot, session, engine, engineBuildId, bridge, sha256, toolchain, imports, sourceSha256, codeSha256 });
  const manifest = digest(data);
  if (!adding && manifest !== previousPin) deny('Noncanonical action manifest');
  const dll = join(root, sha256 + '.dll');
  const image = await localPath(adding ? record.path : dll);
  const content = await readBytes(image, imageLimit, signal);
  if (!content.length || digest(content) !== sha256) deny('Native action DLL digest mismatch');

  // Immutable, content-addressed files. Only the Editor moves the live slot,
  // after validating and loading the new image. Failed replacements leave it intact.
  async function stage() {
    await localPath(root, undefined, { allowMissing: true });
    await mkdir(root, { recursive: true });
    await localPath(root);
    for (const [path, value, expected, limit] of [[dll, content, sha256, imageLimit], [join(root, manifest + '.json'), data, manifest, manifestLimit]]) {
      signal.throwIfAborted();
      if (adding) {
        try { await writeFile(path, value, { flag: 'wx' }); }
        catch (error) { if (error.code !== 'EEXIST') throw error; }
      }
      if (digest(await readBytes(await localPath(path, root), limit, signal)) !== expected) deny('Staged action changed');
    }
  }
  return { stage, image, manifest, sha256, codeSha256 };
}

export async function executeAction(group, args, signal, options) {
  const { project, session, slot } = args;
  const root = sessionModuleRoot(project, session, 'Actions');
  if (!root) throw new TypeError('Specify the active session GUID');
  const input = actionInput(group, args);
  const base = options.approvalBase ?? process.env.LOCALAPPDATA;
  if (!base || typeof options.confirm !== 'function') deny('Native actions require a local approval directory and MCP confirmations');
  const send = options.editorRequest ?? editorRequest;
  const status = async () => verifyRuntime((await send(createRequest({ operation: 'status', project, session }), { signal })).report, session, root, slot);
  const initial = await status();
  const { previousPin, epoch } = initial;
  const { stage, image, manifest, sha256, codeSha256 } = await planAction(root, args, initial, signal);
  const request = createRequest({ operation: 'native_action', project, session, slot, input, manifest, sha256 });
  const scope = { project, session, slot, image, sha256, manifest, codeSha256 };
  async function ask(phase, details) {
    if (!await confirmNative(options, { phase, ...scope, ...details }, signal)) deny('Not authorized: ' + phase);
  }
  if (previousPin !== manifest) await ask('action.native', { previousPin });
  await ask('action.execute', JSON.parse(input));
  const fresh = await status();
  if (Object.keys(initial).some(key => initial[key] !== fresh[key])) deny('Session or action approval changed during confirmation');
  await stage();
  signal.throwIfAborted();
  let issued = false;
  return send(request, { signal, beforeActionPublish(requestId) {
    if (issued) deny('Native action already published');
    issued = true;
    return writeGrant(base, { project, session, requestId, epoch, previousPin, slot, manifest, input }, signal, 'action');
  } });
}

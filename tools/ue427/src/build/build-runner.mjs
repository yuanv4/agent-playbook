import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { editors, encoded, psQuote, registryEngine, reopen } from '../editor-process.mjs';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { snapshot } from '../edit-operations.mjs';
import { CODES } from '../errors.mjs';
import { checkUe427Project } from './ue427-static-check.mjs';
import { diagnoseBuildLogFile } from './build-diagnostics.mjs';
import { withBuildLock } from './build-lock.mjs';
import { OPERATION_CAPABILITIES } from '../contract/wire.mjs';
import { createRequest, statusRequest } from '../request.mjs';
import { isCompatibleBridge } from '../bridge-compatibility.js';

const exec = promisify(execFile);
const CONTROL_C0 = /[\x00-\x1f\x7f-\x9f]/;
const ACTIONS = Object.freeze(['plan', 'check', 'compile', 'diagnose_log']);
const PLATFORMS = Object.freeze(['Win64', 'Android']);
const CONFIGURATIONS = Object.freeze(['Development', 'DebugGame', 'Shipping']);
const MODES = Object.freeze(['auto', 'ubt', 'live_coding']);

export const BUILD_READ_ACTIONS = Object.freeze(['plan', 'check', 'diagnose_log']);

export const buildToolSchema = Object.freeze({
  type: 'object',
  properties: {
    action: { type: 'string', enum: [...ACTIONS], default: 'plan' },
    project: { type: 'string', description: 'Absolute path to the active local .uproject (required for plan, check, compile).' },
    session: { type: 'string', description: 'Optional Editor session id used to query or invoke Live Coding.' },
    target: { type: 'string', minLength: 1, maxLength: 128, description: 'Optional Unreal target name (auto-discovered from Source/*.Target.cs when omitted).' },
    platform: { type: 'string', enum: [...PLATFORMS], default: 'Win64' },
    configuration: { type: 'string', enum: [...CONFIGURATIONS], default: 'Development' },
    mode: { type: 'string', enum: [...MODES], default: 'auto' },
    headerChanged: { type: 'boolean', description: 'Set true when reflected headers (.h/UHT) changed; refuses Live Coding and requires UBT.' },
    skipStaticCheck: { type: 'boolean', description: 'Skip UE4.27 static C++ preflight before compile (default false).' },
    closeEditor: { type: 'boolean', description: 'Explicit opt-in to close a running Editor before running UBT for an Editor target (default false).' },
    reopenEditor: { type: 'boolean', description: 'Explicit opt-in to reopen the project Editor after UBT succeeds (default false).' },
    engineRoot: { type: 'string', description: 'Optional absolute UE4.27 engine root override.' },
    logPath: { type: 'string', description: 'Absolute build/cook/UAT/Gradle log file path (required for action=diagnose_log).' },
    timeoutMs: { type: 'integer', minimum: 5000, maximum: 1800000, default: 600000 },
  },
  required: ['action'],
  additionalProperties: false,
});

function isSafeString(value, max = 512) {
  return typeof value === 'string' && value.length > 0 && value.length <= max && !CONTROL_C0.test(value);
}

function isLocalAbsolutePath(value) {
  if (typeof value !== 'string' || !value.trim() || CONTROL_C0.test(value)) return false;
  if (process.platform === 'win32') return /^[a-z]:[\\/]/i.test(value) && !value.slice(2).includes(':');
  return path.isAbsolute(value);
}

async function safeEnginePath(p) {
  if (!isLocalAbsolutePath(p)) {
    throw Object.assign(new Error(`Invalid local path: ${p}`), { code: CODES.unsafePath });
  }
  let cursor = path.resolve(p);
  let canonical;
  for (;;) {
    const parent = path.dirname(cursor);
    let info;
    try { info = await fs.lstat(cursor); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (info) {
      if (info.isSymbolicLink()) {
        throw Object.assign(new Error(`Symbolic link or junction refused: ${cursor}`), { code: CODES.unsafePath });
      }
      if (parent !== cursor) {
        const actual = canonical ?? await fs.realpath(cursor);
        canonical = await fs.realpath(parent);
        const expected = path.join(canonical, path.basename(cursor));
        const comparable = v => process.platform === 'win32' ? path.normalize(v).toLowerCase() : path.normalize(v);
        if (comparable(actual) !== comparable(expected)) {
          throw Object.assign(new Error(`Symbolic link or junction refused: ${cursor}`), { code: CODES.unsafePath });
        }
      }
    } else canonical = undefined;
    if (parent === cursor) break;
    cursor = parent;
  }
}

export async function resolveBuildEngineRoot(args, deps = {}) {
  const registry = deps.registryEngine ?? defaultRegistryEngine;
  const projectData = JSON.parse(await fs.readFile(args.project, 'utf8'));
  const raw = args.engineRoot ?? await registry(String(projectData.EngineAssociation ?? ''));
  if (!raw) return { engineRoot: null, buildBat: null, error: null };
  if (!isLocalAbsolutePath(raw)) {
    return { engineRoot: null, buildBat: null, error: { code: CODES.unsafePath, message: `Engine root must be a local absolute drive path: ${raw}` } };
  }
  try {
    await safeEnginePath(raw);
  } catch (error) {
    return { engineRoot: null, buildBat: null, error: { code: error.code ?? CODES.unsafePath, message: error.message } };
  }
  let info;
  try { info = await fs.lstat(raw); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  if (info && !info.isDirectory()) {
    return { engineRoot: null, buildBat: null, error: { code: CODES.invalidEngine, message: `Engine root must be a directory: ${raw}` } };
  }
  const engineRoot = info ? await fs.realpath(raw) : raw;
  const buildBat = path.join(engineRoot, 'Engine', 'Build', 'BatchFiles', 'Build.bat');
  return { engineRoot, buildBat, error: null };
}

export function parseBuildParams(input) {
  const value = snapshot(input, 0, 'build params', 16);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('invalid build arguments');
  const allowed = new Set(Object.keys(buildToolSchema.properties));
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) throw new TypeError(`Unsupported build argument: ${key}`);
  }
  const action = value.action ?? 'plan';
  if (!ACTIONS.includes(action)) throw new TypeError('invalid build action');

  if (action === 'diagnose_log') {
    if (!isSafeString(value.logPath, 1024) || !isLocalAbsolutePath(value.logPath)) {
      throw new TypeError('diagnose_log requires an absolute logPath');
    }
    return { action, logPath: value.logPath };
  }

  if (!isSafeString(value.project, 1024) || !isLocalAbsolutePath(value.project) || path.extname(value.project).toLowerCase() !== '.uproject') {
    throw new TypeError('project must be an absolute .uproject path');
  }
  if (action === 'check') {
    return { action, project: value.project };
  }

  const platform = value.platform ?? 'Win64';
  const configuration = value.configuration ?? 'Development';
  const mode = value.mode ?? 'auto';
  if (!PLATFORMS.includes(platform)) throw new TypeError('invalid build platform');
  if (!CONFIGURATIONS.includes(configuration)) throw new TypeError('invalid build configuration');
  if (!MODES.includes(mode)) throw new TypeError('invalid build mode');
  if (mode === 'live_coding' && value.headerChanged === true) throw new TypeError('Reflected header changes require UBT. Choose the build mode explicitly.');

  if (value.target !== undefined && (!isSafeString(value.target, 128) || !/^[A-Za-z0-9_]+$/.test(value.target))) {
    throw new TypeError('invalid build target');
  }
  if (value.session !== undefined && !isSafeString(value.session, 128)) throw new TypeError('invalid build session');
  if (value.engineRoot !== undefined && (!isSafeString(value.engineRoot, 1024) || !isLocalAbsolutePath(value.engineRoot))) {
    throw new TypeError('engineRoot must be absolute');
  }
  for (const flag of ['headerChanged', 'skipStaticCheck', 'closeEditor', 'reopenEditor']) {
    if (value[flag] !== undefined && typeof value[flag] !== 'boolean') throw new TypeError(`${flag} must be boolean`);
  }
  const timeoutMs = value.timeoutMs ?? 600000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 5000 || timeoutMs > 1800000) throw new TypeError('invalid timeoutMs');

  return {
    action,
    project: value.project,
    session: value.session,
    target: value.target,
    platform,
    configuration,
    mode,
    headerChanged: value.headerChanged === true,
    skipStaticCheck: value.skipStaticCheck === true,
    closeEditor: value.closeEditor === true,
    reopenEditor: value.reopenEditor === true,
    engineRoot: value.engineRoot,
    timeoutMs,
  };
}

export async function discoverTargets(projectPath) {
  const sourceDir = path.join(path.dirname(projectPath), 'Source');
  let entries = [];
  try {
    entries = await fs.readdir(sourceDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const targets = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.Target.cs')) continue;
    const name = entry.name.slice(0, -'.Target.cs'.length);
    const content = await fs.readFile(path.join(sourceDir, entry.name), 'utf8').catch(() => '');
    const typeMatch = /TargetType\.([A-Za-z]+)/.exec(content);
    targets.push({ name, type: typeMatch ? typeMatch[1] : (name.endsWith('Editor') ? 'Editor' : 'Game') });
  }
  return targets.sort((a, b) => a.name.localeCompare(b.name));
}

async function defaultRegistryEngine(association) {
  if (!association || process.platform !== 'win32') return null;
  return registryEngine(association);
}

async function defaultFindEditorPids(projectPath) {
  if (process.platform !== 'win32') return [];
  const target = path.resolve(projectPath).toLowerCase();
  const pids = [];
  for (const { ProcessId, CommandLine } of await editors()) {
    if (!CommandLine || !Number.isInteger(ProcessId)) throw new Error('Cannot determine which project is open in UE4Editor');
    const args = CommandLine.match(/(?:[^\s"]+|"[^"]*")+/g) ?? [];
    if (args.some(arg => path.normalize(arg.replaceAll('"', '').replace(/^-project=/i, '')).toLowerCase() === target)) pids.push(ProcessId);
  }
  return pids;
}

async function defaultCloseEditor(pids, signal) {
  const script = [
    "$ErrorActionPreference='Stop'",
    `foreach ($id in @(${pids.join(',')})) {`,
    '  $editor = Get-Process -Id $id',
    `  if ($editor.ProcessName -ne 'UE4Editor' -or !$editor.CloseMainWindow() -or !$editor.WaitForExit(15000)) { throw 'Editor did not exit' }`,
    '}',
  ].join('\n');
  await exec('powershell.exe', encoded(script), { windowsHide: true, timeout: 20000, signal });
}

async function defaultRunProcess(lock, command, args, { cwd, timeoutMs, signal, logPath }) {
  // On Windows a killed PowerShell wrapper can exit with code 1 while UBT is still running.
  const finished = path.join(lock.owner, 'finished');
  const build = `$ErrorActionPreference='Stop'; & ${[command, ...args].map(psQuote).join(' ')}; exit $LASTEXITCODE`;
  // Start-Process -Wait covers the whole tree, including work that outlives Build.bat.
  const script = `$ErrorActionPreference='Stop'; $job = Start-Process -Wait -PassThru -NoNewWindow ` +
    `-FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList '${encoded(build).join(' ')}'; ` +
    `[IO.File]::Open(${psQuote(finished)}, 'CreateNew').Close(); exit $job.ExitCode`;
  const log = await fs.open(logPath, 'wx');
  try {
    signal?.throwIfAborted();
    const result = await new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', encoded(script), { cwd, signal, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
      lock.pending = Boolean(child.pid);
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('close', code => {
        clearTimeout(timer);
        resolve({ exitCode: timedOut ? 124 : code, timedOut });
      });
    });
    result.confirmed = await fs.unlink(finished).then(() => true, () => false);
    return result;
  } finally { await log.close(); }
}

export { assertLiveCodingReceipt } from './live-coding-receipt.mjs';

export async function runBuildTool(rawArgs, deps = {}, { signal } = {}) {
  const args = parseBuildParams(rawArgs);

  if (args.action === 'diagnose_log') {
    return { action: 'diagnose_log', ...diagnoseBuildLogFile(args.logPath) };
  }

  if (args.action === 'check') {
    return { action: 'check', ...checkUe427Project(args.project) };
  }

  if (args.action === 'plan') return runBuild(args, deps, signal);
  signal?.throwIfAborted();
  args.project = await fs.realpath(args.project);
  if (path.extname(args.project).toLowerCase() !== '.uproject') throw new TypeError('Expected a real .uproject file');
  return withBuildLock(args.project, lock => runBuild(args, deps, signal, lock));
}

async function runBuild(args, deps, signal, lock) {
  signal?.throwIfAborted();
  const ops = {
    registryEngine: deps.registryEngine ?? defaultRegistryEngine,
    findEditorPids: deps.findEditorPids ?? defaultFindEditorPids,
    closeEditor: deps.closeEditor ?? defaultCloseEditor,
    reopenEditor: deps.reopenEditor ?? ((engineRoot, project) => reopen({ engineRoot, project })),
    runProcess: deps.runProcess ?? defaultRunProcess.bind(null, lock),
    editorRequest: deps.editorRequest,
    logDir: deps.logDir ?? path.join(os.tmpdir(), 'ue427-build-logs'),
  };

  const resolvedEngine = await resolveBuildEngineRoot(args, deps);
  if (resolvedEngine.error) {
    return {
      action: args.action,
      ok: false,
      stage: 'preflight',
      route: 'blocked',
      errorCode: resolvedEngine.error.code,
      message: resolvedEngine.error.message,
    };
  }
  const { engineRoot, buildBat } = resolvedEngine;
  const targets = await discoverTargets(args.project);
  const projectBase = path.basename(args.project, path.extname(args.project));

  let selectedTarget = args.target;
  if (!selectedTarget) {
    const preferred = args.platform === 'Win64' && args.configuration !== 'Shipping'
      ? targets.find((t) => t.type === 'Editor') ?? targets[0]
      : targets.find((t) => t.type === 'Game') ?? targets[0];
    selectedTarget = preferred?.name ?? (args.configuration === 'Shipping' ? projectBase : `${projectBase}Editor`);
  }
  const targetMeta = targets.find((t) => t.name === selectedTarget) ?? {
    name: selectedTarget,
    type: selectedTarget.endsWith('Editor') ? 'Editor' : 'Game',
  };
  const isEditorTarget = targetMeta.type === 'Editor';

  let editorPids;
  try { editorPids = await ops.findEditorPids(args.project); }
  catch (error) {
    return { action: args.action, ok: false, stage: 'preflight', route: 'blocked', errorCode: CODES.processProbeFailed, message: error.message };
  }
  const editorRunning = editorPids.length > 0;

  const liveRequest = action => createRequest({ operation: 'live_coding', project: args.project, session: args.session, liveCoding: { action } });
  let liveCodingStatus = null;
  if (editorRunning && isEditorTarget && args.session) {
    // An explicitly selected session must still match before we can close its Editor.
    const live = (await ops.editorRequest?.(statusRequest(args.project, args.session), { signal }))?.report;
    if (!isCompatibleBridge(live) || live.session !== args.session) {
      return { action: args.action, ok: false, stage: 'preflight', route: 'blocked', errorCode: 'runtime_mismatch',
        message: 'Cannot verify the selected Editor session. No close or build was requested.' };
    }
    if (live.capabilities.includes(OPERATION_CAPABILITIES.live_coding)) {
      liveCodingStatus = (await ops.editorRequest(liveRequest('status'), { signal })).report;
    }
  }

  let route = 'ubt';
  let blockedReason = null;
  if (isEditorTarget && editorRunning) {
    if (liveCodingStatus?.compiling) {
      route = 'blocked';
      blockedReason = 'live_coding_in_progress';
    } else if (args.mode === 'ubt') {
      route = args.closeEditor ? 'ubt_after_close_editor' : 'blocked';
      if (!args.closeEditor) blockedReason = 'editor_running_requires_ubt';
    } else if (args.headerChanged) {
      route = args.closeEditor ? 'ubt_after_close_editor' : 'blocked';
      if (!args.closeEditor) blockedReason = 'header_change_requires_editor_restart';
    } else if (liveCodingStatus?.enabled_for_session && liveCodingStatus?.has_started && !liveCodingStatus?.pie_active) {
      if (liveCodingStatus.compile_supported === false) {
        route = 'blocked';
        blockedReason = 'live_coding_result_unavailable';
      } else {
        route = 'live_coding';
      }
    } else if (args.mode === 'live_coding') {
      route = 'blocked';
      blockedReason = liveCodingStatus?.pie_active ? 'live_coding_disabled_during_pie' : 'live_coding_unavailable';
    } else if (args.closeEditor) {
      route = 'ubt_after_close_editor';
    } else {
      route = 'blocked';
      blockedReason = 'live_coding_unavailable';
    }
  } else if (args.mode === 'live_coding') {
    route = 'blocked';
    blockedReason = 'live_coding_requires_running_editor_target';
  }

  const ubtArgs = [selectedTarget, args.platform, args.configuration, `-Project=${args.project}`, '-WaitMutex', '-FromMsBuild'];

  const plan = {
    project: args.project,
    engineRoot: engineRoot ?? null,
    targets,
    target: selectedTarget,
    targetType: targetMeta.type,
    platform: args.platform,
    configuration: args.configuration,
    editorRunning,
    editorPids,
    liveCoding: liveCodingStatus,
    route,
    blockedReason,
    hotReloadFallback: false,
    command: buildBat ? { executable: buildBat, args: ubtArgs, cwd: path.dirname(args.project) } : null,
  };

  if (args.action === 'plan') {
    return { action: 'plan', ...plan };
  }

  try {
    signal?.throwIfAborted();
    if (!args.skipStaticCheck) {
      const staticCheck = checkUe427Project(args.project);
      if (!staticCheck.ok) {
        return {
          action: 'compile',
          ok: false,
          stage: 'static_check',
          errorCode: 'static_check_failed',
          staticCheck,
          plan,
        };
      }
    }

    if (route === 'blocked') {
      return {
        action: 'compile',
        ok: false,
        stage: 'preflight',
        errorCode: blockedReason,
        hotReloadFallback: false,
        message: {
          live_coding_in_progress: 'Live Coding is still compiling. Check the original result before starting another build.',
          live_coding_result_unavailable: 'This bridge cannot report the Live Coding result. Close Editor and run UBT, or explicitly select UBT with closeEditor: true.',
        }[blockedReason] ?? 'Refused to run unsafe build while Editor is active. Enable Live Coding for .cpp edits or close Editor (or pass closeEditor: true) for UBT.',
        plan,
      };
    }

    if (route === 'live_coding') {
      const request = liveRequest('compile');
      lock.pending = true;
      const { report, receiptPath } = await ops.editorRequest(request, { signal });
      const complete = report?.action === 'compile' && report.compiling === false && report.invoked === true &&
        report.compile_supported !== false && ['success', 'failed'].includes(report.compile_result);
      const ok = complete && report.status === 'ok' && report.compile_result === 'success';
      lock.pending = !complete && report?.invoked !== false;
      return {
        action: 'compile',
        ok,
        ...(lock.pending && { errorCode: 'build_result_unknown' }),
        route: 'live_coding',
        stage: ok ? 'succeeded' : 'live_coding',
        hotReloadFallback: false,
        report,
        receiptPath,
        plan,
      };
    }

    if (!engineRoot || !buildBat) {
      return {
        action: 'compile',
        ok: false,
        stage: 'preflight',
        errorCode: CODES.engineNotFound,
        message: 'UE4.27 EngineAssociation not found; supply engineRoot.',
        plan,
      };
    }
    if (!deps.runProcess) {
      try {
        await safeEnginePath(engineRoot);
        const rootInfo = await fs.lstat(engineRoot);
        if (!rootInfo.isDirectory()) throw Object.assign(new Error(`Engine root must be a directory: ${engineRoot}`), { code: CODES.invalidEngine });
        await safeEnginePath(buildBat);
        const batInfo = await fs.lstat(buildBat);
        if (!batInfo.isFile()) throw Object.assign(new Error(`Build.bat is not a regular file: ${buildBat}`), { code: CODES.invalidEngine });
      } catch (error) {
        return {
          action: 'compile',
          ok: false,
          stage: 'preflight',
          errorCode: error.code === CODES.unsafePath ? CODES.unsafePath : CODES.invalidEngine,
          message: error.code === 'ENOENT' ? `Missing engine directory or Build.bat at ${buildBat}` : error.message,
          plan,
        };
      }
    }

    signal?.throwIfAborted();
    let closedEditor = false;
    if (route === 'ubt_after_close_editor') {
      try {
        const accepted = await ops.closeEditor(editorPids, signal);
        signal?.throwIfAborted();
        if (accepted === false || (await ops.findEditorPids(args.project)).length) throw new Error('Editor is still running');
        closedEditor = true;
      } catch (error) {
        signal?.throwIfAborted();
        return { action: 'compile', ok: false, stage: 'preflight', errorCode: CODES.editorBusy, message: error.message, plan };
      }
    }

    await fs.mkdir(ops.logDir, { recursive: true });
    const logPath = path.join(ops.logDir, `ue427-build-${randomUUID()}.log`);
    signal?.throwIfAborted();
    // Only the built-in launcher can tell a failed spawn from an interrupted wait.
    lock.pending = Boolean(deps.runProcess);
    const proc = await ops.runProcess(buildBat, ubtArgs, { cwd: path.dirname(args.project), timeoutMs: args.timeoutMs, signal, logPath });
    signal?.throwIfAborted();
    lock.pending = !!proc.timedOut || !Number.isInteger(proc.exitCode) || proc.confirmed === false;
    if (proc.output !== undefined) await fs.writeFile(logPath, proc.output, 'utf8');
    signal?.throwIfAborted();
    let parsed;
    try { parsed = diagnoseBuildLogFile(logPath, { exitCode: proc.exitCode }); }
    catch (error) {
      if (!lock.pending || error.code !== 'ENOENT') throw error;
      parsed = { logPath, exitCode: proc.exitCode };
    }
    if (lock.pending) {
      parsed.succeeded = false;
      parsed.stage = parsed.firstCausalError?.stage ?? 'unknown';
      parsed.errorCode = proc.timedOut ? CODES.timeout : 'build_result_unknown';
    }
    let reopenedEditor = false;
    if (parsed.succeeded && closedEditor && args.reopenEditor) {
      await ops.reopenEditor(engineRoot, args.project);
      reopenedEditor = true;
    }

    return {
      action: 'compile',
      ok: parsed.succeeded,
      route,
      timedOut: proc.timedOut,
      closedEditor,
      reopenedEditor,
      ...parsed,
      plan,
    };
  } catch (error) {
    if (route === 'live_coding') {
      const recovery = error?.recovery;
      if (error?.report?.invoked === false || recovery?.publication === 'not_published' ||
          (recovery?.outcome === 'rejected' && recovery.mayHaveModifiedAsset === false)) lock.pending = false;
    }
    throw error;
  }
}

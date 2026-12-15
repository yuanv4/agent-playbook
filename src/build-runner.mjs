import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { editors, encoded, psQuote, registryEngine, reopen } from './editor-process.mjs';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { snapshot } from './edit-operations.mjs';
import { CODES } from './errors.mjs';
import { checkUe427Project } from './ue427-static-check.mjs';
import { diagnoseBuildLogFile } from './build-diagnostics.mjs';
import { OPERATION_CAPABILITIES } from './contract/wire.mjs';
import { createRequest, statusRequest } from './request.mjs';
import { isCompatibleBridge } from './bridge-compatibility.js';

const exec = promisify(execFile);
const CONTROL_C0 = /[\x00-\x1f\x7f-\x9f]/;
const ACTIONS = Object.freeze(['plan', 'check', 'compile', 'diagnose_log']);
const PLATFORMS = Object.freeze(['Win64', 'Android']);
const CONFIGURATIONS = Object.freeze(['Development', 'DebugGame', 'Shipping']);
const MODES = Object.freeze(['auto', 'ubt', 'live_coding']);
const activeBuilds = new Set();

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
    if (!isSafeString(value.logPath, 1024) || !path.isAbsolute(value.logPath)) {
      throw new TypeError('diagnose_log requires an absolute logPath');
    }
    return { action, logPath: value.logPath };
  }

  if (!isSafeString(value.project, 1024) || !path.isAbsolute(value.project) || path.extname(value.project).toLowerCase() !== '.uproject') {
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

  if (value.target !== undefined && (!isSafeString(value.target, 128) || !/^[A-Za-z0-9_]+$/.test(value.target))) {
    throw new TypeError('invalid build target');
  }
  if (value.session !== undefined && !isSafeString(value.session, 128)) throw new TypeError('invalid build session');
  if (value.engineRoot !== undefined && (!isSafeString(value.engineRoot, 1024) || !path.isAbsolute(value.engineRoot))) {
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
  if (path.isAbsolute(association)) return association;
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

async function defaultRunProcess(command, args, { cwd, timeoutMs, signal, logPath }) {
  const script = `$ErrorActionPreference='Stop'; & ${[command, ...args].map(psQuote).join(' ')}; exit $LASTEXITCODE`;
  const log = await fs.open(logPath, 'wx');
  try {
    signal?.throwIfAborted();
    return await new Promise((resolve, reject) => {
      const child = spawn('powershell.exe', encoded(script), { cwd, signal, windowsHide: true, stdio: ['ignore', log.fd, log.fd] });
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill(); }, timeoutMs);
      child.once('error', reject);
      child.once('close', code => {
        clearTimeout(timer);
        resolve({ exitCode: timedOut ? 124 : (code ?? 1), timedOut });
      });
    });
  } finally { await log.close(); }
}

export function assertLiveCodingReceipt(value, request) {
  if (!value || typeof value !== 'object') throw new Error('invalid live coding receipt');
  if (value.action !== request.liveCoding?.action) throw new Error('live coding action mismatch');
  if (typeof value.available !== 'boolean' || typeof value.enabled_for_session !== 'boolean' || typeof value.has_started !== 'boolean' ||
      (Object.hasOwn(value, 'compile_supported') && typeof value.compile_supported !== 'boolean')) {
    throw new Error('invalid live coding status fields');
  }
}

export async function runBuildTool(rawArgs, deps = {}, { signal } = {}) {
  const args = parseBuildParams(rawArgs);

  if (args.action === 'diagnose_log') {
    return { action: 'diagnose_log', ...diagnoseBuildLogFile(args.logPath) };
  }

  if (args.action === 'check') {
    return { action: 'check', ...checkUe427Project(args.project) };
  }

  const ops = {
    registryEngine: deps.registryEngine ?? defaultRegistryEngine,
    findEditorPids: deps.findEditorPids ?? defaultFindEditorPids,
    closeEditor: deps.closeEditor ?? defaultCloseEditor,
    reopenEditor: deps.reopenEditor ?? ((engineRoot, project) => reopen({ engineRoot, project })),
    runProcess: deps.runProcess ?? defaultRunProcess,
    editorRequest: deps.editorRequest,
    logDir: deps.logDir ?? path.join(os.tmpdir(), 'ue427-build-logs'),
  };

  const projectData = JSON.parse(await fs.readFile(args.project, 'utf8'));
  const engineRoot = args.engineRoot ?? await ops.registryEngine(String(projectData.EngineAssociation ?? ''));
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
  if (editorRunning && isEditorTarget && args.session && typeof ops.editorRequest === 'function') {
    try {
      const live = (await ops.editorRequest(statusRequest(args.project, args.session), { signal })).report;
      if (isCompatibleBridge(live) && live.session === args.session && live.capabilities.includes(OPERATION_CAPABILITIES.live_coding)) {
        liveCodingStatus = (await ops.editorRequest(liveRequest('status'), { signal })).report;
      }
    } catch {
      signal?.throwIfAborted();
      liveCodingStatus = null;
    }
  }

  let route = 'ubt';
  let blockedReason = null;
  if (isEditorTarget && editorRunning) {
    if (args.mode === 'ubt') {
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

  const buildBat = engineRoot ? path.join(engineRoot, 'Engine', 'Build', 'BatchFiles', 'Build.bat') : null;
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

  const lockKey = path.resolve(args.project).toLowerCase();
  if (activeBuilds.has(lockKey)) {
    return { action: 'compile', ok: false, errorCode: 'build_in_progress', message: 'A build is already running for this project.', plan };
  }

  activeBuilds.add(lockKey);
  try {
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
        message: blockedReason === 'live_coding_result_unavailable'
          ? 'This bridge cannot report the Live Coding result. Close Editor and run UBT, or explicitly select UBT with closeEditor: true.'
          : 'Refused to run unsafe build while Editor is active. Enable Live Coding for .cpp edits or close Editor (or pass closeEditor: true) for UBT.',
        plan,
      };
    }

    if (route === 'live_coding') {
      const lcRes = await ops.editorRequest(liveRequest('compile'), { signal });
      const ok = lcRes.report?.status === 'ok';
      return {
        action: 'compile',
        ok,
        route: 'live_coding',
        stage: ok ? 'succeeded' : 'live_coding',
        hotReloadFallback: false,
        report: lcRes.report,
        receiptPath: lcRes.receiptPath,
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
    const proc = await ops.runProcess(buildBat, ubtArgs, { cwd: path.dirname(args.project), timeoutMs: args.timeoutMs, signal, logPath });
    if (proc.output !== undefined) await fs.writeFile(logPath, proc.output, 'utf8');
    signal?.throwIfAborted();
    const parsed = diagnoseBuildLogFile(logPath, { exitCode: proc.exitCode });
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
  } finally {
    activeBuilds.delete(lockKey);
  }
}

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPERATION_CAPABILITIES, BASE_CAPABILITIES, BUILD_ID } from '../src/contract/wire.mjs';
import { run } from '../src/cli/run.mjs';

export function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ue427-命令 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const project = join(dir, '模拟工程.uproject').replaceAll('\\', '/');
  writeFileSync(project, '{}');
  const disk = { outcome: 'checked', installed: 'current_unverified', pluginEnabled: true, editorCount: 1, conflicts: [] };
  const ready = { status: 'ready', build_id: BUILD_ID, project, session: 's', capabilities: [...BASE_CAPABILITIES, 'cpp_query_v1', ...Object.values(OPERATION_CAPABILITIES)] };
  const calls = [], phases = [];
  const deps = {
    manageBridge(args) { calls.push(args.action); return disk; },
    editorRequest(request) {
      calls.push(request.operation);
      const report = request.operation === 'status' ? ready : { status: 'ok', session: 's', project, request_id: 'r' };
      return { report, receiptPath: 'simulated.json', elapsedMs: 1 };
    },
    confirm({ phase }) { phases.push(phase); return true; },
  };
  async function cli(argv, status = 0, extra) {
    const input = join(dir, 'input.json');
    if (extra) writeFileSync(input, JSON.stringify(extra));
    const args = [...argv, '--project', project, ...(extra ? ['--input', input] : [])];
    const { json, exitCode } = await run(args, deps);
    assert.equal(exitCode, status, `${args.join(' ')} ${json.slice(0, 500)}`);
    return JSON.parse(json);
  }
  return { project, dir, disk, ready, deps, calls, phases, cli };
}

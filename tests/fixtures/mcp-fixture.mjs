import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OPERATION_CAPABILITIES, BASE_CAPABILITIES, BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { callTool } from '../../tools/ue427/mcp/ue427/run.mjs';

export function fixture(t, defaults) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-工具 ')));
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
  async function invoke(name, args, status = 'ok', options) {
    const { json, category } = await callTool(name, { project, ...args }, { root: dir, ...defaults, ...deps, ...options });
    assert.equal(category, status, `${name} ${json.slice(0, 500)}`);
    const body = JSON.parse(json);
    assert.equal(body.ok, status === 'ok');
    return body;
  }
  return { project, dir, disk, ready, deps, calls, phases, invoke };
}

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkModuleBoundaries } from './module-boundaries.mjs';
import { checkUe427CppDirectory, checkUe427ModuleBoundaries } from '../src/build/ue427-static-check.mjs';
import { BUILD_ID } from '../src/contract/wire.mjs';
import { MCP_TOOL_ANNOTATIONS, OPERATIONS } from '../src/contract/operations.mjs';
import { toolDefinitions } from '../src/core/index.js';
import { contents, readCatalog, recipes } from '../src/reading/registry.mjs';
import { toolDefinitions as mcpToolDefinitions } from '../mcp/ue427/run.mjs';

const ueRoot = fileURLToPath(new URL('../', import.meta.url));
export const EXPECTED_MCP_TOOL_ANNOTATIONS = MCP_TOOL_ANNOTATIONS;

const SKIPPED_DIRS = new Set(['node_modules', '.git', 'dist', '.pnpm-store', 'Binaries', 'Intermediate', 'Saved']);

function walk(dir, pred, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, pred, out);
    else if (pred(full)) out.push(full);
  }
  return out;
}

export function checkUe427Invariants() {
  const errors = [];
  const check = (cond, msg) => { if (!cond) errors.push(msg); };

  // 1. UE4.27 C++ invariants: *.generated.h last #include, no UE5-only APIs, FGCObject implements AddReferencedObjects
  const cppCheck = checkUe427CppDirectory(join(ueRoot, 'native'), { baseDir: ueRoot });
  check(cppCheck.checkedFiles > 0, 'tools/ue427/native/ must contain C++ source files');
  for (const issue of cppCheck.issues) check(false, issue.message);

  // 2. Runtime .uplugin module must not depend on Editor-only modules in .Build.cs
  const modCheck = checkUe427ModuleBoundaries(join(ueRoot, 'native'), { baseDir: ueRoot, allowEditorGuards: false });
  for (const issue of modCheck.issues) check(false, issue.message);

  // 3. Standalone entry points must not depend on host adapters. Offline recipes also exclude the Editor.
  const modules = directory => walk(join(ueRoot, directory), p => /\.[cm]?[jt]s$/.test(p))
    .map(file => relative(ueRoot, file).replaceAll('\\', '/'));
  errors.push(...checkModuleBoundaries({
    standalone: [...modules('src/core'), ...modules('src/build'), 'mcp/server.mjs'],
    offline: [...modules('src/reading'), 'src/performance-evidence.mjs', 'src/asset-inventory.mjs', 'mcp/ue427/offline.mjs'],
  }, file => readFileSync(join(ueRoot, file), 'utf8')));

  // 4. Tool schema & fail-closed boundaries (single source of truth in src/core/tools.js & registry.mjs)
  const expectedTools = [
    ['ue427_search', 'read'],
    ['ue427_read', 'read'],
    ['ue427_inspect_runtime', 'read'],
    ['ue427_edit', 'write'],
    ['ue427_play', 'write'],
    ['ue427_python', 'write'],
    ['ue427_bridge', 'write'],
    ['ue427_build', 'write'],
  ];
  check(toolDefinitions.length === expectedTools.length, `expected ${expectedTools.length} tools, got ${toolDefinitions.length}`);
  for (const [name, effect] of expectedTools) {
    const def = toolDefinitions.find(t => t.name === name);
    check(Boolean(def), `missing tool definition: ${name}`);
    if (def) {
      check(def.effect === effect, `${name}: expected effect=${effect}, got ${def.effect}`);
      check(def.parameters?.additionalProperties === false, `${name}: parameters.additionalProperties must be false`);
    }
  }
  const bridgeDef = toolDefinitions.find(t => t.name === 'ue427_bridge');
  const expectedBridgeActions = ['status', 'preflight', 'check', 'verify', 'prepare', 'deploy'];
  const actualBridgeActions = bridgeDef?.parameters?.properties?.action?.enum ?? [];
  const buildDef = toolDefinitions.find(t => t.name === 'ue427_build');
  const expectedBuildActions = ['plan', 'check', 'compile', 'diagnose_log'];
  const actualBuildActions = buildDef?.parameters?.properties?.action?.enum ?? [];
  check(
    expectedBuildActions.length === actualBuildActions.length && expectedBuildActions.every(a => actualBuildActions.includes(a)),
    `ue427_build action enum mismatch: ${JSON.stringify(actualBuildActions)}`
  );
  check(
    expectedBridgeActions.length === actualBridgeActions.length && expectedBridgeActions.every(a => actualBridgeActions.includes(a)),
    `ue427_bridge action enum mismatch: ${JSON.stringify(actualBridgeActions)}`
  );
  for (const disabledId of ['registry', 'registry.discovery', 'registry.subpaths', 'static_mesh']) {
    check(typeof contents[disabledId]?.disabled === 'string' && contents[disabledId].disabled.length > 0, `${disabledId} must remain fail-closed disabled`);
  }
  const editDef = toolDefinitions.find(t => t.name === 'ue427_edit');
  check(/binary32/i.test(editDef?.description ?? '') && /compil/i.test(editDef?.description ?? ''), 'ue427_edit description must document compile-before-CDO and exact raw binary32 float CAS rule');
  const catalog = readCatalog();
  check(Object.keys(catalog.recipes ?? recipes).length >= Object.keys(recipes).length, 'readCatalog must expose all recipes');

  // 4b. MCP 16-tool risk split, exact R/D/I/O annotations snapshot, and no server-side elicitation gate
  const expectedMcpTools = Object.keys(EXPECTED_MCP_TOOL_ANNOTATIONS);
  check(mcpToolDefinitions.length === expectedMcpTools.length, `expected ${expectedMcpTools.length} MCP tools, got ${mcpToolDefinitions.length}`);
  const mcpByName = new Map(mcpToolDefinitions.map(t => [t.name, t]));
  for (const [name, expectedAnn] of Object.entries(EXPECTED_MCP_TOOL_ANNOTATIONS)) {
    const def = mcpByName.get(name);
    check(Boolean(def), `missing MCP tool definition: ${name}`);
    if (!def) continue;
    const annActual = def.annotations;
    for (const field of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
      check(annActual?.[field] === expectedAnn[field], `${name}: annotations.${field} expected ${expectedAnn[field]}, got ${JSON.stringify(annActual?.[field])}`);
    }
  }
  const mcpEdit = mcpByName.get('ue427_edit');
  check(!mcpEdit?.parameters?.properties?.action?.enum?.includes('save') && !mcpEdit?.parameters?.properties?.action?.enum?.includes('native'), 'MCP ue427_edit must exclude save and native');
  check(!Object.hasOwn(mcpEdit?.parameters?.properties ?? {}, 'packages') && !Object.hasOwn(mcpEdit?.parameters?.properties ?? {}, 'actionCandidate'), 'MCP ue427_edit must exclude packages and actionCandidate');
  const mcpBridge = mcpByName.get('ue427_bridge');
  check(!mcpBridge?.parameters?.properties?.action?.enum?.includes('prepare') && !mcpBridge?.parameters?.properties?.action?.enum?.includes('deploy'), 'MCP ue427_bridge must exclude prepare and deploy');
  check(!Object.hasOwn(mcpBridge?.parameters?.properties ?? {}, 'closeEditor') && !Object.hasOwn(mcpBridge?.parameters?.properties ?? {}, 'reopenEditor'), 'MCP ue427_bridge must exclude closeEditor and reopenEditor');
  check(!Object.hasOwn(mcpByName.get('ue427_bridge_maintain')?.parameters?.properties ?? {}, 'closeEditor'), 'MCP ue427_bridge_maintain must exclude closeEditor');
  check(!mcpByName.get('ue427_build')?.parameters?.properties?.action?.enum?.includes('compile'), 'MCP ue427_build must exclude compile');
  check(!mcpByName.get('ue427_search')?.parameters?.properties?.action?.enum?.includes('graph'), 'MCP ue427_search must exclude graph');
  check(!mcpByName.get('ue427_inspect_runtime')?.parameters?.properties?.action?.enum?.includes('screenshot'), 'MCP ue427_inspect_runtime must exclude screenshot');
  const mcpPlayActions = mcpByName.get('ue427_play')?.parameters?.properties?.action?.enum ?? [];
  for (const forbidden of ['pie_status', 'automation_list', 'automation_status', 'native']) {
    check(!mcpPlayActions.includes(forbidden), `MCP ue427_play must exclude ${forbidden}`);
  }
  check(!Object.hasOwn(mcpByName.get('ue427_read')?.parameters?.properties ?? {}, 'queryCandidate'), 'MCP ue427_read must exclude queryCandidate');
  check(!existsSync(join(ueRoot, 'mcp/ue427/confirmation.mjs')), 'tools/ue427/mcp/ue427/confirmation.mjs must remain removed');
  for (const file of walk(join(ueRoot, 'mcp'), p => /\.[cm]?js$/.test(p))) {
    check(!/elicitation\/create|UE427_QUERY_DIALOG/.test(readFileSync(file, 'utf8')), `${relative(ueRoot, file).replaceAll('\\', '/')}: forbidden server-side elicitation reference`);
  }

  // 4c. Operation registry integrity: layers, effects, viewOnly/annotation alignment, and core service.run dispatch parity.
  const validLayers = new Set(['core', 'adapter', 'bridge_substep']);
  const readEffects = new Set(['offline', 'read', 'disk', 'local_read']);
  const sideEffects = new Set(['load', 'write_memory', 'write_disk', 'control', 'exec']);
  const validWireOps = new Set([
    'status', 'query', 'ops_reload', 'inspect_runtime', 'play_control', 'search_assets',
    'read_blueprint_structure', 'read_data_structure', 'read_material_structure', 'discover_blueprint_graph',
    'create_blueprint', 'blueprint_batch', 'data_batch', 'material_batch', 'actor_batch', 'save_packages',
    'exec_python', 'live_coding', 'native_action',
  ]);
  const coreIndexSrc = readFileSync(join(ueRoot, 'src/core/index.js'), 'utf8');
  const runBodyMatch = /async function run\([\s\S]*?\n  \}/.exec(coreIndexSrc);
  check(Boolean(runBodyMatch), 'src/core/index.js: missing async function run()');
  const strippedRunBody = runBodyMatch
    ? runBodyMatch[0].replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
    : '';
  const coreRunCases = new Set([...strippedRunBody.matchAll(/case '([a-z0-9._]+)':/g)].map(m => m[1]));
  const coveredTools = new Set();
  for (const [opId, spec] of Object.entries(OPERATIONS)) {
    check(spec.opId === opId, `OPERATIONS[${opId}].opId mismatch`);
    check(mcpByName.has(spec.mcpTool), `OPERATIONS[${opId}] references unknown MCP tool ${spec.mcpTool}`);
    check(validLayers.has(spec.layer), `OPERATIONS[${opId}] has invalid layer ${JSON.stringify(spec.layer)}`);
    check(readEffects.has(spec.effect) || sideEffects.has(spec.effect), `OPERATIONS[${opId}] has invalid effect ${JSON.stringify(spec.effect)}`);
    check(typeof spec.viewOnly === 'boolean', `OPERATIONS[${opId}].viewOnly must be boolean`);
    check(spec.wireOperation === null || validWireOps.has(spec.wireOperation), `OPERATIONS[${opId}] has invalid wireOperation ${JSON.stringify(spec.wireOperation)}`);
    const ann = EXPECTED_MCP_TOOL_ANNOTATIONS[spec.mcpTool];
    if (ann?.readOnlyHint === true) {
      check(spec.viewOnly === true && readEffects.has(spec.effect), `OPERATIONS[${opId}] on read-only tool ${spec.mcpTool} must be viewOnly with a read/offline effect`);
    } else if (ann?.readOnlyHint === false) {
      check(sideEffects.has(spec.effect), `OPERATIONS[${opId}] on side-effect tool ${spec.mcpTool} must declare a side-effect category`);
      if (opId === 'native.query') {
        check(spec.viewOnly === true, 'OPERATIONS[native.query] must explicitly set viewOnly: true');
      } else {
        check(spec.viewOnly === false, `OPERATIONS[${opId}] on side-effect tool ${spec.mcpTool} must set viewOnly: false`);
      }
    }
    if (spec.layer === 'core') {
      check(coreRunCases.has(opId), `OPERATIONS[${opId}] declares layer='core' but is missing from src/core/index.js run()`);
    } else {
      check(!coreRunCases.has(opId), `OPERATIONS[${opId}] declares layer='${spec.layer}' but is dispatched in src/core/index.js run()`);
    }
    coveredTools.add(spec.mcpTool);
  }
  for (const dispatched of coreRunCases) {
    check(Object.hasOwn(OPERATIONS, dispatched) && OPERATIONS[dispatched].layer === 'core', `src/core/index.js run() dispatches unregistered or non-core opId ${dispatched}`);
  }
  for (const name of expectedMcpTools) {
    check(coveredTools.has(name), `MCP tool ${name} has no registered operation in src/contract/operations.mjs`);
  }

  // 4d. Mechanical doc-parity check: required docs must exist and list each of the 16 tools exactly once with matching R/D/I/O.
  const formatRdio = a => `${a.readOnlyHint}/${a.destructiveHint}/${a.idempotentHint}/${a.openWorldHint}`;
  const repoRoot = resolve(ueRoot, '../..');
  const highImpact = new Set(['ue427_save', 'ue427_compile', 'ue427_bridge_maintain', 'ue427_native', 'ue427_python']);
  check(expectedMcpTools.length === 16 && expectedMcpTools.filter(t => EXPECTED_MCP_TOOL_ANNOTATIONS[t].readOnlyHint).length === 7,
    'Expected 16 tools with 7 read-only and 9 side-effect annotations');
  for (const name of highImpact) check(EXPECTED_MCP_TOOL_ANNOTATIONS[name]?.readOnlyHint === false, `${name} must require approval`);
  const hostGuide = join(ueRoot, 'docs/mcp.md');
  for (const docPath of [hostGuide, join(repoRoot, 'skills/altair-mode/references/ue427/mcp-guide.md')]) {
    const relDoc = relative(repoRoot, docPath).replaceAll('\\', '/');
    check(existsSync(docPath), `required doc missing for ToolAnnotations parity: ${relDoc}`);
    if (!existsSync(docPath)) continue;
    const docText = readFileSync(docPath, 'utf8');
    const seen = new Map();
    const rowRe = /^\| *`(ue427_[a-z_]+)` *\| *`([^`\r\n]+)` *\|([^\r\n]*)$/gm;
    for (const m of docText.matchAll(rowRe)) {
      const [, toolName, rdio, policy] = m;
      check(!seen.has(toolName), `${relDoc}: duplicate ToolAnnotations table row for ${toolName}`);
      seen.set(toolName, rdio);
      check(Object.hasOwn(EXPECTED_MCP_TOOL_ANNOTATIONS, toolName), `${relDoc}: unknown tool ${toolName} in ToolAnnotations table`);
      if (Object.hasOwn(EXPECTED_MCP_TOOL_ANNOTATIONS, toolName)) {
        const annotations = EXPECTED_MCP_TOOL_ANNOTATIONS[toolName];
        const expectedRdio = formatRdio(annotations);
        check(rdio === expectedRdio, `${relDoc}: ToolAnnotations mismatch for ${toolName} (got ${rdio}, expected ${expectedRdio})`);
        const columns = policy.split('|').map(cell => cell.trim().replace(/^始终 /, '').replace(/（宿主配置）$/, ''));
        if (docPath === hostGuide) {
          check(columns.shift() === (annotations.readOnlyHint ? 'Allow' : 'Ask'), `${relDoc}: strict approval mismatch for ${toolName}`);
        }
        check(columns[0] === (highImpact.has(toolName) ? 'Ask' : 'Allow'), `${relDoc}: personal approval mismatch for ${toolName}`);
      }
    }
    for (const toolName of expectedMcpTools) {
      check(seen.has(toolName), `${relDoc}: missing ToolAnnotations table row for ${toolName}`);
    }
  }
  // 5. Native plugin version parity with wire BUILD_ID
  const bridgeUplugin = JSON.parse(readFileSync(join(ueRoot, 'native/UE427EditorBridge/UE427EditorBridge.uplugin'), 'utf8'));
  check(BUILD_ID.includes(bridgeUplugin.VersionName), `BUILD_ID (${BUILD_ID}) must include UE427EditorBridge VersionName (${bridgeUplugin.VersionName})`);

  // 6. UE workspace package must not require DSH, and legacy mcp/package.json must be removed.
  const uePkg = JSON.parse(readFileSync(join(ueRoot, 'package.json'), 'utf8'));
  const allDeps = Object.keys({ ...uePkg.dependencies, ...uePkg.peerDependencies, ...uePkg.devDependencies });
  check(!uePkg.dsh && !uePkg.engines?.dsh && !allDeps.some(name => name.startsWith('@deepseek-ai/')), 'tools/ue427 requires DSH');
  check(!existsSync(join(ueRoot, 'mcp/package.json')), 'tools/ue427/mcp/package.json must remain removed');

  // 7. Scoped legacy UE skill name check under UE docs & MCP.
  const legacySkillName = /\bue427-(mcp|bridge|develop|system-change|diagnose|build-package)\b/;
  for (const dir of ['docs', 'mcp']) {
    for (const path of walk(join(ueRoot, dir), () => true)) {
      const rel = relative(ueRoot, path).replaceAll('\\', '/');
      const source = readFileSync(path, 'utf8');
      check(!legacySkillName.test(rel) && !legacySkillName.test(source), `${rel}: legacy UE skill name`);
    }
  }

  // 8. Performance evidence must retain aggregate floating-point overflow guard
  const perfSrc = readFileSync(join(ueRoot, 'src/performance-evidence.mjs'), 'utf8');
  check(/Number\.isFinite\s*\(\s*duration\s*\)/.test(perfSrc), 'src/performance-evidence.mjs: missing Number.isFinite(duration) overflow guard');

  return {
    errors,
    checkedFiles: cppCheck.checkedFiles,
    coreTools: toolDefinitions.length,
    mcpTools: mcpToolDefinitions.length,
  };
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  const result = checkUe427Invariants();
  if (result.errors.length > 0) {
    console.error('UE4.27 invariant check failed:\n' + result.errors.map(e => '  - ' + e).join('\n'));
    process.exit(1);
  }
  console.log(`PASS: ue427-invariants (${result.checkedFiles} C++ files, ${result.coreTools} core tools, ${result.mcpTools} MCP tools checked)`);
}

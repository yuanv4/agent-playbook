import { validateBuiltinPlaybooks } from '../workflows/ue427/scripts/check-playbooks.mjs';
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkModuleBoundaries } from './module-boundaries.mjs';
import { getFirstPartySkills, groupSkillModelInvocable, parseSkillMarkdown, parseWorkflow, workflowGroups } from '../skills/catalog.mjs';
import { toolDefinitions } from '../tools/ue427/src/core/index.js';
import { toolDefinitions as mcpToolDefinitions } from '../tools/ue427/mcp/ue427/run.mjs';
import { contents, recipes, readCatalog } from '../tools/ue427/src/reading/registry.mjs';
import { BUILD_ID } from '../tools/ue427/src/contract/wire.mjs';
import { checkUe427CppDirectory, checkUe427ModuleBoundaries } from '../tools/ue427/src/build/ue427-static-check.mjs';
import { DEFAULT_LOCK_PATH, extractReadmeExternalSkills, loadUpstreamSkillsLock } from './upstream-skills.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

function walk(dir, pred, out = []) {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.git' || ['dist', '.pnpm-store', 'build'].includes(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, pred, out);
    else if (pred(full)) out.push(full);
  }
  return out;
}

// 1. UE4.27 C++ invariants: *.generated.h last #include, no UE5-only APIs, FGCObject implements AddReferencedObjects
const cppCheck = checkUe427CppDirectory(join(root, 'tools/ue427/native'), { baseDir: root });
check(cppCheck.checkedFiles > 0, 'tools/ue427/native/ must contain C++ source files');
for (const issue of cppCheck.issues) check(false, issue.message);

// 2. Runtime .uplugin module must not depend on Editor-only modules in .Build.cs
const modCheck = checkUe427ModuleBoundaries(join(root, 'tools/ue427/native'), { baseDir: root, allowEditorGuards: false });
for (const issue of modCheck.issues) check(false, issue.message);

// 3. Standalone entry points must not depend on host adapters. Offline recipes also exclude the Editor.
const modules = directory => walk(join(root, directory), p => /\.[cm]?[jt]s$/.test(p))
  .map(file => relative(root, file).replaceAll('\\', '/'));
errors.push(...checkModuleBoundaries({
  standalone: [...modules('tools/ue427/src/core'), 'tools/ue427/mcp/server.mjs', 'skills/catalog.mjs'],
  offline: [...modules('tools/ue427/src/reading'), 'tools/ue427/src/performance-evidence.mjs', 'tools/ue427/src/asset-inventory.mjs', 'tools/ue427/mcp/ue427/offline.mjs'],
}, file => readFileSync(join(root, file), 'utf8')));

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

// 4b. MCP 16-tool risk split, annotations, and no server-side elicitation gate
const mcpReadOnlyTools = ['ue427_read', 'ue427_search', 'ue427_inspect_runtime', 'ue427_bridge', 'ue427_build', 'ue427_lookup', 'ue427_performance'];
const mcpSideEffectTools = ['ue427_load', 'ue427_screenshot', 'ue427_edit', 'ue427_save', 'ue427_play', 'ue427_compile', 'ue427_bridge_maintain', 'ue427_native', 'ue427_python'];
const expectedMcpTools = [...mcpReadOnlyTools, ...mcpSideEffectTools];
check(mcpToolDefinitions.length === expectedMcpTools.length, `expected ${expectedMcpTools.length} MCP tools, got ${mcpToolDefinitions.length}`);
const mcpByName = new Map(mcpToolDefinitions.map(t => [t.name, t]));
for (const name of expectedMcpTools) {
  const def = mcpByName.get(name);
  check(Boolean(def), `missing MCP tool definition: ${name}`);
  if (!def) continue;
  const ann = def.annotations;
  for (const field of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
    check(typeof ann?.[field] === 'boolean', `${name}: annotations.${field} must be boolean`);
  }
  if (mcpReadOnlyTools.includes(name)) {
    check(ann?.readOnlyHint === true && ann?.destructiveHint === false, `${name}: read-only MCP tool must set readOnlyHint=true and destructiveHint=false`);
  } else {
    check(ann?.readOnlyHint === false, `${name}: side-effect MCP tool must set readOnlyHint=false`);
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
check(!existsSync(join(root, 'tools/ue427/mcp/ue427/confirmation.mjs')), 'tools/ue427/mcp/ue427/confirmation.mjs must remain removed');
for (const file of walk(join(root, 'tools/ue427/mcp'), p => /\.[cm]?js$/.test(p))) {
  check(!/elicitation\/create|UE427_QUERY_DIALOG/.test(readFileSync(file, 'utf8')), `${relative(root, file).replaceAll('\\', '/')}: forbidden server-side elicitation reference`);
}

// 5. Native plugin version parity with wire BUILD_ID
const bridgeUplugin = JSON.parse(readFileSync(join(root, 'tools/ue427/native/UE427EditorBridge/UE427EditorBridge.uplugin'), 'utf8'));
check(BUILD_ID.includes(bridgeUplugin.VersionName), `BUILD_ID (${BUILD_ID}) must include UE427EditorBridge VersionName (${bridgeUplugin.VersionName})`);

// 6. Standalone packages must not require DSH.
const manifest = dir => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
for (const dir of ['.', 'skills', 'tools/ue427/mcp']) {
  const pkg = manifest(dir);
  const allDeps = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies });
  check(!pkg.dsh && !pkg.engines?.dsh && !allDeps.some(name => name.startsWith('@deepseek-ai/')), `${dir} requires DSH`);
}

// 7. Remaining Markdown docs: no broken local links, no nonexistent npm scripts, no raw JSON parsing anti-patterns, and skill self-containment
const scripts = manifest('.').scripts;
const mdFiles = walk(root, p => p.endsWith('.md')).filter(p => !relative(root, p).replace(/\\/g, '/').includes('/evals/'));
for (const mdFile of mdFiles) {
  const rel = relative(root, mdFile).replace(/\\/g, '/');
  const text = readFileSync(mdFile, 'utf8');
  const withoutCodeBlocks = text.replace(/```[\s\S]*?```/g, '');
  const skillMatch = /^(skills|workflows)\/([^/]+)\//.exec(rel);
  const skillDir = skillMatch ? resolve(root, skillMatch[1], skillMatch[2]) : null;
  for (const [, rawTarget] of withoutCodeBlocks.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const target = rawTarget.trim().replace(/^<|>$/g, '').split('#')[0].trim();
    if (!target || /^(?:https?:|mailto:)/i.test(target)) continue;
    const resolved = resolve(dirname(mdFile), target);
    check(existsSync(resolved), `${rel}: broken markdown link -> ${rawTarget}`);
    if (skillDir) {
      check(resolved === skillDir || resolved.startsWith(skillDir + sep), `${rel}: skill link escapes skill directory -> ${rawTarget}`);
    }
  }
  for (const [, scriptName] of text.matchAll(/\bnpm run ([a-zA-Z0-9:_-]+)/g)) {
    check(Object.hasOwn(scripts ?? {}, scriptName), `${rel}: references unknown npm script "${scriptName}"`);
  }
  check(!/ConvertFrom-Json|JSON\.parse\(await readFile/.test(text), `${rel}: contains forbidden raw receipt parsing anti-pattern`);
}

// 8. Performance evidence must retain aggregate floating-point overflow guard
const perfSrc = readFileSync(join(root, 'tools/ue427/src/performance-evidence.mjs'), 'utf8');
check(/Number\.isFinite\s*\(\s*duration\s*\)/.test(perfSrc), 'src/performance-evidence.mjs: missing Number.isFinite(duration) overflow guard');

// 9. Independent subscriptions, dual-root parity, playbook integrity and invocation policy.
const skillFiles = mdFiles.filter(p => p.endsWith('SKILL.md'));
const firstParty = getFirstPartySkills();
const expected = firstParty.map(s => s.name);
const seenFirstParty = new Set();
for (const entry of firstParty) {
  check(!seenFirstParty.has(entry.name), `duplicate first-party skill name: ${entry.name}`);
  seenFirstParty.add(entry.name);
  check(existsSync(join(root, entry.skillFile)), 'missing skill: ' + entry.skillFile);
}
for (const sourceRoot of ['skills', 'workflows']) {
  const actualInRoot = readdirSync(join(root, sourceRoot), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
  const expectedInRoot = firstParty.filter(s => s.root === sourceRoot).map(s => s.name).sort();
  check(JSON.stringify(actualInRoot) === JSON.stringify(expectedInRoot), `${sourceRoot}/: expected ${expectedInRoot}, got ${actualInRoot}`);
}
try { validateBuiltinPlaybooks(join(root, 'workflows/ue427')); }
catch (error) { errors.push(error.message); }
for (const dir of ['skills', 'workflows', 'tools']) {
  for (const path of walk(join(root, dir), () => true)) {
    const rel = relative(root, path).replaceAll('\\', '/');
    if (/^workflows\/[^/]+\/(playbooks|procedures)\/.*\.md$/.test(rel)) {
      check(statSync(path).size <= 8192, rel + ': exceeds 8192 bytes');
    }
    // The published package name playbook-ue427-mcp is a separate identifier.
    const legacy = /\bue427-(mcp|bridge|develop|system-change|diagnose|build-package)\b/;
    const source = readFileSync(path, 'utf8');
    if (/^workflows\/[^/]+\/playbooks\/.*\.md$/.test(rel)) {
      check(!/`\.\.\/[a-z0-9-]+\/SKILL\.md`/.test(source), rel + ': playbook must not hardcode one-level ../<name>/SKILL.md sibling path');
    }
    const content = rel === 'tools/ue427/mcp/package.json' ? source.replace('"name": "playbook-ue427-mcp"', '') : source;
    check(!legacy.test(rel) && !legacy.test(content), rel + ': legacy UE skill name');
  }
}
for (const skillFile of skillFiles) {
  const rel = relative(root, skillFile).replace(/\\/g, '/');
  const bytes = statSync(skillFile).size;
  check(bytes <= 8192, `${rel}: exceeds 8192 byte conciseness cap (${bytes} bytes)`);
  const text = readFileSync(skillFile, 'utf8');
  const parts = rel.split('/');
  const name = parts.at(-2);
  const inSourceRoot = parts.length === 3 && (parts[0] === 'skills' || parts[0] === 'workflows');
  const group = inSourceRoot
    ? Object.values(workflowGroups).find(g => g.root === parts[0] && g.names.includes(name))
    : undefined;
  const parsed = inSourceRoot ? group && parseWorkflow(text, name, group) : parseSkillMarkdown(text);
  check(Boolean(parsed), `${rel}: invalid skill, metadata or invocation policy`);
  if (parsed) {
    check(parsed.frontmatter.description.length <= 500, `${rel}: description exceeds 500 chars`);
    if (group && !groupSkillModelInvocable(group, name)) {
      const openaiYaml = join(dirname(skillFile), 'agents/openai.yaml');
      check(existsSync(openaiYaml) && /allow_implicit_invocation:\s*false/.test(readFileSync(openaiYaml, 'utf8')), `${rel}: manual skill must commit agents/openai.yaml with allow_implicit_invocation: false`);
    }
  }
  check(!/^whenToUse\s*:/m.test(text.split(/^---\s*$/m)[1] ?? ''), `${rel}: deprecated whenToUse frontmatter key`);
}

// 10. Upstream external skills lockfile matches skills/README.md index and stays disjoint from first-party skills.
try {
  const upstreamLock = loadUpstreamSkillsLock(DEFAULT_LOCK_PATH, expected);
  const lockSkillNames = upstreamLock.sources.flatMap(source => source.skills.map(skill => skill.name)).sort();
  const readmeSkillNames = extractReadmeExternalSkills(readFileSync(join(root, 'skills/README.md'), 'utf8'));
  check(
    JSON.stringify(readmeSkillNames) === JSON.stringify(lockSkillNames),
    `skills/upstream-skills.json mismatch with skills/README.md (lock: ${lockSkillNames.join(', ')}; readme: ${readmeSkillNames.join(', ')})`
  );
} catch (error) {
  errors.push(error.message);
}

if (errors.length > 0) {
  console.error('Invariant lint failed:\n' + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log(`PASS: lint-invariants (${cppCheck.checkedFiles} C++ files, ${toolDefinitions.length} tools, ${mdFiles.length} docs, ${skillFiles.length} skills checked)`);

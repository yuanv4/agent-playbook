import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { agentSkills, agentUeSkills, allSkills, manualSkills, skillFile } from './fixtures/bundled-skills.mjs';
import { runNode } from './subprocess.mjs';
import { ue427StandaloneFiles } from '../skills/catalog.mjs';

const script = 'skills/export.mjs';
const root = resolve(import.meta.dirname, '..');
const general = 'skills/pstack';
const ue = 'skills/ue427';
const reference = 'docs/workflows/ue427-reference.md';
const performance = 'src/performance-evidence.mjs';
const guide = 'docs/mcp.md';
const appendix = 'ue427-diagnose/references/performance.md';

const mcpResources = ['skills/ue427-mcp', performance, ...ue427StandaloneFiles];
function fixture(t, resources = [general, ue, guide, reference, performance, ...ue427StandaloneFiles]) {
  const cwd = mkdtempSync(join(tmpdir(), 'playbook-skills-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const pkg = join(cwd, '解包 目录');
  for (const file of [script, 'skills/catalog.mjs', 'skills/package.json', 'LICENSE', ...resources]) {
    cpSync(join(root, file), join(pkg, file), { recursive: true });
  }
  const run = (...args) => runNode([join(pkg, script), ...args], { cwd, env: { ELECTRON_RUN_AS_NODE: '1' } });
  return { cwd, pkg, run };
}

function checkLinks(output) {
  for (const path of readdirSync(output, { recursive: true })) {
    const file = join(output, path);
    assert.ok(!lstatSync(file).isSymbolicLink(), path);
    if (!path.endsWith('.md')) continue;
    for (const [, href] of readFileSync(file, 'utf8').matchAll(/\]\(<?([^)>]+)>?\)/g)) {
      const url = new URL(href, pathToFileURL(file));
      if (url.protocol !== 'file:') continue;
      const target = fileURLToPath(url);
      assert.ok(target.startsWith(output + sep) && lstatSync(target).isFile(), `${path} -> ${href}`);
    }
  }
}

test('four isolated project exports preserve complete skills, UE backlinks and manual invocation', t => {
  const { cwd, run } = fixture(t, [general, ue, guide, reference, ...mcpResources]);
  for (const host of ['codex', 'claude', 'antigravity', 'dsh']) {
    const dest = `工作流 ${host}`;
    const child = run(host, dest);
    assert.equal(child.status, 0, child.stderr);
    const output = join(cwd, dest);
    const skills = join(output, host === 'claude' ? '.claude' : '.agents', 'skills');
    const expected = host === 'dsh' ? allSkills : agentSkills;
    assert.deepEqual(readdirSync(skills).sort(), expected);
    if (host !== 'dsh') {
      assert.deepEqual(readdirSync(join(skills, 'ue427-mcp')), ['SKILL.md']);
    }
    const entries = readdirSync(skills, { recursive: true }).filter(file => file.endsWith('SKILL.md'));
    assert.equal(entries.length, expected.length);
    for (const name of allSkills) {
      const source = join(root, skillFile(name));
      const skill = join(skills, name, 'SKILL.md');
      assert.deepEqual(readFileSync(skill), readFileSync(source));
      const manual = manualSkills.includes(name);
      assert.equal(/^disable-model-invocation: true$/m.test(readFileSync(skill, 'utf8')), manual);
      const policy = join(skills, name, 'agents/openai.yaml');
      if (host === 'codex' && manual) {
        assert.equal(readFileSync(policy, 'utf8'), 'policy:\n  allow_implicit_invocation: false\n');
      } else assert.ok(!existsSync(policy), policy);
    }
    assert.deepEqual(readFileSync(join(skills, appendix)), readFileSync(join(root, ue, appendix)));
    assert.ok(!existsSync(join(output, 'skills')), 'backlinks must point to discovered skills without extra copies');
    assert.match(readFileSync(join(output, reference), 'utf8'), /skills\/ue427-develop\/SKILL.md/);
    for (const file of ['LICENSE', guide, performance, ...ue427StandaloneFiles]) {
      assert.deepEqual(readFileSync(join(output, file)), readFileSync(join(root, file)));
    }
    assert.match(readFileSync(join(output, 'SOURCES.md'), 'utf8'), /backnotprop\/pstack\/tree\/[a-f0-9]{40}/);
    checkLinks(output);
  }
});

test('a single group needs only its own sources and referenced files', t => {
  for (const [group, resources, expected] of [['general', [general], manualSkills], ['ue427', [ue, guide, reference, ...mcpResources], agentUeSkills]]) {
    const { cwd, run } = fixture(t, resources);
    const output = join(cwd, '导出');
    const child = run('codex', output, group);
    assert.equal(child.status, 0, child.stderr);
    assert.deepEqual(readdirSync(join(output, '.agents/skills')).sort(), expected);
    for (const dir of ['docs', 'src']) assert.equal(existsSync(join(output, dir)), group === 'ue427');
    if (group === 'ue427') {
      const probe = runNode(['--input-type=module', '-e', `import { analyzePerformanceEvidence } from './${performance}'`],
        { cwd: output, env: { ELECTRON_RUN_AS_NODE: '1' } });
      assert.equal(probe.status, 0, probe.stderr);
    }
    checkLinks(output);
  }
});

test('bundled providers and standalone exports reject changes to the invocation policy', async t => {
  const { pkg, run } = fixture(t);
  const adapter = 'adapters/dsh/dsh-skills.mjs';
  cpSync(join(root, adapter), join(pkg, adapter));
  const { createWorkflowSkillProvider, createUe427SkillProvider } = await import(pathToFileURL(join(pkg, adapter)));
  const manual = createWorkflowSkillProvider();
  const editor = createUe427SkillProvider();
  for (const [provider, group, name, flags] of [
    [manual, 'general', 'how', ''],
    [editor, 'ue427', 'ue427-bridge', 'disable-model-invocation: true\n'],
  ]) {
    const candidate = (await provider.list()).find(item => item.name === name);
    assert.ok(candidate);
    writeFileSync(join(pkg, skillFile(name)), `---\nname: ${name}\ndescription: test\n${flags}---\nbody`);
    const child = run('dsh', group, group);
    assert.equal(child.status, 1);
    assert.match(child.stderr, new RegExp(name));
    assert.equal(await provider.get(candidate), undefined);
    assert.ok(!(await provider.list()).some(item => item.name === name));
  }
  mkdirSync(join(pkg, ue, 'why'));
  writeFileSync(join(pkg, ue, 'why/SKILL.md'), '---\nname: why\ndescription: test\n---\nbody');
  assert.equal(await editor.get({ name: 'why' }), undefined);
  assert.ok(!(await editor.list()).some(item => item.name === 'why'));
});

test('reject invalid arguments and never merge into an existing export', t => {
  const { cwd, run } = fixture(t);
  const dest = join(cwd, 'export');
  for (const args of [['unknown', dest], ['codex'], ['dsh', dest, 'other'], ['claude', dest, 'all', 'extra']]) {
    assert.notEqual(run(...args).status, 0);
    assert.ok(!existsSync(dest));
  }
  const initial = run('dsh', dest, 'all');
  assert.equal(initial.status, 0, initial.stderr);
  writeFileSync(join(dest, 'LICENSE'), 'keep');
  assert.notEqual(run('claude', dest).status, 0);
  assert.equal(readFileSync(join(dest, 'LICENSE'), 'utf8'), 'keep');
  assert.ok(!existsSync(join(dest, '.claude')));
  const link = join(cwd, 'redirect');
  symlinkSync(dest, link, 'junction');
  assert.notEqual(run('codex', join(link, 'unexpected')).status, 0);
  assert.ok(!existsSync(join(dest, 'unexpected')));
});

test('reject incomplete or unsafe sources before writing anything', t => {
  const cases = [
    pkg => cpSync(join(pkg, general, 'how'), join(pkg, ue, 'how'), { recursive: true }),
    pkg => cpSync(join(pkg, skillFile('why')), join(pkg, skillFile('how'))),
    pkg => cpSync(join(pkg, skillFile('how')), join(pkg, general, 'how/sub/SKILL.md')),
    pkg => appendFileSync(join(pkg, skillFile('how')), '\n[missing](broken.md)'),
    pkg => appendFileSync(join(pkg, skillFile('how')), '\n[escape](../../../../outside.md)'),
    (pkg, cwd) => symlinkSync(cwd, join(pkg, general, 'how/external'), 'junction'),
    pkg => writeFileSync(join(pkg, skillFile('how')), '---\nname: how\ndescription: test\n---\nmissing restriction'),
    pkg => writeFileSync(join(pkg, skillFile('how')), '---\nname: how\ndescription: test\nmetadata:\n  disable-model-invocation: true\n---\nbody'),
    pkg => writeFileSync(join(pkg, skillFile('how')), '---\ndescription: test\ndisable-model-invocation: true\n---\nmissing name'),
  ];
  for (const mutate of cases) {
    const { cwd, pkg, run } = fixture(t);
    writeFileSync(join(cwd, 'outside.md'), 'outside');
    mutate(pkg, cwd);
    const dest = join(cwd, 'export');
    const child = run('dsh', dest);
    assert.notEqual(child.status, 0, mutate.toString());
    assert.ok(child.stderr.trim());
    assert.ok(!existsSync(dest));
  }
  const { cwd, run } = fixture(t, [ue, reference]);
  assert.notEqual(run('dsh', 'incomplete', 'ue427').status, 0);
  assert.ok(!existsSync(join(cwd, 'incomplete')));
});

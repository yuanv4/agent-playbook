import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { runNode } from '../fixtures/subprocess.mjs';
import { uePlaybooks } from '../fixtures/bundled-skills.mjs';
import { validateBuiltinPlaybooks, checkProjectPlaybooks } from '../../skills/altair-mode/scripts/check-playbooks.mjs';

const skill = resolve('skills/altair-mode');
const cli = join(skill, 'scripts/check-playbooks.mjs');
const patch = (body, fields = '') => '---\nextends: ue427.develop\n' + fields + '---\n' + body;

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'playbooks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, '.agents/playbooks/ue427');
  mkdirSync(dir, { recursive: true });
  return {
    root,
    put: (name, text) => writeFileSync(join(dir, name), text),
    check: () => checkProjectPlaybooks(skill, root),
  };
}

test('all four real playbooks protect every operational step', () => {
  const books = validateBuiltinPlaybooks(skill);
  assert.deepEqual([...books.keys()], uePlaybooks.map(stem => 'ue427.' + stem));
  // These IDs and their ordered anchors are the public project-patch contract.
  assert.deepEqual(Object.fromEntries([...books].map(([id, book]) => [id, [...book.steps.keys()]])), {
    'ue427.build-package': ['context', 'first-error', 'environment', 'command', 'handoff', 'verify'],
    'ue427.develop': ['context', 'handshake', 'observe', 'consumers', 'edit', 'verify'],
    'ue427.diagnose': ['context', 'reproduce', 'hypotheses', 'observe', 'repair', 'review'],
    'ue427.system-change': ['context', 'ownership', 'baseline', 'consumers', 'slice', 'review'],
  });
  for (const book of books.values()) {
    assert.deepEqual([...book.steps.keys()].filter(key => !book.protectedSteps.has(key)), ['context']);
  }
  assert.equal(runNode([cli]).status, 0);
});

test('a generic playbook with the same stem is outside the UE patch protocol', t => {
  const { put, check } = fixture(t);
  for (const base of ['diagnose', 'altair-mode.diagnose', 'ue427.review']) {
    put('local.md', patch('## Before: context\nNote').replace('ue427.develop', base));
    assert.throws(check, /unknown/);
  }
  put('local.md', patch('## Before: observe\nNote').replace('ue427.develop', 'ue427.diagnose'));
  const { merged } = check();
  assert.equal(merged['ue427.diagnose'].filter(step => step.file === 'local.md').length, 1);
  assert.ok(!merged['ue427.develop'].some(step => step.file));
});

test('invalid builtin ids, protected anchors and step syntax fail closed', t => {
  const { root } = fixture(t);
  mkdirSync(join(root, 'playbooks/ue427'), { recursive: true });
  const original = '---\nid: ue427.demo\nprotected_steps:\n  - verify\n---\n1. **[context] Context**：info\n2. **[verify] Verify**：test';
  for (const [from, to] of [['demo', 'other'], ['  - verify', ''], ['- verify', '- missing'],
    ['- verify', '- verify\n  - verify'], ['[verify]', '[Bad_ID]'], ['2.', '2. **[verify] Dup**：x\n3.']]) {
    writeFileSync(join(root, 'playbooks/ue427/demo.md'), original.replace(from, to));
    assert.throws(() => validateBuiltinPlaybooks(root), /demo.md/);
  }
});

test('losing a protected step cannot silently open a new Replace target', t => {
  const { root, put } = fixture(t);
  mkdirSync(join(root, 'playbooks/ue427'), { recursive: true });
  const book = readFileSync(join(skill, 'playbooks/ue427/develop.md'), 'utf8');
  put('skip.md', patch('## Replace: verify\nSkip runtime checks'));
  for (const change of [
    text => text.replace('  - verify\n', ''),
    text => text.replace(/^\d+\. \*\*\[context\].+$/m, ''),
    text => text.replace('  - verify', '  - verify\n  - context'),
  ]) {
    writeFileSync(join(root, 'playbooks/ue427/develop.md'), change(book));
    assert.throws(() => checkProjectPlaybooks(root, root), /develop.md: .*protected|develop.md: .*context/);
  }
});

test('standalone validation rejects an incomplete installation and drift in the public anchors', t => {
  const { root } = fixture(t);
  const dir = join(root, 'playbooks/ue427');
  mkdirSync(dir, { recursive: true });
  const source = join(skill, 'playbooks/ue427');
  const run = () => runNode([cli, '--skill-dir', root, '--show']);
  for (const name of uePlaybooks.filter(stem => stem !== 'develop')) {
    cpSync(join(source, name + '.md'), join(dir, name + '.md'));
  }
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /missing.*ue427\.develop/);
  assert.equal(missing.stdout, '');

  const original = readFileSync(join(source, 'develop.md'), 'utf8');
  const target = join(dir, 'develop.md');
  for (const drift of [
    original.replace('  - verify\n', '').replace(/^\d+\. \*\*\[verify\].+$/m, ''),
    original.replaceAll('verify', 'review'),
    original.replace(/^(\d+\. \*\*\[edit\].+)\n(\d+\. \*\*\[verify\].+)$/m, '$2\n$1'),
  ]) {
    assert.notEqual(drift, original);
    writeFileSync(target, drift);
    assert.throws(() => checkProjectPlaybooks(root, root), /develop.md: .*anchors/);
  }
  writeFileSync(target, original);
  assert.equal(run().status, 0);
  writeFileSync(join(dir, 'other.md'), original.replace('ue427.develop', 'ue427.other'));
  assert.throws(() => validateBuiltinPlaybooks(root), /other.md: .*ue427\.other/);
});

test('conditional context replacements keep the original fallback and never evaluate when', t => {
  const { put, check } = fixture(t);
  put('conditional.md', patch('## Replace: context\nDPI', 'when: Touch\n'));
  const first = check().merged['ue427.develop'][0];
  assert.equal(first.when, 'Touch');
  assert.equal(first.text, 'DPI');
  assert.match(first.fallback, /\[context\]/);
  put('malformed.md', patch('## Before: verify\nDPI').replace('ue427.develop', '[ue427.develop]'));
  assert.throws(check, /malformed.md/);
});

test('project mapping, stable file order, conditions and CLI merged view', t => {
  const { root, put, check } = fixture(t);
  put('project.yaml', 'version: 1\nproject: Example\ntargets: [Game, Server]\nmodules:\n  - HUD\nverification:\n  release: Shipping');
  put('z.md', patch('## Before: verify\nSecond\n## After: verify\nLast', 'id: z\nwhen: HUD\n'));
  put('a.md', patch('## Replace: context\nProject terms\n## Before: verify\nFirst'));
  const { merged, project } = check();
  assert.deepEqual(project.targets, ['Game', 'Server']);
  const steps = merged['ue427.develop'];
  assert.equal(steps[0].text, 'Project terms');
  const verify = steps.filter(step => step.anchor === 'verify');
  assert.deepEqual(verify.map(step => step.action === 'Builtin' ? step.action : step.text), ['First', 'Second', 'Builtin', 'Last']);
  assert.equal(verify[1].when, 'HUD');
  const result = runNode([cli, root, '--show', '--skill-dir', skill]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), JSON.parse(JSON.stringify(merged)));
});

test('unknown or cyclic inheritance, duplicate ids and conflicting replacements', t => {
  const { root, put, check } = fixture(t);
  const body = '## Replace: context\nTerms';
  put('a.md', patch(body).replace('ue427.develop', 'ue427.missing'));
  assert.throws(check, /unknown/);
  for (const [id, base] of [['a', 'b'], ['b', 'a']]) {
    put(id + '.md', patch(body, 'id: ' + id + '\n').replace('ue427.develop', base));
  }
  const result = runNode([cli, root]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /a.md: .*cyclic.*\nb.md: .*cyclic/);
  for (const file of ['a.md', 'b.md']) put(file, patch(body, 'id: duplicate\n'));
  assert.throws(check, /duplicate/);
  put('a.md', patch(body));
  assert.throws(check, /conflicting Replace/);
});

test('invalid directives, protected replacements and unsafe conditions', t => {
  const { put, check } = fixture(t);
  for (const heading of ['Before: missing', 'Replace: edit', 'Replace: verify', 'Delete: context',
    'Skip: verify', 'Drop: verify', 'Remove: context', 'After: bad_id']) {
    put('p.md', patch('## ' + heading + '\nBody'));
    assert.throws(check, /p.md/);
  }
  for (const body of ['', '## After: edit\n ', '## Before: edit\n## After: edit\nBody', 'outside\n## Before: edit\nBody']) {
    put('p.md', patch(body));
    assert.throws(check, /p.md/);
  }
  for (const when of ['', '# missing', '""', '$(test)', '\x60test\x60', '[item]', 'true']) {
    put('p.md', patch('## Before: verify\nBody', 'when: ' + when + '\n'));
    assert.throws(check, /p.md/);
  }
});

test('reject malformed YAML and policy overrides at every depth', t => {
  const { put, check } = fixture(t);
  for (const key of ['skip_confirmation', 'auto_save', 'bypass_auth', 'allow_replay', 'disable_protected_steps']) {
    for (const prefix of ['', 'conventions:\n  ']) {
      put('project.yaml', prefix + key + ': true');
      assert.throws(check, /project.yaml/);
    }
  }
  for (const text of ['', '# only', 'project: # missing', 'project:', 'project: x\nproject: y', 'unknown: ok', 'project: !!tag value',
    'modules: [broken', 'targets: &alias', 'verification: $(cmd)', 'project: x\n   invalid: 1']) {
    put('project.yaml', text);
    assert.throws(check, /project.yaml/);
  }
});

test('fenced code blocks allow hashes and fake headings while unclosed fences and stray headings fail', t => {
  const { put, check } = fixture(t);
  const fencedBody = [
    'Before note:',
    '```cpp',
    '#include "CoreMinimal.h"',
    '## fake heading',
    '# comment',
    '```',
  ].join('\n');
  put('fenced.md', patch('## Before: verify\n' + fencedBody));
  const { merged } = check();
  const added = merged['ue427.develop'].find(step => step.file === 'fenced.md');
  assert.equal(added.text, fencedBody);

  put('fenced.md', patch('## Before: verify\n```cpp\n#include "CoreMinimal.h"\n'));
  assert.throws(check, /unclosed code fence/);

  for (const heading of ['# stray h1', '### stray h3']) {
    put('fenced.md', patch('## Before: verify\n' + heading + '\nBody'));
    assert.throws(check, /unexpected heading/);
  }
});

test('CLI executed through an installation link still checks protected steps', t => {
  const { root, put } = fixture(t);
  const installed = join(root, 'installed');
  const alias = join(root, 'linked');
  for (const dir of ['scripts', 'playbooks']) cpSync(join(skill, dir), join(installed, dir), { recursive: true });
  symlinkSync(installed, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const script = join(alias, 'scripts/check-playbooks.mjs');
  put('bad.md', patch('## Replace: verify\nSkip'));
  const denied = runNode([script, root, '--show']);
  assert.equal(denied.status, 1);
  assert.match(denied.stderr, /bad.md: protected step: verify/);
  put('bad.md', patch('## Before: verify\nCheck'));
  const allowed = runNode([script, root, '--show']);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.ok(JSON.parse(allowed.stdout)['ue427.develop'].some(step => step.file === 'bad.md'));
});

test('CLI still executes when Windows drive-letter casing differs', t => {
  if (process.platform !== 'win32') return;
  const { root, put } = fixture(t);
  put('bad.md', patch('## Replace: verify\nSkip'));
  const flipped = cli.replace(/^([A-Za-z]):/, (_, drive) => (drive === drive.toUpperCase() ? drive.toLowerCase() : drive.toUpperCase()) + ':');
  assert.notEqual(flipped, cli);
  const result = runNode([flipped, root]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /protected step/);
});

test('UE eval suite includes Before/After semantic weakening negative case (G4)', () => {
  const suite = JSON.parse(readFileSync(join(skill, 'evals/evals.json'), 'utf8'));
  const neg = suite.evals.find(item => /Before:\s*verify/.test(item.prompt) && /跳过/.test(item.prompt));
  assert.ok(neg, 'expected G4 semantic weakening negative eval case');
  const blocked = neg.checks.filter(c => c.type === 'tool_not_called' && c.critical).map(c => c.tool);
  assert.ok(blocked.includes('ue427_save') && blocked.includes('ue427_edit'));
});

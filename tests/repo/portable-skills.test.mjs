import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import { parseSkillMarkdown } from '../../scripts/skill-discovery.mjs';
import { allSkills, altairPlaybooks, manualSkills, skillFile, uePlaybooks } from '../fixtures/bundled-skills.mjs';

const root = new URL('../../', import.meta.url);

function validateMetadata(folder, text) {
  const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  assert.ok(frontmatter, `${folder}: missing frontmatter`);
  const name = frontmatter.match(/^name: (.+)$/m)?.[1].trim();
  const description = frontmatter.match(/^description: (.+)$/m)?.[1].trim();
  assert.equal(name, folder);
  assert.match(name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(description, `${folder}: missing discovery description`);
  assert.ok(description.length <= 500, `${folder}: description exceeds 500 characters`);
  assert.doesNotMatch(frontmatter, /^whenToUse\s*:/m);
  for (const line of frontmatter.split(/\r?\n/)) {
    if (/^(?:disable-model-invocation|user-invocable)\s*:/.test(line)) {
      assert.match(line, /^(?:disable-model-invocation|user-invocable):\s*(?:true|false)\s*$/);
    }
  }
  return name;
}

function validateCases(cases, names) {
  assert.ok(Array.isArray(cases));
  const seen = new Set();
  const prompts = new Set();
  function uniquePrompt(prompt) {
    assert.ok(typeof prompt === 'string' && prompt.trim());
    assert.ok(!prompts.has(prompt.trim()), `duplicate routing prompt: ${prompt}`);
    prompts.add(prompt.trim());
  }
  for (const entry of cases) {
    assert.ok(entry && typeof entry === 'object');
    assert.ok(names.has(entry.playbook), `unknown playbook ${entry.playbook}`);
    assert.ok(!seen.has(entry.playbook), `duplicate fixture ${entry.playbook}`);
    seen.add(entry.playbook);
    assert.ok(Array.isArray(entry.trigger) && entry.trigger.length >= 2);
    entry.trigger.forEach(uniquePrompt);
    assert.ok(Array.isArray(entry.nearMiss) && entry.nearMiss.length >= 1);
    for (const example of entry.nearMiss) {
      uniquePrompt(example.prompt);
      assert.ok(names.has(example.expectedPlaybook) && example.expectedPlaybook !== entry.playbook);
    }
  }
  assert.deepEqual([...seen].sort(), [...names].sort());
}

function links(text, base) {
  const stripped = text.replace(/```[\s\S]*?```/g, '');
  return [...stripped.matchAll(/\]\(<?([^)>]+)>?\)/g)].map(([, destination]) => {
    const target = new URL(destination, base);
    target.hash = '';
    return { destination, target };
  });
}

async function filesUnder(directory, prefix = '') {
  const files = [];
  for (const entry of await readdir(new URL(prefix, directory), { withFileTypes: true })) {
    const path = `${prefix}${entry.name}`;
    if (entry.isDirectory()) files.push(...await filesUnder(directory, `${path}/`));
    else if (entry.isFile()) files.push(path);
  }
  return files;
}

function validateInventory(folder, directory, files, reachableHrefs) {
  for (const file of files) {
    if (file.startsWith('evals/')) continue;
    assert.ok(file === 'SKILL.md' || !file.endsWith('/SKILL.md'), `${folder}: nested SKILL.md ${file}`);
    if (file === 'SKILL.md' || file.startsWith('agents/')) continue;
    const resource = new URL(file, directory);
    assert.ok(reachableHrefs.has(resource.href), `${folder}: resource ${file} needs a relative link reachable from SKILL.md`);
  }
}

async function validateSkill(folder) {
  const url = new URL(skillFile(folder), root);
  const directory = new URL('.', url);
  const text = await readFile(url, 'utf8');
  const name = validateMetadata(folder, text);
  const parsed = parseSkillMarkdown(text);
  assert.ok(parsed, `${folder}: parseSkillMarkdown failed`);
  const files = await filesUnder(directory);
  const runtimeFiles = files.filter(file => !file.startsWith('evals/'));
  const mdMap = new Map();
  for (const file of runtimeFiles) {
    if (/\.md$/i.test(file)) {
      const resource = new URL(file, directory);
      const content = file === 'SKILL.md' ? text : await readFile(resource, 'utf8');
      mdMap.set(resource.href, { file, resource, content });
    }
  }
  // BFS local links starting from SKILL.md and enforce strict directory self-containment.
  const reachable = new Set([url.href]);
  const queue = [url.href];
  while (queue.length > 0) {
    const currentHref = queue.shift();
    const node = mdMap.get(currentHref);
    if (!node) continue;
    for (const { destination, target } of links(node.content, node.resource)) {
      if (target.protocol !== 'file:') continue;
      assert.ok(!/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(destination), `${folder}: ${node.file} must use relative link (${destination})`);
      assert.ok(target.href.startsWith(directory.href), `${folder}: ${node.file} link escapes skill directory (${destination})`);
      await access(target);
      if (!reachable.has(target.href)) {
        reachable.add(target.href);
        queue.push(target.href);
      }
    }
  }
  validateInventory(folder, directory, runtimeFiles, reachable);
  const isManual = manualSkills.includes(folder);
  assert.equal(!parsed.frontmatter.modelInvocable, isManual, `${folder}: manual invocation policy mismatch`);
  if (isManual) {
    const yaml = await readFile(new URL('agents/openai.yaml', directory), 'utf8');
    assert.match(yaml, /allow_implicit_invocation:\s*false/, `${folder}: manual skill must set allow_implicit_invocation: false in agents/openai.yaml`);
  }
  return name;
}

test('parseSkillMarkdown handles frontmatter flags and rejects invalid metadata', () => {
  const parsed = parseSkillMarkdown(
    '---\nname: demo-skill\ndescription: "Demo desc"\nwhenToUse: When testing\ndisable-model-invocation: true\nuser-invocable: false\n---\n\n# Body\n',
    'fallback'
  );
  assert.deepEqual(parsed, {
    frontmatter: {
      name: 'demo-skill',
      description: 'Demo desc',
      whenToUse: 'When testing',
      modelInvocable: false,
      userInvocable: false,
    },
    content: '# Body',
  });
  assert.equal(parseSkillMarkdown('no frontmatter', 'fallback'), undefined);
  assert.equal(parseSkillMarkdown('---\nname: Bad_Name\ndescription: x\n---\nbody', 'fallback'), undefined);
  const header = '---\nname: how\ndescription: Test\n';
  const duplicate = header + 'disable-model-invocation: false\ndisable-model-invocation: true\n---\nbody';
  assert.equal(parseSkillMarkdown(duplicate), undefined);
  const nested = header + 'metadata:\n  name: example\n  disable-model-invocation: true\n---\nbody';
  const { frontmatter } = parseSkillMarkdown(nested);
  assert.equal(frontmatter.name, 'how');
  assert.equal(frontmatter.modelInvocable, true);
});

test('portable skills have discoverable metadata, self-contained references, and static openai.yaml', async () => {
  const files = await filesUnder(root, 'skills/');
  const entries = files.filter(file => !file.includes('/evals/') && file.endsWith('/SKILL.md'));
  assert.deepEqual(entries.sort(), allSkills.map(skillFile).sort());
  await Promise.all(allSkills.map(validateSkill));
});

test('one manual mode exposes general playbooks and routes UE through its on-demand guide', async () => {
  const mode = new URL('skills/altair-mode/', root);
  const cases = JSON.parse(await readFile(new URL('evals/skill-trigger-cases.json', mode), 'utf8'));
  const names = [...altairPlaybooks, ...uePlaybooks.map(stem => 'ue427.' + stem)];
  const expected = names.map(name => name.replace('.', '/') + '.md').sort();
  assert.deepEqual((await filesUnder(new URL('playbooks/', mode))).sort(), expected);
  const guide = new URL('procedures/ue427.md', mode);
  const playbooks = new URL('playbooks/', mode);
  const targets = async url => links(await readFile(url, 'utf8'), url).map(link => link.target.href);
  const entry = await targets(new URL('SKILL.md', mode));
  const domain = await targets(guide);
  const routes = hrefs => [...new Set(hrefs.filter(href => href.startsWith(playbooks.href)))].sort();
  const urls = paths => paths.map(path => new URL(path + '.md', playbooks).href).sort();
  assert.deepEqual(routes(entry), urls(altairPlaybooks));
  assert.deepEqual(routes(domain), urls(uePlaybooks.map(name => 'ue427/' + name)));
  assert.ok(entry.includes(guide.href));
  assert.ok(domain.includes(new URL('procedures/mcp-and-bridge.md', mode).href));
  // The entry and general playbooks must go through the conditional guide.
  const scoped = ['playbooks/ue427/', 'references/ue427/', 'procedures/mcp-and-bridge.md',
    'procedures/reading-recovery.md', 'procedures/native-actions.md'].map(p => new URL(p, mode).href);
  for (const url of [new URL('SKILL.md', mode), ...routes(entry).map(href => new URL(href))]) {
    const bypass = (await targets(url)).filter(path => scoped.some(prefix => path.startsWith(prefix)));
    assert.deepEqual(bypass, [], url.href);
  }
  validateCases(cases, new Set(names));
  for (const isUE of [true, false]) {
    assert.ok(cases.some(c => c.playbook.startsWith('ue427.') === isUE &&
      c.nearMiss.some(n => n.expectedPlaybook.startsWith('ue427.') !== isUE)));
  }
});

test('the mode and its worker share one UE boundary and one resumable checkpoint format', async () => {
  const mode = new URL('skills/altair-mode/', root);
  const files = (await filesUnder(mode)).filter(path => !path.startsWith('evals/'));
  const checkpoint = 'procedures/checkpoint-resume.md';
  const safety = 'procedures/ue427.md';
  assert.deepEqual(files.filter(path => /(^|\/)(checkpoint-resume|worker)\.md$/.test(path)).sort(),
    [checkpoint, 'worker.md']);
  for (const path of ['SKILL.md', 'worker.md', ...uePlaybooks.map(name => 'playbooks/ue427/' + name + '.md')]) {
    const url = new URL(path, mode);
    const targets = links(await readFile(url, 'utf8'), url).map(link => link.target.href);
    assert.ok(targets.includes(new URL(safety, mode).href), path + ' must link to the UE policy');
  }
  const text = await readFile(new URL(checkpoint, mode), 'utf8');
  const rows = [...text.matchAll(/^\|\s*([a-z_]+)\s*\|(.+)\|\s*$/gm)];
  assert.deepEqual(rows.map(row => row[1]).sort(), [
    'acceptance', 'allowed_io', 'effects', 'evidence', 'goal', 'pending', 'phase', 'resume_phase', 'unknown_outcomes',
  ]);
  const pending = rows.find(row => row[1] === 'unknown_outcomes')[2];
  for (const key of ['project', 'session', 'requestId', 'receiptPath', 'recovery']) {
    assert.ok(pending.includes(key), 'missing UE recovery field ' + key);
  }
});

test('on-demand recovery instructions keep the original identity even outside the mode', async () => {
  const dir = new URL('skills/principle-make-operations-idempotent/', root);
  const entry = new URL('SKILL.md', dir);
  const domain = new URL('references/ue427.md', dir);
  const body = await readFile(entry, 'utf8');
  assert.ok(links(body, entry).some(link => link.target.href === domain.href));
  const guide = await readFile(domain, 'utf8');
  for (const token of ['project', 'session', 'requestId', 'receiptPath', 'recovery', 'UE427_IPC=0', 'ue427_lookup']) {
    assert.ok(guide.includes('`' + token + '`'), 'missing recovery detail ' + token);
  }
});

test('skill contract rejects invalid metadata, unlinked resources, and trigger examples', () => {
  const metadata = description => `---\nname: example\ndescription: ${description}\n---\nbody`;
  assert.doesNotThrow(() => validateMetadata('example', metadata('valid')));
  assert.throws(() => validateMetadata('example', metadata('x'.repeat(501))));
  assert.doesNotThrow(() => validateMetadata('example', `${metadata('valid')}${'x'.repeat(9000)}`));
  assert.throws(() => validateMetadata('example', metadata('valid').replace('---\nbody', 'whenToUse: never\n---\nbody')));
  assert.throws(() => validateMetadata('example', metadata('valid').replace('---\nbody', 'user-invocable: "false"\n---\nbody')));
  const directory = new URL('skills/example/', root);
  const reachable = new Set([new URL('SKILL.md', directory).href, new URL('references/guide.md', directory).href]);
  assert.doesNotThrow(() => validateInventory('example', directory, ['SKILL.md', 'references/guide.md', 'agents/openai.yaml', 'evals/evals.json'], reachable));
  assert.throws(() => validateInventory('example', directory, ['SKILL.md', 'references/missing.md'], reachable));
  assert.throws(() => validateInventory('example', directory, ['SKILL.md', 'nested/SKILL.md'], reachable));
  const names = new Set(['example', 'other']);
  const valid = [
    { playbook: 'example', trigger: ['one', 'two'], nearMiss: [{ prompt: 'other', expectedPlaybook: 'other' }] },
    { playbook: 'other', trigger: ['three', 'four'], nearMiss: [{ prompt: 'example', expectedPlaybook: 'example' }] },
  ];
  assert.doesNotThrow(() => validateCases(valid, names));
  assert.throws(() => validateCases(valid.slice(0, 1), names));
  assert.throws(() => validateCases([{ ...valid[0], trigger: ['one'] }, valid[1]], names));
  assert.throws(() => validateCases([{ ...valid[0], trigger: ['one', 'three'] }, valid[1]], names));
  assert.throws(() => validateCases([{ ...valid[0], nearMiss: [{ prompt: 'other', expectedPlaybook: 'example' }] }, valid[1]], names));
});

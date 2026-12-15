import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { runNode } from './subprocess.mjs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseSkillMarkdown } from '../skills/catalog.mjs';
import { agentSkills, allSkills, skillFile, skillRoots, ueSkills } from './fixtures/bundled-skills.mjs';

const root = new URL('../', import.meta.url);

function validateMetadata(folder, text) {
  assert.ok(text.length <= 8192, `${folder}: SKILL.md exceeds 8192 characters`);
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
  for (const entry of cases) {
    assert.ok(entry && typeof entry === 'object');
    assert.ok(names.has(entry.name), `unknown skill ${entry.name}`);
    assert.ok(!seen.has(entry.name), `duplicate fixture ${entry.name}`);
    seen.add(entry.name);
    assert.ok(Array.isArray(entry.trigger) && entry.trigger.length >= 2 && entry.trigger.length <= 3);
    assert.ok(entry.trigger.every(prompt => typeof prompt === 'string' && prompt.trim()));
    assert.ok(Array.isArray(entry.nearMiss) && entry.nearMiss.length >= 1 && entry.nearMiss.length <= 2);
    for (const example of entry.nearMiss) {
      assert.ok(example && typeof example.prompt === 'string' && example.prompt.trim());
      assert.ok(names.has(example.expectedSkill) && example.expectedSkill !== entry.name);
    }
  }
  assert.deepEqual([...seen].sort(), [...names].sort());
}

function links(text, base) {
  return [...text.matchAll(/\]\(<?([^)>]+)>?\)/g)].map(([, destination]) => {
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

function validateInventory(folder, directory, files, directLinks) {
  for (const file of files) {
    assert.ok(file === 'SKILL.md' || !file.endsWith('/SKILL.md'), `${folder}: nested SKILL.md ${file}`);
    if (file !== 'SKILL.md') {
      const resource = new URL(file, directory);
      assert.ok(directLinks.some(({ destination, target }) => !/^(?:[a-z][a-z\d+.-]*:|\/|\\)/i.test(destination) && target.href === resource.href), `${folder}: resource ${file} needs a relative link from SKILL.md`);
    }
  }
}

async function validateSkill(folder) {
  const url = new URL(skillFile(folder), root);
  const directory = new URL('.', url);
  const text = await readFile(url, 'utf8');
  const name = validateMetadata(folder, text);
  const files = await filesUnder(directory);
  validateInventory(folder, directory, files, links(text, url));
  for (const file of files) {
    if (/\.md$/i.test(file)) {
      const resource = new URL(file, directory);
      const content = file === 'SKILL.md' ? text : await readFile(resource, 'utf8');
      assert.ok(content.length <= 8192, `${folder}: ${file} exceeds 8192 characters`);
      for (const { target } of links(content, resource)) {
        if (target.protocol === 'file:') await access(target);
      }
    }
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

test('portable skills have discoverable metadata and resolvable bundled references', async () => {
  const files = await filesUnder(root, 'skills/');
  const entries = files.filter(file => file.endsWith('/SKILL.md'));
  assert.deepEqual(entries.sort(), agentSkills.map(skillFile).sort());
  await Promise.all(agentSkills.map(validateSkill));
});

test('trigger examples cover each skill with valid contrasting targets', async () => {
  const cases = JSON.parse(await readFile(new URL('tests/fixtures/skill-trigger-cases.json', root), 'utf8'));
  validateCases(cases, new Set(ueSkills));
});

test('skill contract rejects invalid metadata and trigger examples', () => {
  const metadata = description => `---\nname: example\ndescription: ${description}\n---\nbody`;
  assert.doesNotThrow(() => validateMetadata('example', metadata('valid')));
  assert.throws(() => validateMetadata('example', metadata('x'.repeat(501))));
  assert.throws(() => validateMetadata('example', `${metadata('valid')}${'x'.repeat(8192)}`));
  assert.throws(() => validateMetadata('example', metadata('valid').replace('---\nbody', 'whenToUse: never\n---\nbody')));
  assert.throws(() => validateMetadata('example', metadata('valid').replace('---\nbody', 'user-invocable: "false"\n---\nbody')));
  const directory = new URL('skills/example/', root);
  const directLinks = links('[guide](references/guide.md)', new URL('SKILL.md', directory));
  assert.doesNotThrow(() => validateInventory('example', directory, ['SKILL.md', 'references/guide.md'], directLinks));
  assert.throws(() => validateInventory('example', directory, ['SKILL.md', 'references/missing.md'], directLinks));
  assert.throws(() => validateInventory('example', directory, ['SKILL.md', 'nested/SKILL.md'], directLinks));
  const names = new Set(['example', 'other']);
  const valid = [
    { name: 'example', trigger: ['one', 'two'], nearMiss: [{ prompt: 'other', expectedSkill: 'other' }] },
    { name: 'other', trigger: ['one', 'two'], nearMiss: [{ prompt: 'example', expectedSkill: 'example' }] },
  ];
  assert.doesNotThrow(() => validateCases(valid, names));
  assert.throws(() => validateCases(valid.slice(0, 1), names));
  assert.throws(() => validateCases([{ ...valid[0], trigger: ['one'] }, valid[1]], names));
  assert.throws(() => validateCases([{ ...valid[0], nearMiss: [{ prompt: 'other', expectedSkill: 'example' }] }, valid[1]], names));
});

const installation = process.env.DSH_INSTALL_DIR;

test('installed DSH discovers and loads portable skills from the configured skill roots', { skip: !installation }, async () => {
  await verifyRoots(fileURLToPath(root), skillRoots.map(dir => fileURLToPath(new URL(dir, root))));
});

test('installed DSH loads exported project skills outside the repository', { skip: !installation }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ue427-dsh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cwd = join(dir, '示例 project');
  const result = runNode([fileURLToPath(new URL('skills/export.mjs', root)), 'dsh', cwd], { cwd: dir });
  assert.equal(result.status, 0, result.stderr);
  await verifyRoots(cwd, [join(cwd, '.agents', 'skills')]);
});

async function verifyRoots(cwd, customSkillDirs) {
  const requireInstalled = createRequire(join(installation, 'package.json'));
  const { Context } = await import(pathToFileURL(requireInstalled.resolve('@deepseek-ai/cordis')));
  const { FileSystemSkillProvider } = await import(pathToFileURL(requireInstalled.resolve('@deepseek-ai/dsh-skill-filesystem')));
  const ctx = new Context();
  const controller = new AbortController();
  const provider = new FileSystemSkillProvider(ctx, { signal: controller.signal, invalidate() {} }, {
    includeDefaultRoots: false,
    customSkillDirs,
    watch: false,
  });
  try {
    const options = { cwd, signal: controller.signal };
    const observation = await provider.list(options);
    const candidates = Array.isArray(observation) ? observation : observation.candidates;
    if (!Array.isArray(observation)) assert.equal(observation.complete, true);
    assert.deepEqual(candidates.map(item => item.name).sort(), allSkills);
    for (const candidate of candidates) {
      const definition = await provider.get(candidate, options);
      assert.equal(definition.name, candidate.name);
      assert.equal(definition.invocation.modelInvocable, ueSkills.includes(candidate.name), candidate.name);
      assert.equal(definition.invocation.userInvocable, true);
      assert.equal(definition.resourceBase.kind, 'directory');
      assert.ok(definition.content.length > 0);
      for (const [, destination] of definition.content.matchAll(/\]\(<?([^)>]+)>?\)/g)) {
        const target = new URL(destination, pathToFileURL(join(definition.resourceBase.path, 'SKILL.md')));
        if (target.protocol !== 'file:') continue;
        target.hash = '';
        await access(target);
      }
    }
  } finally {
    controller.abort();
    await provider.dispose();
    await ctx.fiber.dispose();
  }
}

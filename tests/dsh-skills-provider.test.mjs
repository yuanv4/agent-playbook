import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { apply } from '../src/adapters/dsh.js';
import { manualSkills, skillFile, ueSkills as expectedSkills } from './fixtures/bundled-skills.mjs';
import {
  SKILL_PROVIDER_NAME,
  BUNDLED_SKILL_RANK,
  createUe427SkillProvider,
  createWorkflowSkillProvider,
  parseSkillMarkdown,
} from '../src/adapters/dsh-skills.mjs';

test('the manual provider serves personal and pstack workflows without UE skills', async () => {
  const provider = createWorkflowSkillProvider();
  const items = await provider.list();
  assert.deepEqual(items.map(entry => entry.name), manualSkills);
  for (const item of items) {
    assert.equal(item.provider, 'dsh-playbook');
    assert.deepEqual(item.invocation, {modelInvocable: false, userInvocable: true});
    assert.equal(item.path, join(item.resourceBase.path, 'SKILL.md'));
    assert.equal(item.path, resolve(skillFile(item.name)));
    assert.equal((await provider.get(item)).path, item.path);
    assert.equal('content' in item, false);
  }
  assert.equal(await provider.get({name: 'ue427-develop'}), undefined);
  assert.equal(await createUe427SkillProvider().get({name: 'how'}), undefined);
  assert.equal(await provider.get({name: '../ue427/ue427-develop'}), undefined);
  assert.equal(await provider.get({name: 'pstack/how'}), undefined);
  await assert.rejects(provider.get({name: 'how'}, {signal: AbortSignal.abort()}), {name: 'AbortError'});
});

test('bundled UE427 skill provider lists and loads all 5 skills from workflows/ue427/', async () => {
  const provider = createUe427SkillProvider();
  assert.equal(provider.name, SKILL_PROVIDER_NAME);
  const items = await provider.list();
  assert.deepEqual(items.map((item) => item.name), expectedSkills);
  for (const item of items) {
    assert.equal(item.provider, SKILL_PROVIDER_NAME);
    assert.equal(item.source, 'bundled');
    assert.equal(item.rank, BUNDLED_SKILL_RANK);
    assert.equal(item.invocation.modelInvocable, true);
    assert.equal(item.invocation.userInvocable, true);
    assert.equal(item.resourceBase?.kind, 'directory');
    const loaded = await provider.get(item);
    assert.ok(loaded);
    assert.equal(loaded.name, item.name);
    assert.equal(loaded.path, resolve(skillFile(item.name)));
    assert.ok(loaded.content.length > 0);
    assert.ok(!loaded.content.startsWith('---'));
  }
  assert.equal(await provider.get({ name: 'ue427-nonexistent' }), undefined);
});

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
});

test('createUe427SkillProvider tolerates missing root and skips invalid entries', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'ue427-skills-provider-'));
  try {
    const missing = createUe427SkillProvider({ skillsRoot: join(temporary, 'absent') });
    assert.deepEqual(await missing.list(), []);

    const root = join(temporary, 'skills');
    mkdirSync(join(root, 'valid-one'), { recursive: true });
    mkdirSync(join(root, 'broken-one'), { recursive: true });
    writeFileSync(join(root, 'valid-one', 'SKILL.md'), '---\nname: valid-one\ndescription: Valid\n---\nhello\n');
    writeFileSync(join(root, 'broken-one', 'SKILL.md'), 'missing frontmatter');

    const provider = createUe427SkillProvider({ skillsRoot: root });
    const items = await provider.list();
    assert.deepEqual(items.map((item) => item.name), ['valid-one']);
  } finally {
    assert(resolve(temporary).startsWith(resolve(tmpdir()) + sep));
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('apply registers UE427 skills on a plain context exposing ctx.skills and disposes cleanly', async () => {
  let activeProvider;
  let disposed = false;
  const disposers = [];
  const toolDefs = [];
  apply({
    tools: {
      register(def) {
        toolDefs.push(def);
        return () => {
          const i = toolDefs.indexOf(def);
          if (i >= 0) toolDefs.splice(i, 1);
        };
      },
    },
    skills: {
      registerProvider(create) {
        activeProvider = create({ signal: new AbortController().signal, invalidate() {} });
        return () => {
          disposed = true;
          activeProvider = undefined;
        };
      },
    },
    effect(fn) {
      disposers.push(fn());
    },
  });
  assert.ok(activeProvider);
  assert.equal(activeProvider.name, SKILL_PROVIDER_NAME);
  const items = await activeProvider.list();
  assert.deepEqual(items.map((item) => item.name), expectedSkills);
  for (const dispose of disposers.reverse()) dispose();
  assert.equal(disposed, true);
  assert.equal(activeProvider, undefined);
});

const installation = process.env.DSH_INSTALL_DIR;
const canLoadInstalledDsh = Boolean(installation);

test('installed DSH host discovers all 5 UE427 skills through the main plugin alone', { skip: !canLoadInstalledDsh }, async () => {
  const requireInstalled = createRequire(join(installation, 'package.json'));
  const moduleOf = async (name) => import(pathToFileURL(requireInstalled.resolve(name)).href);
  const { Context } = await moduleOf('@deepseek-ai/cordis');
  const ctx = new Context();
  try {
    const { prepareHost } = await import('./installed-host.mjs');
    const session = await prepareHost(ctx, moduleOf, process.cwd());
    const pluginFiber = ctx.plugin({ apply, inject: ['tools', 'approval', 'permissionPresets', 'workingDirectory', 'fs'] }, {});
    await pluginFiber.await();

    const agent = { ctx, session, inject() { throw new Error('Unexpected fixture injection'); } };
    const signal = new AbortController().signal;
    const snapshot = await ctx.skills.snapshot({ cwd: process.cwd(), signal, scope: agent });
    assert.deepEqual(snapshot.skills.map((s) => s.name).sort(), expectedSkills);

    const skillTool = ctx.tools.get('skill', agent);
    const loaded = await skillTool.execute({ name: 'ue427-develop' }, { agent, signal });
    assert.equal(loaded.provider, SKILL_PROVIDER_NAME);
    assert.ok(loaded.content.length > 0);

    await pluginFiber.dispose();
    const afterDispose = await ctx.skills.snapshot({ cwd: process.cwd(), signal, scope: agent });
    assert.deepEqual(afterDispose.skills, []);
  } finally {
    await ctx.fiber.dispose();
  }
});

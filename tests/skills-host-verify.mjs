import assert from 'node:assert/strict';
import {prepareHost} from './installed-host.mjs';
import { manualSkills, skillFile, skillRoots as roots, ueSkills as expected } from './fixtures/bundled-skills.mjs';
import { createHash } from 'node:crypto';
import { access, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildRoot } from './fixtures/build-paths.mjs';

const root = path.resolve(process.env.UE427_SKILL_PACKAGE_ROOT || path.join(buildRoot, 'adapters/dsh/build'));
const install = process.env.DSH_INSTALL_DIR;
assert(install, 'Set DSH_INSTALL_DIR to the installed DSH package root');
const cwd = root;
const skillRoots = roots.map(dir => path.join(root, dir));
const [flag, requestedName, ...extra] = process.argv.slice(2);
const mode = flag === undefined ? 'verify' : ({'--catalog': 'catalog', '--load': 'load', '--slash': 'slash'})[flag];
assert(mode && extra.length === 0 && ((mode === 'load' || mode === 'slash') ? typeof requestedName === 'string' : requestedName === undefined), 'Usage: node tests/skills-host-verify.mjs [--catalog | --load <name> | --slash <name>]');
const evidenceFile = process.env.UE427_SKILL_EVIDENCE;
let cliResult;
const requireInstalled = createRequire(path.join(install, 'package.json'));
const moduleOf = async name => import(pathToFileURL(requireInstalled.resolve(name)).href);
const sha256 = text => createHash('sha256').update(text).digest('hex');
const manifest = JSON.parse(await readFile(path.join(install, 'package.json'), 'utf8'));
assert.equal(manifest.name, '@deepseek-ai/dsh');

process.chdir(cwd);
const { Context } = await moduleOf('@deepseek-ai/cordis');
const { createUserMessage } = await moduleOf('@deepseek-ai/dsh-llm');
const ctx = new Context();
const evidence = {
  schemaVersion: 1, timestamp: new Date().toISOString(), installation: install, version: manifest.version,
  cwd: process.cwd(), skillRoots,
  classification: {
    hostIntegration: 'real installed Cordis services, bundled plugin skill provider, registry, tool definition and pre-step listeners',
    agentFixture: 'structural Agent fixture backed by a real in-memory Session; no Agent loop, no delegated Agent',
    mockModel: 'not used', realModel: 'unverified; no model or network calls',
    guiSlashEntry: 'unverified; event-chain test is not GUI interaction',
    naturalLanguageSelection: 'unverified; no rule-based or hardcoded selector used'
  },
  providerConfig: {customSkillDirs: skillRoots, includeDefaultRoots: false, watch: false},
  liveIntegration: {status: 'unverified', profileChanged: false, limitation: 'Isolated installed host services with a structural Agent fixture. No live GUI, model, Editor, or project mailbox operations.'},
  status: 'failed', checks: {}, loads: []
};
try {
  const session = await prepareHost(ctx, moduleOf, cwd);
  const bundle = await import(pathToFileURL(path.join(root, 'adapters/dsh/index.js')).href);
  const webRoutes = [];
  ctx.provide('connection', { admit: () => ({ rejection: 401 }) });
  ctx.provide('webServer', { register({ path }) { webRoutes.push(path); return () => {}; } });
  const registration = ctx.plugin(bundle, {});
  await registration.await();
  const agent = {ctx, session, inject() { throw new Error('Unexpected fixture injection'); }};
  const signal = new AbortController().signal;
  const actualCwd = await ctx.workingDirectory.ensure(agent, signal);
  assert.equal(path.resolve(actualCwd), path.resolve(cwd));
  const snapshot = await ctx.skills.snapshot({cwd: actualCwd, signal, scope: agent});
  evidence.catalog = snapshot;
  if (mode !== 'verify') {
    const tool = ctx.tools.get('skill', agent);
    assert(tool, 'Installed tool-skill did not register skill tool');
    if (mode === 'load') {
      const result = await tool.execute({name: requestedName}, {agent, signal});
      const rendered = tool.output.render({name: requestedName}, result);
      cliResult = {mode, status: 'passed', cwd: actualCwd, classification: evidence.classification, loadingRecord: {mechanism: 'registered dsh-tool-skill definition.execute', name: result.name, provider: result.provider, bodySha256: sha256(result.content)}, ...result, rendered};
    } else {
      const text = mode === 'slash' ? `/${requestedName}` : 'List available skills.';
      const input = createUserMessage({content: [{type: 'text', text}], source: {kind: 'user'}});
      const decision = await ctx.waterfall('agent/pre-step', {agent, messages: [input], signal}, async () => ({kind: 'enter', messages: [input]}));
      const catalog = decision.messages.find(m => m.source.kind === 'skill-catalog');
      assert(catalog, 'No model-facing catalog emitted');
      const invocations = decision.messages.filter(m => m.source.kind === 'skill-invocation');
      if (mode === 'slash') {
        assert.equal(invocations.length, 1, 'Requested slash skill was not injected');
        assert.equal(invocations[0].source.name, requestedName);
      }
      cliResult = {mode, status: 'passed', cwd: actualCwd, classification: evidence.classification, complete: snapshot.complete, entries: catalog.source.entries, catalogMessage: catalog, input: text, loadingRecords: invocations.map(m => ({mechanism: 'real tool-skill agent/pre-step user slash invocation', name: m.source.name, renderedSha256: sha256(m.content[0].text)})), invocations};
    }
  } else {
    assert.equal(snapshot.complete, true);
    assert.deepEqual(snapshot.skills.filter(s => s.invocation.modelInvocable).map(s => s.name).sort(), expected);
    assert.deepEqual(snapshot.skills.filter(s => s.invocation.userInvocable && !s.invocation.modelInvocable).map(s => s.name).sort(), manualSkills);
    evidence.checks.catalog = 'passed';
    assert.equal(await ctx.skills.get('ue427-retro', {cwd: actualCwd, signal}), undefined);
    evidence.checks.retroAbsent = 'passed';
    const tool = ctx.tools.get('skill', agent);
    assert(tool, 'Installed tool-skill did not register skill tool');
    for (const name of expected) {
      const loaded = await ctx.skills.get(name, {cwd: actualCwd, signal, scope: agent});
      assert(loaded);
      assert.equal(loaded.path, path.join(root, skillFile(name)));
      const raw = await readFile(loaded.path, 'utf8');
      const visited = new Set();
      async function checkReferences(file) {
        if (visited.has(file)) return;
        visited.add(file);
        const content = await readFile(file, 'utf8');
        for (const [, destination] of content.matchAll(/\]\(<?([^)>]+)>?\)/g)) {
          const target = new URL(destination, pathToFileURL(file));
          if (target.protocol !== 'file:') continue;
          target.hash = '';
          const resource = fileURLToPath(target);
          assert(path.resolve(resource).startsWith(root + path.sep), `Resource outside package: ${resource}`);
          await access(resource);
          if (resource.endsWith('.md')) await checkReferences(resource);
        }
      }
      await checkReferences(loaded.path);
      const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
      assert.equal(loaded.content, body);
      const output = await tool.execute({name}, {agent, signal});
      assert.equal(output.content, loaded.content);
      const rendered = tool.output.render({name}, output);
      assert(rendered[0].text.includes(loaded.content));
      evidence.loads.push({name, path: loaded.path, sourceSha256: sha256(raw), bodySha256: sha256(body), toolBodySha256: sha256(output.content), content: output.content, rendered});
    }
    evidence.checks.registryAndToolBodies = 'passed';
    for (const name of manualSkills) {
      const source = await readFile(path.join(root, skillFile(name)), 'utf8');
      const body = source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim().replace(/\r\n/g, '\n');
      const message = createUserMessage({ content: [{ type: 'text', text: `/${name} 检查工作流` }], source: { kind: 'user' } });
      const decision = await ctx.waterfall('agent/pre-step', {agent, messages: [message], signal}, async () => ({kind: 'enter', messages: [message]}));
      const commands = decision.messages.filter(m => m.source.kind === 'skill-invocation');
      assert.deepEqual(commands.map(m => m.source.name), [name]);
      assert(commands[0].content[0].text.replace(/\r\n/g, '\n').includes(body), `Missing instructions for /${name}`);
      await assert.rejects(tool.execute({name}, {agent, signal}), {code: 'SKILL_NOT_MODEL_INVOCABLE'}, name);
    }
    evidence.checks.manualSlashCommands = manualSkills.length;
    const explicitInput = '/ue427-build-package Win64 Editor 正常，Android Shipping 打包失败。只读定位首个有效错误，不运行编辑器或构建。';
    const input = createUserMessage({content: [{type: 'text', text: explicitInput}], source: {kind: 'user'}});
    const decision = await ctx.waterfall('agent/pre-step', {agent, messages: [input], signal}, async () => ({kind: 'enter', messages: [input]}));
    const catalogMessage = decision.messages.find(m => m.source.kind === 'skill-catalog');
    assert.deepEqual(catalogMessage.source.entries.map(s => s.name).sort(), expected);
    const injected = decision.messages.filter(m => m.source.kind === 'skill-invocation');
    assert.equal(injected.length, 1);
    assert.equal(injected[0].source.name, 'ue427-build-package');
    const build = evidence.loads.find(s => s.name === 'ue427-build-package');
    assert.equal(injected[0].content[0].text, build.rendered[0].text);
    evidence.explicitInvocation = {input: explicitInput, mechanism: 'real tool-skill agent/pre-step listener via Cordis waterfall with fixture Agent and real in-memory Session', result: injected[0], renderedSha256: sha256(injected[0].content[0].text), taskExecution: 'unverified; instructions injected, no model asked to execute task'};
    evidence.modelFacingCatalog = catalogMessage;
    evidence.checks.explicitPreStepInvocation = 'passed';
    const synthetic = createUserMessage({content: [{type: 'text', text: explicitInput}], source: {kind: 'test-context'}});
    const negative = await ctx.waterfall('agent/pre-step', {agent, messages: [synthetic], signal}, async () => ({kind: 'enter', messages: [synthetic]}));
    assert.equal(negative.messages.filter(m => m.source.kind === 'skill-invocation').length, 0);
    evidence.checks.onlyDirectUserInputInvokes = 'passed';
  }
  function checkRegistration() {
    for (const name of ['role_list', 'role_spawn', 'role_interrupt']) assert.equal(ctx.tools.get(name, agent), undefined, name);
    assert.deepEqual(webRoutes, []);
    assert.equal(typeof ctx.tools.get('ue427_search')?.execute, 'function');
  }
  checkRegistration();
  await registration.dispose();
  assert.equal(ctx.tools.get('role_spawn', agent), undefined);
  assert.equal(ctx.tools.get('ue427_search'), undefined);
  assert.equal(await ctx.skills.get('how', {scope: agent, cwd, signal}), undefined);
  assert.equal(await ctx.skills.get('ue427-develop', {scope: agent, cwd, signal}), undefined);
  await ctx.plugin(bundle, {}).await();
  checkRegistration();
  evidence.checks.noRoleToolsOrRoutes = 'passed';
  assert(await ctx.skills.get('how', {scope: agent, cwd, signal}));
  evidence.checks.unloadReload = 'passed';
  evidence.status = 'passed';
} catch (error) {
  evidence.error = {name: error.name, message: error.message, stack: error.stack};
  process.exitCode = 1;
} finally {
  await ctx.fiber.dispose();
  if (mode === 'verify' && evidenceFile) await writeFile(evidenceFile, JSON.stringify(evidence, null, 2) + '\n');
}
console.log(JSON.stringify(cliResult ?? {mode, status: evidence.status, checks: evidence.checks, catalog: evidence.catalog?.skills.map(s => s.name), error: evidence.error, ...(mode === 'verify' && evidenceFile ? {evidence: evidenceFile} : {})}, null, 2));

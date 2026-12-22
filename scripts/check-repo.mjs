import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { validateBuiltinPlaybooks } from '../workflows/ue427/scripts/check-playbooks.mjs';
import { getFirstPartySkills, groupSkillModelInvocable, parseSkillMarkdown, parseWorkflow, workflowGroups } from '../skills/catalog.mjs';
import { repoRoot as root } from './build-paths.mjs';
import { validateRepoPluginConfig } from './plugin-config.mjs';
import { validateSkillDirectory } from './skill-discovery.mjs';
import { DEFAULT_LOCK_PATH, extractReadmeExternalSkills, loadUpstreamSkillsLock } from './upstream-skills.mjs';

const errors = [];
const check = (cond, msg) => { if (!cond) errors.push(msg); };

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

const manifest = dir => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));

// 1. Repo-level packages must not require DSH.
for (const dir of ['.', 'skills']) {
  if (!existsSync(join(root, dir, 'package.json'))) continue;
  const pkg = manifest(dir);
  const allDeps = Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies, ...pkg.devDependencies });
  check(!pkg.dsh && !pkg.engines?.dsh && !allDeps.some(name => name.startsWith('@deepseek-ai/')), `${dir} requires DSH`);
}

// 2. Markdown docs: no broken local links, no nonexistent npm scripts, no raw JSON parsing anti-patterns, and skill self-containment.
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

// 3. First-party skills & workflows parity, directory safety, playbook integrity, and invocation policy.
const skillFiles = mdFiles.filter(p => p.endsWith('SKILL.md'));
const firstParty = getFirstPartySkills();
const expected = firstParty.map(s => s.name);
const seenFirstParty = new Set();
for (const entry of firstParty) {
  check(!seenFirstParty.has(entry.name), `duplicate first-party skill name: ${entry.name}`);
  seenFirstParty.add(entry.name);
  check(existsSync(join(root, entry.skillFile)), 'missing skill: ' + entry.skillFile);
  if (existsSync(join(root, entry.sourceDir))) {
    try {
      validateSkillDirectory(join(root, entry.sourceDir), entry.name, { allowEvalNestedSkill: true, requireExplicitName: true });
    } catch (error) {
      errors.push(error.message);
    }
  }
}
for (const sourceRoot of ['skills', 'workflows']) {
  const actualInRoot = readdirSync(join(root, sourceRoot), { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name).sort();
  const expectedInRoot = firstParty.filter(s => s.root === sourceRoot).map(s => s.name).sort();
  check(JSON.stringify(actualInRoot) === JSON.stringify(expectedInRoot), `${sourceRoot}/: expected ${expectedInRoot}, got ${actualInRoot}`);
}
try {
  validateBuiltinPlaybooks(join(root, 'workflows/ue427'));
} catch (error) {
  errors.push(error.message);
}
const legacySkillName = /\bue427-(mcp|bridge|develop|system-change|diagnose|build-package)\b/;
for (const dir of ['skills', 'workflows']) {
  for (const path of walk(join(root, dir), () => true)) {
    const rel = relative(root, path).replaceAll('\\', '/');
    if (/^(?:skills|workflows)\/[^/]+\/(playbooks|procedures)\/.*\.md$/.test(rel)) {
      check(statSync(path).size <= 8192, rel + ': exceeds 8192 bytes');
    }
    const source = readFileSync(path, 'utf8');
    if (/^(?:skills|workflows)\/[^/]+\/playbooks\/.*\.md$/.test(rel)) {
      check(!/`\.\.\/[a-z0-9-]+\/SKILL\.md`/.test(source), rel + ': playbook must not hardcode one-level ../<name>/SKILL.md sibling path');
    }
    check(!legacySkillName.test(rel) && !legacySkillName.test(source), rel + ': legacy UE skill name');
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

// 4. Upstream external skills lockfile matches skills/README.md index and stays disjoint from first-party skills (Stage 1-2).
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

// 5. Static plugin config & offline Draft 2020-12 schema validation.
try {
  validateRepoPluginConfig();
} catch (error) {
  errors.push(error.message);
}

if (errors.length > 0) {
  console.error('Repo check failed:\n' + errors.map(e => '  - ' + e).join('\n'));
  process.exit(1);
}
console.log(`PASS: check-repo (${mdFiles.length} docs, ${skillFiles.length} skills, plugin config checked)`);

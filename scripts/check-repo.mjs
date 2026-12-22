import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { validateBuiltinPlaybooks } from '../skills/ue427/scripts/check-playbooks.mjs';
import { repoRoot as root } from './build-paths.mjs';
import { validateRepoPluginConfig } from './plugin-config.mjs';
import { discoverSkills, extractReadmeIndexedSkills, parseSkillMarkdown } from './skill-discovery.mjs';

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

// 1. Legacy structures must stay retired.
for (const legacyPath of [
  'workflows',
  'skills/catalog.mjs',
  'skills/package.json',
  'skills/upstream-skills.json',
  'scripts/upstream-skills.mjs',
  'scripts/sync-upstream-skills.mjs',
  'scripts/assemble-release-skills.mjs',
  '.github/workflows/sync-upstream-skills.yml',
]) {
  check(!existsSync(join(root, legacyPath)), `legacy path must remain removed: ${legacyPath}`);
}

// 2. Repo-level manifest must not require DSH.
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const allDeps = Object.keys({ ...rootPkg.dependencies, ...rootPkg.peerDependencies, ...rootPkg.devDependencies });
check(!rootPkg.dsh && !rootPkg.engines?.dsh && !allDeps.some(name => name.startsWith('@deepseek-ai/')), 'root package.json requires DSH');

// 3. Markdown docs: no broken local links, no nonexistent npm scripts, no raw JSON parsing anti-patterns, and skill self-containment.
const scripts = rootPkg.scripts;
const mdFiles = walk(root, p => p.endsWith('.md')).filter(p => !relative(root, p).replace(/\\/g, '/').includes('/evals/'));
for (const mdFile of mdFiles) {
  const rel = relative(root, mdFile).replace(/\\/g, '/');
  const text = readFileSync(mdFile, 'utf8');
  const withoutCodeBlocks = text.replace(/```[\s\S]*?```/g, '');
  const skillMatch = /^skills\/([^/]+)\//.exec(rel);
  const skillDir = skillMatch ? resolve(root, 'skills', skillMatch[1]) : null;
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

// 4. Full directory discovery under skills/, bidirectional README index parity, playbook integrity, and invocation policy.
let discovered = [];
try {
  discovered = discoverSkills(['skills'], root);
} catch (error) {
  errors.push(error.message);
}
const discoveredNames = discovered.map(entry => entry.name);
const readmeIndexedNames = extractReadmeIndexedSkills(readFileSync(join(root, 'skills/README.md'), 'utf8'));
check(
  JSON.stringify(readmeIndexedNames) === JSON.stringify(discoveredNames),
  `skills/README.md index mismatch with skills/ directory (dir: ${discoveredNames.join(', ')}; readme: ${readmeIndexedNames.join(', ')})`
);

try {
  validateBuiltinPlaybooks(join(root, 'skills/ue427'));
} catch (error) {
  errors.push(error.message);
}

const legacySkillName = /\bue427-(mcp|bridge|develop|system-change|diagnose|build-package)\b/;
const retiredModeRef = /\b(?:poteto-mode|grill-me)\b/;
for (const path of walk(join(root, 'skills'), () => true)) {
  const rel = relative(root, path).replaceAll('\\', '/');
  if (rel.includes('/evals/')) continue;
  if (/^skills\/[^/]+\/(playbooks|procedures)\/.*\.md$/.test(rel)) {
    check(statSync(path).size <= 8192, `${rel}: exceeds 8192 bytes`);
  }
  const source = readFileSync(path, 'utf8');
  if (/^skills\/[^/]+\/playbooks\/.*\.md$/.test(rel)) {
    check(!/`\.\.\/[a-z0-9-]+\/SKILL\.md`/.test(source), `${rel}: playbook must not hardcode one-level ../<name>/SKILL.md sibling path`);
  }
  check(!legacySkillName.test(rel) && !legacySkillName.test(source), `${rel}: legacy UE skill name`);
  if (/^skills\/(?:altair-mode|ue427)\//.test(rel)) {
    check(!retiredModeRef.test(source), `${rel}: references retired skill name`);
  }
}

for (const entry of discovered) {
  const rel = entry.skillFile;
  const bytes = statSync(entry.dir + sep + 'SKILL.md').size;
  check(bytes <= 8192, `${rel}: exceeds 8192 byte conciseness cap (${bytes} bytes)`);
  const text = readFileSync(entry.dir + sep + 'SKILL.md', 'utf8');
  const parsed = parseSkillMarkdown(text);
  check(Boolean(parsed), `${rel}: invalid skill, metadata or invocation policy`);
  if (parsed) {
    check(parsed.frontmatter.description.length <= 500, `${rel}: description exceeds 500 chars`);
    if (!parsed.frontmatter.modelInvocable) {
      const openaiYaml = join(entry.dir, 'agents/openai.yaml');
      check(
        existsSync(openaiYaml) && /allow_implicit_invocation:\s*false/.test(readFileSync(openaiYaml, 'utf8')),
        `${rel}: manual skill must commit agents/openai.yaml with allow_implicit_invocation: false`
      );
    }
  }
  check(!/^whenToUse\s*:/m.test(text.split(/^---\s*$/m)[1] ?? ''), `${rel}: deprecated whenToUse frontmatter key`);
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
console.log(`PASS: check-repo (${mdFiles.length} docs, ${discovered.length} skills, plugin config checked)`);

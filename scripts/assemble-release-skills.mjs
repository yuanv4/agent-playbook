import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { getFirstPartySkills } from '../skills/catalog.mjs';
import {
  assertOutsideRepo,
  checkoutCommitPaths,
  DEFAULT_LOCK_PATH,
  fetchCommit,
  initTempGitRepo,
  inspectCommitPaths,
  loadUpstreamSkillsLock,
  parseSourceUrlMap,
  repoRoot,
  resolveSourceUrl,
  validateSkillDirectory,
} from './upstream-skills.mjs';

function buildReleaseReadme(manifest) {
  const lines = [
    '# Agent Playbook Release',
    '',
    '此分支由 `main` 通过 CI 自动构建并发布，统一提供：',
    '',
    '- **UE4.27 MCP 服务**：`npx -y github:yuanv4/agent-playbook#release`（使用说明见 [docs/mcp.md](../docs/mcp.md)）',
    '- **聚合技能库**：`skills/<name>/`（自研技能 + 按 `skills/upstream-skills.json` 锁定版本聚合的外部精选技能）',
    '',
    '元数据见 [manifest.json](manifest.json)，外部技能许可证汇总见 [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt)。',
    '',
    '## 自研技能',
    '',
    ...manifest.firstParty.map(name => `- [\`${name}\`](${name}/SKILL.md)`),
    '',
    '## 外部精选技能',
    '',
  ];
  for (const source of manifest.external) {
    const shortSha = source.commit.slice(0, 7);
    lines.push(`### [\`${source.repo}\`](https://github.com/${source.repo}) @ \`${shortSha}\``);
    lines.push('');
    for (const name of source.skills) {
      lines.push(`- [\`${name}\`](${name}/SKILL.md)`);
    }
    lines.push('');
  }
  return lines.join('\n').trimEnd() + '\n';
}

export function assembleReleaseSkills({ outputDir, lockPath = DEFAULT_LOCK_PATH, sourceUrlMap = new Map() } = {}) {
  const target = assertOutsideRepo(outputDir, '--output');
  if (existsSync(target)) {
    throw new Error(`Refusing to overwrite existing ${target}; use a fresh output directory`);
  }

  const firstPartySkills = getFirstPartySkills();
  const firstPartyNames = firstPartySkills.map(skill => skill.name);
  const lock = loadUpstreamSkillsLock(lockPath, firstPartyNames);

  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.playbook-skills-'));
  const fetchRoot = mkdtempSync(join(tmpdir(), 'playbook-skills-fetch-'));

  try {
    const skillsOut = join(staging, 'skills');
    mkdirSync(skillsOut, { recursive: true });

    for (const skill of firstPartySkills) {
      const src = join(repoRoot, skill.sourceDir);
      const dest = join(skillsOut, skill.name);
      if (existsSync(dest)) {
        throw new Error(`Duplicate skill output directory: ${skill.name}`);
      }
      validateSkillDirectory(src, skill.name, { external: false });
      cpSync(src, dest, { recursive: true });
      validateSkillDirectory(dest, skill.name, { external: false });
    }

    const externalManifest = [];
    const licenseBlocks = [];

    for (const source of lock.sources) {
      const url = resolveSourceUrl(source, sourceUrlMap);
      const gitDir = join(fetchRoot, source.id);
      initTempGitRepo(gitDir);
      fetchCommit(gitDir, url, source.branch, source.commit);
      inspectCommitPaths(gitDir, source.commit, source.license, source.skills);
      checkoutCommitPaths(gitDir, source.commit, [source.license, ...source.skills.map(s => s.path)]);

      const licenseText = readFileSync(join(gitDir, source.license), 'utf8').trim();
      licenseBlocks.push(`${source.repo}@${source.commit} (${source.license})\n${licenseText}`);

      const sortedSkills = [...source.skills].sort((a, b) => a.name.localeCompare(b.name));
      for (const skill of sortedSkills) {
        const src = join(gitDir, skill.path);
        const dest = join(skillsOut, skill.name);
        cpSync(src, dest, { recursive: true });
        validateSkillDirectory(dest, skill.name, { external: true });
      }

      externalManifest.push({
        id: source.id,
        repo: source.repo,
        branch: source.branch,
        commit: source.commit,
        license: source.license,
        skills: sortedSkills.map(s => s.name),
      });
    }

    const manifest = {
      version: 1,
      firstParty: [...firstPartyNames].sort(),
      external: externalManifest,
    };

    writeFileSync(join(skillsOut, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    writeFileSync(join(skillsOut, 'THIRD-PARTY-LICENSES.txt'), licenseBlocks.join('\n\n') + '\n');
    writeFileSync(join(skillsOut, 'README.md'), buildReleaseReadme(manifest));

    renameSync(staging, target);
    return manifest;
  } finally {
    rmSync(fetchRoot, { recursive: true, force: true });
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let outputDir = process.env.PLAYBOOK_RELEASE_SKILLS_OUT;
  let lockPath = DEFAULT_LOCK_PATH;
  const sourceUrls = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output') {
      if (!argv[i + 1]) throw new Error('Missing path after --output');
      outputDir = argv[++i];
    } else if (arg === '--lock') {
      if (!argv[i + 1]) throw new Error('Missing path after --lock');
      lockPath = resolve(argv[++i]);
    } else if (arg === '--source-url') {
      if (!argv[i + 1]) throw new Error('Missing <id>=<url> after --source-url');
      sourceUrls.push(argv[++i]);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!outputDir) {
    throw new Error('Usage: node scripts/assemble-release-skills.mjs --output <abs-dir> [--lock <file>] [--source-url <id>=<url>]');
  }
  return { outputDir, lockPath, sourceUrlMap: parseSourceUrlMap(sourceUrls) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const opts = parseCliArgs(process.argv.slice(2));
  const manifest = assembleReleaseSkills(opts);
  const externalCount = manifest.external.reduce((sum, s) => sum + s.skills.length, 0);
  console.log(`Assembled ${manifest.firstParty.length} first-party + ${externalCount} external skills into ${resolve(opts.outputDir)}/skills`);
}

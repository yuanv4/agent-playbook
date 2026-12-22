import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRuntime } from '../tools/ue427/dev/build-runtime.mjs';
import { assertFreshOutputDir, repoRoot } from './build-paths.mjs';
import { validateRepoPluginConfig } from './plugin-config.mjs';
import { discoverSkills, validateSkillDirectory } from './skill-discovery.mjs';

export function buildPlugin({
  outputDir,
  configDir = join(repoRoot, 'config', 'plugin'),
  skillsRoots = ['skills', 'workflows'],
} = {}) {
  const target = assertFreshOutputDir(outputDir, '--output');
  const { plugin } = validateRepoPluginConfig(configDir);
  const skills = discoverSkills(skillsRoots, repoRoot);

  const parent = dirname(target);
  mkdirSync(parent, { recursive: true });
  const staging = mkdtempSync(join(parent, '.playbook-plugin-'));
  try {
    cpSync(join(configDir, 'README.md'), join(staging, 'README.md'));
    mkdirSync(join(staging, '.agents', 'plugins'), { recursive: true });
    cpSync(join(configDir, 'marketplace.json'), join(staging, '.agents', 'plugins', 'marketplace.json'));

    const pluginDir = join(staging, 'plugins', 'agent-playbook');
    mkdirSync(join(pluginDir, 'skills'), { recursive: true });
    cpSync(join(configDir, 'plugin.json'), join(pluginDir, 'plugin.json'));
    cpSync(join(configDir, 'mcp.json'), join(pluginDir, 'mcp.json'));
    cpSync(join(repoRoot, 'LICENSE'), join(pluginDir, 'LICENSE'));

    for (const skill of skills) {
      const dest = join(pluginDir, 'skills', skill.name);
      cpSync(skill.dir, dest, {
        recursive: true,
        filter: src => {
          const rel = relative(skill.dir, src).replaceAll('\\', '/');
          return rel !== 'evals' && !rel.startsWith('evals/');
        },
      });
      validateSkillDirectory(dest, skill.name, { allowEvalNestedSkill: false, requireExplicitName: true });
    }

    const runtime = buildRuntime({
      outputDir: join(pluginDir, 'tools', 'ue427'),
      version: plugin.version,
    });

    const baseNotices = readFileSync(join(configDir, 'THIRD-PARTY-LICENSES.txt'), 'utf8').trim();
    const depSection = [
      '========================================================================',
      'Bundled JavaScript Runtime Dependencies (tools/ue427)',
      '========================================================================',
      '',
      runtime.dependencyLicenses.join('\n\n'),
    ].join('\n');
    writeFileSync(join(pluginDir, 'THIRD-PARTY-LICENSES.txt'), `${baseNotices}\n\n${depSection}\n`);

    renameSync(staging, target);
    return {
      outputDir: target,
      pluginDir: join(target, 'plugins', 'agent-playbook'),
      version: plugin.version,
      skills: skills.map(s => s.name),
    };
  } finally {
    if (existsSync(staging)) rmSync(staging, { recursive: true, force: true });
  }
}

function parseCliArgs(argv) {
  let outputDir = process.env.PLAYBOOK_BUILD_ROOT;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--output') {
      if (!argv[i + 1]) throw new Error('Missing path after --output');
      outputDir = argv[++i];
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }
  if (!outputDir) {
    throw new Error('Usage: node scripts/build-plugin.mjs --output <abs-dir> (or set PLAYBOOK_BUILD_ROOT)');
  }
  return { outputDir };
}

const samePath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
if (process.argv[1] && samePath(resolve(process.argv[1]), fileURLToPath(import.meta.url))) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = buildPlugin(opts);
  console.log(`Built agent-playbook plugin v${result.version} (${result.skills.length} skills) into ${result.outputDir}`);
}

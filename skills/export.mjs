import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import { parseWorkflow, skillSelection, ue427StandaloneFiles, workflowGroups } from './catalog.mjs';

const root = resolve(import.meta.dirname, '..');

function checkedPath(path) {
  const file = resolve(root, path);
  if (relative(file, realpathSync(file)) || lstatSync(file).isSymbolicLink()) throw new Error(`不支持链接路径 ${path}`);
  return file;
}

function exportSkills(host, destination, group = 'all', ...extra) {
  const selection = skillSelection(host, group);
  if (!selection || !destination?.trim() || extra.length) {
    throw new Error('用法 node skills/export.mjs <dsh|codex|claude|antigravity> <全新目标根> [general|ue427|all]');
  }
  const { groups, ue, includeMcp, discovery } = selection;
  const output = resolve(destination);
  checkedPath(dirname(output));
  const files = new Map();

  function add(path, data) {
    if (files.has(path)) throw new Error(`重复的导出文件 ${path}`);
    files.set(path, data);
  }

  function collect(folder, target, nested = false) {
    for (const entry of readdirSync(checkedPath(folder), { withFileTypes: true })) {
      const path = `${folder}/${entry.name}`;
      const dest = `${target}/${entry.name}`;
      if (/[\\:]/.test(entry.name) || (!entry.isDirectory() && !entry.isFile())) throw new Error(`无效资源 ${path}`);
      if (entry.isDirectory()) collect(path, dest, true);
      else {
        if (nested && /^SKILL\.md$/i.test(entry.name)) throw new Error(`嵌套技能 ${path}`);
        const bytes = readFileSync(checkedPath(path));
        add(dest, bytes);
      }
    }
  }

  const { name, version, homepage } = JSON.parse(readFileSync(checkedPath('skills/package.json'), 'utf8'));
  const sources = [`${name}@${version} ${homepage}`];
  if (group !== 'ue427') sources.push('通用工作流改编自 https://github.com/backnotprop/pstack/tree/dc4938dcef15a2b1417cc5457a2e3a5b1bdade37/skills');
  if (includeMcp) sources.push('请按 [MCP 接入指南](docs/mcp.md) 注册独立的 UE4.27 服务。');
  add('SOURCES.md', sources.join('\n\n') + '\n');
  add('LICENSE', readFileSync(checkedPath('LICENSE')));
  if (ue) {
    for (const path of ['docs/mcp.md', 'src/performance-evidence.mjs', ...ue427StandaloneFiles]) add(path, readFileSync(checkedPath(path)));
    const guide = 'docs/workflows/ue427-reference.md';
    const links = readFileSync(checkedPath(guide), 'utf8').replaceAll('../../skills/ue427/', `../../${discovery}/`);
    add(guide, links);
  }
  for (const definition of groups) {
    const { directory, names, modelInvocable } = definition;
    const base = `skills/${directory}`;
    if (readdirSync(checkedPath(base)).sort().join('/') !== names.join('/')) throw new Error(`${base} 存在缺失、重名或未选定的技能`);
    for (const skill of names) {
      const folder = `${discovery}/${skill}`;
      collect(`${base}/${skill}`, folder);
      if (!parseWorkflow(files.get(`${folder}/SKILL.md`)?.toString() ?? '', skill, definition)) {
        throw new Error(`${skill} 技能名称、正文或触发设置无效`);
      }
      if (host === 'codex' && !modelInvocable) add(`${folder}/agents/openai.yaml`, 'policy:\n  allow_implicit_invocation: false\n');
    }
  }

  if (includeMcp) {
    const folder = `${discovery}/ue427-mcp`;
    const skill = readFileSync(checkedPath('skills/ue427-mcp/SKILL.md'));
    if (!parseWorkflow(skill.toString(), 'ue427-mcp', workflowGroups.ue427)) throw new Error('ue427-mcp 技能无效');
    add(`${folder}/SKILL.md`, skill);
  }

  for (const [file, data] of files) {
    if (!/\.md$/i.test(file)) continue;
    for (const [, raw] of data.toString().matchAll(/\]\(<?([^)>]+)>?\)/g)) {
      if (/^(?:https?:\/\/|mailto:|#)/i.test(raw)) continue;
      const path = decodeURIComponent(raw.split(/[?#]/, 1)[0].trim());
      const target = posix.join(posix.dirname(file), path);
      if (/^\/|[\\:]/.test(path) || target === '..' || target.startsWith('../')) throw new Error(`${file} 引用越界 ${raw}`);
      if (!files.has(target)) throw new Error(`${file} 缺少引用文件 ${raw}`);
    }
  }

  mkdirSync(output);
  for (const [file, data] of files) {
    const path = join(output, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, data, { flag: 'wx' });
  }
  console.log(join(output, discovery));
}

try {
  exportSkills(...process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

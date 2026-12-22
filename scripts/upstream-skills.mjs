import { spawnSync } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSkillName, workflowGroups } from '../skills/catalog.mjs';

export const repoRoot = fileURLToPath(new URL('../', import.meta.url));
export const DEFAULT_LOCK_PATH = join(repoRoot, 'skills', 'upstream-skills.json');

const GIT_CONFIG_FLAGS = [
  '-c', 'core.longpaths=true',
  '-c', 'core.autocrlf=false',
  '-c', 'submodule.recurse=false',
  '-c', 'advice.detachedHead=false',
];

const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const SHA_RE = /^[0-9a-f]{40}$/;
const REGULAR_BLOB_MODES = new Set(['100644', '100755']);

export function getFirstPartySkillNames() {
  return Object.values(workflowGroups).flatMap(group => group.names).sort();
}

export function canonicalize(target) {
  let cursor = resolve(target);
  const trailing = [];
  for (;;) {
    try {
      const real = realpathSync.native(cursor);
      return trailing.length ? join(real, ...trailing) : real;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(cursor);
      if (parent === cursor) return resolve(target);
      trailing.unshift(basename(cursor));
      cursor = parent;
    }
  }
}

const normalizeForCompare = p => process.platform === 'win32'
  ? p.replace(/^\\\\\?\\/, '').toLowerCase()
  : p;

export function isInside(parent, child) {
  const rel = relative(normalizeForCompare(parent), normalizeForCompare(child));
  return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

export function assertOutsideRepo(target, label = 'output directory') {
  if (!target || !isAbsolute(target) || /^\\\\[?.]\\/.test(target)) {
    throw new Error(`${label} must be an absolute path outside the repository`);
  }
  const repoReal = canonicalize(repoRoot);
  if (isInside(repoReal, canonicalize(target))) {
    throw new Error(`${label} must be outside the repository: ${target}`);
  }
  return resolve(target);
}

function isSafeRelativePosixPath(value) {
  if (typeof value !== 'string' || !value) return false;
  if (value.startsWith('/') || value.endsWith('/')) return false;
  if (value.includes('\\') || value.includes('\0')) return false;
  const parts = value.split('/');
  return parts.every(part => part && part !== '.' && part !== '..');
}

function isSafeBranchName(value) {
  if (typeof value !== 'string' || !value) return false;
  if (value.startsWith('-') || value.startsWith('/') || value.endsWith('/')) return false;
  if (value.includes('..') || /[\s\0~^:?*[\\]/.test(value)) return false;
  return true;
}

export function validateLockSchema(data, firstPartyNames = getFirstPartySkillNames()) {
  const errors = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return ['lockfile root must be a JSON object'];
  }
  if (data.version !== 1) {
    errors.push(`version must be 1, got ${JSON.stringify(data.version)}`);
  }
  if (!Array.isArray(data.sources) || data.sources.length === 0) {
    errors.push('sources must be a non-empty array');
    return errors;
  }
  const firstPartySet = new Set(firstPartyNames);
  const seenSourceIds = new Set();
  const seenSkillNames = new Set();

  for (const [si, source] of data.sources.entries()) {
    const label = `sources[${si}]`;
    if (!source || typeof source !== 'object' || Array.isArray(source)) {
      errors.push(`${label} must be an object`);
      continue;
    }
    if (!isSkillName(source.id)) {
      errors.push(`${label}.id must be a valid kebab-case identifier, got ${JSON.stringify(source.id)}`);
    } else if (seenSourceIds.has(source.id)) {
      errors.push(`${label}.id duplicate source id: ${source.id}`);
    } else {
      seenSourceIds.add(source.id);
    }

    if (typeof source.repo !== 'string' || !REPO_RE.test(source.repo)) {
      errors.push(`${label}.repo must be "owner/repo", got ${JSON.stringify(source.repo)}`);
    }
    if (!isSafeBranchName(source.branch)) {
      errors.push(`${label}.branch is invalid: ${JSON.stringify(source.branch)}`);
    }
    if (typeof source.commit !== 'string' || !SHA_RE.test(source.commit)) {
      errors.push(`${label}.commit must be a 40-char lowercase hex SHA, got ${JSON.stringify(source.commit)}`);
    }
    if (!isSafeRelativePosixPath(source.license)) {
      errors.push(`${label}.license must be a safe relative POSIX path, got ${JSON.stringify(source.license)}`);
    }
    if (!Array.isArray(source.skills) || source.skills.length === 0) {
      errors.push(`${label}.skills must be a non-empty array`);
      continue;
    }
    const seenPaths = new Set();
    for (const [ki, skill] of source.skills.entries()) {
      const kLabel = `${label}.skills[${ki}]`;
      if (!skill || typeof skill !== 'object' || Array.isArray(skill)) {
        errors.push(`${kLabel} must be an object`);
        continue;
      }
      if (!isSkillName(skill.name)) {
        errors.push(`${kLabel}.name must be a valid kebab-case skill name, got ${JSON.stringify(skill.name)}`);
      } else if (firstPartySet.has(skill.name)) {
        errors.push(`${kLabel}.name collides with first-party skill: ${skill.name}`);
      } else if (seenSkillNames.has(skill.name)) {
        errors.push(`${kLabel}.name duplicate external skill name: ${skill.name}`);
      } else {
        seenSkillNames.add(skill.name);
      }
      if (!isSafeRelativePosixPath(skill.path)) {
        errors.push(`${kLabel}.path must be a safe relative POSIX path, got ${JSON.stringify(skill.path)}`);
      } else if (seenPaths.has(skill.path)) {
        errors.push(`${kLabel}.path duplicate path in source ${source.id}: ${skill.path}`);
      } else {
        seenPaths.add(skill.path);
      }
    }
  }
  return errors;
}

export function loadUpstreamSkillsLock(lockPath = DEFAULT_LOCK_PATH, firstPartyNames = getFirstPartySkillNames()) {
  const data = JSON.parse(readFileSync(lockPath, 'utf8'));
  const errors = validateLockSchema(data, firstPartyNames);
  if (errors.length > 0) {
    throw new Error(`Invalid upstream skills lock (${lockPath}):\n${errors.map(e => '  - ' + e).join('\n')}`);
  }
  return data;
}

export function extractReadmeExternalSkills(readmeText) {
  const normalized = readmeText.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  const start = lines.findIndex(line => /^##\s+外部精选技能\s*$/.test(line));
  if (start < 0) return [];
  const names = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i];
    if (/^##\s+/.test(line)) break;
    if (!line.trimStart().startsWith('|')) continue;
    const cells = line.split('|');
    if (cells.length < 3) continue;
    const firstCell = cells[1].trim();
    if (!firstCell || /^:?-+:?$/.test(firstCell)) continue;
    for (const [, name] of firstCell.matchAll(/`([a-z0-9]+(?:-[a-z0-9]+)*)`/g)) {
      names.push(name);
    }
  }
  return names.sort();
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if (first === '"' && last === '"') {
      return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    }
    if (first === "'" && last === "'") {
      return trimmed.slice(1, -1).replace(/''/g, "'");
    }
  }
  return trimmed;
}

function parseSingleLineYamlValue(raw) {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('#')) return '';
  const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]+#/.exec(trimmed);
  return unquoteYamlScalar(quoted?.[1] ?? trimmed);
}

export function parseExternalSkillFrontmatter(text, expectedName) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) {
    return { ok: false, error: 'missing YAML frontmatter' };
  }
  const body = normalized.slice(match[0].length).trim();
  if (!body) {
    return { ok: false, error: 'SKILL.md body is empty' };
  }
  const lines = match[1].split('\n');
  const fields = Object.create(null);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || /^[ \t]*#/.test(line)) continue;
    if (/^[\s]/.test(line)) continue;
    const keyMatch = /^([A-Za-z0-9_-]+)[ \t]*:(.*)$/.exec(line);
    if (!keyMatch) continue;
    const key = keyMatch[1];
    const rawValue = keyMatch[2].trim();
    if ((key === 'name' || key === 'description') && Object.hasOwn(fields, key)) {
      return { ok: false, error: `duplicate top-level frontmatter key: ${key}` };
    }
    if (/^[>|](?:[+-]\d*|\d+[+-]?)?(?:[ \t]+#.*)?$/.test(rawValue)) {
      const style = rawValue[0];
      const blockLines = [];
      let j = i + 1;
      while (j < lines.length) {
        const nextLine = lines[j];
        if (!nextLine.trim()) {
          blockLines.push('');
          j++;
          continue;
        }
        if (/^[ \t]+/.test(nextLine)) {
          blockLines.push(nextLine.trim());
          j++;
          continue;
        }
        break;
      }
      i = j - 1;
      fields[key] = blockLines
        .join(style === '>' ? ' ' : '\n')
        .replace(style === '>' ? /\s+/g : /\n{3,}/g, style === '>' ? ' ' : '\n\n')
        .trim();
    } else if (key === 'description' && rawValue === '') {
      const indentedLines = [];
      let j = i + 1;
      while (j < lines.length) {
        const nextLine = lines[j];
        if (!nextLine.trim()) {
          j++;
          continue;
        }
        if (/^[ \t]+/.test(nextLine)) {
          indentedLines.push(nextLine.trim());
          j++;
          continue;
        }
        break;
      }
      i = j - 1;
      fields[key] = indentedLines.join(' ').replace(/\s+/g, ' ').trim();
    } else {
      fields[key] = parseSingleLineYamlValue(rawValue);
    }
  }

  const description = (fields.description ?? '').trim();
  if (!description) {
    return { ok: false, error: 'missing or empty frontmatter description' };
  }

  if (Object.hasOwn(fields, 'name')) {
    const declaredName = fields.name.trim();
    if (!isSkillName(declaredName)) {
      return { ok: false, error: `invalid frontmatter name: ${JSON.stringify(declaredName)}` };
    }
    if (expectedName && declaredName !== expectedName) {
      return { ok: false, error: `frontmatter name "${declaredName}" does not match expected "${expectedName}"` };
    }
    return { ok: true, name: declaredName, description };
  }

  return { ok: true, name: expectedName, description };
}

export function validateSkillDirectory(dir, expectedName, { external = true } = {}) {
  const rootStat = lstatSync(dir);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw new Error(`skill directory must be a real directory (not a symlink): ${dir}`);
  }
  let hasRootSkill = false;
  function walk(current, relPrefix) {
    for (const entry of readdirSync(current)) {
      const full = join(current, entry);
      const rel = relPrefix ? `${relPrefix}/${entry}` : entry;
      if (entry === '.git') {
        throw new Error(`skill "${expectedName}" contains forbidden .git entry: ${rel}`);
      }
      const st = lstatSync(full);
      if (st.isSymbolicLink()) {
        throw new Error(`skill "${expectedName}" contains forbidden symlink: ${rel}`);
      }
      if (st.isDirectory()) {
        walk(full, rel);
      } else if (st.isFile()) {
        if (rel === 'SKILL.md') hasRootSkill = true;
        else if (entry === 'SKILL.md' && (external || !rel.startsWith('evals/'))) {
          throw new Error(`skill "${expectedName}" contains nested SKILL.md: ${rel}`);
        }
      } else {
        throw new Error(`skill "${expectedName}" contains unsupported file type: ${rel}`);
      }
    }
  }
  walk(dir, '');
  if (!hasRootSkill) {
    throw new Error(`skill "${expectedName}" is missing SKILL.md`);
  }
  if (external) {
    const text = readFileSync(join(dir, 'SKILL.md'), 'utf8');
    const parsed = parseExternalSkillFrontmatter(text, expectedName);
    if (!parsed.ok) {
      throw new Error(`external skill "${expectedName}" failed frontmatter check: ${parsed.error}`);
    }
  }
}

export function parseSourceUrlMap(values = []) {
  const map = new Map();
  for (const raw of values) {
    const sepIndex = raw.indexOf('=');
    if (sepIndex <= 0 || sepIndex === raw.length - 1) {
      throw new Error(`invalid --source-url value "${raw}"; expected <id>=<url>`);
    }
    const id = raw.slice(0, sepIndex).trim();
    const url = raw.slice(sepIndex + 1).trim();
    map.set(id, url);
  }
  return map;
}

export function resolveSourceUrl(source, sourceUrlMap = new Map()) {
  return sourceUrlMap.get(source.id) ?? `https://github.com/${source.repo}.git`;
}

export function git(args, { cwd, allowFail = false, timeout = 120_000, maxBuffer = 64 * 1024 * 1024 } = {}) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const result = spawnSync('git', [...GIT_CONFIG_FLAGS, ...args], {
    cwd,
    env,
    encoding: 'utf8',
    timeout,
    maxBuffer,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (!allowFail && result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(`git ${args.join(' ')} failed (exit ${result.status})${detail ? `: ${detail}` : ''}`);
  }
  return result;
}

export function initTempGitRepo(gitDir) {
  git(['init', '--quiet', gitDir]);
}

export function resolveRemoteBranchHead(url, branch) {
  const result = git(['ls-remote', '--exit-code', '--heads', url, `refs/heads/${branch}`]);
  const line = result.stdout.trim().split(/\r?\n/)[0] ?? '';
  const sha = line.split(/\s+/)[0] ?? '';
  if (!SHA_RE.test(sha)) {
    throw new Error(`unexpected ls-remote response for ${url} refs/heads/${branch}: ${JSON.stringify(line)}`);
  }
  return sha;
}

export function fetchCommit(gitDir, url, branch, commit) {
  const direct = git(['-C', gitDir, 'fetch', '--no-tags', '--depth', '1', url, commit], { allowFail: true });
  if (direct.status !== 0) {
    git(['-C', gitDir, 'fetch', '--no-tags', url, `refs/heads/${branch}`]);
  }
  const verified = git(['-C', gitDir, 'rev-parse', '--verify', `${commit}^{commit}`]).stdout.trim();
  if (verified !== commit) {
    throw new Error(`fetched commit mismatch for ${url}: expected ${commit}, got ${verified}`);
  }
}

export function parseLsTree(stdout) {
  if (!stdout) return [];
  return stdout
    .split('\0')
    .filter(Boolean)
    .map(record => {
      const tab = record.indexOf('\t');
      if (tab < 0) throw new Error(`malformed git ls-tree record: ${JSON.stringify(record)}`);
      const header = record.slice(0, tab);
      const path = record.slice(tab + 1);
      const [mode, type, oid] = header.split(' ');
      return { mode, type, oid, path };
    });
}

export function inspectCommitPaths(gitDir, commit, licensePath, skillEntries) {
  const paths = [licensePath, ...skillEntries.map(s => s.path)];
  const result = git(['-C', gitDir, 'ls-tree', '-r', '-z', commit, '--', ...paths]);
  const entries = parseLsTree(result.stdout);

  const licenseEntry = entries.find(e => e.path === licensePath);
  if (!licenseEntry || licenseEntry.type !== 'blob' || !REGULAR_BLOB_MODES.has(licenseEntry.mode)) {
    throw new Error(`missing or non-regular license file "${licensePath}" at commit ${commit}`);
  }

  for (const skill of skillEntries) {
    const prefix = `${skill.path}/`;
    const skillEntriesInTree = entries.filter(e => e.path === skill.path || e.path.startsWith(prefix));
    if (skillEntriesInTree.length === 0) {
      throw new Error(`missing skill directory "${skill.path}" (skill "${skill.name}") at commit ${commit}`);
    }
    let hasRootSkill = false;
    for (const entry of skillEntriesInTree) {
      if (entry.mode === '120000') {
        throw new Error(`forbidden symlink "${entry.path}" in skill "${skill.name}" at commit ${commit}`);
      }
      if (entry.mode === '160000') {
        throw new Error(`forbidden submodule "${entry.path}" in skill "${skill.name}" at commit ${commit}`);
      }
      if (entry.type !== 'blob' || !REGULAR_BLOB_MODES.has(entry.mode)) {
        throw new Error(`unsupported git entry "${entry.mode} ${entry.type} ${entry.path}" in skill "${skill.name}" at commit ${commit}`);
      }
      const rel = entry.path.slice(prefix.length);
      if (rel === '.git' || rel.startsWith('.git/') || rel.includes('/.git/')) {
        throw new Error(`forbidden .git entry "${entry.path}" in skill "${skill.name}" at commit ${commit}`);
      }
      if (rel === 'SKILL.md') hasRootSkill = true;
      else if (rel.endsWith('/SKILL.md')) {
        throw new Error(`forbidden nested SKILL.md "${entry.path}" in skill "${skill.name}" at commit ${commit}`);
      }
    }
    if (!hasRootSkill) {
      throw new Error(`missing "${skill.path}/SKILL.md" (skill "${skill.name}") at commit ${commit}`);
    }
  }
  return entries;
}

export function checkoutCommitPaths(gitDir, commit, paths) {
  git(['-C', gitDir, 'checkout', commit, '--', ...paths]);
}

import { existsSync, lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { repoRoot } from './build-paths.mjs';

export function compareCodeUnits(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function isSkillName(name) {
  return typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

function unquote(raw) {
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

function parseDescription(raw) {
  if (!raw || raw.startsWith('#')) return '';
  // Match the closing quote before recognizing a comment. Other fields keep their strict syntax.
  const quoted = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*')[ \t]+#/.exec(raw);
  return unquote(quoted?.[1] ?? raw);
}

function parseBool(raw) {
  if (raw === undefined) return undefined;
  const lowered = unquote(raw).toLowerCase();
  if (lowered === 'true' || lowered === 'yes' || lowered === 'on' || lowered === '1') return true;
  if (lowered === 'false' || lowered === 'no' || lowered === 'off' || lowered === '0') return false;
  return null;
}

export function parseSkillMarkdown(text, fallbackName) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) return undefined;
  const lines = match[1].split('\n');
  const fields = Object.create(null);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // Only top-level fields control the skill name and invocation policy.
    if (/^[\s#]/.test(line)) continue;
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const rawValue = line.slice(sep + 1).trim();
    if (Object.hasOwn(fields, key)) return undefined;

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
    } else {
      fields[key] = rawValue;
    }
  }

  const name = fields.name === undefined ? fallbackName : unquote(fields.name);
  const description = parseDescription(fields.description);
  const whenToUse = fields.whenToUse === undefined ? undefined : unquote(fields.whenToUse);
  const disableModel = parseBool(fields['disable-model-invocation']);
  const userInvocable = parseBool(fields['user-invocable']);
  if (!isSkillName(name) || !description.trim() || disableModel === null || userInvocable === null) {
    return undefined;
  }
  return {
    frontmatter: {
      name,
      description,
      ...(whenToUse ? { whenToUse } : {}),
      modelInvocable: disableModel !== true,
      userInvocable: userInvocable ?? true,
    },
    content: normalized.slice(match[0].length).trim(),
  };
}

export function validateSkillDirectory(dir, expectedName, { allowEvalNestedSkill = true, requireExplicitName = true } = {}) {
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
        else if (entry === 'SKILL.md' && (!allowEvalNestedSkill || !rel.startsWith('evals/'))) {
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
  const skillFile = join(resolve(dir), 'SKILL.md');
  const text = readFileSync(skillFile, 'utf8');
  const parsed = parseSkillMarkdown(text, requireExplicitName ? undefined : expectedName);
  if (!parsed || !parsed.content) {
    throw new Error(`skill "${expectedName}" has invalid SKILL.md frontmatter or empty body`);
  }
  if (parsed.frontmatter.name !== expectedName) {
    throw new Error(`skill "${expectedName}" frontmatter name "${parsed.frontmatter.name}" does not match expected "${expectedName}"`);
  }
  return {
    name: expectedName,
    dir: resolve(dir),
    skillFile,
    frontmatter: parsed.frontmatter,
    content: parsed.content,
  };
}

export function discoverSkills(roots = ['skills'], baseDir = repoRoot) {
  const seen = new Set();
  const entries = [];
  for (const root of roots) {
    const rootDir = join(baseDir, root);
    if (!existsSync(rootDir)) continue;
    const children = readdirSync(rootDir, { withFileTypes: true })
      .filter(entry => entry.isDirectory() || entry.isSymbolicLink())
      .sort((a, b) => compareCodeUnits(a.name, b.name));
    for (const child of children) {
      if (!isSkillName(child.name)) {
        throw new Error(`Invalid skill directory name in ${root}/: ${child.name}`);
      }
      if (seen.has(child.name)) {
        throw new Error(`Duplicate skill name: ${child.name}`);
      }
      seen.add(child.name);
      const validated = validateSkillDirectory(join(rootDir, child.name), child.name, {
        allowEvalNestedSkill: true,
        requireExplicitName: true,
      });
      entries.push({
        name: child.name,
        root,
        sourceDir: `${root}/${child.name}`,
        skillFile: `${root}/${child.name}/SKILL.md`,
        dir: validated.dir,
        frontmatter: validated.frontmatter,
        modelInvocable: validated.frontmatter.modelInvocable,
        userInvocable: validated.frontmatter.userInvocable,
        isManual: !validated.frontmatter.modelInvocable,
      });
    }
  }
  return entries.sort((a, b) => compareCodeUnits(a.name, b.name));
}

export function extractReadmeIndexedSkills(readmeText) {
  const names = new Set();
  for (const match of readmeText.matchAll(/\[`([a-z0-9]+(?:-[a-z0-9]+)*)`\]\(\1\/SKILL\.md\)/g)) {
    names.add(match[1]);
  }
  return [...names].sort(compareCodeUnits);
}

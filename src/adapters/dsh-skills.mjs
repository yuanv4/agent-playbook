import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SKILL_PROVIDER_NAME = 'ue427-blueprint';
export const BUNDLED_SKILL_RANK = 600;

const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function defaultSkillsRoot() {
  return fileURLToPath(new URL('../../skills', import.meta.url));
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

function parseBool(raw) {
  if (raw === undefined) return undefined;
  const lowered = unquote(raw).toLowerCase();
  if (lowered === 'true' || lowered === 'yes' || lowered === 'on' || lowered === '1') return true;
  if (lowered === 'false' || lowered === 'no' || lowered === 'off' || lowered === '0') return false;
  return null;
}

export function parseSkillMarkdown(text, fallbackName) {
  const normalized = text.replace(/\r\n/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) return undefined;
  const fields = Object.create(null);
  for (const line of match[1].split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const value = line.slice(sep + 1).trim();
    fields[key] = value;
  }
  const name = fields.name === undefined ? fallbackName : unquote(fields.name);
  const description = fields.description === undefined ? '' : unquote(fields.description);
  const whenToUse = fields.whenToUse === undefined ? undefined : unquote(fields.whenToUse);
  const disableModel = parseBool(fields['disable-model-invocation']);
  const userInvocable = parseBool(fields['user-invocable']);
  if (!name || !NAME_RE.test(name) || !description || disableModel === null || userInvocable === null) {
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

async function readSkill(root, name, signal) {
  signal?.throwIfAborted();
  const dir = join(root, name);
  const path = join(dir, 'SKILL.md');
  let text;
  try {
    text = await readFile(path, { encoding: 'utf8', signal });
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
  const parsed = parseSkillMarkdown(text, name);
  if (!parsed || parsed.frontmatter.name !== name || !parsed.content) return undefined;
  const { description, whenToUse, modelInvocable, userInvocable } = parsed.frontmatter;
  return {
    name, description, ...(whenToUse ? { whenToUse } : {}),
    invocation: { modelInvocable, userInvocable },
    resourceBase: { kind: 'directory', path: dir },
    path, content: parsed.content,
  };
}

function bundledProvider(provider, root, accepts) {
  return {
    name: provider,
    async list({ signal } = {}) {
      signal?.throwIfAborted();
      let entries;
      try {
        entries = await readdir(root, { withFileTypes: true });
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
      const names = entries.filter(entry => entry.isDirectory() && NAME_RE.test(entry.name) && accepts(entry.name))
        .map(entry => entry.name).sort();
      const skills = await Promise.all(names.map(name => readSkill(root, name, signal)));
      return skills.filter(Boolean).map(({ content, ...summary }) => ({
        ...summary, provider, source: 'bundled', rank: BUNDLED_SKILL_RANK, locator: summary.resourceBase.path,
      }));
    },
    async get(candidate, { signal } = {}) {
      const name = candidate?.name;
      if (typeof name !== 'string' || !NAME_RE.test(name) || !accepts(name)) return undefined;
      const skill = await readSkill(root, name, signal);
      return skill && { ...skill, provider, source: 'bundled' };
    },
  };
}

// Keep UE registration tied to the editor adapter so a standalone UE plugin can own it.
export function createUe427SkillProvider({ skillsRoot } = {}) {
  return bundledProvider(SKILL_PROVIDER_NAME, skillsRoot ?? defaultSkillsRoot(), name => skillsRoot != null || name.startsWith('ue427-'));
}

export function createWorkflowSkillProvider() {
  return bundledProvider('game-workflows', defaultSkillsRoot(), name => !name.startsWith('ue427-'));
}

export function registerUe427Skills(ctx, options = {}) {
  const mount = (targetCtx) => {
    if (typeof targetCtx?.skills?.registerProvider !== 'function') return undefined;
    return targetCtx.skills.registerProvider(() => createUe427SkillProvider(options));
  };
  if (typeof ctx?.inject === 'function') {
    ctx.inject(['skills'], (skillCtx) => {
      mount(skillCtx);
    });
    return;
  }
  const dispose = mount(ctx);
  if (typeof dispose === 'function' && typeof ctx?.effect === 'function') {
    ctx.effect(() => dispose);
  }
}

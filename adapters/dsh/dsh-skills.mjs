import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSkillName, parseWorkflow, workflowGroups } from '../../skills/catalog.mjs';

export const SKILL_PROVIDER_NAME = 'ue427-blueprint';
export const BUNDLED_SKILL_RANK = 600;

const workflowsRoot = fileURLToPath(new URL('../../skills', import.meta.url));

async function readSkill(root, name, group, signal) {
  if (!isSkillName(name) || (group && !group.names.includes(name))) return undefined;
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
  const parsed = parseWorkflow(text, name, group);
  if (!parsed) return undefined;
  const { description, whenToUse, modelInvocable, userInvocable } = parsed.frontmatter;
  return {
    name, description, ...(whenToUse ? { whenToUse } : {}),
    invocation: { modelInvocable, userInvocable },
    resourceBase: { kind: 'directory', path: dir },
    path, content: parsed.content,
  };
}

function bundledProvider(provider, root, group) {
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
      const skills = await Promise.all(entries.filter(entry => entry.isDirectory())
        .map(entry => readSkill(root, entry.name, group, signal)));
      return skills.filter(Boolean).sort((a, b) => a.name.localeCompare(b.name)).map(({ content, ...summary }) => ({
        ...summary, provider, source: 'bundled', rank: BUNDLED_SKILL_RANK, locator: summary.resourceBase.path,
      }));
    },
    async get(candidate, { signal } = {}) {
      const skill = await readSkill(root, candidate?.name, group, signal);
      if (skill) return { ...skill, provider, source: 'bundled' };
    },
  };
}

// Keep UE registration tied to the editor adapter so a standalone UE plugin can own it.
export function createUe427SkillProvider({ skillsRoot } = {}) {
  if (skillsRoot != null) return bundledProvider(SKILL_PROVIDER_NAME, skillsRoot);
  const group = workflowGroups.ue427;
  return bundledProvider(SKILL_PROVIDER_NAME, join(workflowsRoot, group.directory), group);
}

export function createWorkflowSkillProvider() {
  const group = workflowGroups.general;
  return bundledProvider('dsh-playbook', join(workflowsRoot, group.directory), group);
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

export const workflowGroups = {
  workflows: {
    root: 'workflows',
    modelInvocable: false,
    names: ['ue427'],
  },
  general: {
    root: 'skills',
    modelInvocable: true,
    names: ['doc-ablation', 'doc-gardening', 'experience-capture', 'file-hygiene', 'ops-compose', 'skill-eval', 'worktree-cleanup'],
  },
};

export function getFirstPartySkills(groups = workflowGroups) {
  const seen = new Set();
  const entries = [];
  for (const [groupKey, group] of Object.entries(groups)) {
    for (const name of group.names) {
      if (seen.has(name)) {
        throw new Error(`Duplicate first-party skill name: ${name}`);
      }
      seen.add(name);
      entries.push({
        name,
        group: groupKey,
        root: group.root,
        sourceDir: `${group.root}/${name}`,
        skillFile: `${group.root}/${name}/SKILL.md`,
        modelInvocable: groupSkillModelInvocable(group, name),
      });
    }
  }
  return entries.sort((a, b) => a.name.localeCompare(b.name));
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
  const normalized = text.replace(/\r\n/g, '\n');
  const match = /^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/.exec(normalized);
  if (!match) return undefined;
  const fields = Object.create(null);
  for (const line of match[1].split('\n')) {
    // Only top-level fields control the skill name and invocation policy.
    if (/^[\s#]/.test(line)) continue;
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const key = line.slice(0, sep).trim();
    const value = line.slice(sep + 1).trim();
    if (Object.hasOwn(fields, key)) return undefined;
    fields[key] = value;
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

export function groupSkillModelInvocable(group, name) {
  if (group.manualNames?.includes(name)) return false;
  if (typeof group.modelInvocable === 'boolean') return group.modelInvocable;
  return true;
}

// Custom skill directories may infer a name from the folder. Bundled workflows must declare it.
export function parseWorkflow(text, name, group) {
  const parsed = parseSkillMarkdown(text, group ? undefined : name);
  if (!parsed?.content || parsed.frontmatter.name !== name) return undefined;
  const { userInvocable, modelInvocable } = parsed.frontmatter;
  if (group && (!userInvocable || modelInvocable !== groupSkillModelInvocable(group, name))) return undefined;
  return parsed;
}

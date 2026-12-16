export const workflowGroups = {
  general: {
    directory: 'pstack',
    modelInvocable: false,
    names: ['architect', 'benchmark-checklist', 'how', 'swarm', 'tdd', 'typescript-best-practices', 'why'],
  },
  ue427: {
    directory: 'ue427',
    modelInvocable: true,
    names: ['ue427-bridge', 'ue427-build-package', 'ue427-develop', 'ue427-diagnose', 'ue427-system-change'],
  },
};

export const ue427StandaloneFiles = [
  'docs/workflows/ue427-toolkit.md',
  'scripts/ue427/audio/README.md',
  'scripts/ue427/audio/soundwave.py',
  'scripts/ue427/performance/README.md',
  'scripts/ue427/performance/build_capture_probe.py',
  'scripts/ue427/performance/native_capture_query.cpp',
  'scripts/ue427/performance/native_engine_state.cpp',
  'scripts/ue427/performance/native_frame_capture.cpp',
  'scripts/ue427/performance/standalone_session.py',
  'scripts/ue427/platform/compact_apk.py',
  'scripts/ue427/platform/device_profiles.py',
];

// DSH registers native tools. Other hosts also need the MCP setup guide.
export function skillSelection(host, group) {
  if (!['dsh', 'codex', 'claude', 'antigravity'].includes(host) ||
      (group !== 'all' && !Object.hasOwn(workflowGroups, group))) return;
  const groups = group === 'all' ? Object.values(workflowGroups) : [workflowGroups[group]];
  const ue = groups.includes(workflowGroups.ue427);
  return { groups, ue, includeMcp: ue && host !== 'dsh', discovery: host === 'claude' ? '.claude/skills' : '.agents/skills' };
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

// Custom skill directories may infer a name from the folder. Bundled workflows must declare it.
export function parseWorkflow(text, name, group) {
  const parsed = parseSkillMarkdown(text, group ? undefined : name);
  if (!parsed?.content || parsed.frontmatter.name !== name) return undefined;
  const { userInvocable, modelInvocable } = parsed.frontmatter;
  if (group && (!userInvocable || modelInvocable !== group.modelInvocable)) return undefined;
  return parsed;
}

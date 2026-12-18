// Independent of runtime discovery so a missing or mis-packaged skill fails verification.
export const ueWorkflowSkills = [
  'ue427-bridge',
  'ue427-build-package',
  'ue427-develop',
  'ue427-diagnose',
  'ue427-system-change',
];

export const ueSkills = [...ueWorkflowSkills, 'ue427-mcp'].sort();

export const generalSkills = [
  'architect',
  'benchmark-checklist',
  'how',
  'swarm',
  'tdd',
  'typescript-best-practices',
  'why',
];

export const workflowSkills = [
  'doc-ablation',
  'doc-gardening',
  'file-hygiene',
];

export const dshSkills = [
  'dsh-grill-me',
  'dsh-handoff',
];

export const domainSkills = [
  'harmonyos-screen-events',
  'ops-compose',
];

export const manualSkills = [...generalSkills, ...dshSkills].sort();
export const allSkills = [...generalSkills, ...workflowSkills, ...ueSkills, ...dshSkills, ...domainSkills].sort();

export function skillRoot(name) {
  if (ueSkills.includes(name)) return 'skills/ue427';
  if (generalSkills.includes(name)) return 'skills/general';
  if (workflowSkills.includes(name)) return 'skills/workflows';
  if (dshSkills.includes(name)) return 'skills/dsh';
  if (domainSkills.includes(name)) return 'skills/domain';
  throw new Error(`Unknown skill ${name}`);
}

export const skillRoots = [...new Set(allSkills.map(skillRoot))].sort();
export const skillFile = name => `${skillRoot(name)}/${name}/SKILL.md`;

// Independent of runtime discovery so a missing or mis-packaged command fails verification.
export const ueSkills = [
  'ue427-bridge',
  'ue427-build-package',
  'ue427-develop',
  'ue427-diagnose',
  'ue427-system-change',
];

export const manualSkills = [
  'architect',
  'benchmark-checklist',
  'how',
  'swarm',
  'tdd',
  'typescript-best-practices',
  'why',
];

export const allSkills = [...ueSkills, ...manualSkills].sort();

export const agentUeSkills = [...ueSkills, 'ue427-mcp'].sort();
export const agentSkills = [...manualSkills, ...agentUeSkills].sort();

export function skillRoot(name) {
  if (name === 'ue427-mcp') return 'skills';
  if (ueSkills.includes(name)) return 'skills/ue427';
  return 'skills/pstack';
}

export const skillRoots = [...new Set(allSkills.map(skillRoot))];
export const skillFile = name => `${skillRoot(name)}/${name}/SKILL.md`;

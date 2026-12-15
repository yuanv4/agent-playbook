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
  'playbook',
  'swarm',
  'tdd',
  'typescript-best-practices',
  'why',
];

export const allSkills = [...ueSkills, ...manualSkills].sort();

export function skillRoot(name) {
  if (ueSkills.includes(name)) return 'workflows/ue427';
  return name === 'playbook' ? 'skills' : 'workflows/pstack';
}

export const skillRoots = [...new Set(allSkills.map(skillRoot))];
export const skillFile = name => `${skillRoot(name)}/${name}/SKILL.md`;

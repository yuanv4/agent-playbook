// Independent of runtime discovery so a missing or mis-packaged skill fails verification.
export const ueWorkflowSkills = [
  'ue427-bridge',
  'ue427-build-package',
  'ue427-develop',
  'ue427-diagnose',
  'ue427-system-change',
];

export const ueSkills = [...ueWorkflowSkills, 'ue427-mcp'].sort();

export const customManualSkills = [];

export const customSkills = [
  'doc-ablation',
  'doc-gardening',
  'experience-capture',
  ...customManualSkills,
  'file-hygiene',
  'harmonyos-screen-events',
  'ops-compose',
  'skill-eval',
].sort();

export const manualSkills = [...customManualSkills].sort();
export const allSkills = [...ueSkills, ...customSkills].sort();

export function skillRoot(name) {
  if (ueSkills.includes(name)) return 'skills/ue427';
  if (customSkills.includes(name)) return 'skills/custom';
  throw new Error(`Unknown skill ${name}`);
}

export const skillRoots = [...new Set(allSkills.map(skillRoot))].sort();
export const skillFile = name => `${skillRoot(name)}/${name}/SKILL.md`;

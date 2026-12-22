// Independent of runtime discovery so a missing skill fails verification.
export const ueSkills = ['ue427'];
export const uePlaybooks = ['build-package', 'develop', 'diagnose', 'system-change'];
export const generalSkills = ['doc-ablation', 'doc-gardening', 'experience-capture', 'file-hygiene', 'ops-compose', 'skill-eval', 'worktree-cleanup'];
export const manualSkills = ['ue427'];
export const allSkills = [...ueSkills, ...generalSkills].sort();
export const skillRoot = name => (ueSkills.includes(name) ? 'workflows' : 'skills');
export const skillFile = name => `${skillRoot(name)}/${name}/SKILL.md`;

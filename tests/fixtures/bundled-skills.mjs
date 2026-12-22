// Independent of runtime discovery so a missing skill fails verification.
export const ueSkills = ['ue427'];
export const uePlaybooks = ['build-package', 'develop', 'diagnose', 'system-change'];
export const generalSkills = ['doc-ablation', 'doc-gardening', 'experience-capture', 'file-hygiene', 'harmonyos-screen-events', 'ops-compose', 'skill-eval'];
export const manualSkills = [];
export const allSkills = [...ueSkills, ...generalSkills].sort();
export const skillFile = name => `skills/${name}/SKILL.md`;

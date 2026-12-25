// Independent of runtime discovery so a missing, extra, or misconfigured skill fails verification.
export const modeSkills = ['altair-mode'];
export const uePlaybooks = ['build-package', 'develop', 'diagnose', 'system-change'];
export const altairPlaybooks = ['design', 'diagnose', 'feature', 'instruction-change', 'investigation', 'multi-phase', 'refactor', 'review', 'verification'];
export const atomicSkills = [
  'benchmark-checklist',
  'blast-radius',
  'codebase-design',
  'diagnosing-bugs',
  'doc-ablation',
  'doc-gardening',
  'domain-modeling',
  'experience-capture',
  'file-hygiene',
  'grilling',
  'handoff',
  'instruction-design',
  'interrogate',
  'skill-eval',
  'tdd',
  'technical-writing',
  'worktree-cleanup',
];
export const principleSkills = [
  'principle-boundary-discipline',
  'principle-build-the-lever',
  'principle-fix-root-causes',
  'principle-make-operations-idempotent',
  'principle-minimize-reader-load',
  'principle-model-the-domain',
  'principle-prove-it-works',
  'principle-sequence-verifiable-units',
];
export const manualSkills = [
  'altair-mode',
  'benchmark-checklist',
  'blast-radius',
  'handoff',
  'interrogate',
  ...principleSkills,
  'tdd',
  'technical-writing',
  'worktree-cleanup',
].sort();
export const retiredSkillNames = [
  'architect',
  'arena',
  'correct',
  'create-verification-skill',
  'figure-it-out',
  'grill-me',
  'how',
  'in-your-own-words',
  'maintain-verification-skill',
  'no-comments',
  'ops-compose',
  'poteto-mode',
  'show-me-your-work',
  'statechart',
  'swarm',
  'typescript-best-practices',
  'ue427',
  'unslop',
  'why',
];
export const allSkills = [...modeSkills, ...atomicSkills, ...principleSkills].sort();
export const skillFile = name => `skills/${name}/SKILL.md`;

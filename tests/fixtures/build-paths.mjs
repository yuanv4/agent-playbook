if (!process.env.PLAYBOOK_BUILD_ROOT) {
  throw new Error('PLAYBOOK_BUILD_ROOT is required (run via npm run check or npm run check:package)');
}
export const buildRoot = process.env.PLAYBOOK_BUILD_ROOT;

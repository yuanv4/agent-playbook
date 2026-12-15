import { fileURLToPath } from 'node:url';

export const buildRoot = process.env.PLAYBOOK_BUILD_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));

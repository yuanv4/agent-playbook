import assert from 'node:assert/strict';
import { symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runNode } from '../tests/subprocess.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export function verifyPackedHost(temporary, files) {
  const packageRoot = join(temporary, 'package');
  for (const name of ['adapters/dsh/index.d.ts', 'adapters/dsh/dsh.js', 'src/client.js', 'locale/en.json', 'locale/zh.json']) assert(files.has(name), name);
  for (const file of files) assert(!/^(harness|pstack|node_modules|src\/client)\//.test(file), file);
  for (const file of ['dist/client.js', 'dist/plugin-config.d.ts']) assert(!files.has(file), file);
  symlinkSync(join(root, 'node_modules'), join(temporary, 'node_modules'), 'junction');
  const env = { ...process.env, UE427_SKILL_PACKAGE_ROOT: packageRoot, DSH_HOME: join(temporary, 'profile') };
  const check = args => {
    const result = runNode(args, { cwd: packageRoot, env, timeout: 60_000 });
    assert.equal(result.status, 0, result.stderr + result.stdout);
    if (result.stdout) console.log(result.stdout.trim());
  };
  check(['--input-type=module', '-e', "import * as plugin from 'dsh-playbook'; import assert from 'node:assert/strict'; assert.equal(typeof plugin.apply, 'function'); assert.equal(plugin.name, 'dsh-playbook')"]);
  if (process.env.DSH_INSTALL_DIR) check([join(root, 'scripts/test-runtime.mjs'), 'skills']);
  else console.log('Installed DSH unavailable. Packed host integration skipped.');
  console.log('Verified the unpacked Host, workflow and UE resources.');
}

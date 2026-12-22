import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { buildPlugin } from '../../../../scripts/build-plugin.mjs';

export function createBuiltPlugin(t) {
  let releaseRoot = process.env.PLAYBOOK_RELEASE_ROOT ? resolve(process.env.PLAYBOOK_RELEASE_ROOT) : undefined;
  let version;
  if (!releaseRoot) {
    const base = mkdtempSync(join(tmpdir(), 'agent-playbook 插件-'));
    t.after(() => rmSync(base, { recursive: true, force: true }));
    const built = buildPlugin({ outputDir: join(base, 'release') });
    releaseRoot = built.outputDir;
    version = built.version;
  } else {
    version = JSON.parse(readFileSync(join(releaseRoot, 'plugins', 'agent-playbook', 'plugin.json'), 'utf8')).version;
  }
  const pluginRoot = join(releaseRoot, 'plugins', 'agent-playbook');
  const ue427Root = join(pluginRoot, 'tools', 'ue427');
  const serverEntry = join(ue427Root, 'bin', 'server.mjs');
  return { releaseRoot, pluginRoot, ue427Root, serverEntry, version };
}

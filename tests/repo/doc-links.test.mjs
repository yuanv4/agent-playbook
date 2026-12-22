import test from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRoot } from '../fixtures/build-paths.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const walkMd = dir => readdirSync(dir, { recursive: true })
  .map(file => file.replace(/\\/g, '/'))
  .filter(file => file.endsWith('.md') && !file.includes('/evals/') && !file.startsWith('evals/'))
  .map(file => join(dir, file));

const documents = [
  join(root, 'AGENTS.md'),
  join(root, 'README.md'),
  ...walkMd(join(root, 'tools/ue427/docs')),
  ...walkMd(join(root, 'tools/ue427/scripts')),
  ...walkMd(join(root, 'skills')),
  ...walkMd(join(root, 'workflows')),
  ...walkMd(join(buildRoot, 'dist/mcp')),
];

test('repository and packaged documentation local links resolve to files and headings', () => {
  for (const document of documents) {
    const text = readFileSync(document, 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```/gm, '');
    const links = [...text.matchAll(/\]\(<?([^)>]+)>?\)/g), ...text.matchAll(/^\[[^\]]+\]:\s*<?([^>\s]+)>?/gm)];
    for (const [, link] of links) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      const [path, fragment] = link.split('#');
      const target = path ? resolve(dirname(document), decodeURIComponent(path)) : document;
      accessSync(target);
      if (!fragment || !target.endsWith('.md')) continue;
      const targetText = readFileSync(target, 'utf8');
      const headings = new Set();
      for (const heading of targetText.matchAll(/^#{1,6} +(.+)$/gm)) {
        const base = heading[1].toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\-\s]/gu, '').replace(/ /g, '-').trim();
        let slug = base;
        for (let index = 1; headings.has(slug); index++) slug = `${base}-${index}`;
        headings.add(slug);
      }
      assert.ok(headings.has(decodeURIComponent(fragment)), `${document}: missing heading in ${link}`);
    }
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { accessSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const documents = manifest.files.flatMap(entry => entry.endsWith('/')
  ? readdirSync(join(root, entry), { recursive: true }).map(file => join(entry, file))
  : [entry]).filter(file => file.endsWith('.md'));

test('packaged documentation local links resolve to files and headings', () => {
  for (const document of documents) {
    const text = readFileSync(join(root, document), 'utf8').replace(/^```[^\n]*\n[\s\S]*?^```/gm, '');
    const links = [...text.matchAll(/\]\(<?([^)>]+)>?\)/g), ...text.matchAll(/^\[[^\]]+\]:\s*<?([^>\s]+)>?/gm)];
    for (const [, link] of links) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(link)) continue;
      const [path, fragment] = link.split('#');
      const target = path ? resolve(root, dirname(document), decodeURIComponent(path)) : join(root, document);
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

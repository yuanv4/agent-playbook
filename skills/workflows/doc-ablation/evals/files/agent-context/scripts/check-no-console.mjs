import fs from 'node:fs';
import path from 'node:path';

const srcDir = path.resolve('src');
const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js'));
for (const file of files) {
  const full = path.join(srcDir, file);
  const content = fs.readFileSync(full, 'utf8');
  if (content.includes('console.log(')) {
    console.error(`[no-console] console.log is forbidden in src/: ${file}`);
    process.exit(1);
  }
}
console.log('[no-console] ok');

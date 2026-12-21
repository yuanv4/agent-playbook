import { appendFileSync, existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { runBuildTool } from '../../tools/ue427/src/build/build-runner.mjs';

const [project, mode] = process.argv.slice(2);
const result = await runBuildTool({ action: 'compile', project, engineRoot: process.cwd(), skipStaticCheck: true }, {
  logDir: process.cwd(),
  findEditorPids: async () => [],
  async runProcess() {
    appendFileSync('started', `${process.pid}\n`);
    if (mode === 'hold') {
      const deadline = Date.now() + 15_000;
      while (!existsSync('release')) {
        if (Date.now() >= deadline) throw new Error('Worker was not released');
        await delay(20);
      }
    }
    return { exitCode: 0, output: '' };
  },
});
process.stdout.write(JSON.stringify(result));

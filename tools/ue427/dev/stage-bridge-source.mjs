import { stageBridgeSource } from '../src/bridge-manager.js';

const [flag, output, ...extra] = process.argv.slice(2);
if (flag !== '--output' || !output || extra.length) {
  throw new Error('Usage: node dev/stage-bridge-source.mjs --output <new-directory>');
}
console.log(await stageBridgeSource(output));

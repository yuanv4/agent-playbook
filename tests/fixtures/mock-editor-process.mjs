// Only preloaded in the stdio test child. Simulate the single OS process
// probe so the packaged bridge checker works without a running UE editor.
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';

const probe = (file, args) => {
  if (file !== 'powershell.exe' || !Buffer.from(args.at(-1), 'base64').toString('utf16le').includes('Get-CimInstance Win32_Process')) {
    throw new Error('Unexpected external process in query test');
  }
  const image = join(process.env.UE427_ROOT, 'Engine/Binaries/Win64/UE4Editor.exe');
  return { stdout: JSON.stringify([{ ExecutablePath: image, ProcessId: process.pid }]) };
};
childProcess.execFile = () => { throw new Error('Unexpected execFile'); };
childProcess.execFile[promisify.custom] = async (...args) => probe(...args);
syncBuiltinESMExports();

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ueRoot = fileURLToPath(new URL('../', import.meta.url));
console.log('Real offline fixture verification: clang++ builds DLLs; a separate host loads UE427QueryRun. UE/native bridge compilation is not performed.');
const child = spawn(process.execPath, ['--test', '--test-isolation=none', 'tests/unit/cpp-query-compiler.test.mjs'], { cwd: ueRoot, shell: false, windowsHide: true, stdio: 'inherit' });
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });

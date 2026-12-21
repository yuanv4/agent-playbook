import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root = fileURLToPath(new URL('../../', import.meta.url));
console.log('Real offline fixture verification: clang++ builds DLLs; a separate host loads UE427QueryRun. UE/native bridge compilation is not performed.');
const child = spawn(process.execPath, ['--test', '--test-isolation=none', 'tests/ue427/cpp-query-compiler.test.mjs'], { cwd: root, shell: false, windowsHide: true, stdio: 'inherit' });
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('exit', code => { process.exitCode = code ?? 1; });

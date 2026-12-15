import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import manifest from '../package.json' with { type: 'json' }

const configPath = ts.findConfigFile('.', ts.sys.fileExists, 'tsconfig.json')
if (!configPath) throw new Error('tsconfig.json not found')
const configFile = ts.readConfigFile(configPath, ts.sys.readFile)
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'))
const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, '.')
const declarationEntries = ['src/index.ts', 'src/plugin-config.ts']
const program = ts.createProgram(declarationEntries, {
  ...config.options,
  noEmit: false,
  declaration: true,
  emitDeclarationOnly: true,
  outDir: 'dist',
  rootDir: 'src',
})
for (const entry of declarationEntries) {
  const sourceFile = program.getSourceFile(entry)
  if (!sourceFile) throw new Error(`Declaration entry not found: ${entry}`)
  const result = program.emit(sourceFile)
  if (result.emitSkipped || result.diagnostics.length) {
    throw new Error(ts.formatDiagnosticsWithColorAndContext(result.diagnostics, {
      getCanonicalFileName: name => name,
      getCurrentDirectory: ts.sys.getCurrentDirectory,
      getNewLine: () => ts.sys.newLine,
    }))
  }
}

// Use inherited stdio so builds work in hosts that disallow child-process pipes.
const cli = fileURLToPath(import.meta.resolve('esbuild/bin/esbuild'))
function bundle(...args) {
  const options = ['--bundle', '--log-level=warning', ...args]
  if (process.platform === 'win32') execFileSync(process.execPath, [cli, ...options], { stdio: 'inherit' })
  else execFileSync(cli, options, { stdio: 'inherit' })
}

bundle('src/index.ts', '--outfile=dist/index.js', '--platform=node', '--format=esm',
  '--external:@deepseek-ai/*', '--external:../src/adapters/*')
bundle('src/client/index.tsx', '--outfile=dist/client.js', '--platform=browser', '--format=cjs',
  '--jsx=automatic', '--external:react',
  `--banner:js=window.__ModuleLoader__.load({
	id: ${JSON.stringify(manifest.name)},
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });`,
  `--footer:js=
		return module.exports;
	}
});`)
console.log('built dist/index.js and dist/client.js')

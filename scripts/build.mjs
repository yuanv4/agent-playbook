/**
 * Build `harness/pstack/dsh/dist/`. DSH loads `harness/pstack/dsh/dist/index.js` for the Host and `harness/pstack/dsh/dist/client.js` for the
 * browser. Both are single-file bundles; `@deepseek-ai/*` stays external because
 * the running Harness provides those packages.
 */
import { build } from 'esbuild'
import { unlinkSync, writeFileSync } from 'node:fs'
import ts from 'typescript'

const configPath = ts.findConfigFile('.', ts.sys.fileExists, 'tsconfig.json')
if (!configPath) throw new Error('tsconfig.json not found')
const configFile = ts.readConfigFile(configPath, ts.sys.readFile)
if (configFile.error) throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n'))
const config = ts.parseJsonConfigFileContent(configFile.config, ts.sys, '.')
const declarationEntries = ['harness/pstack/dsh/src/index.ts', 'harness/pstack/dsh/src/plugin-config.ts']
const program = ts.createProgram(declarationEntries, {
  ...config.options,
  noEmit: false,
  declaration: true,
  emitDeclarationOnly: true,
  outDir: 'harness/pstack/dsh/dist',
  rootDir: 'harness/pstack/dsh/src',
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

await build({
  entryPoints: ['harness/pstack/dsh/src/index.ts'],
  outfile: 'harness/pstack/dsh/dist/index.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  external: ['@deepseek-ai/*'],
  logLevel: 'warning',
})

await build({
  entryPoints: ['harness/pstack/dsh/src/client/index.tsx'],
  outfile: 'harness/pstack/dsh/dist/client.cjs',
  bundle: true,
  platform: 'browser',
  format: 'cjs',
  jsx: 'automatic',
  external: ['react', 'react/*', '@deepseek-ai/dsh-client-ui-primitives'],
  logLevel: 'warning',
})

const { readFileSync } = await import('node:fs')
const source = readFileSync('harness/pstack/dsh/dist/client.cjs', 'utf8')
writeFileSync('harness/pstack/dsh/dist/client.js', `window.__ModuleLoader__.load({
	id: "dsh-pstack",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
${source}
		return module.exports;
	}
});
`)
try {
  unlinkSync('harness/pstack/dsh/dist/client.cjs')
} catch {
  // no intermediate artifact
}
console.log('built harness/pstack/dsh/dist/index.js and harness/pstack/dsh/dist/client.js')

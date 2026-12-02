import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { it } from 'node:test'
import ts from 'typescript'
import { Config } from '../dist/index.js'

it('retains preset options in the built entry validation result', () => {
  const config = { agentPreset: 'worker', allowedAgentPresets: ['worker'] }
  assert.deepEqual(Config['~standard'].validate(config), {
    value: { spawnProvider: 'spawn', ...config },
  })
})

it('publishes config and validation types through the package entry', () => {
  const file = resolve('package-type-consumer.ts')
  const source = `
    import { Config, apply, type ConfigType } from 'dsh-pstack'
    import type { Context } from '@deepseek-ai/cordis'
    const config: ConfigType = { agentPreset: 'worker', allowedAgentPresets: ['worker'] }
    // @ts-expect-error preset must be a string
    const invalidPreset: ConfigType = { agentPreset: 42 }
    // @ts-expect-error allowed presets must be strings
    const invalidAllowed: ConfigType = { allowedAgentPresets: [42] }
    void [invalidPreset, invalidAllowed]
    declare const context: Context
    apply(context, { agentPreset: 'worker', allowedAgentPresets: ['worker'] })
    const result = Config['~standard'].validate(config)
    if (result.value) {
      const preset: string | undefined = result.value.agentPreset
      const allowed: string[] | undefined = result.value.allowedAgentPresets
      void [preset, allowed]
    }
  `
  const options: ts.CompilerOptions = {
    noEmit: true,
    strict: true,
    target: ts.ScriptTarget.ES2024,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    types: ['node'],
  }
  const host = ts.createCompilerHost(options)
  const readFile = host.readFile.bind(host)
  const fileExists = host.fileExists.bind(host)
  host.readFile = path => resolve(path) === file ? source : readFile(path)
  host.fileExists = path => resolve(path) === file || fileExists(path)
  const program = ts.createProgram([file], options, host)
  const diagnostics = ts.getPreEmitDiagnostics(program)
  assert.equal(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
    getCanonicalFileName: name => name,
    getCurrentDirectory: host.getCurrentDirectory,
    getNewLine: () => '\n',
  }), '')
})

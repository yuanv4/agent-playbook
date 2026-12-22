import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

const args = process.argv.slice(2)
let spec
let cacheArg
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--cache') {
    if (!args[i + 1]) {
      console.error('Missing directory after --cache')
      process.exit(1)
    }
    cacheArg = args[++i]
  } else if (args[i].startsWith('--')) {
    console.error(`Unknown option: ${args[i]}`)
    process.exit(1)
  } else if (!spec) {
    spec = args[i]
  } else {
    console.error(`Unexpected argument: ${args[i]}`)
    process.exit(1)
  }
}
if (!spec) {
  console.error('Usage: node scripts/ue427/verify-mcp-release.mjs <package-spec> [--cache <dir>]')
  process.exit(1)
}

const EXPECTED_TOOLS = [
  'ue427_read',
  'ue427_search',
  'ue427_inspect_runtime',
  'ue427_bridge',
  'ue427_build',
  'ue427_lookup',
  'ue427_performance',
  'ue427_load',
  'ue427_screenshot',
  'ue427_edit',
  'ue427_save',
  'ue427_play',
  'ue427_compile',
  'ue427_bridge_maintain',
  'ue427_native',
  'ue427_python',
]

const sdk = createRequire(new URL('../../tools/ue427/mcp/package.json', import.meta.url))
const { Client } = sdk('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = sdk('@modelcontextprotocol/sdk/client/stdio.js')

const work = mkdtempSync(join(tmpdir(), 'ue427-release-smoke-'))
const cache = cacheArg ? resolve(cacheArg) : join(work, 'npm-cache')
mkdirSync(cache, { recursive: true })

const launch = process.platform === 'win32'
  ? { command: process.execPath, args: [join(dirname(process.execPath), 'node_modules/npm/bin/npx-cli.js'), '-y', spec] }
  : { command: 'npx', args: ['-y', spec] }

const env = { ...process.env }
delete env.UE427_ROOT
delete env.UE427_IPC
Object.assign(env, {
  npm_config_cache: cache,
  npm_config_update_notifier: 'false',
  npm_config_audit: 'false',
  npm_config_fund: 'false',
  npm_config_yes: 'true',
})

const protocolErrors = []
const client = new Client({ name: 'release-smoke', version: '1.0.0' })
client.onerror = error => protocolErrors.push(error)
const transport = new StdioClientTransport({
  command: launch.command,
  args: launch.args,
  cwd: work,
  env,
  stderr: 'inherit',
})

let closed = false
let toolCount = 0
try {
  await client.connect(transport, { timeout: 60_000 })
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools.map(tool => tool.name).sort(),
    [...EXPECTED_TOOLS].sort(),
  )
  for (const tool of tools) {
    for (const field of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) {
      assert.equal(typeof tool.annotations?.[field], 'boolean', `${tool.name} missing boolean annotations.${field}`)
    }
  }
  toolCount = tools.length
  const response = await client.callTool({ name: 'ue427_read', arguments: { action: 'discover' } })
  assert.notEqual(response.isError, true, response.content?.[0]?.text ?? 'ue427_read discover failed')
  const payload = JSON.parse(response.content[0].text)
  assert.equal(payload.result.freshness, 'offline_catalog')
  assert.deepEqual(
    protocolErrors,
    [],
    `Unexpected MCP protocol errors: ${protocolErrors.map(e => e?.message ?? String(e)).join('; ')}`,
  )
  await transport.close()
  closed = true
  console.log(`PASS: verify-mcp-release (${spec}, ${toolCount} tools)`)
} finally {
  if (!closed) await transport.close().catch(() => {})
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}

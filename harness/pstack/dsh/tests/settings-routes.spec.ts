import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, mock } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import * as clientConnection from '@deepseek-ai/dsh-client-connection'
import { WebServer } from '@deepseek-ai/dsh-host-webserver'
import { OVERLAY_FILENAME, POTETO_STATE_PATH, SETTINGS_SNAPSHOT_PATH } from '../src/ids.ts'
import { DEFAULT_SETTINGS_FILENAME } from '../src/poteto-default.ts'
import { registerPstackPotetoRoutes } from '../src/poteto-routes.ts'
import { registerPstackSettingsRoutes } from '../src/settings-routes.ts'
import type { CatalogHost } from '../src/catalog.ts'

type TestPeer = { principal?: { kind: string } }
type Handler = (req: IncomingMessage, res: ServerResponse, peer?: TestPeer) => void | Promise<void>
type Admit = () => { peer: TestPeer } | { rejection: 401 | 403 | 503 }

describe('settings route authentication', () => {
  it('returns Connection 401/403/503 without reading or writing settings', async () => {
    for (const rejection of [401, 403, 503] as const) {
      const admit = mock.fn(() => ({ rejection }))
      const { ctx, handler } = settingsContext(admit)
      const host = new Proxy({}, {
        get() { throw new Error('settings host must not be touched') },
      })
      registerPstackSettingsRoutes(ctx, host)

      for (const method of ['GET', 'POST']) {
        const response = await request(handler(), method)
        assert.equal(response.status, rejection)
        assert.deepEqual(response.body, {
          error: rejection === 401 ? 'unauthorized' : rejection === 503 ? 'service unavailable' : 'forbidden',
        })
      }
      assert.equal(admit.mock.callCount(), 2)
    }
  })

  it('reuses WebServer admitted owner peer and rejects non-owner peers', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pstack-dsh-route-peer-'))
    try {
      const admit = mock.fn(() => { throw new Error('admit must not run when WebServer already passed a peer') })
      const { ctx, handler } = settingsContext(admit)
      registerPstackSettingsRoutes(ctx, catalogHost(home))

      const owner = await request(handler(), 'GET', undefined, { principal: { kind: 'owner' } })
      assert.equal(owner.status, 200)
      const guest = await request(handler(), 'GET', undefined, { principal: { kind: 'guest' } })
      assert.equal(guest.status, 403)
      assert.deepEqual(guest.body, { error: 'forbidden' })
      assert.equal(admit.mock.callCount(), 0)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

describe('real DSH 0.3 WebServer + Connection integration', () => {
  it('only serves settings and poteto reads and writes for an explicit owner', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pstack-dsh-real-http-'))
    const ctx = new Context()
    try {
      await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
      await ctx.plugin(clientConnection)

      const ownerPeer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
      const guestPeer = ctx.connection.createPeer({ principal: { kind: 'guest' } as never })
      const incompletePeer = { ...ownerPeer, principal: undefined } as unknown as clientConnection.PeerScope
      ctx.connection.authentication.register({
        authenticate(req) {
          const cookie = req.headers instanceof Headers ? req.headers.get('cookie') : req.headers.cookie
          if (cookie === 'session=owner') return ownerPeer
          if (cookie === 'session=guest') return guestPeer
          if (cookie === 'session=incomplete') return incompletePeer
          return undefined
        },
      })

      let enabled = false
      registerPstackSettingsRoutes(ctx, catalogHost(home))
      registerPstackPotetoRoutes(ctx, {
        read: () => ({ enabled, denied: [] }),
        isEnabled: () => enabled,
        setEnabled: async (_sessionId, next) => {
          enabled = next
          return { enabled, denied: [] }
        },
        sync: () => {},
      })

      const origin = ctx.webServer.getOrigin()
      for (const [cookie, requestOrigin, status] of [
        ['', origin, 401],
        ['session=guest', origin, 403],
        ['session=incomplete', origin, 403],
        ['session=owner', 'https://other.example', 403],
        ['session=owner', origin, 200],
      ] as const) {
        const headers = { cookie, 'content-type': 'application/json', origin: requestOrigin }
        const snapshotRes = await fetch(`${origin}${SETTINGS_SNAPSHOT_PATH}`, { headers })
        const save = await fetch(`${origin}${SETTINGS_SNAPSHOT_PATH}`, {
          method: 'PUT', headers, body: JSON.stringify({ potetoDefault: true }),
        })
        const read = await fetch(`${origin}${POTETO_STATE_PATH}?session=s1`, { headers })
        const toggle = await fetch(`${origin}${POTETO_STATE_PATH}`, {
          method: 'POST', headers, body: JSON.stringify({ session: 's1', enabled: true }),
        })
        assert.deepEqual([snapshotRes.status, save.status, read.status, toggle.status], [status, status, status, status], `${cookie} ${requestOrigin}`)
        if (status !== 200) {
          assert.equal(enabled, false)
          continue
        }
        const snapshot = await snapshotRes.json() as { potetoDefault: boolean; catalog: { routes: unknown[] } }
        assert.equal(snapshot.potetoDefault, false)
        assert.equal(snapshot.catalog.routes.length, 1)
        assert.deepEqual(await save.json(), { potetoDefault: true })
        assert.deepEqual(await read.json(), { session: 's1', enabled: false, denied: [] })
        assert.deepEqual(await toggle.json(), { session: 's1', enabled: true, denied: [] })
      }
    } finally {
      await ctx.fiber.dispose()
      await rm(home, { recursive: true, force: true })
    }
  })
})

function settingsContext(admit: Admit = () => ({ peer: { principal: { kind: 'owner' } } })): { ctx: Context; handler: () => Handler } {
  let handler: Handler | undefined
  const ctx = {
    connection: { admit },
    webServer: {
      register: (route: { handler: Handler }) => {
        handler = route.handler
        return () => {}
      },
    },
    effect: (factory: () => () => void) => { factory() },
  } as unknown as Context
  return {
    ctx,
    handler: () => {
      assert.ok(handler)
      return handler
    },
  }
}

async function request(
  handler: Handler,
  method: string,
  body?: unknown,
  peer?: TestPeer,
): Promise<{ status: number; body: unknown }> {
  const socket = new Socket()
  const req = new IncomingMessage(socket)
  req.method = method
  req.url = SETTINGS_SNAPSHOT_PATH
  req.headers = { host: '127.0.0.1:43127' }
  if (body !== undefined) req.push(JSON.stringify(body))
  req.push(null)
  const res = new ServerResponse(req)
  let text = ''
  mock.method(res, 'writeHead', (status: number) => { res.statusCode = status; return res })
  mock.method(res, 'end', (chunk?: unknown) => { text = String(chunk ?? ''); return res })
  try {
    await handler(req, res, peer)
    return { status: res.statusCode, body: JSON.parse(text) as unknown }
  } finally {
    socket.destroy()
  }
}

function catalogHost(home: string): CatalogHost {
  return {
    dshHome: home,
    env: {},
    llm: {
      listProviders: () => [{ id: 'deepseek-official', name: 'DeepSeek' }],
      async listModels() { return [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] },
      async resolveModelInfo() { return { id: 'deepseek-chat', name: 'DeepSeek Chat' } },
    },
  }
}

describe('settings route save body', () => {
  it('round-trips the overlay and the new-session default', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pstack-dsh-route-default-'))
    try {
      const { ctx, handler } = settingsContext()
      registerPstackSettingsRoutes(ctx, catalogHost(home))
      const combined = await request(handler(), 'PUT', {
        overlay: { version: 1, roles: {} }, potetoDefault: true,
      })
      assert.equal(combined.status, 400)
      const save = await request(handler(), 'PUT', { overlay: { version: 1, roles: {} } })
      assert.equal(save.status, 200)
      const body = save.body as { path?: unknown; overlay?: { version?: unknown; roles?: Record<string, unknown> }; potetoDefault?: unknown }
      assert.equal(typeof body.path, 'string')
      assert.equal(body.overlay?.version, 1)
      assert.deepEqual(body.overlay?.roles?.['feature, refactoring'], { inherit: true, routes: [] })
      const defaults = await request(handler(), 'PUT', { potetoDefault: true })
      assert.equal(defaults.status, 200)
      assert.deepEqual(defaults.body, { potetoDefault: true })
      assert.match(await readFile(join(home, DEFAULT_SETTINGS_FILENAME), 'utf8'), /"potetoDefault": true/)
      const snapshot = await request(handler(), 'GET')
      assert.equal(snapshot.status, 200)
      assert.equal((snapshot.body as { potetoDefault?: unknown }).potetoDefault, true)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })

  it('returns 500 JSON instead of throwing when reading a corrupt overlay', async () => {
    const home = await mkdtemp(join(tmpdir(), 'pstack-dsh-route-corrupt-'))
    try {
      await writeFile(join(home, OVERLAY_FILENAME), '{not-json')
      const { ctx, handler } = settingsContext()
      registerPstackSettingsRoutes(ctx, catalogHost(home))
      const response = await request(handler(), 'GET')
      assert.equal(response.status, 500)
      assert.match(String((response.body as { error?: unknown }).error), /not valid JSON/)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  })
})

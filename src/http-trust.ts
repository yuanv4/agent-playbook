import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-host-webserver'
import { PLUGIN_ID } from './model.ts'

/** Connection owns authentication and Host trust. This also checks the browser's origin. */
export function trustedRequest(req: IncomingMessage): boolean {
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const host = req.headers.host
  if (host === undefined) return false
  const origin = req.headers.origin
  if (origin === undefined) return true
  try {
    const originUrl = new URL(origin)
    if (originUrl.protocol !== 'https:' && originUrl.protocol !== 'http:') return false
    return originUrl.host === new URL(`${originUrl.protocol}//${host}`).host
  } catch {
    return false
  }
}

const admissionErrors = { 401: 'unauthorized', 403: 'forbidden', 503: 'service unavailable' }

export function registerOwnerRoute(
  ctx: Context,
  path: string,
  handle: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
): void {
  const webServer = ctx.webServer
  if (webServer === undefined) return
  ctx.effect(() => webServer.register({
    kind: 'exact',
    path,
    handler(req, res, peer) {
      const admission = peer === undefined ? ctx.connection.admit(req) : { peer }
      if ('rejection' in admission) {
        return json(res, admission.rejection, { error: admissionErrors[admission.rejection] })
      }
      if (admission.peer?.principal?.kind !== 'owner' || !trustedRequest(req)) {
        return json(res, 403, { error: 'forbidden' })
      }
      return handle(req, res)
    },
  }), `${PLUGIN_ID}: ${path}`)
}

export function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(JSON.stringify(value))
}

export async function readJson(req: IncomingMessage, maxBytes = 8 * 1024 * 1024): Promise<unknown> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw new Error('request body too large')
    chunks.push(chunk as Buffer)
  }
  if (chunks.length === 0) return {}
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
}

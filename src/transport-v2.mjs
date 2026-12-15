import { request as httpRequest } from 'node:http';
import { randomUUID } from 'node:crypto';
import { link, mkdir, open, rm } from 'node:fs/promises';
import { resolve } from 'node:path';

const MAX_RESPONSE = 8 * 1024 * 1024 + 4096;
const normalize = (path) => resolve(path).replace(/\\/g, '/').toLowerCase();
const pause = (ms) => new Promise(resolveWait => setTimeout(resolveWait, ms));
const clean = value => { if (value === null || typeof value !== 'object') return value; const result = Array.isArray(value) ? Object.setPrototypeOf([], null) : Object.create(null); for (const key of Object.keys(value)) result[key] = clean(value[key]); return result; };
const encode = value => JSON.stringify(clean(value));

export async function discoverEndpoint(dir, project) {
  let endpoint;
  try {
    const file = await open(resolve(dir, 'endpoint.json'), 'r');
    try { const stat = await file.stat(); if (!stat.isFile() || stat.size > 16384) throw new Error(); endpoint = JSON.parse(await file.readFile('utf8')); } finally { await file.close(); }
    const http = new URL(endpoint.http_url), ws = new URL(endpoint.ws_url);
    const validUrl = (url, protocol) => url.protocol === protocol && url.hostname === '127.0.0.1' && Number(url.port) > 0 && !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash;
    if (endpoint.schema !== 'ue427.endpoint.v2' || typeof endpoint.project !== 'string' || normalize(endpoint.project) !== normalize(project) || typeof endpoint.session !== 'string' || !endpoint.session || !Number.isSafeInteger(endpoint.pid) || endpoint.pid <= 0 || typeof endpoint.token !== 'string' || !/^[a-f0-9]{64}$/.test(endpoint.token) || !validUrl(http, 'http:') || !validUrl(ws, 'ws:') || http.port !== ws.port) throw new Error();
    return endpoint;
  } catch { throw Object.assign(new Error('Editor endpoint unavailable or invalid; start the project Editor with the current bridge'), { code: 'editor_endpoint_unavailable' }); }
}

function post(endpoint, path, body, signal) {
  return new Promise((resolvePost, reject) => {
    let connected = false, settled = false;
    const finish = (error, value) => { if (settled) return; settled = true; signal?.removeEventListener('abort', abort); if (error) reject(error); else resolvePost(value); };
    const req = httpRequest(new URL(path, endpoint.http_url), { method: 'POST', headers: { authorization: 'Bearer ' + endpoint.token, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }, agent: false }, response => {
      const chunks = []; let length = 0;
      response.on('data', chunk => { length += chunk.length; if (length > MAX_RESPONSE) { req.destroy(); finish(Object.assign(new Error('Editor response exceeded limit'), { publication: 'uncertain' })); } else chunks.push(chunk); });
      response.on('end', () => {
        if (response.statusCode !== 200) return finish(Object.assign(new Error('Editor transport rejected the request'), { publication: 'uncertain' }));
        try { finish(null, JSON.parse(Buffer.concat(chunks, length).toString('utf8'))); } catch { finish(Object.assign(new Error('Editor transport returned invalid JSON'), { publication: 'uncertain' })); }
      });
      response.on('error', () => finish(Object.assign(new Error('Editor response interrupted'), { publication: 'uncertain' })));
    });
    const abort = () => { req.destroy(); finish(Object.assign(new Error('request wait cancelled'), { code: 'cancelled', publication: 'uncertain' })); };
    signal?.addEventListener('abort', abort, { once: true });
    req.on('socket', socket => { if (!socket.connecting) connected = true; else socket.once('connect', () => { connected = true; }); });
    req.on('error', error => finish(Object.assign(new Error('Editor transport unavailable'), { publication: error.code === 'ECONNREFUSED' && !connected ? 'not_published' : 'uncertain' })));
    req.setTimeout(2000, () => { req.destroy(); finish(Object.assign(new Error('Editor transport timed out'), { publication: 'uncertain' })); });
    if (signal?.aborted) return abort(); req.end(body);
  });
}

async function publish(path, temporary, data) {
  const file = await open(temporary, 'wx');
  try { try { await file.writeFile(data, 'utf8'); } finally { await file.close(); } await link(temporary, path); } finally { await rm(temporary, { force: true }); }
}
export async function submitHttp(endpoint, envelope, signal) { return post(endpoint, '/request', encode(envelope), signal); }
async function readResult(path, signal) {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !signal?.aborted) {
    try { const file = await open(path, 'r'); try { const stat = await file.stat(); if (!stat.isFile() || stat.size > MAX_RESPONSE) throw new Error(); return JSON.parse(await file.readFile('utf8')); } finally { await file.close(); } }
    catch (error) { if (error.code !== 'ENOENT') throw new Error('invalid Editor transport response'); }
    await pause(50);
  }
  throw Object.assign(new Error(signal?.aborted ? 'request wait cancelled' : 'Editor transport response unavailable'), { code: signal?.aborted ? 'cancelled' : 'timeout' });
}
export async function submitMailbox(endpoint, dir, envelope, signal) {
  const requests = resolve(dir, 'requests'), results = resolve(dir, 'submission-results');
  await mkdir(requests, { recursive: true }); await mkdir(results, { recursive: true });
  const id = envelope.request.request_id, nonce = randomUUID(), path = resolve(requests, id + '.json'), output = resolve(results, nonce + '.json');
  await publish(path, path + '.tmp', encode({ ...envelope, submission_id: nonce, token: endpoint.token }));
  try { return await readResult(output, signal); }
  finally { await rm(output, { force: true }); }
}
async function lookupMailbox(endpoint, dir, query, signal) {
  const nonce = randomUUID(), requests = resolve(dir, 'lookups'), results = resolve(dir, 'lookup-results');
  await mkdir(requests, { recursive: true }); await mkdir(results, { recursive: true });
  const path = resolve(requests, nonce + '.json'), output = resolve(results, nonce + '.json');
  await publish(path, path + '.tmp', encode({ ...query, token: endpoint.token }));
  try {
    return await readResult(output, signal);
  } finally { await rm(path, { force: true }); await rm(output, { force: true }); }
}
export async function lookup(endpoint, dir, query, signal) {
  try { return await post(endpoint, '/lookup', encode(query), signal); }
  catch { if (signal?.aborted) throw Object.assign(new Error('request wait cancelled'), { code: 'cancelled' }); return lookupMailbox(endpoint, dir, query, signal); }
}
export function validateSnapshot(snapshot, project, session, id) {
  return snapshot && snapshot.schema === 'ue427.execution.v2' && typeof snapshot.project === 'string' && normalize(snapshot.project) === normalize(project) && snapshot.session === session && snapshot.request_id === id && ['accepted','running','completed','rejected','unknown','not_found'].includes(snapshot.state) && (snapshot.state !== 'completed' || (snapshot.receipt && typeof snapshot.receipt === 'object' && snapshot.receipt.schema === 'ue427-editor-receipt-v1' && typeof snapshot.receipt.project === 'string' && normalize(snapshot.receipt.project) === normalize(project) && snapshot.receipt.session === session && snapshot.receipt.request_id === id));
}

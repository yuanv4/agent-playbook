import { createServer } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

// A real local HTTP endpoint that waits for test-provided receipts.
export async function installTransport(t, project, session = 'session-A', respond) {
  const mailbox = resolve(project, '..', 'Saved', 'UE427EditorBridge');
  await mkdir(resolve(mailbox, 'requests'), { recursive: true }); await mkdir(resolve(mailbox, 'receipts'), { recursive: true });
  const token = 'a'.repeat(64);
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { res.writeHead(400).end(); return; }
    if (req.headers.authorization !== 'Bearer ' + token) { res.writeHead(403).end(); return; }
    const body = req.url === '/request' ? input.request : input;
    const snapshot = { schema: 'ue427.execution.v2', project: body.project, session: body.session, request_id: body.request_id, state: 'accepted' };
    if (req.url === '/request') {
      await writeFile(resolve(mailbox, 'requests', body.request_id + '.json'), JSON.stringify(input));
      const result = respond?.(body);
      if (result) {
        snapshot.receipt = { schema: 'ue427-editor-receipt-v1', project: body.project, session: body.session, request_id: body.request_id, ...result };
        snapshot.state = 'completed';
      }
    } else if (req.url === '/lookup') {
      try { snapshot.receipt = JSON.parse(await readFile(resolve(mailbox, 'receipts', body.request_id + '.json'), 'utf8')); snapshot.state = 'completed'; } catch (error) { if (error.code !== 'ENOENT') { res.writeHead(500).end(); return; } }
    } else { res.writeHead(404).end(); return; }
    const text = JSON.stringify(snapshot); res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) }); res.end(text);
  });
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  t.after(() => new Promise(done => server.close(done)));
  const port = server.address().port;
  await writeFile(resolve(mailbox, 'endpoint.json'), JSON.stringify({ schema: 'ue427.endpoint.v2', project: resolve(project).replace(/\\/g, '/'), session, pid: process.pid, http_url: 'http://127.0.0.1:' + port, ws_url: 'ws://127.0.0.1:' + port, token }));
  return mailbox;
}

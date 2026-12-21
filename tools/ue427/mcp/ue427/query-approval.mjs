import { writeGrant } from './host-grant.mjs';
import { relative } from 'node:path';
import { editorRequest as sendRequest } from '../../src/client.js';
import { createRequest } from '../../src/request.mjs';
import { queryArtifact } from '../../src/reading/query-contract.mjs';
import { isStrictAbsolute, resolveLocal } from './files.mjs';
import { queryResolver, sessionQueryRoot } from './query.mjs';
import { planCandidate } from './query-candidate.mjs';
import { confirmNative, waitForDecision } from './policy.mjs';

const active = new Map();
function deny(message) { throw Object.assign(new Error(message), { code: 'approval_denied' }); }

// Per-call state. The transport chooses the request ID only after the Editor
// endpoint has been checked. Neither the ID nor consent is a tool argument.
export function sessionQueries(args, options) {
  const { project, session } = args;
  const send = options.editorRequest ?? sendRequest;
  const root = sessionQueryRoot(project, session);
  let offer;
  const resolve = queryResolver(options, session, project, value => { offer = value; });
  async function prepareQuery(plan, { signal }) {
    if (!options.queryCandidate) return resolve(plan, { signal });
    offer = await planCandidate({ project, session, plan, candidate: options.queryCandidate, replace: true, signal }, send);
    return queryArtifact(Object.fromEntries(['path', 'sha256', 'engine', 'bridge', 'toolchain', 'policy'].map(key => [key, offer.entry[key]])));
  }

  async function editorRequest(request, context) {
    if (request.operation !== 'query' || !offer) return send(request, context);
    const { signal, queryRuntime } = context;
    const { entry, manifestSha256, engineBuildId } = offer;
    const { queryHash, recipeId, sha256 } = entry;
    const status = async () => (await send(createRequest({ operation: 'status', project, session }), { signal })).report;
    function verify(report) {
      const trust = report?.query_trust;
      if (report?.status !== 'ready' || report.session !== session || report.build_id !== entry.bridge ||
          trust?.version !== 'ue427-session-query-v2' || !/^[0-9a-f]{32}$/i.test(trust.epoch) ||
          !engineBuildId || trust.engineBuildId !== engineBuildId || trust.engine !== entry.engine ||
          !trust.pins || typeof trust.pins !== 'object' || Array.isArray(trust.pins) ||
          !isStrictAbsolute(trust.root) || relative(resolveLocal(trust.root), root)) {
        deny('Session approval unavailable. Check the Editor session and query_trust version before loading new native code.');
      }
      return { epoch: trust.epoch, previousPin: trust.pins[queryHash] ?? '' };
    }
    async function stagedPin() {
      // Resolve the current image and hash the raw manifest bytes, not reserialized JSON.
      let pin;
      await queryResolver(options, session, project, value => { pin = value.manifestSha256; })({ recipeId, queryHash }, { signal });
      signal.throwIfAborted();
      return pin;
    }
    const key = root + '/' + queryHash;
    const pending = active.get(key);
    const initial = verify(queryRuntime);
    if (pending) {
      // The first read can fail after the Editor pins the DLL. Only the
      // fresh handshake below can authorize this caller's own read.
      await waitForDecision(signal, () => pending.catch(() => {}));
      signal.throwIfAborted();
      if (verify(await status()).previousPin !== manifestSha256 || await stagedPin() !== manifestSha256) {
        deny('Concurrent query approval did not authorize this exact candidate.');
      }
      return send(request, context);
    }
    const pinned = initial.previousPin === manifestSha256;
    if (pinned && (!offer.publish || offer.alreadyStaged)) {
      if (offer.publish && await stagedPin() !== manifestSha256) deny('Query manifest changed since candidate planning.');
      return send(request, context);
    }

    async function approveAndRead() {
      signal.throwIfAborted();
      if (pinned) {
        // Another caller may have staged this candidate and left active during preflight.
        let current;
        try { current = await stagedPin(); }
        catch (error) {
          // A missing manifest may be restored only after a new confirmation.
          if (error.code !== 'query_artifact_unavailable') throw error;
        }
        if (current === manifestSha256) return send(request, context);
      }
      const base = options.approvalBase ?? process.env.LOCALAPPDATA;
      if (!base) deny('Local application data is unavailable. Check the MCP service environment before requesting consent.');
      const scope = { phase: 'query.native', project, session, target: request.asset, recipeId, queryHash, sha256, manifestSha256,
        image: offer.sourcePath ?? entry.path, source: request.parameters.querySpec?.source,
        replacing: Boolean(initial.previousPin), staging: Boolean(offer.publish) };
      if (!await confirmNative(options, scope, signal)) deny('New native query was not approved. No DLL was loaded.');
      signal.throwIfAborted();
      const fresh = verify(await status());
      if (fresh.epoch !== initial.epoch || fresh.previousPin !== initial.previousPin) deny('Query approval changed while waiting for consent.');
      if (offer.publish) await offer.publish();
      if (await stagedPin() !== manifestSha256) deny('Query manifest changed during approval.');
      return send(request, { ...context, beforeQueryPublish: requestId => writeGrant(base,
        { ...initial, project, session, queryHash, manifestSha256, requestId }, signal) });
    }
    const task = approveAndRead();
    active.set(key, task);
    try { return await task; }
    finally { active.delete(key); }
  }
  return { prepareQuery, editorRequest };
}

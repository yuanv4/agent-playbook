import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual as same } from 'node:util';
import { CODES, fail } from '../errors.mjs';
import { createRequest, statusRequest } from '../request.mjs';
import { wireProject } from '../request-body.mjs';
import { assessRuntimeIdentity } from '../runtime-identity.mjs';
import { isCompatibleBridge } from '../bridge-compatibility.js';
import { OPS_ABI, isEpoch, isSha, normalizeImports } from './ops-contract.mjs';
import { buildOpsPack, discoverOpsSources } from './ops-builder.mjs';
import {
  commitOpsTrust, planOpsCleanup, prepareOpsTransaction, readOpsTransaction, readOpsTrust,
  stageOpsCandidate, transitionOpsTransaction, verifyOpsCandidate,
} from './ops-store.mjs';

function packMatches(c, pack) {
  return pack?.abiVersion === OPS_ABI && pack.bridgeBuildId === c.bridgeBuildId && pack.engineBuildId === c.engineBuildId &&
    typeof pack.engineRoot === 'string' && wireProject(pack.engineRoot).toLowerCase() === wireProject(c.engineRoot).toLowerCase() &&
    isEpoch(pack.epoch) && (pack.activeManifestSha256 === '' || isSha(pack.activeManifestSha256));
}

function generations(c, pack, candidate, previous) {
  const modules = candidate.manifest.modules;
  if (!packMatches(c, pack) || pack.activeManifestSha256 !== candidate.candidateManifestSha256 ||
      !pack.modules || Object.keys(pack.modules).length !== modules.length) fail('ops_runtime_mismatch', 'Active Ops manifest mismatch');
  return Object.fromEntries(modules.map(m => {
    const live = pack.modules[m.domain];
    if (live?.dllSha256 !== m.dllSha256 || !Number.isSafeInteger(live.generation) || live.generation < 1)
      fail('ops_runtime_mismatch', 'Missing or mismatched active Ops domain ' + m.domain);
    const prior = previous?.modules?.[m.domain];
    if (prior && (!Number.isSafeInteger(prior.generation) || prior.generation < 1 ||
        (prior.dllSha256 === live.dllSha256 ? live.generation !== prior.generation : live.generation <= prior.generation)))
      fail('ops_runtime_mismatch', 'Unexpected activation generation for ' + m.domain);
    return [m.domain, live.generation];
  }));
}

export async function inspectOps(c, { prepare, signal } = {}) {
  const sources = await discoverOpsSources(c);
  const result = { opsInstalled: false, candidateManifestSha256: null, approvedImports: {}, addedImports: {},
    provenanceValid: false, dryRunCleanupCandidates: [], domains: sources.modules.map(m => m.domain) };
  if (!sources.modules.length) return result;
  const trust = await readOpsTrust(c);
  if (trust) {
    result.activeManifestSha256 = trust.activeManifestSha256;
    try {
      const installed = await verifyOpsCandidate(c, sources, { installed: trust.activeManifestSha256 });
      result.opsInstalled = same(installed.approvedImports, trust.approvedImports);
    } catch (error) { result.installedDiagnostic = error.code ?? error.message; }
  }
  let candidate;
  try { candidate = await verifyOpsCandidate(c, sources); }
  catch (error) {
    if (!prepare) result.diagnostic = error.code ?? error.message;
    else {
      await prepare('Build isolated official Ops modules and record per-user build evidence.', 'prepare');
      candidate = await buildOpsPack(c, sources, signal);
    }
  }
  if (candidate) {
    result.provenanceValid = true;
    result.candidateManifestSha256 = candidate.candidateManifestSha256;
    result.approvedImports = candidate.approvedImports;
    for (const [domain, names] of Object.entries(candidate.approvedImports)) {
      const added = names.filter(name => !trust?.approvedImports[domain]?.includes(name));
      if (added.length) result.addedImports[domain] = added;
    }
  }
  try { result.dryRunCleanupCandidates = await planOpsCleanup(c, trust, result.candidateManifestSha256); }
  catch (error) { result.cleanupDiagnostic = error.code ?? error.message; }
  return result;
}

async function liveStatus(c, session) {
  const { report } = await c.editorRequest(statusRequest(c.project, session), { signal: c.signal });
  if (report.session !== session || !isCompatibleBridge(report, 'ops_reload') ||
      assessRuntimeIdentity(report, { pluginPath: c.pluginPath }).state !== 'matched' || !packMatches(c, report.ops_pack))
    fail('ops_runtime_mismatch', 'Cannot verify target Editor session, kernel or engine identity');
  return report.ops_pack;
}

async function stagedEvidence(c, tx) {
  const candidate = await verifyOpsCandidate(c, await discoverOpsSources(c), { installed: tx.candidateManifestSha256 });
  if (!same(tx.approvedImports, candidate.approvedImports)) fail('ops_provenance_invalid', 'Staged imports changed');
  return candidate;
}

// All methods below are called under the engine-wide deployment lock.
export async function stageDeployment(c, args, runtime) {
  const candidate = await verifyOpsCandidate(c, await discoverOpsSources(c), { expected: args.candidateManifestSha256 });
  const trust = await readOpsTrust(c);
  const imports = args.approvedImports === undefined ? trust?.approvedImports : normalizeImports(args.approvedImports);
  if (!same(candidate.approvedImports, imports)) fail(CODES.approvalDenied, 'Review and approve the exact Ops imports from prepare');
  const tx = await prepareOpsTransaction(c, {
    transactionId: c.transactionId, project: c.project, candidateManifestSha256: candidate.candidateManifestSha256,
    expectedDiskManifestSha256: trust?.activeManifestSha256 ?? '', approvedImports: imports,
    ...(runtime && { session: args.session, epoch: runtime.epoch, expectedRuntimeManifestSha256: runtime.activeManifestSha256 }),
  });
  try {
    await stageOpsCandidate(c, candidate);
    return await transitionOpsTransaction(c, tx, 'staged');
  } catch (error) {
    await transitionOpsTransaction(c, tx, 'failed');
    throw error;
  }
}

export async function commitDeployment(c, tx) {
  await stagedEvidence(c, tx);
  await commitOpsTrust(c, tx);
  const result = { outcome: 'deployed', state: 'committed', transactionId: tx.transactionId, requestId: tx.requestId,
    candidateManifestSha256: tx.candidateManifestSha256, runtimeActivated: !!tx.activatedEpoch, diskCommitted: true };
  try { await transitionOpsTransaction(c, tx, 'committed'); }
  catch (error) {
    // Trust is already published. Never roll the kernel back or retry activation.
    Object.assign(result, { outcome: 'failed', errorCode: 'ops_journal_failed', error: error.message });
  }
  return result;
}

export async function deployLive(c, args, permission) {
  if (args.recoverTransactionId) {
    const tx = await readOpsTransaction(c, args.recoverTransactionId);
    if (tx.state !== 'activated_not_committed' || tx.project !== c.project || !tx.session || (args.session && args.session !== tx.session))
      fail('ops_recovery_invalid', 'Recovery requires a matching activated_not_committed transaction');
    if (((await readOpsTrust(c))?.activeManifestSha256 ?? '') !== tx.expectedDiskManifestSha256)
      fail('ops_stale_transaction', 'A newer OpsTrust deployment superseded this transaction');
    const candidate = await stagedEvidence(c, tx);
    const runtime = await liveStatus(c, tx.session);
    if (runtime.epoch !== tx.activatedEpoch || !same(generations(c, runtime, candidate), tx.activatedGenerations))
      fail('ops_recovery_invalid', 'Activation epoch or generations changed');
    c.signal?.throwIfAborted();
    try { return await commitDeployment(c, tx); }
    catch (error) {
      return { state: 'activated_not_committed', outcome: 'activated_not_committed', transactionId: tx.transactionId,
        requestId: tx.requestId, candidateManifestSha256: tx.candidateManifestSha256, runtimeActivated: true, diskCommitted: false,
        errorCode: 'activated_not_committed', error: error.message, nextAction: 'Verify disk and runtime before committing this transaction.' };
    }
  }

  if (typeof c.writeOpsGrant !== 'function') fail(CODES.approvalDenied, 'Missing Ops grant authority');
  const runtime = await liveStatus(c, args.session);
  let tx = await stageDeployment(c, args, runtime);
  let submitted = false, granted = false;
  const facts = () => ({ transactionId: tx.transactionId, requestId: tx.requestId, session: tx.session,
    candidateManifestSha256: tx.candidateManifestSha256, diskCommitted: false, replayAllowed: false });
  try {
    const request = createRequest({ operation: 'ops_reload', project: args.project, session: tx.session, transactionId: tx.transactionId,
      manifestSha256: tx.candidateManifestSha256, expectedRuntimeManifestSha256: tx.expectedRuntimeManifestSha256 });
    tx = await transitionOpsTransaction(c, tx, 'activating', { requestId: randomUUID() });
    await permission('Activate the reviewed native Ops pack ' + tx.candidateManifestSha256 + ' in ' + tx.session, 'ops_reload', false, request);
    const candidate = await stagedEvidence(c, tx);
    const beforeOpsReloadPublish = async requestId => {
      if (granted || requestId !== tx.requestId) fail(CODES.approvalDenied, 'Invalid or repeated Ops grant');
      granted = true;
      await c.checkTarget();
      const sources = await discoverOpsSources(c);
      await verifyOpsCandidate(c, sources, { expected: tx.candidateManifestSha256 });
      await verifyOpsCandidate(c, sources, { installed: tx.candidateManifestSha256 });
      if (((await readOpsTrust(c))?.activeManifestSha256 ?? '') !== tx.expectedDiskManifestSha256)
        fail('ops_stale_transaction', 'OpsTrust changed before activation');
      c.signal?.throwIfAborted();
      return c.writeOpsGrant({ project: wireProject(request.project), session: tx.session, requestId, transactionId: tx.transactionId,
        epoch: tx.epoch, expectedRuntimeManifestSha256: tx.expectedRuntimeManifestSha256,
        candidateManifestSha256: tx.candidateManifestSha256, approvedImports: tx.approvedImports });
    };
    submitted = true;
    const { report } = await c.editorRequest(request, { requestId: tx.requestId, signal: c.signal, beforeOpsReloadPublish });
    if (!granted || report?.status !== 'ok' || report.transaction_id !== tx.transactionId || report.session !== tx.session ||
        report.request_id !== tx.requestId || report.ops_pack?.epoch === tx.epoch) fail('ops_activation_unconfirmed', 'Invalid activation receipt');
    const activatedGenerations = generations(c, report.ops_pack, candidate, runtime);
    tx = await transitionOpsTransaction(c, tx, 'active', { activatedEpoch: report.ops_pack.epoch, activatedGenerations });
  } catch (error) {
    const interrupted = submitted && (c.signal?.aborted || [CODES.cancelled, CODES.timeout].includes(error.code));
    const refused = !interrupted && (!submitted || error.code === CODES.approvalDenied || error.rejectedBeforeExecution || error.recovery?.publication === 'not_published' ||
      (error.recovery?.outcome === 'rejected' && error.report?.possibly_modified === false));
    const state = refused ? 'failed' : 'unknown';
    const journal = await transitionOpsTransaction(c, tx, state).then(() => ({}), e => ({ journalError: e.message }));
    return { ...facts(), ...journal, state, outcome: state, runtimeActivated: refused ? false : null,
      errorCode: error.code ?? CODES.operationFailed, error: error.message, receiptPath: error.receiptPath,
      nextAction: refused ? 'Review the rejection before a new deployment.' : 'Look up the original request. Never replay this transaction.' };
  }
  try { return await commitDeployment(c, tx); }
  catch (error) {
    const journal = await transitionOpsTransaction(c, tx, 'activated_not_committed').then(() => ({}), e => ({ journalError: e.message }));
    return { ...facts(), ...journal, state: 'activated_not_committed', outcome: 'activated_not_committed', runtimeActivated: true,
      errorCode: 'activated_not_committed', error: error.message, nextAction: 'Recover this transaction by ID. Do not reload again.' };
  }
}

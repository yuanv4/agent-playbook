import path from 'node:path';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { QUERY_POLICY, queryEcho } from '../../tools/ue427/src/reading/query-contract.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';

// This artifact is resolved only by in-memory service fixtures. No DLL is opened.
export const queryArtifact = Object.freeze({ path: path.resolve('fixture-query.dll'), sha256: 'a'.repeat(64), engine: '4.27.2|fixture', bridge: BUILD_ID, toolchain: 'fixture|x64', policy: QUERY_POLICY });
export const prepareQuery = async () => queryArtifact;
export function queryEnvelope(request, result) {
  return { schema: 'ue427-editor-receipt-v1', status: 'ok', request_id: result.request_id, operation: 'query', view: 'query', project: result.project, session: result.session, build_id: result.build_id, asset: result.asset, capabilities: ['cpp_query_v1'], report_version: 'ue427-cpp-query-report-v1', scope: 'approved-resident-cpp-query', complete_for_scope: result.complete_for_scope ?? true, limitations: ['Synthetic approved query fixture.'], query: queryEcho(request.query), result };
}
export function validatedQueryEnvelope(request, result) {
  return parseReceipt(JSON.stringify(queryEnvelope(request, result)), { request, requestId: result.request_id });
}

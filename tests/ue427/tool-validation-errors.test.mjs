import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { publicRequest, createRequest } from '../../tools/ue427/src/request.mjs';
import { createUE427Service } from '../../tools/ue427/src/core/index.js';
import { readArguments } from '../../tools/ue427/src/reading/registry.mjs';
import { executeRead, planRead } from '../../tools/ue427/src/reading/reader.mjs';
import { parseReceipt } from '../../tools/ue427/src/protocol.mjs';
import { editorRequest } from '../../tools/ue427/src/client.js';
import { BUILD_ID } from '../../tools/ue427/src/contract/wire.mjs';
import { installTransport } from '../fixtures/support-v2-transport.mjs';

const project = 'D:/witisports-lfs/WiiSport.uproject';
const session = 'session-test-1';
const requestId = '11111111-2222-4333-8444-555555555555';

test('ue427_edit distinguishes invalid action from unexpected keys on valid action=batch', () => {
  assert.throws(
    () => publicRequest('ue427_edit', { project, session, action: 'batch', target: '/Game/UI/WBP_Test', ops: [] }),
    (err) => {
      assert.ok(err instanceof TypeError);
      assert.match(err.message, /unexpected key\(s\) target, ops/);
      assert.match(err.message, /allowed keys: action, project, session, asset, batch/);
      assert.doesNotMatch(err.message, /invalid UE4\.27 edit action/);
      return true;
    },
  );

  assert.throws(
    () => publicRequest('ue427_edit', { project, session, action: 'batch', asset: '/Game/UI/WBP_Test', operations: [] }),
    (err) => {
      assert.match(err.message, /unexpected key\(s\) operations/);
      assert.match(err.message, /allowed keys: action, project, session, asset, batch/);
      return true;
    },
  );

  assert.throws(
    () => publicRequest('ue427_edit', { project, session, action: 'bogus', batch: [] }),
    (err) => {
      assert.match(err.message, /invalid UE4\.27 edit action/);
      assert.match(err.message, /create_blueprint, batch, data_batch, material_batch, actor_batch, save/);
      return true;
    },
  );

  assert.throws(
    () => publicRequest('ue427_edit', { project, session, action: 'save', packages: ['/Game/A'], batch: [] }),
    (err) => {
      assert.match(err.message, /unexpected key\(s\) batch/);
      assert.match(err.message, /allowed keys: action, project, session, packages/);
      return true;
    },
  );

  assert.throws(
    () => publicRequest('ue427_edit', { project, action: 'create_blueprint', asset: '/Game/BP_Test', parentClass: '/Script/Engine.Actor' }),
    /session must be a non-empty string/,
  );

  assert.throws(
    () => publicRequest('ue427_search', { project, packagePath: '/Game' }),
    /session must be a non-empty string/,
  );
});

test('ue427_read data.structure and material.structure report unexpected and allowed keys', async () => {
  const service = createUE427Service({
    editorRequest: async () => { throw new Error('should not call editor'); },
    policy: { authorize: async () => true, assertWritable: async () => {} },
  });
  await assert.rejects(
    () => service.execute('ue427_read', { project, session, target: '/Game/DT_Test', content: 'data.structure', badKey: 1 }),
    /unexpected key\(s\) badKey.*allowed keys: content, project, session, asset, target, row/,
  );
  await assert.rejects(
    () => service.execute('ue427_read', { project, session, target: '/Game/MI_Test', content: 'material.structure', badKey: 1 }),
    /unexpected key\(s\) badKey.*allowed keys: content, project, session, asset, target, name, kind, association, index/,
  );
});

test('ue427_python reports exact offending keys, missing session, and valid execution_mode values', () => {
  assert.throws(
    () => publicRequest('ue427_python', { project, session, script: 'print(1)' }),
    /unexpected key\(s\) script.*allowed keys: project, session, code, execution_mode/,
  );

  assert.throws(
    () => publicRequest('ue427_python', { project, code: 'print(1)', undo_group: true }),
    /session must be a non-empty string/,
  );

  assert.throws(
    () => publicRequest('ue427_python', { project, session, code: 'print(1)', execution_mode: 'ExecuteFile' }),
    /execution_mode.*ExecuteFile.*execute_statement, evaluate_statement, execute_file/,
  );
});

test('ue427_inspect_runtime reports missing session, unexpected fields, and absolute .png path requirement', () => {
  assert.throws(
    () => publicRequest('ue427_inspect_runtime', { project, target: 'state' }),
    /session must be a non-empty string/,
  );

  assert.throws(
    () => publicRequest('ue427_inspect_runtime', { project, session, target: 'state' }),
    /action is required \(one of logs, state, screenshot/,
  );

  assert.throws(
    () => publicRequest('ue427_inspect_runtime', { project, session, action: 'screenshot', output_path: 'undefined\\temp\\shot.png' }),
    /output_path: must be an absolute \.png file path/,
  );
});

test('ue427_read reports clear long package path guidance for subobject paths and unknown fields', () => {
  assert.throws(
    () => readArguments({ project, target: '/Game/Map/L_SP_Result.L_SP_Result:PersistentLevel.L_SP_Result', content: 'blueprint.structure' }),
    /target must be a long package path \(e\.g\. \/Game\/Folder\/Asset without \.ObjectName or :SubObject/,
  );

  assert.throws(
    () => readArguments({ project, assetPath: '/Game/Map/L_SP_Result' }),
    /unexpected key\(s\) assetPath/,
  );
});

test('status=busy (pie_active) rejects write requests before execution without claiming assets may have been modified', async (t) => {
  const root = await mkdtemp(resolve(os.tmpdir(), 'ue427-busy-reject-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const testProject = resolve(root, 'Fixture.uproject');
  const mailbox = await installTransport(t, testProject);

  let mode = 'busy';
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    const body = req.url === '/request' ? input.request : input;
    const receipt = mode === 'busy'
      ? {
          schema: 'ue427-editor-receipt-v1',
          request_id: body.request_id,
          session: body.session,
          project: body.project,
          source: 'editor_memory',
          status: 'busy',
          error: 'pie_active',
        }
      : {
          schema: 'ue427-editor-receipt-v1',
          request_id: body.request_id,
          session: body.session,
          project: body.project,
          source: 'editor_memory',
          status: 'error',
          error: 'python_execution_failed',
        };
    res.end(JSON.stringify({
      schema: 'ue427.execution.v2',
      project: body.project,
      session: body.session,
      request_id: body.request_id,
      state: 'completed',
      receipt,
    }));
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => new Promise((done) => server.close(done)));

  const endpointPath = resolve(mailbox, 'endpoint.json');
  const endpoint = JSON.parse(await readFile(endpointPath, 'utf8'));
  endpoint.http_url = `http://127.0.0.1:${server.address().port}`;
  endpoint.ws_url = `ws://127.0.0.1:${server.address().port}`;
  await writeFile(endpointPath, JSON.stringify(endpoint));

  const request = publicRequest('ue427_python', {
    project: testProject,
    session: 'session-A',
    execution_mode: 'execute_file',
    undo_group: false,
    code: 'print(1)',
  });

  await assert.rejects(
    editorRequest(request),
    (err) => {
      assert.equal(err.code, 'editor_busy');
      assert.equal(err.nativeError, 'pie_active');
      assert.equal(err.recovery.outcome, 'rejected');
      assert.equal(err.recovery.mayHaveModifiedAsset, false);
      assert.match(err.message, /rejected before execution because Editor is busy/);
      assert.doesNotMatch(err.message, /may have modified assets/);
      return true;
    },
  );

  mode = 'error';
  await assert.rejects(
    editorRequest(request),
    (err) => {
      assert.equal(err.code, 'inspection_rejected');
      assert.equal(err.recovery.mayHaveModifiedAsset, true);
      assert.match(err.message, /request may have modified assets/);
      return true;
    },
  );
});

test('blueprint.structure accepts level_script_blueprint receipts and gives actionable recovery for level_not_resident', async () => {
  const mapTarget = '/Game/GameSeaplane/Map/L_SP_Result';
  const req = createRequest({ operation: 'read_blueprint_structure', project, session, asset: mapTarget });
  const receipt = {
    schema: 'ue427-editor-receipt-v1',
    request_id: requestId,
    session,
    project,
    source: 'editor_memory',
    status: 'ok',
    build_id: BUILD_ID,
    capabilities: ['blueprint_structure_v3'],
    asset: `${mapTarget}.L_SP_Result`,
    target_was_resident: true,
    target_load_attempted: false,
    target_loaded_by_request: false,
    dependency_load_side_effects_possible: true,
    saved: false,
    scope: 'authored_blueprint_structure',
    dirty: false,
    parent_class: '/Script/Engine.LevelScriptActor',
    asset_kind: 'level_script_blueprint',
    blueprint_object_path: `${mapTarget}.L_SP_Result:PersistentLevel.L_SP_Result`,
    variables: [],
    graphs: [{
      name: 'GetModuleName',
      guid: '11111111222233334444555566667777',
      function: true,
      nodes: [],
    }],
    omissions: { invalid_graphs: 0, graph_cycle: false, graph_budget: false, invalid_nodes: 0, invalid_pins: 0, invalid_links: 0 },
    truncated: false,
    complete_for_scope: true,
  };

  const parsed = parseReceipt(JSON.stringify(receipt), { requestId, project, request: req });
  assert.equal(parsed.asset_kind, 'level_script_blueprint');
  assert.equal(parsed.blueprint_object_path, receipt.blueprint_object_path);

  assert.throws(
    () => parseReceipt(JSON.stringify({ ...receipt, blueprint_object_path: undefined }), { requestId, project, request: req }),
    /LevelScriptBlueprint object path/,
  );

  const plan = planRead({ project, session, target: mapTarget, content: 'blueprint.structure' });
  const okResult = await executeRead(plan, {
    acquire: async () => ({ report: parsed, receiptPath: 'receipt.json', elapsedMs: 5 }),
  });
  assert.equal(okResult.status, 'ok');
  assert.equal(okResult.facts['blueprint.structure'].asset_kind, 'level_script_blueprint');
  assert.equal(okResult.facts['blueprint.structure'].blueprint_object_path, receipt.blueprint_object_path);

  const notResident = await executeRead(plan, {
    acquire: async () => {
      throw Object.assign(new Error('Editor request failed: level_not_resident'), { code: 'inspection_rejected', nativeError: 'level_not_resident' });
    },
  });
  assert.equal(notResident.status, 'failed');
  assert.match(notResident.recovery.nextAction, /Open the map in the Editor first/);
});

test('runtime inspect screenshot receipt accepts optional capture_source field', () => {
  const ssReq = publicRequest('ue427_inspect_runtime', {
    project, session, action: 'screenshot', output_path: 'C:/Temp/pie.png', target: 'pie', overwrite: true,
  });
  const receipt = {
    schema: 'ue427-editor-receipt-v1',
    request_id: requestId,
    project,
    session,
    source: 'editor_memory',
    status: 'ok',
    build_id: BUILD_ID,
    capabilities: ['runtime_inspect_v1'],
    action: 'screenshot',
    compiled_by_request: false,
    loaded_by_request: false,
    pie_started_by_request: false,
    wrote_file: true,
    output_path: 'C:/Temp/pie.png',
    captured_target: 'pie',
    capture_source: 'slate_viewport',
    width: 2400,
    height: 1080,
    bytes: 123456,
    format: 'png',
  };
  const parsed = parseReceipt(JSON.stringify(receipt), { requestId, project, request: ssReq });
  assert.equal(parsed.capture_source, 'slate_viewport');
  assert.throws(
    () => parseReceipt(JSON.stringify({ ...receipt, capture_source: 'bogus' }), { requestId, project, request: ssReq }),
    /invalid runtime inspect screenshot receipt/,
  );
});

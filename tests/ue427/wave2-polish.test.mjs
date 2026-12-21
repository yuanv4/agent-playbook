import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { renderToolResult } from '../../tools/ue427/src/core/tools.js';
import { parseSavePackages, assertSavePackagesReceipt } from '../../tools/ue427/src/asset-save.mjs';
import { parseActorBatch } from '../../tools/ue427/src/actor/actor-batch.mjs';
import { publicRequest } from '../../tools/ue427/src/request.mjs';
import { BUILD_ID, makeReceipt, parseWith, project } from '../fixtures/support.mjs';

test('renderToolResult attaches inline PNG image content for successful screenshot', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ue427-shot-'));
  try {
    const pngPath = join(dir, 'shot.png');
    const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(pngPath, fakePng);
    const rendered = renderToolResult(
      'ue427_inspect_runtime',
      { action: 'screenshot' },
      { report: { status: 'ok', output_path: pngPath }, receiptPath: 'r.json', elapsedMs: 12 }
    );
    assert.equal(rendered.length, 2);
    assert.equal(rendered[0].type, 'text');
    assert.equal(rendered[1].type, 'image');
    assert.equal(rendered[1].mimeType, 'image/png');
    assert.equal(rendered[1].data, fakePng.toString('base64'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseSavePackages requires explicit /Game/... list and forbids empty or duplicate save_all', () => {
  assert.throws(() => parseSavePackages([]), /non-empty/);
  assert.throws(() => parseSavePackages(['/Engine/Foo']), /invalid package/);
  assert.throws(() => parseSavePackages(['/Game/A', '/Game/a']), /duplicate/);
  assert.deepEqual(parseSavePackages(['/Game/Maps/Main', '/Game/UI/WBP_Hud']), ['/Game/Maps/Main', '/Game/UI/WBP_Hud']);
  assertSavePackagesReceipt({ saved: ['/Game/Maps/Main'], skipped: [], failed: [] }, ['/Game/Maps/Main']);
});

test('publicRequest routes ue427_edit action=save to save_packages', () => {
  const req = publicRequest('ue427_edit', {
    action: 'save',
    project, session: 's',
    packages: ['/Game/UI/WBP_Hud', '/Game/Maps/Main'],
  });
  assert.equal(req.operation, 'save_packages');
  const receipt = makeReceipt({ build_id: BUILD_ID, capabilities: ['explicit_save_v1'], saved: ['/Game/UI/WBP_Hud'], skipped: ['/Game/Maps/Main'], failed: [] });
  assert.deepEqual(parseWith(receipt, req), receipt);
  assert.throws(() => parseWith({ ...receipt, skipped: [] }, req), /save_packages/);
  assert.throws(() => parseWith({ ...receipt, skipped: receipt.saved }, req), /save_packages/);
  assert.throws(() => publicRequest('ue427_edit', { action: 'save', project: 'Demo.uproject', session: 's', packages: req.packages }), /absolute/);
});

test('parseActorBatch accepts spawn_actor and delete_actor with strict validation', () => {
  const batch = parseActorBatch({
    expectedDirty: false,
    operations: [
      { opId: 'sp1', op: 'spawn_actor', classPath: '/Script/Engine.PointLight', label: 'KeyLight', folder: 'Lighting' },
      { opId: 'del1', op: 'delete_actor', actor: { label: 'OldLight' }, expectedClass: '/Script/Engine.PointLight' },
    ],
  });
  assert.equal(batch.operations.length, 2);
  assert.throws(() => parseActorBatch({
    expectedDirty: false,
    operations: [{ opId: 'sp2', op: 'spawn_actor', classPath: 'NoSlash' }],
  }), /classPath/);
});

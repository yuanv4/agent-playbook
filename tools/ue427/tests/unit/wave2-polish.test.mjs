import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { readInlineScreenshot } from '../../mcp/ue427/result.mjs';
import { parseSavePackages, assertSavePackagesReceipt } from '../../src/asset-save.mjs';
import { parseActorBatch } from '../../src/actor/actor-batch.mjs';
import { publicRequest } from '../../src/request.mjs';
import { BUILD_ID, makeReceipt, parseWith, project } from '../fixtures/support.mjs';

test('readInlineScreenshot attaches verified inline PNG image content for successful screenshot', async () => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ue427-shot-')));
  try {
    const localProject = join(dir, 'Demo.uproject');
    writeFileSync(localProject, '{}');
    const pngPath = join(dir, 'shot.png');
    const fakePng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    writeFileSync(pngPath, fakePng);
    const { media, omittedReason } = await readInlineScreenshot(
      { report: { status: 'ok', output_path: pngPath, width: 1, height: 1, bytes: fakePng.length }, receiptPath: 'r.json', elapsedMs: 12 },
      { project: localProject, verifiedPath: pngPath }
    );
    assert.equal(omittedReason, undefined);
    assert.equal(media.length, 1);
    assert.equal(media[0].type, 'image');
    assert.equal(media[0].mimeType, 'image/png');
    assert.equal(media[0].data, fakePng.toString('base64'));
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

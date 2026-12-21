import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkUe427CppDirectory, checkUe427ModuleBoundaries, checkUe427Project } from '../../tools/ue427/src/build/ue427-static-check.mjs';

function makeTempProject() {
  const dir = mkdtempSync(join(tmpdir(), 'ue427-static-check-'));
  mkdirSync(join(dir, 'Source', 'GameRuntime'), { recursive: true });
  writeFileSync(join(dir, 'Demo.uproject'), JSON.stringify({
    FileVersion: 3,
    Modules: [{ Name: 'GameRuntime', Type: 'Runtime' }],
  }));
  return dir;
}

test('checkUe427Project passes clean UE4.27 Runtime project with editor-guarded UnrealEd', () => {
  const dir = makeTempProject();
  try {
    writeFileSync(join(dir, 'Source', 'GameRuntime', 'Actor.h'), [
      '#pragma once',
      '#include "CoreMinimal.h"',
      '#include "Actor.generated.h"',
      'UCLASS() class AMyActor : public AActor { GENERATED_BODY() };',
    ].join('\n'));
    writeFileSync(join(dir, 'Source', 'GameRuntime', 'GameRuntime.Build.cs'), [
      'using UnrealBuildTool;',
      'public class GameRuntime : ModuleRules {',
      '  public GameRuntime(ReadOnlyTargetRules Target) : base(Target) {',
      '    PublicDependencyModuleNames.AddRange(new string[] { "Core", "Engine" });',
      '    if (Target.bBuildEditor) { PrivateDependencyModuleNames.Add("UnrealEd"); }',
      '  }',
      '}',
    ].join('\n'));

    const res = checkUe427Project(join(dir, 'Demo.uproject'));
    assert.equal(res.ok, true);
    assert.equal(res.checkedFiles, 1);
    assert.equal(res.checkedBuildFiles, 1);
    assert.deepEqual(res.issues, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkUe427Project catches generated.h order, UE5 symbols, FGCObject, and unguarded Editor module', () => {
  const dir = makeTempProject();
  try {
    writeFileSync(join(dir, 'Source', 'GameRuntime', 'Bad.h'), [
      '#pragma once',
      '#include "Bad.generated.h"',
      '#include "CoreMinimal.h"',
      'class FHolder : public FGCObject {};',
      'TObjectPtr<AActor> Ptr;',
    ].join('\n'));
    writeFileSync(join(dir, 'Source', 'GameRuntime', 'GameRuntime.Build.cs'), [
      'public class GameRuntime : ModuleRules {',
      '  public GameRuntime(ReadOnlyTargetRules Target) : base(Target) {',
      '    PrivateDependencyModuleNames.Add("UnrealEd");',
      '  }',
      '}',
    ].join('\n'));

    const res = checkUe427Project(join(dir, 'Demo.uproject'));
    assert.equal(res.ok, false);
    const rules = new Set(res.issues.map(i => i.rule));
    assert.ok(rules.has('generated_header_order'));
    assert.ok(rules.has('ue5_forbidden_symbol'));
    assert.ok(rules.has('fgcobject_missing_add_referenced_objects'));
    assert.ok(rules.has('runtime_depends_on_editor_module'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkUe427CppDirectory ignores UE5 symbols inside comments and allows valid FGCObject', () => {
  const dir = makeTempProject();
  try {
    writeFileSync(join(dir, 'Source', 'GameRuntime', 'Safe.h'), [
      '// Do not use TObjectPtr<UObject> or UWorldPartition in UE4.27',
      'class FValidHolder : public FGCObject {',
      '  virtual void AddReferencedObjects(FReferenceCollector& Collector) override {}',
      '};',
    ].join('\n'));
    const res = checkUe427CppDirectory(join(dir, 'Source'), { baseDir: dir });
    assert.deepEqual(res.issues, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('checkUe427ModuleBoundaries strict mode flags editor modules even inside guards', () => {
  const dir = makeTempProject();
  try {
    writeFileSync(join(dir, 'Source', 'GameRuntime', 'GameRuntime.Build.cs'), [
      'if (Target.bBuildEditor) { PrivateDependencyModuleNames.Add("UnrealEd"); }',
    ].join('\n'));
    const strict = checkUe427ModuleBoundaries(dir, { allowEditorGuards: false });
    assert.equal(strict.issues.length, 1);
    assert.equal(strict.issues[0].rule, 'runtime_depends_on_editor_module');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

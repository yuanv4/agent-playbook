import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Source-contract checks; Unreal automation exercises the actual report logic.
const source = readFileSync(new URL('../../tools/ue427/native/QueryRecipes/Source/BlueprintReport.cpp', import.meta.url), 'utf8');

test('variable identity preserves raw reference and requires a unique GUID and name match', () => {
  const identity = source.slice(source.indexOf('void AddVariableIdentity('), source.indexOf('void AddMacroIdentity('));
  for (const field of ['member_name', 'member_guid', 'self_context', 'parent_class_path', 'parent_package_path', 'member_scope', 'resolution', 'declaration', 'variable_identity']) assert.ok(identity.includes(`TEXT("${field}")`), field);
  assert.match(identity, /Reference\.IsSelfContext\(\).*GetMemberScopeName\(\)\.IsEmpty\(\).*Guid\.IsValid\(\)/);
  assert.match(identity, /Variable\.VarName == Name && Variable\.VarGuid == Guid/);
  assert.match(identity, /Matches == 1.*Matches > 1/);
  assert.match(identity, /not compiler resolution or placement eligibility/);
  assert.match(source, /Cast<UK2Node_Variable>\(Node\).*AddVariableIdentity/);
  assert.match(source, /no name-only fallback/);
  assert.match(source, /duplicate matches ambiguous/);
});

test('authored function graph sources are separate from generated function snapshots', () => {
  const graphs = source.slice(source.indexOf('bool AddGraphs('), source.indexOf('bool AddWidgets('));
  assert.match(graphs, /for \(UEdGraph\* Graph : BP->FunctionGraphs\)/);
  for (const field of ['name', 'path', 'guid', 'authored_function_graphs']) assert.ok(graphs.includes(`TEXT("${field}")`), field);
  assert.match(source, /functions view omits authored function graphs/);
  assert.match(source, /one authored function graph/);
});

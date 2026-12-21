import { readFileSync } from 'node:fs';
import { posix } from 'node:path';
import ts from 'typescript';

function dependencies(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  const imports = [];
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) imports.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const [target] = node.arguments;
      if (!target || !ts.isStringLiteralLike(target)) throw new Error(`${file}: cannot verify computed module path`);
      imports.push(target.text);
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return imports;
}

const editor = new Set([
  'tools/ue427/src/client.js', 'tools/ue427/src/bridge-manager.js', 'tools/ue427/src/editor-process.mjs',
  'src/client.js', 'src/bridge-manager.js', 'src/editor-process.mjs',
  'node:child_process', 'child_process',
]);

export function checkModuleBoundaries({ standalone, offline }, read = file => readFileSync(file, 'utf8')) {
  const errors = [];
  const graph = new Map();
  function scan(roots, isolated) {
    const visited = new Set();
    function visit(file, path) {
      if (visited.has(file)) return;
      visited.add(file);
      if (!graph.has(file)) graph.set(file, dependencies(file, read(file)));
      for (const spec of graph.get(file)) {
        const local = spec.startsWith('.');
        const target = local ? posix.join(posix.dirname(file), spec.split(/[?#]/, 1)[0]) : spec;
        const chain = [...path, target];
        if (target.startsWith('@deepseek-ai/') || target.startsWith('adapters/dsh/')) {
          errors.push(`DSH dependency: ${chain.join(' -> ')}`);
        } else if (isolated && editor.has(target)) {
          errors.push(`Editor/process dependency: ${chain.join(' -> ')}`);
        } else if (local && !target.endsWith('.json')) visit(target, chain);
      }
    }
    for (const file of roots) visit(file, [file]);
  }
  scan(standalone, false);
  scan(offline, true);
  return errors;
}

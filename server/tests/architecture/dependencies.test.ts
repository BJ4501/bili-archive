import { readdir, readFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../src/', import.meta.url));
const forbidden: Record<string, string[]> = {
  shared: ['app', 'config', 'modules', 'jobs', 'runtime', 'integrations', 'infrastructure'],
  config: ['app', 'modules', 'jobs', 'runtime', 'integrations', 'infrastructure'],
  infrastructure: ['app', 'modules', 'jobs', 'runtime', 'integrations'],
  integrations: ['app', 'modules', 'jobs', 'runtime'],
  jobs: ['app', 'modules', 'runtime'],
  modules: ['app', 'runtime'],
};

it('enforces layer direction and keeps HTTP, SQL and orchestration separated', async () => {
  const violations: string[] = [];
  for (const name of await readdir(root, { recursive: true })) {
    if (!name.endsWith('.ts')) continue;
    const path = resolve(root, name);
    const parts = name.split(sep);
    const syntax = ts.createSourceFile(name, await readFile(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const imports: string[] = [];
    const visit = (node: ts.Node) => {
      if (
        (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
        node.moduleSpecifier &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        imports.push(node.moduleSpecifier.text);
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.kind === ts.SyntaxKind.ImportKeyword &&
        node.arguments[0] &&
        ts.isStringLiteral(node.arguments[0])
      ) {
        imports.push(node.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    };
    visit(syntax);
    for (const imported of imports) {
      const target = imported.startsWith('.') ? relative(root, resolve(dirname(path), imported)).split(sep) : [];
      const reason = (message: string) => violations.push(`${name} -> ${imported}: ${message}`);
      if (forbidden[parts[0]!]?.includes(target[0]!)) reason('reverse layer dependency');
      if (parts[0] === 'runtime' && target[0] === 'modules' && imported.includes('repository')) {
        reason('runtime must call public module services');
      }
      if (
        parts[0] === 'modules' &&
        target[0] === 'modules' &&
        parts[1] !== target[1] &&
        imported.includes('repository')
      )
        reason('cross-module repository access');
      if (
        /(?:^|[/.])(service|repository)\.ts$/.test(name) &&
        (imported === 'fastify' || imported.startsWith('@fastify/'))
      ) {
        reason('business code must not depend on Fastify');
      }
      if (
        /(?:^|[/.])routes\.ts$/.test(name) &&
        (target[0] === 'integrations' ||
          (target[0] === 'infrastructure' && target[1] === 'database') ||
          imported.includes('repository') ||
          ['better-sqlite3', 'undici', 'node:child_process'].includes(imported))
      ) {
        reason('routes must call services instead of I/O implementations');
      }
    }
  }
  expect(violations).toEqual([]);
});

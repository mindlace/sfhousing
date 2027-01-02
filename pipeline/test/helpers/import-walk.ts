import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, posix, relative, resolve } from 'node:path';
import ts from 'typescript';

const isFile = (p: string): boolean => existsSync(p) && statSync(p).isFile();

/** How Vite is to give a file (`?raw`, `?url`, `?worker`), which is no part of its name. */
const VITE_QUERY = /\?(?:raw|url|worker)$/;

/**
 * The file a relative or `$lib` specifier names: the path, then `.ts`, then `/index.ts`. Null for a
 * package's, '' when there is no such file.
 */
function resolveSpecifier(root: string, fromFile: string, specifier: string): string | null {
  const name = specifier.replace(VITE_QUERY, '');
  let base: string;
  if (name === '$lib' || name.startsWith('$lib/')) base = join(root, 'src/lib', name.slice(5));
  else if (name.startsWith('.')) base = resolve(root, dirname(fromFile), name);
  else return null;
  const candidates = [base, `${base}.ts`, join(base, 'index.ts')];
  if (base.endsWith('.js')) candidates.push(`${base.slice(0, -3)}.ts`);
  const hit = candidates.find(isFile);
  return hit === undefined ? '' : relative(root, hit).split('\\').join(posix.sep);
}

const isImportMetaUrl = (node: ts.Node | undefined): boolean =>
  node !== undefined &&
  ts.isPropertyAccessExpression(node) &&
  node.name.text === 'url' &&
  ts.isMetaProperty(node.expression);

/** Does this import bring nothing but types? */
function onlyTypes(node: ts.ImportDeclaration): boolean {
  const clause = node.importClause;
  if (clause === undefined) return false;
  if (clause.isTypeOnly) return true;
  const named = clause.namedBindings;
  return (
    clause.name === undefined &&
    named !== undefined &&
    ts.isNamedImports(named) &&
    named.elements.length > 0 &&
    named.elements.every((e) => e.isTypeOnly)
  );
}

/**
 * What `text` names of other modules: `imports`, the specifiers of its imports, re-exports and
 * import calls that carry runtime code (not `import type`), and `urls`, those of its
 * `new URL('…', import.meta.url)`. Only literals are read. The text is parsed, so that a string which
 * looks like an import is not taken for one.
 */
function runtimeSpecifiers(text: string): { imports: string[]; urls: string[] } {
  const imports: string[] = [];
  const urls: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      if (!onlyTypes(node)) imports.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && !node.isTypeOnly)
        imports.push((node.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const [name] = node.arguments;
      if (name && ts.isStringLiteralLike(name)) imports.push(name.text);
    } else if (ts.isNewExpression(node) && ts.isIdentifier(node.expression)) {
      const [name, base] = node.arguments ?? [];
      const isUrl = node.expression.text === 'URL' && isImportMetaUrl(base);
      if (isUrl && name && ts.isStringLiteralLike(name)) urls.push(name.text);
    }
    if (deep) ts.forEachChild(node, visit);
  };
  // Import and export statements stand at the top; only the other two can be further in.
  const deep = /\bimport\s*\(|\bimport\.meta\b/.test(text);
  ts.createSourceFile('m.ts', text, ts.ScriptTarget.Latest).statements.forEach(visit);
  return { imports, urls };
}

/** What each text read so far names: a run walks the same modules from many entries. */
const specifiersOf = new Map<string, ReturnType<typeof runtimeSpecifiers>>();

/** The code of a file: a component's scripts, or all of it. Null for what runs nothing. */
function codeOf(root: string, file: string): string | null {
  if (!/\.(?:svelte|[cm]?[jt]s)$/.test(file)) return null;
  const text = readFileSync(join(root, file), 'utf8');
  if (!file.endsWith('.svelte')) return text;
  return [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join('\n');
}

/**
 * Every module reachable from `entries` through imports that carry runtime code (type-only
 * imports skipped), and the files named by a URL beside a module, going on from a module only when
 * `follow` says so; a module not followed is still listed. Package specifiers are not followed.
 * Paths are repo-relative and posix. Throws on an import that names no file; a URL may name a folder
 * or a file yet to be written, and is then left out.
 */
export function runtimeModules(
  root: string,
  entries: readonly string[],
  follow: (mod: string) => boolean
): Set<string> {
  const modules = new Set<string>();
  const queue = [...entries];
  while (queue.length > 0) {
    const file = queue.pop() as string;
    if (modules.has(file)) continue;
    modules.add(file);
    if (!follow(file)) continue;
    const code = codeOf(root, file);
    if (code === null) continue;
    const named = specifiersOf.get(code) ?? runtimeSpecifiers(code);
    specifiersOf.set(code, named);
    const { imports, urls } = named;
    for (const specifier of imports) {
      const hit = resolveSpecifier(root, file, specifier);
      if (hit === '') throw new Error(`no file for the import ${specifier} in ${file}`);
      if (hit !== null) queue.push(hit);
    }
    for (const url of urls) {
      const hit = resolveSpecifier(root, file, url);
      if (hit) queue.push(hit);
    }
  }
  return modules;
}

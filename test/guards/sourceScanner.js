/**
 * Shared parsing for the source guards in this folder.
 *
 * Parses files with oxc-parser, which reads TypeScript without the TypeScript
 * compiler and returns an ESTree AST (ADR-015). Comments and strings are not
 * code, so a guard that walks the AST never counts them.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSync } from 'oxc-parser';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');
const SRC_DIR = path.join(ROOT, 'src');
const SOURCE_EXTENSIONS = new Set(['.ts', '.js', '.cjs', '.mjs']);

/** AST keys that hold positions or metadata rather than child nodes */
const NON_CHILD_KEYS = new Set(['type', 'start', 'end', 'range', 'loc', 'parent']);

/**
 * Parse one source file. Throws on a syntax error, so a guard never scans a
 * partial tree and passes by accident.
 * @param {string} sourceText - File contents
 * @param {string} file - Path relative to the repo root; its extension picks the language
 * @returns {{program: object, text: (node: object) => string, lineOf: (node: object) => number}}
 */
export function parseSource(sourceText, file) {
  const { program, errors } = parseSync(file, sourceText);
  if (errors.length > 0) {
    throw new Error(`Cannot parse ${file}: ${errors.map((error) => error.message).join('; ')}`);
  }
  return {
    program,
    text: (node) => (node ? sourceText.slice(node.start, node.end) : ''),
    lineOf: (node) => sourceText.slice(0, node.start).split('\n').length,
  };
}

/**
 * Call `visit` on every node of the tree, parents before children
 * @param {object} node - Root node
 * @param {(node: object) => void} visit - Called once per node
 */
export function walk(node, visit) {
  visit(node);
  Object.entries(node).forEach(([key, value]) => {
    if (NON_CHILD_KEYS.has(key) || !value || typeof value !== 'object') return;
    const children = Array.isArray(value) ? value : [value];
    children.forEach((child) => {
      if (child && typeof child.type === 'string') walk(child, visit);
    });
  });
}

/** `a.b`, but not `a[b]` */
export const isPropertyAccess = (node) => Boolean(node) && node.type === 'MemberExpression' && !node.computed;

/**
 * Value of a string literal or a template literal without substitutions,
 * or null for anything else
 */
export function stringLiteralValue(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
  return null;
}

function listSourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(fullPath);
    return SOURCE_EXTENSIONS.has(path.extname(entry.name)) ? [fullPath] : [];
  });
}

/**
 * Run `scanSource` over every file under `src/`
 * @param {(sourceText: string, file: string) => Array<object>} scanSource - Per-file scanner
 * @returns {{files: string[], findings: Array<object>}}
 */
export function scanSourceTree(scanSource) {
  const files = listSourceFiles(SRC_DIR).map((fullPath) => path.relative(ROOT, fullPath).split(path.sep).join('/'));
  const findings = files.flatMap((file) => scanSource(fs.readFileSync(path.join(ROOT, file), 'utf8'), file));
  return { files, findings };
}

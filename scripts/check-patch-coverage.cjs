#!/usr/bin/env node

/**
 * Patch coverage check: the local equivalent of Codecov's `codecov/patch` status.
 *
 * Scores the source lines changed since the merge-base with the base branch
 * (committed, uncommitted and untracked) against `coverage/lcov.info`, the way
 * Codecov does:
 * - a changed line with no coverage data (comment, type, blank) is ignored,
 * - a line that never ran is a miss,
 * - a line that ran but has a branch that never ran is a partial,
 * - a line with branch data but no line data (inside a multi-line statement)
 *   is judged by its branches: all taken is a hit, some a partial, none a miss,
 * - patch coverage = hits / (hits + misses + partials).
 *
 * A modified source file is compared with its base version as the formatter
 * (oxfmt, with this repo's `.oxfmtrc.json`) would write it. A line only
 * reformatted is not a change, so reformatting untested code, or a formatter
 * update that rewrites it, does not count against the patch. Any other edit,
 * including one inside a reformatted line, still counts.
 *
 * The target is read from `coverage.status.patch.default.target` in
 * `codecov.yml`, so CI and the local build enforce the same number.
 *
 * Usage: node scripts/check-patch-coverage.cjs [baseRef]
 *   baseRef defaults to $PATCH_COVERAGE_BASE, then `origin/main`.
 * Run `npm run test:coverage` first.
 */

const { execFileSync, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const LCOV_PATH = path.join(ROOT, 'coverage', 'lcov.info');
const CODECOV_PATH = path.join(ROOT, 'codecov.yml');
const DEFAULT_BASE = 'origin/main';
const OXFMT_PATH = path.join(ROOT, 'node_modules', '.bin', 'oxfmt');
const OXFMT_CONFIG_PATH = path.join(ROOT, '.oxfmtrc.json');

/** Source files compared with their formatted base version */
const FORMATTED_SOURCE_PATTERN = /^src\/.+\.(ts|js|mjs|cjs)$/;

/**
 * Read the patch target percentage from codecov.yml.
 *
 * Only the `coverage.status.patch` block is read, so a project target cannot
 * be picked up by mistake. Kept dependency-free: the file is small and owned
 * by this repo.
 *
 * @param {string} yamlText - Contents of codecov.yml
 * @returns {number} Target percentage, e.g. 90
 */
function parsePatchTarget(yamlText) {
  const lines = yamlText.split('\n');
  const patchIndex = lines.findIndex((line) => /^\s*patch:\s*$/.test(line));
  if (patchIndex === -1) {
    throw new Error('codecov.yml has no coverage.status.patch section');
  }
  const patchIndent = lines[patchIndex].search(/\S/);
  for (const line of lines.slice(patchIndex + 1)) {
    if (line.trim() && !line.trim().startsWith('#') && line.search(/\S/) <= patchIndent) break;
    const match = /^\s*target:\s*(\d+(?:\.\d+)?)%/.exec(line);
    if (match) return Number(match[1]);
  }
  throw new Error('codecov.yml patch section has no numeric target (e.g. "target: 90%")');
}

/**
 * Collect the added or changed line numbers per file from a zero-context diff.
 *
 * @param {string} diffText - Output of `git diff -U0`
 * @returns {Map<string, Set<number>>} Repo-relative path → changed line numbers
 */
function parseChangedLines(diffText) {
  const changed = new Map();
  let file = null;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? null : line.slice(4).replace(/^b\//, '');
      if (file && !changed.has(file)) changed.set(file, new Set());
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunk && file) {
      const start = Number(hunk[1]);
      const count = hunk[2] === undefined ? 1 : Number(hunk[2]);
      for (let n = start; n < start + count; n++) changed.get(file).add(n);
    }
  }
  return changed;
}

/**
 * @typedef {Object} LineCoverage
 * @property {number|null} hits - Line execution count, or null when lcov has
 *   branch data only for this line
 * @property {boolean} branchTaken - Some branch on the line ran
 * @property {boolean} branchMissed - Some branch on the line never ran
 */

/** @returns {LineCoverage} */
function emptyLine() {
  return { hits: null, branchTaken: false, branchMissed: false };
}

/**
 * Parse line and branch coverage from an lcov report.
 *
 * @param {string} lcovText - Contents of lcov.info
 * @param {string} root - Repo root, to make `SF:` paths repo-relative
 * @returns {Map<string, Map<number, LineCoverage>>}
 */
function parseLcov(lcovText, root) {
  const files = new Map();
  let lines = null;
  for (const raw of lcovText.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('SF:')) {
      const file = path
        .relative(root, path.resolve(root, line.slice(3)))
        .split(path.sep)
        .join('/');
      lines = new Map();
      files.set(file, lines);
    } else if (line.startsWith('DA:') && lines) {
      const [lineNo, hits] = line.slice(3).split(',');
      const entry = lines.get(Number(lineNo)) || emptyLine();
      entry.hits = Number(hits);
      lines.set(Number(lineNo), entry);
    } else if (line.startsWith('BRDA:') && lines) {
      const [lineNo, , , taken] = line.slice(5).split(',');
      const entry = lines.get(Number(lineNo)) || emptyLine();
      if (taken === '-' || taken === '0') entry.branchMissed = true;
      else entry.branchTaken = true;
      lines.set(Number(lineNo), entry);
    } else if (line === 'end_of_record') {
      lines = null;
    }
  }
  return files;
}

/**
 * Score changed lines against coverage, Codecov style.
 *
 * @param {Map<string, Set<number>>} changed - Changed lines per file
 * @param {Map<string, Map<number, LineCoverage>>} coverage - Parsed lcov
 * @returns {{hits: number, misses: number, partials: number, percent: number|null,
 *   uncovered: Array<{file: string, line: number, kind: 'miss'|'partial'}>}}
 */
function computePatchCoverage(changed, coverage) {
  let hits = 0;
  let misses = 0;
  let partials = 0;
  const uncovered = [];

  for (const [file, lineNumbers] of changed) {
    const fileCoverage = coverage.get(file);
    if (!fileCoverage) continue;
    for (const lineNo of [...lineNumbers].sort((a, b) => a - b)) {
      const entry = fileCoverage.get(lineNo);
      if (!entry) continue;
      const ran = entry.hits === null ? entry.branchTaken : entry.hits > 0;
      if (!ran) {
        misses += 1;
        uncovered.push({ file, line: lineNo, kind: 'miss' });
      } else if (entry.branchMissed) {
        partials += 1;
        uncovered.push({ file, line: lineNo, kind: 'partial' });
      } else {
        hits += 1;
      }
    }
  }

  const total = hits + misses + partials;
  return { hits, misses, partials, percent: total === 0 ? null : (hits / total) * 100, uncovered };
}

/**
 * Run git and return stdout.
 *
 * @param {string[]} args - git arguments
 * @returns {string} stdout
 */
function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Changed lines of each file compared with its base text as the formatter
 * would write it.
 *
 * @param {Map<string, string>} baseTexts - Repo-relative path → base contents
 * @param {string} headRoot - Directory holding the current version of each path
 * @returns {Map<string, Set<number>>} Changed lines per file (empty set if only reformatted)
 */
function diffAgainstFormattedBase(baseTexts, headRoot) {
  const changed = new Map();
  if (baseTexts.size === 0) return changed;

  const baseRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-coverage-'));
  try {
    for (const [file, text] of baseTexts) {
      fs.mkdirSync(path.dirname(path.join(baseRoot, file)), { recursive: true });
      fs.writeFileSync(path.join(baseRoot, file), text);
    }
    execFileSync(OXFMT_PATH, ['-c', OXFMT_CONFIG_PATH, '--no-ignore', baseRoot], { stdio: 'pipe' });

    for (const file of baseTexts.keys()) {
      const result = spawnSync(
        'git',
        [
          'diff',
          '--no-index',
          '-U0',
          '--no-color',
          '--no-ext-diff',
          path.join(baseRoot, file),
          path.join(headRoot, file),
        ],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
      );
      // git diff --no-index exits 1 when the files differ
      if (result.status !== 0 && result.status !== 1) {
        throw new Error(`git diff failed for ${file}: ${result.stderr}`);
      }
      const [lines] = parseChangedLines(result.stdout).values();
      changed.set(file, lines || new Set());
    }
  } finally {
    fs.rmSync(baseRoot, { recursive: true, force: true });
  }
  return changed;
}

/**
 * Collect changed lines since the merge-base with `baseRef`, including
 * uncommitted edits and untracked files (every line of those counts).
 *
 * @param {string} baseRef - Base branch ref, e.g. origin/main
 * @returns {Map<string, Set<number>>} Changed lines per file
 */
function collectChangedLines(baseRef) {
  let mergeBase;
  try {
    mergeBase = git(['merge-base', 'HEAD', baseRef]).trim();
  } catch {
    throw new Error(`Cannot find the merge-base with ${baseRef}. Fetch it first (git fetch origin main).`);
  }

  const changed = parseChangedLines(git(['diff', '-U0', '--no-color', '--no-ext-diff', mergeBase, '--']));

  const modified = git(['diff', '--name-only', '--no-renames', '--diff-filter=M', mergeBase, '--'])
    .split('\n')
    .filter((file) => FORMATTED_SOURCE_PATTERN.test(file));
  const baseTexts = new Map(modified.map((file) => [file, git(['show', `${mergeBase}:${file}`])]));
  for (const [file, lines] of diffAgainstFormattedBase(baseTexts, ROOT)) changed.set(file, lines);

  const untracked = git(['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean);
  for (const file of untracked) {
    const lineCount = fs.readFileSync(path.join(ROOT, file), 'utf8').split('\n').length;
    changed.set(file, new Set(Array.from({ length: lineCount }, (_, i) => i + 1)));
  }
  return changed;
}

/**
 * Format the result for the console.
 *
 * @param {ReturnType<typeof computePatchCoverage>} result - Patch coverage result
 * @param {number} target - Target percentage
 * @param {string} baseRef - Base ref the diff was taken against
 * @returns {string} Report text
 */
function formatReport(result, target, baseRef) {
  if (result.percent === null) {
    return `Patch coverage: no coverable source lines changed since ${baseRef}.`;
  }
  const lines = [
    `Patch coverage: ${result.percent.toFixed(2)}% (target ${target}%) — ` +
      `${result.hits} hit, ${result.misses} missed, ${result.partials} partial, against ${baseRef}`,
  ];
  for (const { file, line, kind } of result.uncovered) {
    lines.push(`  ${kind === 'miss' ? 'missed ' : 'partial'} ${file}:${line}`);
  }
  return lines.join('\n');
}

function main() {
  const baseRef = process.argv[2] || process.env.PATCH_COVERAGE_BASE || DEFAULT_BASE;
  if (!fs.existsSync(LCOV_PATH)) {
    console.error('coverage/lcov.info not found. Run `npm run test:coverage` first.');
    process.exit(1);
  }

  const target = parsePatchTarget(fs.readFileSync(CODECOV_PATH, 'utf8'));
  const coverage = parseLcov(fs.readFileSync(LCOV_PATH, 'utf8'), ROOT);
  const result = computePatchCoverage(collectChangedLines(baseRef), coverage);

  console.log(formatReport(result, target, baseRef));
  if (result.percent !== null && result.percent < target) {
    console.error(
      `Patch coverage ${result.percent.toFixed(2)}% is below the ${target}% target. Add tests for the lines above.`,
    );
    process.exit(1);
  }
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

module.exports = {
  parsePatchTarget,
  parseChangedLines,
  parseLcov,
  computePatchCoverage,
  diffAgainstFormattedBase,
  formatReport,
};

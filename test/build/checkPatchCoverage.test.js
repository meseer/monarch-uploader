import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import checker from '../../scripts/check-patch-coverage.cjs';

const { parsePatchTarget, parseChangedLines, parseLcov, computePatchCoverage, diffAgainstFormattedBase, formatReport } =
  checker;

describe('parsePatchTarget', () => {
  it('reads the patch target and ignores the project target', () => {
    const yaml = [
      'coverage:',
      '  status:',
      '    project:',
      '      default:',
      '        target: 70%',
      '    patch:',
      '      default:',
      '        # changed lines',
      '        target: 90%',
    ].join('\n');
    expect(parsePatchTarget(yaml)).toBe(90);
  });

  it('accepts a decimal target', () => {
    expect(parsePatchTarget('coverage:\n  status:\n    patch:\n      default:\n        target: 87.5%\n')).toBe(87.5);
  });

  it('does not read a target from a section after the patch block', () => {
    const yaml =
      'coverage:\n  status:\n    patch:\n      default:\n        informational: true\ncomment:\n  target: 50%\n';
    expect(() => parsePatchTarget(yaml)).toThrow('no numeric target');
  });

  it('rejects a missing patch section and a non-numeric target', () => {
    expect(() => parsePatchTarget('coverage:\n  status:\n    project: off\n')).toThrow(
      'no coverage.status.patch section',
    );
    expect(() => parsePatchTarget('coverage:\n  status:\n    patch:\n      default:\n        target: auto\n')).toThrow(
      'no numeric target',
    );
  });
});

describe('parseChangedLines', () => {
  it('collects added lines per file and skips deleted files', () => {
    const diff = [
      'diff --git a/src/a.ts b/src/a.ts',
      '--- a/src/a.ts',
      '+++ b/src/a.ts',
      '@@ -10,0 +11,3 @@ function a() {',
      '+x',
      '@@ -20 +23 @@',
      '+y',
      '@@ -30,2 +33,0 @@',
      'diff --git a/src/gone.ts b/src/gone.ts',
      '--- a/src/gone.ts',
      '+++ /dev/null',
      '@@ -1,5 +0,0 @@',
    ].join('\n');

    const changed = parseChangedLines(diff);

    expect([...changed.keys()]).toEqual(['src/a.ts']);
    expect([...changed.get('src/a.ts')]).toEqual([11, 12, 13, 23]);
  });
});

describe('parseLcov', () => {
  it('reads line hits and marks lines with an untaken branch', () => {
    const lcov = [
      'TN:',
      'SF:/repo/src/a.ts',
      'DA:1,1',
      'DA:2,0',
      'DA:3,4',
      'BRDA:3,0,0,4',
      'BRDA:3,0,1,0',
      'DA:4,2',
      'BRDA:4,1,0,2',
      'BRDA:4,1,1,-',
      'DA:5,2',
      'BRDA:5,2,0,1',
      'BRDA:5,2,1,1',
      'BRDA:6,3,0,2',
      'end_of_record',
    ].join('\n');

    const lines = parseLcov(lcov, '/repo').get('src/a.ts');

    expect(lines.get(1)).toEqual({ hits: 1, branchTaken: false, branchMissed: false });
    expect(lines.get(2)).toEqual({ hits: 0, branchTaken: false, branchMissed: false });
    expect(lines.get(3).branchMissed).toBe(true);
    expect(lines.get(4).branchMissed).toBe(true);
    expect(lines.get(5).branchMissed).toBe(false);
    expect(lines.get(6)).toEqual({ hits: null, branchTaken: true, branchMissed: false });
  });

  it('resolves relative SF paths against the root', () => {
    expect([...parseLcov('SF:src/b.ts\nDA:1,1\nend_of_record\n', '/repo').keys()]).toEqual(['src/b.ts']);
  });
});

describe('computePatchCoverage', () => {
  const line = (hits, branchTaken = false, branchMissed = false) => ({ hits, branchTaken, branchMissed });
  const coverage = new Map([
    [
      'src/a.ts',
      new Map([
        [1, line(1)],
        [2, line(0)],
        [3, line(3, true, true)],
        [4, line(1)],
      ]),
    ],
  ]);

  it('scores hits, misses and partials the way Codecov does', () => {
    const changed = new Map([
      ['src/a.ts', new Set([4, 3, 2, 1, 99])], // 99 has no coverage data: ignored
      ['test/a.test.js', new Set([1])], // not in the report: ignored
    ]);

    const result = computePatchCoverage(changed, coverage);

    expect(result).toEqual({
      hits: 2,
      misses: 1,
      partials: 1,
      percent: 50,
      uncovered: [
        { file: 'src/a.ts', line: 2, kind: 'miss' },
        { file: 'src/a.ts', line: 3, kind: 'partial' },
      ],
    });
  });

  it('judges branch-only lines (inside multi-line statements) by their branches', () => {
    const branchOnly = new Map([
      [
        'src/b.ts',
        new Map([
          [1, line(null, true, false)],
          [2, line(null, true, true)],
          [3, line(null, false, true)],
        ]),
      ],
    ]);

    const result = computePatchCoverage(new Map([['src/b.ts', new Set([1, 2, 3])]]), branchOnly);

    expect(result).toMatchObject({ hits: 1, partials: 1, misses: 1 });
  });

  it('returns a null percent when no coverable line changed', () => {
    expect(computePatchCoverage(new Map([['README.md', new Set([1])]]), coverage).percent).toBeNull();
  });
});

describe('formatReport', () => {
  it('lists uncovered lines under the summary', () => {
    const report = formatReport(
      {
        hits: 2,
        misses: 1,
        partials: 1,
        percent: 50,
        uncovered: [
          { file: 'src/a.ts', line: 2, kind: 'miss' },
          { file: 'src/a.ts', line: 3, kind: 'partial' },
        ],
      },
      90,
      'origin/main',
    );

    expect(report).toBe(
      [
        'Patch coverage: 50.00% (target 90%) — 2 hit, 1 missed, 1 partial, against origin/main',
        '  missed  src/a.ts:2',
        '  partial src/a.ts:3',
      ].join('\n'),
    );
  });

  it('says so when nothing coverable changed', () => {
    expect(formatReport({ hits: 0, misses: 0, partials: 0, percent: null, uncovered: [] }, 90, 'origin/main')).toBe(
      'Patch coverage: no coverable source lines changed since origin/main.',
    );
  });
});

describe('diffAgainstFormattedBase', () => {
  let headRoot;
  const file = 'src/example.ts';

  const writeHead = (text) => {
    fs.mkdirSync(path.join(headRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(headRoot, file), text);
  };

  beforeEach(() => {
    headRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'patch-coverage-head-'));
  });

  afterEach(() => {
    fs.rmSync(headRoot, { recursive: true, force: true });
  });

  it('reports no changed lines when the file was only reformatted', () => {
    writeHead('const a = { b: 1 };\nexport default a;\n');

    const changed = diffAgainstFormattedBase(new Map([[file, 'const a = {b:1}\nexport default a\n']]), headRoot);

    expect(changed.get(file)).toEqual(new Set());
  });

  it('reports a line whose code changed along with its formatting', () => {
    writeHead('const a = { b: 2 };\nexport default a;\n');

    const changed = diffAgainstFormattedBase(new Map([[file, 'const a = {b:1}\nexport default a\n']]), headRoot);

    expect(changed.get(file)).toEqual(new Set([1]));
  });

  it('returns nothing when there are no files to compare', () => {
    expect(diffAgainstFormattedBase(new Map(), headRoot).size).toBe(0);
  });
});

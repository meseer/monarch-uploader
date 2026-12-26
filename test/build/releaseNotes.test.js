import fs from 'fs';
import path from 'path';

import { formatNotes, groupCommits, parseInstitutions } from '../../scripts/release-notes.cjs';

const README = `# Title

## Supported Institutions

| Institution | Balance |
|---|:---:|
| Bank A | ✅ |
| Bank B | ✅ |

## Installation

| Not | this |
|---|---|
| Table | x |
`;

describe('release notes', () => {
  test('group commits by type and only count dependency updates', () => {
    const { sections, dependencyUpdates } = groupCommits([
      'fix: a "quoted" fix (#4)',
      'feat(ui)!: a feature (#3)',
      'deps-dev(deps-dev): bump x (#2)',
      'ci(deps): bump y',
      'refactor: tidy (#1)',
      'No prefix',
    ]);

    expect(sections).toEqual([
      { title: 'New', subjects: ['feat(ui)!: a feature (#3)'] },
      { title: 'Fixed', subjects: ['fix: a "quoted" fix (#4)'] },
      { title: 'Other changes', subjects: ['refactor: tidy (#1)', 'No prefix'] },
    ]);
    expect(dependencyUpdates).toBe(2);
  });

  test('take the institutions from the README table only', () => {
    expect(parseInstitutions(README)).toEqual(['Bank A', 'Bank B']);
    expect(() => parseInstitutions('# Empty')).toThrow('No Supported Institutions table');
  });

  test('list every registered integration of the real README', () => {
    const root = path.resolve(__dirname, '../..');
    const integrations = fs
      .readdirSync(path.join(root, 'src/integrations'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory());
    expect(parseInstitutions(fs.readFileSync(path.join(root, 'README.md'), 'utf8'))).toHaveLength(integrations.length);
  });

  test('compare with the previous version, or link the history of the first one', () => {
    const release = { tag: 'v2.0.0', subjects: ['feat: a feature (#3)', 'ci(deps): bump y'], institutions: ['Bank A'] };

    const notes = formatNotes({ ...release, previousTag: 'v1.0.0' });
    expect(notes).toContain('### New\n\n- a feature (#3)\n');
    expect(notes).toContain('Also includes 1 dependency update(s).');
    expect(notes).toContain('- Bank A\n');
    expect(notes).toContain('/compare/v1.0.0...v2.0.0');
    expect(formatNotes({ ...release, previousTag: null })).toContain('/commits/v2.0.0');
  });
});

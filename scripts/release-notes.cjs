#!/usr/bin/env node

/**
 * Release notes for a stable release, as markdown.
 *
 * Lists the commits since the previous version tag (all of them for the first
 * release), grouped by their type prefix, and the institutions in the README's
 * Supported Institutions table. Dependency updates are counted, not listed.
 *
 * Usage: node scripts/release-notes.cjs <tag> [--condensed]
 *   --condensed prints one line with the latest changes instead.
 * Needs the full git history and tags (`fetch-depth: 0` in CI).
 */

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const REPO_URL = 'https://github.com/meseer/monarch-uploader';
const CONDENSED_COUNT = 10;

const SECTIONS = [
  { title: 'New', types: ['feat'] },
  { title: 'Fixed', types: ['fix'] },
  { title: 'Faster', types: ['perf'] },
  { title: 'Other changes', types: null },
];
const DEPENDENCY_UPDATE = /^(deps(-dev)?|chore|build|ci)\(deps(-dev)?\)!?:/;

function typeOf(subject) {
  return /^(\w+)(\([^)]*\))?!?:/.exec(subject)?.[1].toLowerCase() ?? null;
}

/** Group commit subjects into the sections that have any; the rest are dependency updates. */
function groupCommits(subjects) {
  const changes = subjects.filter((subject) => !DEPENDENCY_UPDATE.test(subject));
  const named = SECTIONS.flatMap(({ types }) => types ?? []);
  const sections = SECTIONS.map(({ title, types }) => ({
    title,
    subjects: changes.filter((subject) => (types ? types.includes(typeOf(subject)) : !named.includes(typeOf(subject)))),
  })).filter((section) => section.subjects.length > 0);
  return { sections, dependencyUpdates: subjects.length - changes.length };
}

/** First column of the Supported Institutions table. */
function parseInstitutions(readme) {
  const section = readme.split(/^## Supported Institutions\s*$/m)[1]?.split(/^## /m)[0] ?? '';
  const names = section
    .split('\n')
    .filter((line) => line.startsWith('|'))
    .slice(2)
    .map((line) => line.split('|')[1].trim());
  if (names.length === 0) throw new Error('No Supported Institutions table found in README.md');
  return names;
}

function formatNotes({ tag, previousTag, subjects, institutions }) {
  const { sections, dependencyUpdates } = groupCommits(subjects);
  const lines = ["## What's Changed", ''];
  sections.forEach(({ title, subjects: items }) => {
    lines.push(
      `### ${title}`,
      '',
      ...items.map((subject) => `- ${subject.replace(/^(feat|fix|perf)(\([^)]*\))?!?:\s*/i, '')}`),
      '',
    );
  });
  if (dependencyUpdates > 0) lines.push(`Also includes ${dependencyUpdates} dependency update(s).`, '');
  lines.push(
    '## Installation',
    '',
    `Install \`monarch-uploader-stable.user.js\` below with Violentmonkey or Tampermonkey. See the [README](${REPO_URL}#installation) for details.`,
    '',
    '## Supported Financial Institutions',
    '',
    ...institutions.map((name) => `- ${name}`),
    '',
    `**Full Changelog**: ${REPO_URL}/${previousTag ? `compare/${previousTag}...${tag}` : `commits/${tag}`}`,
  );
  return `${lines.join('\n')}\n`;
}

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function findPreviousTag(tag) {
  try {
    return git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*', `${tag}^`);
  } catch {
    return null; // The first release has no earlier version tag
  }
}

function main([tag, mode]) {
  if (!tag) throw new Error('Usage: node scripts/release-notes.cjs <tag> [--condensed]');
  const previousTag = findPreviousTag(tag);
  const subjects = git('log', '--format=%s', previousTag ? `${previousTag}..${tag}` : tag)
    .split('\n')
    .filter(Boolean);
  if (mode === '--condensed') {
    process.stdout.write(`${subjects.slice(0, CONDENSED_COUNT).join(' | ')}\n`);
    return;
  }
  const institutions = parseInstitutions(fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8'));
  process.stdout.write(formatNotes({ tag, previousTag, subjects, institutions }));
}

if (require.main === module) main(process.argv.slice(2));

module.exports = { groupCommits, parseInstitutions, formatNotes };

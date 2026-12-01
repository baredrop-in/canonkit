import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as ck from '../bin/canonkit.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'canonkit.mjs');
const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com', CANONKIT_CANON: '' };
delete ENV.CANONKIT_CANON;

const run = (cwd, ...args) => spawnSync('node', [CLI, ...args], { cwd, encoding: 'utf8', env: ENV });
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
const write = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const hook = (kind, input) => {
  const r = spawnSync('node', [CLI, 'hook', kind], { input: JSON.stringify(input), encoding: 'utf8', env: ENV });
  return r.stdout ? JSON.parse(r.stdout) : null;
};

let root, canonDir, app;
before(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'canonkit-')));
  canonDir = path.join(root, 'canon');
  app = path.join(root, 'app');
  // the canon
  assert.equal(run(root, 'init', 'canon', '--name', 'Demo').status, 0);
  git(canonDir, 'init', '-q', '-b', 'main');
  const m = json(path.join(canonDir, 'canon.json'));
  m.repos = { app: { path: '../app', branch: 'main' } };
  m.looks = { app: { version: 1, summary: 'dark theme' } };
  fs.writeFileSync(path.join(canonDir, 'canon.json'), JSON.stringify(m, null, 2));
  // a repo that follows it
  fs.mkdirSync(app);
  git(app, 'init', '-q', '-b', 'main');
  write(path.join(app, 'docs/design/spec.md'), '# Spec v1\n');
  write(path.join(app, 'src/theme.css'), ':root { --primary: #3366ff; }\n');
  write(path.join(app, 'old/logo.png'), 'OLD-LOGO-BYTES');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'init');
});

test('set and commit give each thing a version and a fingerprint', () => {
  assert.equal(run(canonDir, 'set', 'brand.primary', '--value', 'Primary colour is #3366FF', '--kind', 'design').status, 0);
  assert.equal(run(canonDir, 'set', 'design.spec', '--value', 'The spec', '--file', 'app:docs/design/spec.md').status, 0);
  const r = run(canonDir, 'commit', '-m', 'first decisions', '--no-fetch');
  assert.equal(r.status, 0, r.stderr);
  const m = json(path.join(canonDir, 'canon.json'));
  assert.equal(m.canonVersion, 1);
  const spec = m.items.find((x) => x.id === 'design.spec');
  assert.match(spec.files[0].hash, /^git:[0-9a-f]{40}$/); // the version of a file is its content on main
  assert.ok(m.items.every((x) => /^[0-9a-f]{16}$/.test(x.fingerprint)));
  assert.match(fs.readFileSync(path.join(canonDir, 'CHANGES.md'), 'utf8'), /v1 .*first decisions/);
  assert.match(git(canonDir, 'log', '--oneline'), /canon v1: first decisions/);
});

test('adopt, use and pin: a repo declares what it uses and is in line', () => {
  const a = run(app, 'adopt', '--canon', '../canon');
  assert.equal(a.status, 0, a.stderr);
  const lock = json(path.join(app, 'canon.lock.json'));
  assert.equal(lock.canon, '../canon');
  assert.match(fs.readFileSync(path.join(app, '.git/hooks/pre-commit'), 'utf8'), /canonkit/);
  assert.equal(run(app, 'use', 'brand.primary', '--glob', 'src/**').status, 0);
  assert.equal(run(app, 'use', 'design.spec', '--glob', 'docs/design/**').status, 0);
  const c = run(app, 'check');
  assert.equal(c.status, 0, c.stdout);
  assert.match(c.stdout, /in line with canon v1/);
  git(app, 'add', '-A'); git(app, 'commit', '-q', '-m', 'adopt canon');
});

test('a changed decision makes every user out of date until it is pinned again', () => {
  run(canonDir, 'set', 'brand.primary', '--value', 'Primary colour is #22AA66');
  assert.equal(json(path.join(canonDir, 'canon.json')).items.find((x) => x.id === 'brand.primary').version, 2);
  const c = run(canonDir, 'commit', '-m', 'new primary', '--no-fetch');
  assert.match(c.stdout, /out of date on brand\.primary/);
  const r = run(app, 'check');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /brand\.primary: changed: now version 2/);
  assert.match(r.stdout, /used by src\/\*\*/);
  assert.match(run(canonDir, 'where', 'brand.primary').stdout, /src\/\*\*/);
  // a title-only edit is not a change of meaning
  run(canonDir, 'set', 'design.spec', '--title', 'Spec (typo fixed)');
  assert.equal(json(path.join(canonDir, 'canon.json')).items.find((x) => x.id === 'design.spec').version, 1);
  // the user updates and pins
  assert.equal(run(app, 'pin', 'brand.primary').status, 0);
  assert.equal(run(app, 'check').status, 0);
});

test('a changed file on main makes its users out of date, a branch never does', () => {
  git(app, 'switch', '-q', '-c', 'feature');
  write(path.join(app, 'docs/design/spec.md'), '# Spec on a branch\n');
  git(app, 'commit', '-qam', 'branch edit');
  run(canonDir, 'commit', '-m', 'refresh', '--no-fetch');
  assert.equal(run(app, 'check', '--files', 'docs/design/spec.md').status, 0);
  git(app, 'switch', '-q', 'main');
  git(app, 'merge', '-q', 'feature');
  run(canonDir, 'commit', '-m', 'spec v2 merged', '--no-fetch');
  const r = run(app, 'check');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /design\.spec/);
  run(app, 'pin', '--all');
  assert.equal(run(app, 'check').status, 0);
});

test('retire: old words, links and files are refused, allow rules are respected', () => {
  run(canonDir, 'set', 'term.gadgets', '--value', 'Small parts are called gadgets', '--kind', 'term');
  run(canonDir, 'set', 'logo.v2', '--value', 'New logo', '--kind', 'art');
  run(canonDir, 'commit', '-m', 'gadgets and logo', '--no-fetch');
  let r = run(canonDir, 'retire', 'term.widgets', '--replaced-by', 'term.gadgets', '--term', 'widgets', '--url', 'https://example.com/old-board', '--allow-path', 'CHANGELOG.md');
  assert.equal(r.status, 0, r.stderr);
  r = run(canonDir, 'retire', 'logo.v1', '--replaced-by', 'logo.v2', '--file', 'app:old/logo.png');
  assert.equal(r.status, 0, r.stderr);
  run(canonDir, 'commit', '-m', 'retire widgets and the old logo', '--no-fetch');
  const m = json(path.join(canonDir, 'canon.json'));
  assert.match(m.retired.find((x) => x.id === 'logo.v1').files[0].hash, /^[0-9a-f]{64}$/);
  assert.deepEqual(m.items.find((x) => x.id === 'term.gadgets').replaces, ['term.widgets']);

  write(path.join(app, 'src/copy.md'), 'Meet the new Widgets.\nSee https://example.com/old-board\nwidgetsX is a different word\n');
  write(path.join(app, 'CHANGELOG.md'), 'Renamed widgets to gadgets\n');
  write(path.join(app, 'public/copy-of-logo.png'), 'OLD-LOGO-BYTES');
  r = run(app, 'check', '--json');
  const res = JSON.parse(r.stdout);
  assert.equal(r.status, 1);
  assert.deepEqual(res.hits.map((h) => `${h.file}:${h.kind}`).sort(), ['old/logo.png:file', 'public/copy-of-logo.png:file', 'src/copy.md:link', 'src/copy.md:word'].sort());
});

test('changes-only checks: the pre-commit hook refuses what a commit adds, not old debt', () => {
  // old debt is committed with the hook skipped
  git(app, 'add', '-A');
  git(app, 'commit', '-q', '--no-verify', '-m', 'old debt');
  assert.equal(run(app, 'check', '--staged').status, 0);
  write(path.join(app, 'src/new.md'), 'The widgets return\n');
  git(app, 'add', 'src/new.md');
  const r = spawnSync('git', ['commit', '-q', '-m', 'adds a retired word'], { cwd: app, encoding: 'utf8', env: ENV });
  assert.notEqual(r.status, 0);
  assert.match(r.stdout + r.stderr, /Commit refused by canonkit/);
  write(path.join(app, 'src/new.md'), 'The gadgets return\n');
  git(app, 'add', 'src/new.md');
  git(app, 'commit', '-q', '-m', 'uses the current word');
  // a branch compared with its base
  git(app, 'switch', '-q', '-c', 'pr');
  write(path.join(app, 'src/pr.md'), 'widgets again\n');
  git(app, 'add', '-A'); git(app, 'commit', '-q', '--no-verify', '-m', 'pr');
  const b = run(app, 'check', '--base', 'main');
  assert.equal(b.status, 1);
  assert.match(b.stdout, /src\/pr\.md:1/);
  assert.doesNotMatch(b.stdout, /copy\.md/);
  git(app, 'switch', '-q', 'main');
});

test('Claude Code hooks: session summary, refusal at the tool call, stop only blocks on added retired things', () => {
  const s = hook('session-start', { cwd: app });
  assert.match(s.hookSpecificOutput.additionalContext, /Canon "Demo" v\d+/);
  assert.match(s.hookSpecificOutput.additionalContext, /term.widgets -> term.gadgets/);

  const deny = hook('pre-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(app, 'src/a.md'), content: 'the widgets' } });
  assert.equal(deny.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(deny.hookSpecificOutput.permissionDecisionReason, /"widgets" is retired \(term.widgets, now term.gadgets\)/);
  assert.equal(hook('pre-tool-use', { tool_name: 'Edit', tool_input: { file_path: path.join(app, 'src/a.md'), new_string: 'the gadgets' } }), null);
  assert.equal(hook('pre-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(app, 'CHANGELOG.md'), content: 'widgets' } }), null);

  // folders without a lock are never touched
  const elsewhere = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'canonkit-none-')));
  assert.equal(hook('pre-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(elsewhere, 'a.md'), content: 'widgets' } }), null);
  assert.equal(hook('session-start', { cwd: elsewhere }), null);

  write(path.join(app, 'src/session.md'), 'widgets\n');
  const stop = hook('stop', { cwd: app });
  assert.equal(stop.decision, 'block');
  assert.equal(hook('stop', { cwd: app, stop_hook_active: true }), null);
  fs.rmSync(path.join(app, 'src/session.md'));
  assert.equal(hook('stop', { cwd: app }), null);
});

test('retired folders refuse new files except the ones they keep', () => {
  const f = path.join(canonDir, 'canon.json');
  const m = json(f);
  m.retiredPaths = [{ path: 'app:old-designs/**', keep: ['app:old-designs/README.md'], reason: 'Old design folders are retired.' }];
  fs.writeFileSync(f, JSON.stringify(m, null, 2));
  const d = hook('pre-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(app, 'old-designs/new.md'), content: 'x' } });
  assert.match(d.hookSpecificOutput.permissionDecisionReason, /retired folder/);
  assert.equal(hook('pre-tool-use', { tool_name: 'Write', tool_input: { file_path: path.join(app, 'old-designs/README.md'), content: 'x' } }), null);
});

test('media stamps: clips from an older look are refused', () => {
  const media = path.join(root, 'media');
  write(path.join(media, 'a.mp4'), 'clip');
  write(path.join(media, 'b.png'), 'shot');
  assert.equal(run(canonDir, 'stamp', path.join(media, 'a.mp4'), '--look', 'app').status, 0);
  let r = run(canonDir, 'media', media, '--look', 'app');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /b\.png: no stamp/);
  run(canonDir, 'stamp', path.join(media, 'b.png'), '--look', 'app');
  assert.equal(run(canonDir, 'media', media, '--look', 'app').status, 0);
  const f = path.join(canonDir, 'canon.json');
  const m = json(f);
  m.looks.app.version = 2;
  fs.writeFileSync(f, JSON.stringify(m, null, 2));
  r = run(canonDir, 'media', media, '--look', 'app');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /made from version 1; the current version is 2/);
});

test('CI: a repo with workflows carries a vendored copy and checks without the canon folder', () => {
  write(path.join(app, '.github/workflows/ci.yml'), 'name: ci\n');
  run(app, 'pin', '--all');
  assert.ok(fs.existsSync(path.join(app, '.canonkit/canon.json')));
  const lockFile = path.join(app, 'canon.lock.json');
  const lock = json(lockFile);
  lock.canon = '../not-here';
  fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2));
  const canon = ck.loadCanon({ repo: app });
  assert.equal(canon.vendored, true);
  const r = run(app, 'status');
  assert.match(r.stdout, /vendored for CI/);
  lock.canon = '../canon';
  fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2));
});

test('unit: globs, whole-word terms, case-sensitive terms and allowed lines', () => {
  assert.ok(ck.matchAny('a/b/c.md', ['**/*.md']));
  assert.ok(ck.matchAny('c.md', ['*.md']));
  assert.ok(!ck.matchAny('a/c.ts', ['src/**']));
  const rules = ck.retiredRules({ retired: [{ id: 'x', terms: ['Night Mode', { term: 'Basic', cs: true }], allowLines: ['history:'] }] }, null);
  const hits = ck.scanText('a.md', 'night mode\nNightMode\nbasic\nBasic\nhistory: Night Mode\n', rules);
  assert.deepEqual(hits.map((h) => h.line), [1, 4]);
});

test('a rename: the fix commits cleanly and pin --all moves uses to the replacement', () => {
  run(app, 'use', 'term.gadgets', '--glob', 'lore/**');
  const lockFile = path.join(app, 'canon.lock.json');
  const lock = json(lockFile);
  lock.uses.push({ glob: 'lore/**', ids: ['term.widgets'] });
  fs.writeFileSync(lockFile, JSON.stringify(lock, null, 2));
  write(path.join(app, 'lore/a.md'), 'The gadgets\n');
  git(app, 'add', '-A');
  const st = run(app, 'check', '--staged');
  assert.equal(st.status, 0, st.stdout); // out of date is reported, not refused, for a change
  assert.match(st.stdout, /term.widgets: retired/);
  git(app, 'commit', '-q', '-m', 'lore uses the new word');
  const p = run(app, 'pin', '--all');
  assert.match(p.stdout, /term.widgets -> term.gadgets/);
  const after = json(lockFile);
  assert.ok(!after.uses.some((u) => u.ids.includes('term.widgets')));
  assert.ok(after.uses.find((u) => u.glob === 'lore/**').ids.includes('term.gadgets'));
});

test('refusals: retiring an unknown replacement, setting a retired id', () => {
  let r = run(canonDir, 'retire', 'brand.primary', '--replaced-by', 'nope');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /replacement nope is not in the canon/);
  r = run(canonDir, 'set', 'term.widgets', '--value', 'x');
  assert.equal(r.status, 2);
  assert.match(r.stderr, /is retired/);
});

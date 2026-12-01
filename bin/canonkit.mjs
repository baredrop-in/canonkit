#!/usr/bin/env node
// canonkit: a lockfile for decisions.
//
// One folder (the canon) holds canon.json: every decision, design, art file and artifact your team or your
// AI agents must follow, each with an id, a version and a fingerprint. Every repo that uses the canon keeps a
// canon.lock.json: which canon things it uses, in which files, and the fingerprint it last accepted (a pin).
// When a thing changes, every repo that pinned the old fingerprint is "out of date" until someone updates it
// and pins again. When a thing is retired, its old words, files and links are refused: at the agent's tool
// call (Claude Code hooks), at git commit (pre-commit) and in CI.
//
// Zero dependencies. Node 18+. Run `canonkit help` for the commands.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const SELF = fileURLToPath(import.meta.url);
export const CANON_FILE = 'canon.json';
export const LOCK = 'canon.lock.json';
export const VENDOR_DIR = '.canonkit';

const TEXT_EXT = new Set(['.md', '.mdx', '.txt', '.html', '.htm', '.css', '.scss', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.json', '.yml', '.yaml', '.py', '.rb', '.go', '.rs', '.java', '.kt', '.swift', '.cs', '.php', '.vue', '.svelte', '.svg', '.csv', '.toml', '.ini', '.sh', '.ps1', '.bat', '.xml', '.srt', '.vtt', '.sql']);
const MEDIA_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg', '.mp4', '.mov', '.webm', '.glb', '.gltf', '.wav', '.mp3', '.ogg', '.m4a', '.avif', '.pdf', '.psd', '.fig', '.blend']);
const STAMP_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.mp4', '.mov', '.webm', '.avif', '.pdf']);
const DEFAULT_EXCLUDE = [VENDOR_DIR + '/**', '**/node_modules/**', '**/.git/**', '**/dist/**', '**/build/**', '**/.next/**', 'CHANGELOG.md', '**/package-lock.json', '**/pnpm-lock.yaml', '**/yarn.lock', LOCK];
const MAX_HASH_BYTES = 200 * 1024 * 1024;
const NUL = String.fromCharCode(0);

// ---------- small helpers ----------
export const norm = (p) => String(p).replace(/\\/g, '/');
const lower = (p) => norm(p).toLowerCase();
const today = () => new Date().toISOString().slice(0, 10);
export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const readJson = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const saveJson = (f, obj) => fs.writeFileSync(f, JSON.stringify(obj, null, 2) + '\n');
// The real path (symlinks and Windows short names resolved) of p, even when p itself does not exist yet.
export function realish(p) {
  let d = path.resolve(p);
  const rest = [];
  while (!fs.existsSync(d) && path.dirname(d) !== d) { rest.unshift(path.basename(d)); d = path.dirname(d); }
  try { d = fs.realpathSync.native(d); } catch {}
  return norm(path.join(d, ...rest));
}
const isUnder = (p, dir) => { const a = lower(realish(p)), d = lower(realish(dir)); return a === d || a.startsWith(d.endsWith('/') ? d : d + '/'); };

export function globToRegExp(glob) {
  const g = norm(glob);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp('^' + re + '$', 'i');
}
const globCache = new Map();
const globRe = (g) => { let r = globCache.get(g); if (!r) { r = [globToRegExp(g), globToRegExp('**/' + g)]; globCache.set(g, r); } return r; };
export const matchAny = (rel, globs) => { const p = norm(rel); return (globs || []).some((g) => { const [a, b] = globRe(g); return a.test(p) || b.test(p); }); };

function git(cwd, args, opts = {}) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'], ...opts });
}
export function repoRoot(start = process.cwd()) {
  try { return norm(git(start, ['rev-parse', '--show-toplevel']).trim()); }
  catch { return norm(path.resolve(start)); }
}
function findUp(start, test) {
  let d = path.resolve(start);
  for (;;) {
    if (test(d)) return norm(d);
    const p = path.dirname(d);
    if (p === d) return null;
    d = p;
  }
}
const isCanonDir = (d) => { try { return readJson(path.join(d, CANON_FILE)).canonkit != null; } catch { return false; } };

// ---------- loading the canon and a lock ----------
export function loadLock(repo) {
  const f = path.join(repo, LOCK);
  return fs.existsSync(f) ? readJson(f) : null;
}

// Where the canon is, in order: --canon / CANONKIT_CANON, the lock's "canon" path, the copy vendored for CI
// (<repo>/.canonkit/canon.json), then the nearest folder above the current one that holds a canon.json.
export function locateCanon({ repo = null, canon = null, cwd = process.cwd() } = {}) {
  const asFile = (p) => {
    const abs = path.resolve(p);
    if (fs.existsSync(abs) && fs.statSync(abs).isDirectory()) return path.join(abs, CANON_FILE);
    return abs;
  };
  const explicit = canon || process.env.CANONKIT_CANON;
  if (explicit) { const f = asFile(explicit); if (fs.existsSync(f)) return { file: norm(f), dir: norm(path.dirname(f)), vendored: false }; throw new Error(`No canon at ${explicit}`); }
  if (repo) {
    const lock = loadLock(repo);
    if (lock && lock.canon) {
      const f = asFile(path.resolve(repo, lock.canon));
      if (fs.existsSync(f)) return { file: norm(f), dir: norm(path.dirname(f)), vendored: false };
    }
    const v = path.join(repo, VENDOR_DIR, CANON_FILE);
    if (fs.existsSync(v)) return { file: norm(v), dir: norm(path.dirname(v)), vendored: true };
  }
  const d = findUp(cwd, isCanonDir);
  if (d) return { file: norm(path.join(d, CANON_FILE)), dir: d, vendored: false };
  return null;
}
export function loadCanon(opts = {}) {
  const loc = locateCanon(opts);
  if (!loc) throw new Error('No canon found. Create one with `canonkit init <folder>`, or adopt one in this repo with `canonkit adopt --canon <folder>`.');
  return { ...loc, m: readJson(loc.file) };
}

// A file reference is "<repo name>:<path inside that repo>" (repo names come from canon.json "repos"),
// or a plain path, relative to the canon folder.
export function resolveRef(ref, canonDir, m) {
  const r = norm(ref);
  const i = r.indexOf(':');
  if (i > 1 && m.repos && m.repos[r.slice(0, i)]) {
    const spec = m.repos[r.slice(0, i)];
    return norm(path.resolve(canonDir, typeof spec === 'string' ? spec : spec.path, r.slice(i + 1)));
  }
  return norm(path.resolve(canonDir, r));
}
function repoSpec(m, name) { const s = (m.repos || {})[name]; return typeof s === 'string' ? { path: s } : s || null; }

export function fileHash(abs) {
  try { const st = fs.statSync(abs); if (!st.isFile() || st.size > MAX_HASH_BYTES) return null; return sha256(fs.readFileSync(abs)); }
  catch { return null; }
}

// A file's version is its content on the repo's main branch (git's blob id), so a feature branch checked out
// somewhere never changes the canon. Without git, or for a file not committed yet, it is the file on disk.
const fetched = new Set();
export function refHash(ref, canonDir, m, { fetch = true } = {}) {
  const r = norm(ref);
  const i = r.indexOf(':');
  if (i > 1 && m.repos && m.repos[r.slice(0, i)]) {
    const spec = repoSpec(m, r.slice(0, i));
    const repo = path.resolve(canonDir, spec.path);
    const branch = spec.branch || 'main';
    const rel = r.slice(i + 1);
    let remote = null;
    try { remote = git(repo, ['remote']).split('\n').map((s) => s.trim()).filter(Boolean)[0] || null; } catch {}
    if (remote && fetch && !fetched.has(repo)) { fetched.add(repo); try { git(repo, ['fetch', '-q', remote, branch], { timeout: 60000 }); } catch {} }
    for (const rev of [remote ? `${remote}/${branch}` : null, branch].filter(Boolean)) {
      try { return 'git:' + git(repo, ['rev-parse', `${rev}:${rel}`]).trim(); } catch {}
    }
  }
  return fileHash(resolveRef(ref, canonDir, m));
}

// Only the fields that carry meaning count: a fixed typo in a title never makes anything out of date.
export function fingerprint(item) {
  const parts = {
    id: item.id, kind: item.kind || 'decision', value: item.value ?? '', url: item.url ?? '', version: item.version ?? 1,
    files: (item.files || []).map((f) => (typeof f === 'string' ? f : f.path) + '=' + ((typeof f === 'object' && f.hash) || '')).sort(),
  };
  return sha256(JSON.stringify(parts)).slice(0, 16);
}

// ---------- listing files ----------
export function listFiles(repo) {
  try {
    return git(repo, ['ls-files', '-co', '--exclude-standard', '-z']).split(NUL).filter(Boolean);
  } catch {
    const res = [];
    const walk = (dir, rel) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const r = rel ? rel + '/' + e.name : e.name;
        if (e.isDirectory()) { if (!matchAny(r + '/x', DEFAULT_EXCLUDE)) walk(path.join(dir, e.name), r); }
        else res.push(r);
      }
    };
    walk(repo, '');
    return res;
  }
}

// ---------- retired things ----------
export function retiredRules(m, lock) {
  const extraAllow = (lock && lock.allow) || [];
  return (m.retired || []).map((r) => ({
    id: r.id,
    replacedBy: r.replacedBy,
    // A term is a literal (whole word, any case) or { term, cs: true for exact case, paths: [globs it applies to] };
    // patterns are raw regular expressions.
    terms: [...(r.terms || []), ...(r.patterns || []).map((p) => ({ term: p, re: p }))].map((x) => {
      const o = typeof x === 'string' ? { term: x } : x;
      const src = o.re || '(?<![A-Za-z0-9_])' + o.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![A-Za-z0-9_])';
      return { t: o.term, re: new RegExp(src, o.cs || o.re ? '' : 'i'), paths: o.paths || null };
    }),
    onlyPaths: r.onlyPaths || null,
    allowPaths: [...(r.allowPaths || []), ...extraAllow.filter((a) => !a.startsWith('re:'))],
    allowLines: [...(r.allowLines || []), ...extraAllow.filter((a) => a.startsWith('re:')).map((a) => a.slice(3))].map((s) => new RegExp(s, 'i')),
    hashes: new Set((r.files || []).map((f) => (typeof f === 'object' ? f.hash : null)).filter(Boolean)),
    urls: r.urls || [],
  }));
}

export function scanText(rel, text, rules) {
  const hits = [];
  const lines = text.split(/\r?\n/);
  for (const r of rules) {
    if (matchAny(rel, r.allowPaths)) continue;
    if (r.onlyPaths && !matchAny(rel, r.onlyPaths)) continue;
    const terms = r.terms.filter((x) => !x.paths || matchAny(rel, x.paths));
    if (!terms.some((x) => x.re.test(text)) && !r.urls.some((u) => text.includes(u))) continue;
    lines.forEach((line, i) => {
      if (r.allowLines.some((re) => re.test(line))) return;
      for (const { t, re } of terms) if (re.test(line)) hits.push({ kind: 'word', file: rel, line: i + 1, term: t, id: r.id, replacedBy: r.replacedBy, text: line.trim().slice(0, 140) });
      for (const u of r.urls) if (line.includes(u)) hits.push({ kind: 'link', file: rel, line: i + 1, term: u, id: r.id, replacedBy: r.replacedBy, text: line.trim().slice(0, 140) });
    });
  }
  return hits;
}

const usesOf = (lock, id) => (lock.uses || []).filter((u) => (u.ids || []).includes(id)).map((u) => u.glob);

// A repo is out of date on a thing when its pin differs from the thing's current fingerprint, the thing was
// retired, it is used but was never pinned, or it is not in the canon at all.
export function outOfDate(m, lock) {
  if (!lock) return [];
  const items = new Map((m.items || []).map((x) => [x.id, x]));
  const retired = new Map((m.retired || []).map((x) => [x.id, x]));
  const used = new Set([...Object.keys(lock.pins || {}), ...(lock.uses || []).flatMap((u) => u.ids || [])]);
  const out = [];
  for (const id of used) {
    const pin = (lock.pins || {})[id];
    const it = items.get(id);
    if (retired.has(id)) out.push({ id, why: `retired, replaced by ${retired.get(id).replacedBy || 'nothing'}`, uses: usesOf(lock, id) });
    else if (!it) out.push({ id, why: 'not in the canon (unknown id)', uses: usesOf(lock, id) });
    else if (!pin) out.push({ id, why: 'used but never pinned', uses: usesOf(lock, id) });
    else if (pin !== it.fingerprint) out.push({ id, why: `changed: now version ${it.version}${it.since ? ' (' + it.since + ')' : ''}`, uses: usesOf(lock, id) });
  }
  return out;
}

const excludeOf = (m, lock) => [...DEFAULT_EXCLUDE, ...((m.scan && m.scan.exclude) || []), ...((lock && lock.exclude) || [])];
function fileHit(rules, rel, h) {
  const r = rules.find((x) => x.hashes.has(h));
  return { kind: 'file', file: rel, id: r.id, replacedBy: r.replacedBy, text: 'a retired file (same content as a retired version)' };
}

// The whole repo: every out-of-date thing and every retired word, link and file.
export function check(repo, { files = null, canon } = {}) {
  const lock = loadLock(repo);
  const m = canon.m;
  const rules = retiredRules(m, lock);
  const exclude = excludeOf(m, lock);
  const rels = files ? files.map((f) => norm(path.relative(repo, path.resolve(repo, f)))) : listFiles(repo);
  const list = rels.filter((r) => !r.startsWith('..') && !matchAny(r, exclude));
  const bad = new Set(rules.flatMap((r) => [...r.hashes]));
  const hits = [];
  for (const rel of list) {
    const abs = path.join(repo, rel);
    const ext = path.extname(rel).toLowerCase();
    if (TEXT_EXT.has(ext)) {
      try { if (fs.statSync(abs).size <= 5 * 1024 * 1024) hits.push(...scanText(rel, fs.readFileSync(abs, 'utf8'), rules)); } catch {}
    }
    if (bad.size && MEDIA_EXT.has(ext)) { const h = fileHash(abs); if (h && bad.has(h)) hits.push(fileHit(rules, rel, h)); }
  }
  let ood = outOfDate(m, lock);
  if (files) ood = ood.filter((s) => list.some((f) => matchAny(f, s.uses)));
  const behind = lock && lock.canonVersion !== m.canonVersion ? `this repo was last pinned at canon v${lock.canonVersion}; the canon is v${m.canonVersion}` : null;
  return { repo, canonVersion: m.canonVersion, hasLock: !!lock, vendored: canon.vendored, behind, outOfDate: ood, hits };
}

// Only what a change ADDS: the + lines of the diff (staged, working tree, or a branch against a base), whole new
// files, and the content of added or changed media. Old debt is for a full `check`; it never blocks unrelated work.
export function checkChanges(repo, { staged = false, base = null, canon } = {}) {
  const lock = loadLock(repo);
  const m = canon.m;
  const rules = retiredRules(m, lock);
  const exclude = excludeOf(m, lock);
  const range = base ? [base + '...HEAD'] : staged ? ['--cached'] : ['HEAD'];
  let diff = '';
  try { diff = git(repo, ['diff', ...range, '-U0', '--no-color', '--no-ext-diff']); }
  catch { try { diff = git(repo, ['diff', ...(staged ? ['--cached'] : []), '-U0', '--no-color', '--no-ext-diff']); } catch {} }
  const added = new Map();
  let file = null, ln = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) { file = l.startsWith('+++ b/') ? l.slice(6).trim() : null; continue; }
    const h = l.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
    if (h) { ln = +h[1]; continue; }
    if (file && l.startsWith('+')) { if (!added.has(file)) added.set(file, []); added.get(file).push({ line: ln++, text: l.slice(1) }); }
  }
  const changed = new Set(added.keys());
  try { for (const f of git(repo, ['diff', ...range, '--name-only', '--diff-filter=AM']).split('\n').filter(Boolean)) changed.add(f); } catch {}
  if (staged) { try { for (const f of git(repo, ['diff', '--cached', '--name-only', '--diff-filter=AM']).split('\n').filter(Boolean)) changed.add(f); } catch {} }
  if (!staged && !base) {
    try {
      for (const f of git(repo, ['ls-files', '--others', '--exclude-standard']).split('\n').filter(Boolean)) {
        changed.add(f);
        if (TEXT_EXT.has(path.extname(f).toLowerCase())) {
          try { added.set(f, fs.readFileSync(path.join(repo, f), 'utf8').split(/\r?\n/).map((text, i) => ({ line: i + 1, text }))); } catch {}
        }
      }
    } catch {}
  }
  const hits = [];
  for (const [rel, lines] of added) {
    if (matchAny(rel, exclude) || !TEXT_EXT.has(path.extname(rel).toLowerCase())) continue;
    for (const { line, text } of lines) for (const h of scanText(rel, text, rules)) hits.push({ ...h, line });
  }
  const bad = new Set(rules.flatMap((r) => [...r.hashes]));
  if (bad.size) for (const rel of changed) {
    if (!MEDIA_EXT.has(path.extname(rel).toLowerCase()) || matchAny(rel, exclude)) continue;
    let h = null;
    if (staged) { try { h = sha256(execFileSync('git', ['show', ':' + rel], { cwd: repo, maxBuffer: MAX_HASH_BYTES, stdio: ['ignore', 'pipe', 'ignore'] })); } catch {} }
    if (!h) h = fileHash(path.join(repo, rel));
    if (h && bad.has(h)) hits.push(fileHit(rules, rel, h));
  }
  const ood = outOfDate(m, lock).filter((s) => [...changed].some((f) => matchAny(f, s.uses)));
  return { repo, canonVersion: m.canonVersion, hasLock: !!lock, vendored: canon.vendored, behind: null, outOfDate: ood, hits, changed: changed.size };
}

export function report(r, { short = false } = {}) {
  const out = [];
  if (!r.hasLock) out.push(`No ${LOCK} in ${r.repo}: this repo has not declared which canon things it uses.`);
  if (r.behind) out.push(`Note: ${r.behind}.`);
  if (r.outOfDate.length) {
    out.push(`Out of date against canon v${r.canonVersion} (update the files that use it, then \`canonkit pin <id>\`):`);
    for (const s of r.outOfDate) out.push(`  - ${s.id}: ${s.why}${s.uses.length ? ` (used by ${s.uses.join(', ')})` : ''}`);
  }
  if (r.hits.length) {
    out.push('Retired things found (replace them, or add an allow rule if this use is legitimate):');
    for (const h of r.hits.slice(0, short ? 15 : 500)) out.push(`  - ${h.file}${h.line ? ':' + h.line : ''}  [${h.term || h.kind}] retired ${h.id}${h.replacedBy ? ' -> ' + h.replacedBy : ''}  ${h.text}`);
    if (short && r.hits.length > 15) out.push(`  ... and ${r.hits.length - 15} more (run \`canonkit check\`)`);
  }
  return out.join('\n');
}

// ---------- repos that use the canon ----------
export function lockedRepos(canon) {
  const res = new Set();
  for (const name of Object.keys(canon.m.repos || {})) {
    const dir = path.resolve(canon.dir, repoSpec(canon.m, name).path);
    if (!fs.existsSync(dir)) continue;
    const candidates = [dir];
    try {
      for (const l of git(dir, ['worktree', 'list', '--porcelain']).split('\n')) if (l.startsWith('worktree ')) candidates.push(l.slice(9).trim());
    } catch {}
    for (const c of candidates) if (fs.existsSync(path.join(c, LOCK))) res.add(norm(path.resolve(c)));
  }
  return [...res];
}

// ---------- commands ----------
export function cmdInit(dir, { name } = {}) {
  const d = path.resolve(dir || '.');
  fs.mkdirSync(d, { recursive: true });
  const f = path.join(d, CANON_FILE);
  if (fs.existsSync(f)) throw new Error(`${norm(f)} already exists.`);
  saveJson(f, {
    canonkit: 1,
    name: name || path.basename(d),
    canonVersion: 0,
    updated: today(),
    session: [
      'The canon wins over code, docs, notes and memory. Never answer "what is current" from anything else.',
      'A new decision is written to the canon first (canonkit set ... then canonkit commit), shown to the owner, and only then built.',
    ],
    repos: {},
    items: [],
    retired: [],
    retiredPaths: [],
    looks: {},
    scan: { exclude: [] },
  });
  fs.writeFileSync(path.join(d, 'CHANGES.md'), '# Canon changes\n\nNewest first. One line per canon version.\n\n');
  return norm(f);
}

// A change of meaning: kind, value, url, or which files it names (their content is compared at commit time).
const meaning = (x) => JSON.stringify([x.kind || 'decision', x.value ?? '', x.url ?? '', (x.files || []).map((f) => (typeof f === 'string' ? f : f.path)).sort()]);
function bumpIfMeaningful(it, before) {
  if (meaning(before) !== meaning(it)) {
    it.version = (before.version || 1) + 1;
    it.since = today();
    return true;
  }
  return false;
}

export function cmdSet(canon, id, f) {
  if (!id) throw new Error('set needs an id, e.g. canonkit set brand.primary --value "#3366FF"');
  const m = canon.m;
  if ((m.retired || []).some((r) => r.id === id)) throw new Error(`${id} is retired. Use a new id for its replacement.`);
  m.items = m.items || [];
  let it = m.items.find((x) => x.id === id);
  const created = !it;
  if (!it) { it = { id, kind: 'decision', title: '', value: '', version: 1, since: today(), files: [] }; m.items.push(it); }
  const before = JSON.parse(JSON.stringify(it));
  if (f.kind) it.kind = f.kind[0];
  if (f.title) it.title = f.title[0];
  if (f.value) it.value = f.value.join(' ');
  if (f.url) it.url = f.url[0];
  if (f.file) it.files = f.file.map((p) => ({ path: norm(p) }));
  if (f['add-file']) it.files = [...(it.files || []), ...f['add-file'].map((p) => ({ path: norm(p) }))];
  const bumped = !created && bumpIfMeaningful(it, before);
  saveJson(canon.file, m);
  return { created, bumped, version: it.version };
}

export function cmdRetire(canon, id, f) {
  if (!id) throw new Error('retire needs an id');
  const m = canon.m;
  m.items = m.items || [];
  m.retired = m.retired || [];
  if (m.retired.some((r) => r.id === id)) throw new Error(`${id} is already retired.`);
  const i = m.items.findIndex((x) => x.id === id);
  const old = i >= 0 ? m.items.splice(i, 1)[0] : { id };
  const replacedBy = f['replaced-by'] ? f['replaced-by'][0] : null;
  if (replacedBy && !m.items.some((x) => x.id === replacedBy)) throw new Error(`replacement ${replacedBy} is not in the canon yet: canonkit set ${replacedBy} ... first.`);
  const entry = {
    id, title: old.title || '', retiredOn: today(), replacedBy,
    terms: [...(f.term || []), ...(f['term-cs'] || []).map((t) => ({ term: t, cs: true }))],
    patterns: f.pattern || [],
    allowPaths: f['allow-path'] || [],
    allowLines: f['allow-line'] || [],
    urls: [...(f.url || []), ...(old.url ? [old.url] : [])],
    files: [...(f.file || []), ...((old.files || []).map((x) => (typeof x === 'string' ? x : x.path)))].map((p) => ({ path: norm(p) })),
  };
  if (replacedBy) { const n = m.items.find((x) => x.id === replacedBy); n.replaces = [...new Set([...(n.replaces || []), id])]; }
  m.retired.push(entry);
  saveJson(canon.file, m);
  return entry;
}

export function cmdCommit(canon, msg, { push = false, fetch = true } = {}) {
  if (!msg) throw new Error('commit needs -m "what changed, in plain words"');
  const { m, dir, file } = canon;
  if (canon.vendored) throw new Error('This is the copy vendored for CI. Commit in the canon folder itself.');
  const ids = new Set();
  for (const it of m.items || []) {
    if (ids.has(it.id)) throw new Error(`duplicate id ${it.id}`);
    ids.add(it.id);
    it.files = (it.files || []).map((x) => { const p = typeof x === 'string' ? x : x.path; const h = refHash(p, dir, m, { fetch }); return h ? { path: p, hash: h } : { path: p }; });
    it.fingerprint = fingerprint(it);
  }
  for (const r of m.retired || []) {
    r.files = (r.files || []).map((x) => {
      const o = typeof x === 'string' ? { path: x } : x;
      if (o.hash) return o;
      const h = fileHash(resolveRef(o.path, dir, m));
      return h ? { ...o, hash: h } : o;
    });
  }
  m.canonVersion = (m.canonVersion || 0) + 1;
  m.updated = today();
  saveJson(file, m);
  const log = path.join(dir, 'CHANGES.md');
  const HEAD = '# Canon changes\n\nNewest first. One line per canon version.\n\n';
  const prev = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').replace(HEAD, '') : '';
  fs.writeFileSync(log, HEAD + `- v${m.canonVersion} (${m.updated}): ${msg}\n` + prev);
  let committed = false;
  try { git(dir, ['rev-parse', '--git-dir']); git(dir, ['add', '-A']); git(dir, ['commit', '-q', '-m', `canon v${m.canonVersion}: ${msg}`]); committed = true; } catch {}
  if (committed && push) { try { git(dir, ['push', '-q'], { timeout: 60000 }); } catch { console.error('Committed, but the push failed. Push the canon folder later.'); } }
  const affected = [];
  for (const repo of lockedRepos(canon)) {
    const s = outOfDate(m, loadLock(repo));
    if (s.length) affected.push({ repo, ids: s.map((x) => x.id) });
  }
  return { version: m.canonVersion, committed, affected };
}

export function cmdAdopt(repo, { canonPath, name, hook = true } = {}) {
  if (!canonPath) throw new Error('adopt needs --canon <path to the canon folder>');
  const cf = path.resolve(canonPath, CANON_FILE);
  if (!fs.existsSync(cf)) throw new Error(`No ${CANON_FILE} in ${canonPath}`);
  const m = readJson(cf);
  const lockFile = path.join(repo, LOCK);
  const lock = fs.existsSync(lockFile) ? readJson(lockFile) : { canon: '', repoName: '', canonVersion: m.canonVersion, pins: {}, uses: [], allow: [], exclude: [] };
  lock.canon = norm(path.relative(realish(repo), realish(path.dirname(cf)))) || '.';
  lock.repoName = name || lock.repoName || path.basename(repo);
  saveJson(lockFile, lock);
  let hookFile = null;
  if (hook) hookFile = installHook(repo);
  vendor(repo);
  return { lockFile: norm(lockFile), hookFile, repoName: lock.repoName, listed: !!(m.repos || {})[lock.repoName] };
}

export function installHook(repo) {
  let common;
  try { common = path.resolve(repo, git(repo, ['rev-parse', '--git-common-dir']).trim()); } catch { return null; }
  const hooksDir = path.join(common, 'hooks');
  fs.mkdirSync(hooksDir, { recursive: true });
  const hook = path.join(hooksDir, 'pre-commit');
  const line = `node "${norm(SELF)}" check --staged || { echo "Commit refused by canonkit (see above)."; exit 1; }`;
  const prev = fs.existsSync(hook) ? fs.readFileSync(hook, 'utf8') : '#!/bin/sh\n';
  if (!prev.includes('canonkit')) fs.writeFileSync(hook, prev.trimEnd() + '\n# canonkit\n' + line + '\n', { mode: 0o755 });
  return norm(hook);
}

// CI cannot see the canon folder on your machine, so repos with CI get a copy of canon.json (and this script)
// in .canonkit/. It is refreshed on every adopt, pin and use.
export function vendor(repo, { force = false } = {}) {
  if (!fs.existsSync(path.join(repo, LOCK))) return false;
  if (!force && !fs.existsSync(path.join(repo, '.github', 'workflows')) && !fs.existsSync(path.join(repo, VENDOR_DIR))) return false;
  let canon;
  try { canon = locateCanon({ repo }); } catch { return false; }
  if (!canon || canon.vendored) return false;
  const d = path.join(repo, VENDOR_DIR);
  fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(canon.file, path.join(d, CANON_FILE));
  fs.copyFileSync(SELF, path.join(d, 'canonkit.mjs'));
  fs.writeFileSync(path.join(d, 'README.md'), 'A copy of the canon for CI. Do not edit: `canonkit pin`, `canonkit use` and `canonkit adopt` refresh it.\n');
  return true;
}

export function cmdPin(repo, canon, ids, { all = false } = {}) {
  const lock = loadLock(repo);
  if (!lock) throw new Error(`No ${LOCK} here. Run canonkit adopt --canon <folder> first.`);
  const items = new Map((canon.m.items || []).map((x) => [x.id, x]));
  const targets = all ? [...new Set([...Object.keys(lock.pins || {}), ...(lock.uses || []).flatMap((u) => u.ids || [])])] : ids;
  const done = [], skipped = [], moved = [];
  const retired = new Map((canon.m.retired || []).map((x) => [x.id, x]));
  lock.pins = lock.pins || {};
  lock.uses = lock.uses || [];
  for (let id of targets) {
    // A retired thing's uses move to its replacement (or are dropped when it has none): pinning means
    // "these files now follow the current canon".
    if (retired.has(id)) {
      const to = retired.get(id).replacedBy;
      for (const u of lock.uses) u.ids = [...new Set((u.ids || []).map((x) => (x === id ? to : x)).filter(Boolean))];
      lock.uses = lock.uses.filter((u) => u.ids.length);
      delete lock.pins[id];
      moved.push(to ? `${id} -> ${to}` : `${id} (dropped)`);
      if (!to) continue;
      id = to;
    }
    const it = items.get(id);
    if (!it || !it.fingerprint) { skipped.push(id); continue; }
    lock.pins[id] = it.fingerprint;
    done.push(id);
  }
  lock.canonVersion = canon.m.canonVersion;
  saveJson(path.join(repo, LOCK), lock);
  vendor(repo);
  return { done, skipped, moved };
}

export function cmdUse(repo, canon, ids, globs) {
  const lock = loadLock(repo);
  if (!lock) throw new Error(`No ${LOCK} here. Run canonkit adopt --canon <folder> first.`);
  if (!globs || !globs.length) throw new Error('use needs --glob <files that use it>');
  lock.uses = lock.uses || [];
  for (const g of globs) {
    let u = lock.uses.find((x) => x.glob === g);
    if (!u) { u = { glob: g, ids: [] }; lock.uses.push(u); }
    u.ids = [...new Set([...u.ids, ...ids])];
  }
  saveJson(path.join(repo, LOCK), lock);
  return cmdPin(repo, canon, ids);
}

export function where(canon, id) {
  const out = [];
  for (const repo of lockedRepos(canon)) {
    const lock = loadLock(repo);
    const g = usesOf(lock, id);
    if (g.length || (lock.pins || {})[id]) out.push({ repo, uses: g });
  }
  return out;
}

// Media made from the product (screenshots, clips, renders) carries a sidecar stamp with the look it shows.
export function cmdStamp(canon, files, look, commit) {
  const l = (canon.m.looks || {})[look];
  if (!l) throw new Error(`No look "${look}" in the canon (canon.json "looks").`);
  for (const f of files) saveJson(f + '.canon.json', { look, version: l.version, canonVersion: canon.m.canonVersion, commit: commit || null, stampedAt: new Date().toISOString() });
  return files.length;
}
export function mediaCheck(canon, dir, look) {
  const l = (canon.m.looks || {})[look];
  if (!l) return [`No look "${look}" in the canon.`];
  const bad = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) { walk(abs); continue; }
      if (!STAMP_EXT.has(path.extname(e.name).toLowerCase())) continue;
      const side = abs + '.canon.json';
      if (!fs.existsSync(side)) { bad.push(`${norm(abs)}: no stamp (${path.basename(side)}), so it counts as old`); continue; }
      let s; try { s = readJson(side); } catch { bad.push(`${norm(abs)}: unreadable stamp`); continue; }
      if (s.look !== look) bad.push(`${norm(abs)}: stamped for look "${s.look}", not "${look}"`);
      else if ((s.version || 0) < l.version) bad.push(`${norm(abs)}: made from version ${s.version}; the current version is ${l.version}${l.summary ? ' (' + l.summary + ')' : ''}`);
    }
  };
  walk(dir);
  return bad;
}

// ---------- agent hooks (Claude Code; any agent that runs a command before a write can use the same JSON) ----------
const readStdin = () => { try { return JSON.parse(fs.readFileSync(0, 'utf8') || '{}'); } catch { return {}; } };

// Hooks only act inside a repo that adopted a canon (it has canon.lock.json), or inside the canon folder itself.
function hookContext(p) {
  let d = path.resolve(p);
  while (!(fs.existsSync(d) && fs.statSync(d).isDirectory()) && path.dirname(d) !== d) d = path.dirname(d); // a new file in a new folder
  const repo = repoRoot(d);
  if (!loadLock(repo)) return null;
  let canon;
  try { canon = loadCanon({ repo }); } catch { return null; }
  return { repo, canon, lock: loadLock(repo) };
}

export function sessionStartText(repo, canon) {
  const m = canon.m, lock = loadLock(repo);
  const lines = [];
  lines.push(`Canon "${m.name || 'canon'}" v${m.canonVersion} (${m.updated || '?'}) is the master record of decisions, designs and artifacts for this repo: ${canon.file}${canon.vendored ? ' (a copy vendored for CI)' : ''}.`);
  for (const s of m.session || []) lines.push(s);
  lines.push('Retired words, files and links are refused by hooks, the pre-commit hook and CI. `canonkit status` repeats this; `canonkit check` lists problems.');
  const looks = Object.entries(m.looks || {}).map(([k, l]) => `${k} v${l.version}: ${l.summary || ''}`);
  if (looks.length) lines.push('Current looks (any screenshot, clip or render must show these): ' + looks.join(' | '));
  const retired = (m.retired || []).filter((r) => (r.terms || []).length || (r.urls || []).length).slice(-10).map((r) => `${r.id}${r.replacedBy ? ' -> ' + r.replacedBy : ''}`);
  if (retired.length) lines.push('Recently retired (do not use): ' + retired.join(', '));
  if (lock) {
    const s = outOfDate(m, lock);
    if (lock.canonVersion !== m.canonVersion) lines.push(`This repo was last pinned at canon v${lock.canonVersion}.`);
    if (s.length) lines.push('Out of date in this repo (update the files, then `canonkit pin <id>`): ' + s.map((x) => `${x.id} [${x.why}]${x.uses.length ? ' used by ' + x.uses.join(', ') : ''}`).join('; '));
    else lines.push('Nothing in this repo is out of date against the canon.');
  }
  return lines.join('\n');
}

export function retiredPathReason(file, canon) {
  for (const r of canon.m.retiredPaths || []) {
    const under = (ref) => isUnder(file, resolveRef(norm(ref).replace(/\/\*\*$/, ''), canon.dir, canon.m));
    if (!under(r.path)) continue;
    if ((r.keep || []).some(under)) return null;
    return r.reason || 'this folder is retired';
  }
  return null;
}

export function preToolUseDecision(input) {
  const ti = input.tool_input || {};
  const file = ti.file_path || ti.notebook_path || ti.path;
  if (!file) return null;
  const abs = realish(path.resolve(input.cwd || process.cwd(), file));
  const ctx = hookContext(abs);
  if (!ctx) return null;
  const { repo, canon, lock } = ctx;
  if (!canon.vendored && isUnder(abs, canon.dir)) return null; // editing the canon itself
  const folder = retiredPathReason(abs, canon);
  if (folder) return `canonkit (canon v${canon.m.canonVersion}): ${norm(abs)} is in a retired folder. ${folder}`;
  const texts = [ti.content, ti.new_string, ti.new_source, ...(Array.isArray(ti.edits) ? ti.edits.map((e) => e.new_string) : [])].filter((t) => typeof t === 'string');
  if (!texts.length) return null;
  const rel = norm(path.relative(realish(repo), abs));
  if (matchAny(rel, excludeOf(canon.m, lock))) return null;
  const rules = retiredRules(canon.m, lock);
  const hits = texts.flatMap((t) => scanText(rel, t, rules));
  if (!hits.length) return null;
  const why = hits.slice(0, 5).map((h) => `"${h.term}" is retired (${h.id}${h.replacedBy ? ', now ' + h.replacedBy : ''})`).join('; ');
  return `canonkit (canon v${canon.m.canonVersion}): this write to ${rel} uses retired things: ${why}. Use the current version from ${canon.file}. If this use is legitimate (history, a kept identifier), add an allow rule to the canon or to ${LOCK}.`;
}

export function stopDecision(input) {
  if (input.stop_hook_active) return { block: null, notice: null }; // never block twice in a row
  const ctx = hookContext(input.cwd || process.cwd());
  if (!ctx) return { block: null, notice: null };
  let r;
  try { r = checkChanges(ctx.repo, { canon: ctx.canon }); } catch { return { block: null, notice: null }; }
  // Only retired things this session ADDED block finishing. Out-of-date items are often someone else's
  // pending work, so they are a notice, never a block.
  const block = r.hits.length ? `canonkit (canon v${ctx.canon.m.canonVersion}): the files changed here add retired things.\n${report({ ...r, outOfDate: [] }, { short: true })}\nFix them before finishing, or say why they must stay.` : null;
  const notice = r.outOfDate.length ? `canonkit: out of date here: ${r.outOfDate.map((s) => `${s.id} (${s.why})`).join('; ')}. Update the files and re-pin once the change is built.` : null;
  return { block, notice };
}

function runHook(kind) {
  const input = readStdin();
  try {
    if (kind === 'session-start') {
      const ctx = hookContext(input.cwd || process.cwd());
      if (ctx) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: sessionStartText(ctx.repo, ctx.canon) } }));
    } else if (kind === 'pre-tool-use') {
      const reason = preToolUseDecision(input);
      if (reason) process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } }));
    } else if (kind === 'stop') {
      const { block, notice } = stopDecision(input);
      if (block) process.stdout.write(JSON.stringify({ decision: 'block', reason: block }));
      else if (notice) process.stdout.write(JSON.stringify({ systemMessage: notice }));
    }
  } catch { /* a hook never breaks the session */ }
}

// ---------- CLI ----------
const BOOL = new Set(['all', 'json', 'staged', 'changes', 'push', 'no-hook', 'no-fetch', 'force', 'help']);
export function parseArgs(argv) {
  const pos = [], f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '-m') { (f.m ||= []).push(argv[++i]); continue; }
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (BOOL.has(k)) { f[k] = true; continue; }
      if (k === 'files') { f.files = []; while (argv[i + 1] && !argv[i + 1].startsWith('--')) f.files.push(argv[++i]); continue; }
      (f[k] ||= []).push(argv[++i]);
      continue;
    }
    pos.push(a);
  }
  return { pos, f };
}

const HELP = `canonkit: a lockfile for decisions

In the canon folder:
  canonkit init <folder> [--name "My canon"]       create a canon (canon.json + CHANGES.md)
  canonkit set <id> [--value ..] [--kind ..] [--title ..] [--url ..] [--file <repo:path> ...]
                                                   add a thing, or change one (a change of meaning raises its version)
  canonkit retire <id> [--replaced-by <id>] [--term <word> ...] [--term-cs <Word> ...] [--pattern <regex> ...]
                       [--url <link> ...] [--file <repo:path> ...] [--allow-path <glob> ...]
                                                   retire a thing; its words, links and files are refused from now on
  canonkit commit -m "what changed" [--push]       fingerprint everything, raise the canon version, log it, git commit,
                                                   and list every repo that is now out of date

In a repo that follows the canon:
  canonkit adopt --canon <folder> [--name <repo name>] [--no-hook]
                                                   create canon.lock.json and install the git pre-commit hook
  canonkit use <id...> --glob <files> [--glob ..]  declare which files use which canon things (and pin them)
  canonkit pin <id...> | --all                     accept the current version after updating the files that use it
  canonkit check [--files a b] [--staged | --changes | --base <ref>] [--json]
                                                   out-of-date things and retired words, links and files. A full check
                                                   exits 1 on either; --staged/--changes/--base exit 1 only on retired
                                                   things the change adds (out-of-date uses are reported)
  canonkit status                                  the short summary an agent gets at session start
  canonkit where <id>                              every repo and file pattern that uses a thing
  canonkit vendor                                  copy the canon into .canonkit/ for CI

Media:
  canonkit stamp <files...> --look <name> [--commit <sha>]   record which look a screenshot or clip shows
  canonkit media <folder> --look <name>                      refuse media made from an older look

Agents:
  canonkit hook session-start | pre-tool-use | stop          Claude Code hooks (hook JSON on stdin)

Options everywhere: --repo <dir> (default: the git root of the current folder), --canon <folder>.`;

export function main(argv) {
  const [cmd, ...rest] = argv;
  const { pos, f } = parseArgs(rest);
  const repo = f.repo ? norm(path.resolve(f.repo[0])) : repoRoot();
  const canonOpt = f.canon ? f.canon[0] : null;
  const getCanon = () => loadCanon({ repo, canon: canonOpt });
  switch (cmd) {
    case 'init': { const file = cmdInit(pos[0], { name: f.name && f.name[0] }); console.log(`Created ${file}. Next: git init that folder, then canonkit set <id> --value "..." and canonkit commit -m "first decisions".`); break; }
    case 'set': { const r = cmdSet(getCanon(), pos[0], f); console.log(`${r.created ? 'Added' : 'Updated'} ${pos[0]}${r.bumped ? ` (now version ${r.version})` : ''}. Run canonkit commit -m "..." to publish it.`); break; }
    case 'retire': { const e = cmdRetire(getCanon(), pos[0], f); console.log(`Retired ${e.id}${e.replacedBy ? ' -> ' + e.replacedBy : ''} (${e.terms.length} word(s), ${e.urls.length} link(s), ${e.files.length} file(s)). Run canonkit commit -m "..." to publish it.`); break; }
    case 'commit': {
      const r = cmdCommit(getCanon(), f.m && f.m[0], { push: !!f.push, fetch: !f['no-fetch'] });
      console.log(`Canon is now v${r.version}${r.committed ? '' : ' (not a git folder: nothing committed)'}.`);
      for (const a of r.affected) console.log(`${a.repo}: out of date on ${a.ids.join(', ')}`);
      break;
    }
    case 'adopt': {
      const r = cmdAdopt(repo, { canonPath: canonOpt, name: f.name && f.name[0], hook: !f['no-hook'] });
      console.log(`Wrote ${r.lockFile}${r.hookFile ? ` and the pre-commit hook ${r.hookFile}` : ''}.`);
      if (!r.listed) console.log(`Add this repo to the canon's "repos" so file references and \`where\` find it: "${r.repoName}": { "path": "<path from the canon folder>", "branch": "main" }`);
      break;
    }
    case 'use': { const r = cmdUse(repo, getCanon(), pos, f.glob); console.log(`Uses recorded; pinned ${r.done.length}${r.skipped.length ? `; skipped ${r.skipped.join(', ')} (not committed in the canon yet, or retired)` : ''}.`); break; }
    case 'pin': { const r = cmdPin(repo, getCanon(), pos, { all: !!f.all }); console.log(`Pinned ${r.done.length} thing(s)${r.moved.length ? `; moved uses of retired things: ${r.moved.join(', ')}` : ''}${r.skipped.length ? `; skipped ${r.skipped.join(', ')} (not in the canon, or not committed yet)` : ''}.`); break; }
    case 'check': {
      const canon = getCanon();
      const base = f.base && f.base[0];
      const changesOnly = !!(base || f.staged || f.changes);
      const r = changesOnly ? checkChanges(repo, { staged: !!f.staged, base, canon }) : check(repo, { files: f.files || null, canon });
      if (f.json) console.log(JSON.stringify(r, null, 2));
      else console.log(report(r) || `canonkit: ${repo} is in line with canon v${r.canonVersion}.`);
      // A change (commit, pull request) is refused only for retired things it adds; out-of-date uses are reported
      // so the fix can be committed. A full check fails on both.
      process.exitCode = r.hits.length || (!changesOnly && r.outOfDate.length) ? 1 : 0;
      break;
    }
    case 'status': console.log(sessionStartText(repo, getCanon())); break;
    case 'where': { const rows = where(getCanon(), pos[0]); console.log(rows.length ? rows.map((x) => `${x.repo}: ${x.uses.join(', ') || '(pinned)'}`).join('\n') : `Nothing uses ${pos[0]}.`); break; }
    case 'vendor': console.log(vendor(repo, { force: true }) ? `Copied the canon into ${norm(path.join(repo, VENDOR_DIR))}.` : 'Nothing to copy (no lock, or the canon is not reachable from here).'); break;
    case 'stamp': { const n = cmdStamp(getCanon(), pos, f.look && f.look[0], f.commit && f.commit[0]); console.log(`Stamped ${n} file(s).`); break; }
    case 'media': { const bad = mediaCheck(getCanon(), path.resolve(pos[0] || '.'), f.look && f.look[0]); if (bad.length) { console.log(bad.join('\n')); process.exitCode = 1; } else console.log('All media match the current look.'); break; }
    case 'hook': runHook(pos[0]); break;
    default: console.log(HELP);
  }
}

const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
if (process.argv[1] && lower(real(process.argv[1])) === lower(real(SELF))) {
  try { main(process.argv.slice(2)); } catch (e) { console.error('canonkit: ' + e.message); process.exitCode = 2; }
}

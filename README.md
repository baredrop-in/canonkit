# canonkit

**A lockfile for decisions.** canonkit keeps your AI agents, your repos and your team on the *current* version of
every decision, design, name, art file and link, and makes the old versions fail loudly.

```
$ git commit -m "update the landing page"
Retired things found (replace them, or add an allow rule if this use is legitimate):
  - src/landing.md:12  [workspace] retired term.workspace -> term.space  Open your workspace to start
Commit refused by canonkit (see above).
```

---

## The problem it solves

You decide something: a new name, a new colour, a new design, a new logo. Then, weeks later:

- An agent writes the **old name** into a page, because an old note, an old prompt or its own memory still says it.
- A marketing clip is filmed from an **old build**, or an old design board, that nobody marked as old.
- A designer's new board exists, but three repos are still built from the **previous version**, and nothing says so.
- A retired logo file is **copied** into a new folder under a new name.
- Ten sessions, five agents and three repos each hold **their own idea of "current"**, and none of them knows when it changed.

Instruction files (`CLAUDE.md`, `AGENTS.md`, Cursor rules) and agent memory do not stop this. They are notes an agent
*reads*. Nothing records which version of a decision a repo was built against, nothing notices when that decision
changes, and nothing stops the old version from coming back. Developers call this context drift, or rules-file rot:
a stale instruction is obeyed with full confidence.

canonkit treats decisions the way a package manager treats dependencies:

| Package manager | canonkit |
| --- | --- |
| A registry of packages, each with versions | **The canon**: one `canon.json` with every decision, design, art file and artifact, each with an id, a version and a fingerprint |
| `package-lock.json` pins the versions a project uses | **`canon.lock.json`** in each repo pins the canon things it uses, and which files use them |
| An outdated dependency is reported | A changed decision makes **every repo that uses it "out of date"** until someone updates the files and pins again |
| A deprecated package warns | A **retired** thing is *refused*: its old words, links and files, at the agent's tool call, at `git commit` and in CI |

## What canonkit is not

canonkit is easy to mistake for things it does not replace. It works *with* them.

- **It is not `CLAUDE.md`, `AGENTS.md` or Cursor rules.** Those files tell an agent *how to work* in a repo
  (build commands, conventions, style). They are advice: unversioned, copied by hand between repos, and nothing
  checks them. canonkit holds *what is currently true* (decisions, names, designs, files), with versions, in one
  place for many repos, and it checks and refuses. Keep your `CLAUDE.md`; point it at the canon instead of copying
  decisions into it.
- **It is not agent memory** (Claude memory, ChatGPT memory, mem0, Letta, Zep). Memory is what an agent *remembers*,
  written by the agent, different per tool, and it can be stale without anyone knowing. The canon is what the *owner
  decided*, written on purpose, versioned, the same for every agent and person.
- **It is not a docs site or a wiki.** The canon is short facts with ids, not prose. The reasoning lives wherever
  you keep it (a doc, an ADR, a design file); the canon points to it and records which version is current.
- **It is not a design tool or a digital asset manager.** Boards stay in Figma, Claude artifacts or wherever you design.
  The canon records *which* board, file or link is current, and refuses the ones that were replaced.
- **It is not a linter for style.** Its word list is not "words we dislike". It is generated from things you *retired*,
  with the replacement named, so the refusal tells the agent what to use instead.
- **It does not make an agent obey.** It cannot change what a model pays attention to inside a session. It makes the
  current version visible at session start and makes old versions fail at the points where work is saved: the tool
  call (where the agent supports hooks), the commit and CI.
- **It does not understand meaning.** It catches the retired *strings*, links and file contents you list. A paraphrase
  of an old idea passes. Retire the words people and agents actually use.

## How it works

```
  canon folder (its own git repo)               a repo that follows it
  ┌───────────────────────────────┐             ┌──────────────────────────────────┐
  │ canon.json                    │  adopt      │ canon.lock.json                  │
  │   items:   id, value,         │◀────────────│   canon: "../canon"              │
  │            version, files,    │             │   uses:  src/theme/** -> brand.* │
  │            fingerprint        │  pin        │   pins:  brand.primary = 3f9a... │
  │   retired: old words, links,  │────────────▶│                                  │
  │            file hashes        │             │ .git/hooks/pre-commit (refuses)  │
  │   looks:   what media shows   │             │ .canonkit/ (copy for CI)         │
  │ CHANGES.md (one line/version) │             └──────────────────────────────────┘
  └───────────────────────────────┘
        ▲ canonkit set / retire / commit                ▲ Claude Code hooks: session start,
        │ (the decision is written first)               │ refusal at Write/Edit, check at stop
```

1. **Write the decision first.** `canonkit set` adds or changes a thing; a change of meaning raises its version.
   `canonkit retire` moves a thing to the retired list with the words, links and files that must not come back.
2. **Publish it.** `canonkit commit -m "..."` fingerprints every thing (a file's version is its content on the
   repo's `main`, so a feature branch never changes the canon), raises the canon version, logs one line in
   `CHANGES.md`, commits the canon folder and **prints every repo that is now out of date**.
3. **Repos pin what they use.** `canonkit use <id> --glob "src/theme/**"` records that those files use that thing.
   After updating them for a new version, `canonkit pin <id>`.
4. **Old versions fail loudly**, in the places work is saved:

| Where | What happens |
| --- | --- |
| **Agent session start** (Claude Code hook) | The agent is told the canon version, your session rules, the current looks, what was retired, and what is out of date in this repo |
| **Agent tool call** (Claude Code `PreToolUse` on Write/Edit) | A write that adds a retired word or link, or a new file in a retired folder, is **denied**, with the replacement named |
| **Agent finishing** (Claude Code `Stop`) | If the session *added* retired things, it may not finish until they are fixed. Out-of-date things are a notice, never a block |
| **`git commit`** (pre-commit hook) | Refused if the commit *adds* a retired word, link or file (by content hash, so a renamed copy is caught). Old debt does not block unrelated work |
| **CI** (GitHub Action) | The same check on what the pull request adds |
| **Media** | `canonkit stamp` records which look a clip or screenshot shows; `canonkit media` refuses ones made from an older look |

## Quick start

Requires Node 18 or newer and git. No dependencies.

```sh
git clone https://github.com/baredrop-in/canonkit.git
cd canonkit && npm link        # puts `canonkit` on your PATH
```

canonkit is not on npm: the npm package named `canonkit` is a different, unrelated project.

**1. Create the canon** (its own folder, ideally its own git repo):

```sh
canonkit init my-canon --name "Acme canon"
cd my-canon && git init
canonkit set brand.primary --kind design --value "Primary colour is #3366FF"
canonkit set term.workspace --kind term --value "The product area is called a Workspace"
canonkit commit -m "first decisions"
```

Then list your repos in `canon.json` so file references and `where` can find them:

```json
"repos": { "web": { "path": "../web", "branch": "main" } }
```

**2. Adopt it in a repo:**

```sh
cd ../web
canonkit adopt --canon ../my-canon            # canon.lock.json + git pre-commit hook
canonkit use brand.primary --glob "src/theme/**"
canonkit use term.workspace --glob "src/**" --glob "docs/**"
canonkit check                                # exit 0: in line
```

**3. Change your mind** (this is the point):

```sh
cd ../my-canon
canonkit set term.space --kind term --value "The product area is now called a Space"
canonkit retire term.workspace --replaced-by term.space --term "workspace" --allow-path "CHANGELOG.md"
canonkit commit -m "Workspace is renamed Space"
#  -> /path/to/web: out of date on term.workspace
```

From now on, in `web` and every other repo that adopted the canon, "workspace" is refused at the agent's write, at
commit and in CI, and `canonkit check` lists every old use with the replacement named. After fixing them,
`canonkit pin --all` moves the repo's uses of `term.workspace` to `term.space`, and the repo is in line again.

## For AI agents

### Claude Code (plugin)

The repo is also a Claude Code plugin marketplace. In a terminal:

```sh
claude plugin marketplace add baredrop-in/canonkit
claude plugin install canonkit@canonkit
```

It adds three hooks (session start, refusal before Write/Edit/MultiEdit/NotebookEdit, a check at stop) and the
`canon-write` skill, which tells the agent to write a decision to the canon *before* building it. The hooks do
nothing in folders without a `canon.lock.json`, so the plugin is safe to install globally.

The hooks run the copy of canonkit inside the plugin. The skill asks the agent to run `canonkit ...` commands, so
also install the CLI (Quick start above) to put `canonkit` on your PATH.

> The plugin layout follows the Claude Code plugin docs, but the install above has not yet been tried end to end.
> If it fails for you, please open an issue; wiring the hooks by hand (below) is known to work.

You can also wire the hooks by hand in `.claude/settings.json`:

```json
{
  "hooks": {
    "SessionStart": [{ "hooks": [{ "type": "command", "command": "canonkit hook session-start" }] }],
    "PreToolUse": [{ "matcher": "Write|Edit|MultiEdit|NotebookEdit", "hooks": [{ "type": "command", "command": "canonkit hook pre-tool-use" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "canonkit hook stop" }] }]
  }
}
```

### Other agents (Codex, Cursor, Copilot, Gemini CLI, ...)

canonkit's enforcement that works for **every** agent is the git pre-commit hook and CI: whatever wrote the file, a
retired word does not get committed. For the start of a session, add one line to your `AGENTS.md` or rules file:

```md
Before starting, run `canonkit status` and follow it: it lists the current decisions and what is retired.
```

Hooks at the tool call are only built and tested for Claude Code today. Other agents with a "run a command before a
write" hook can call `canonkit hook pre-tool-use` with the same JSON; adapters are welcome.

### Chat apps (ChatGPT, Claude projects, design tools)

They cannot run hooks, so nothing can be refused there. Paste or attach the output of `canonkit status`, and let the
commit and CI checks catch what comes back into a repo.

## CI

A repo with `.github/workflows` gets a copy of the canon in `.canonkit/` (refreshed on every `adopt`, `use` and
`pin`), because CI cannot see the canon folder on your machine. Then:

```yaml
- uses: actions/checkout@v4
  with: { fetch-depth: 0 }
- uses: baredrop-in/canonkit@main
  with: { base: origin/${{ github.base_ref }} }
```

## Commands

```
In the canon folder:
  canonkit init <folder> [--name "..."]
  canonkit set <id> [--value ..] [--kind ..] [--title ..] [--url ..] [--file <repo>:<path> ...]
  canonkit retire <id> [--replaced-by <id>] [--term <word> ...] [--term-cs <Word> ...] [--pattern <regex> ...]
                       [--url <link> ...] [--file <repo>:<path> ...] [--allow-path <glob> ...]
  canonkit commit -m "what changed" [--push]

In a repo:
  canonkit adopt --canon <folder> [--name <repo name>] [--no-hook]
  canonkit use <id...> --glob <files>
  canonkit pin <id...> | --all
  canonkit check [--files a b] [--staged | --changes | --base <ref>] [--json]
  canonkit status
  canonkit where <id>
  canonkit vendor

Media:
  canonkit stamp <files...> --look <name> [--commit <sha>]
  canonkit media <folder> --look <name>

Agents:
  canonkit hook session-start | pre-tool-use | stop
```

## The files

**`canon.json`** (the canon folder):

```json
{
  "canonkit": 1,
  "name": "Acme canon",
  "canonVersion": 7,
  "session": ["The canon wins over code, docs and memory.", "Write a decision to the canon before building it."],
  "repos": { "web": { "path": "../web", "branch": "main" } },
  "items": [
    { "id": "brand.primary", "kind": "design", "value": "Primary colour is #3366FF", "version": 2,
      "since": "2026-12-01", "files": [{ "path": "web:docs/design/brand.md", "hash": "git:..." }], "fingerprint": "3f9a..." }
  ],
  "retired": [
    { "id": "term.workspace", "replacedBy": "term.space", "terms": ["workspace"], "urls": [],
      "files": [{ "path": "web:public/old-logo.png", "hash": "sha256..." }], "allowPaths": ["CHANGELOG.md"] }
  ],
  "retiredPaths": [{ "path": "web:old-designs/**", "keep": [], "reason": "Old design folders are retired." }],
  "looks": { "web": { "version": 3, "summary": "Dark theme, new header" } },
  "scan": { "exclude": ["docs/history/**"] }
}
```

- A **term** is a whole word in any case (`"workspace"`), exact case (`{ "term": "Basic", "cs": true }`), limited to
  some files (`{ "term": "x", "paths": ["src/**"] }`), or a raw regex in `patterns`.
- **Allow rules** (`allowPaths`, `allowLines`, or `allow` in a repo's lock) are for legitimate history: changelogs,
  migration notes, an identifier kept on purpose. Every allow rule is a hole; keep them few.
- **Retired files** are matched by content (SHA-256), so a copy under any name is caught.

**`canon.lock.json`** (each repo):

```json
{
  "canon": "../my-canon",
  "repoName": "web",
  "canonVersion": 7,
  "uses": [{ "glob": "src/theme/**", "ids": ["brand.primary"] }],
  "pins": { "brand.primary": "3f9a..." },
  "allow": [],
  "exclude": []
}
```

## Limits, honestly

- **Enforcement is only as good as the hook points.** Claude Code hooks, git and CI are covered. An agent with no
  hooks, or a person who commits with `--no-verify`, gets through until CI.
- **String matching, not meaning.** Retire the words people actually use; a paraphrase passes.
- **It does not fix context inside a session.** A long session can still drift; canonkit catches what it *writes*.
- **Someone has to write the decision down.** The `canon-write` skill makes agents do it first, but a decision made
  in a chat and never written to the canon is invisible to canonkit.
- **One process, one machine for the canon.** The canon folder is plain files in git. A shared team server, access
  control and a web view are not built.
- **Early.** v0.1. The design comes from a setup one small studio uses every day across several repos, agents and
  media pipelines; this public version is a fresh, general rewrite of it. Expect rough edges.

## Contributing

Issues and pull requests are welcome, especially: hook adapters for other agents (Cursor, Codex, Copilot, Gemini
CLI), an MCP server that serves the canon, and editors for `canon.json`. Run `npm test` before a pull request.

## License

MIT

---
name: canon-write
description: Write a decision, a design version, a rename, a new art file or a new artifact link into the canon (canon.json) BEFORE building it, and answer "what is the current version of X" from the canon. Use whenever the owner states or changes a decision, a design is finished, something is renamed or retired, or a repo's canonkit status lists things out of date.
---

# Write to the canon first, then build

The canon (`canon.json`, found through this repo's `canon.lock.json`) is the master record of what is current:
decisions, designs, art files, artifact links and the look media must show. Code, docs, notes, memory and old
prompts follow the canon. The canon is never "fixed" to match them.

Start by reading the current state:

```
canonkit status
```

## The order is fixed

1. **Write the canon first.** Nothing is built, designed, filmed or edited for a new decision until the canon holds it.
2. **Show the owner the change**: the exact lines of `canon.json` that changed.
3. **Then build**, and pin what you updated.

## How to write

Run these in the canon folder (or pass `--canon <folder>`).

- **A new thing, or a thing that changes but keeps its meaning** (a colour, a rule, a new version of a design):
  ```
  canonkit set <id> --value "<the decision in one or two sentences>" [--kind decision|design|art|artifact|term] [--title "..."] [--url <artifact link>] [--file <repo>:<path> ...]
  ```
  A change of value, link or files raises the version, and every repo that pinned the old version becomes out of date.
- **A thing is replaced or renamed** (an old name, an old art style, a superseded design):
  ```
  canonkit set <new id> --value "..."
  canonkit retire <old id> --replaced-by <new id> --term "<old word>" [--term-cs "<Exact Case>"] [--url <old link>] [--file <repo>:<old file>] [--allow-path "CHANGELOG.md"]
  ```
  From the commit on, the old words, links and files are refused at every write, commit and CI run. Keep allow rules
  short: every one is a hole.
- **A product's look changes** (what screenshots and clips must show): raise `looks.<name>.version` in `canon.json`
  and rewrite its `summary`. Media stamped with the old version is then refused by `canonkit media`.
- **A design's written files** (spec, build prompt, notes) go in git in the repo that builds them, and are listed with
  `--file <repo>:<path>`. Their version is their content on the repo's main branch, so commit and push them first.
- Never put passwords, keys or connection strings in the canon.

Then publish:

```
canonkit commit -m "<what changed, in plain words>"
```

It fingerprints everything, raises the canon version, logs the change in `CHANGES.md`, commits the canon folder and
prints every repo that is now out of date.

## After the commit

1. Show the owner the change (`git -C <canon folder> show HEAD -- canon.json`).
2. In each repo that is now out of date: update the files that use the thing, then `canonkit pin <id>`, and commit the
   `canon.lock.json` change with the fix.
3. When a repo starts using a thing: `canonkit use <id> --glob "<files that use it>"`.

## Questions about the current version

Answer from `canon.json` only, never from memory, an old artifact or a repo note. `canonkit where <id>` lists every
repo and file pattern that uses a thing.

---
created: 2026-01-05
tags: [example, decisions]
---

# Key Decisions (example)

> Example content. Replace it with your own. Newest at the top.

## Notes live in plain markdown in git: 2026-01-05

**Decision:** Keep all shared memory as markdown files in a git repo.

**Why:** Any agent and any editor can read plain text, git gives history and sync across machines, and nothing is locked to one vendor.

**Alternatives considered:** A hosted notes app, a vector database.

**Still valid if:** The notes stay small enough to search by keyword.

## One inbox for every agent: 2026-01-05

**Decision:** Agents only add notes to `inbox/`. A person or a wrap-up step files them.

**Why:** Two agents editing the same file at once lose each other's work. Adding new files rarely collides.

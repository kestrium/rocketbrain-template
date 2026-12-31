# RocketBrain

**One memory, shared by every agent you use.**

RocketBrain is a folder of plain markdown notes plus a small MCP server. Claude Code, Claude Desktop, Cursor, or any other MCP client that can start a local stdio server can read the same notes, search them, and add to them. Switch tools, switch machines, start a fresh session: the context is still there, and nobody has to explain it again.

No database, no hosted service, no dependencies. Just files you can open, a git history you own, and five tools.

## Why

Every new chat starts from zero. Every agent knows something different. You end up pasting the same background into three tools, and the decision you made last Tuesday lives in a chat you can't find.

RocketBrain fixes that with the boring, durable option:

- **Plain files.** Markdown in folders. Readable by people, agents, `grep`, and Obsidian.
- **Append only.** Through this server, agents can add notes, never rewrite or delete yours. New notes land in `inbox/` for you to file.
- **Safe by default.** The server only sees inside the notes folder. No `..`, no links out, no hidden files like `.git`.
- **Shared through git.** Turn on git sync and every note is committed and pushed, and notes from your other machines are pulled before a read, without ever pushing or rewriting your own unfinished work.
- **Yours.** It runs on your machine, over stdio, and stores nothing anywhere else. Whatever an agent reads, it sends to its own model, the same as any file it opens.

## How it fits together

```mermaid
flowchart LR
  A[Claude Code] -->|MCP| S
  B[Cursor] -->|MCP| S
  C[Claude Desktop] -->|MCP| S
  D[Any MCP client] -->|MCP| S
  S[RocketBrain MCP server] --> V[(Notes folder)]
  V --> B1[brain/ goals, decisions, patterns, gotchas]
  V --> B2[decisions/ and projects/]
  V --> B3[session-logs/]
  V --> B4[inbox/ new notes land here]
  V <-.->|optional git sync| R[(Your private git remote)]
```

```
vault/
  brain/              read at the start of every session
    north-star.md     goals, priorities, what you are not doing
    key-decisions.md  decisions that should not be re-argued without a reason
    patterns.md       what works and should be repeated
    gotchas.md        what went wrong and how to avoid it
  decisions/          one file per bigger decision, with the reasoning
  projects/           one file per project: status, blockers, next steps
  session-logs/       one file per working session
  inbox/              new notes land here, and get filed later
```

The repo ships with an example vault for a made-up studio, so you can try everything before writing a single note.

## Quickstart

You need Node 20 or newer. There is nothing to install.

```bash
git clone https://github.com/kestrium/rocketbrain-template.git rocketbrain
cd rocketbrain
npm run demo
```

The demo copies the example vault to a temp folder, starts the MCP server, and talks to it the way an agent would: it loads the starting context, searches, saves a note, finds that note again, and checks that reading outside the folder is refused. It ends with `demo ok`.

What it prints:

```
connected to rocketbrain 0.1.0

tools: brain_context, brain_search, brain_read, brain_list, brain_note

brain_context: brain/north-star.md, brain/key-decisions.md, brain/patterns.md, brain/gotchas.md

brain_search "booking page": 4 files
  decisions/2026-01-06-booking-page-stack.md:6  # Booking page stack (example)
  ...

brain_note: saved inbox/<today>-<time>-bakery-confirmed-opening-hours.md
brain_search "opening hours": inbox/<today>-<time>-bakery-confirmed-opening-hours.md:2  title: "Bakery confirmed opening hours"

brain_read "../package.json": refused

demo ok
```

The short file [AGENTS.md](AGENTS.md) tells an agent how to use the notes. Copy it into your notes folder if you want agents to follow it.

Make your own notes folder:

```bash
node src/cli.js init ~/RocketBrain
```

Then connect your agent. For Claude Code:

```bash
claude mcp add --scope user rocketbrain -e ROCKETBRAIN_DIR=$HOME/RocketBrain -- node /path/to/rocketbrain/src/cli.js serve
```

For Claude Desktop, Cursor, or any client that reads an `mcpServers` config:

```json
{
  "mcpServers": {
    "rocketbrain": {
      "command": "node",
      "args": ["/path/to/rocketbrain/src/cli.js", "serve"],
      "env": { "ROCKETBRAIN_DIR": "/home/you/RocketBrain" }
    }
  }
}
```

Ask your agent to "check RocketBrain for what we decided about the booking page" and it will search the notes instead of guessing.

## MCP tools

| Tool | What it does | Changes anything? |
|---|---|---|
| `brain_context` | Returns the files you picked as starting context: goals, key decisions, patterns, gotchas. Call it first. | No |
| `brain_search` | Searches every note. Files with the whole phrase or every word come first, with path, line and matching line. | No |
| `brain_read` | Reads one note, page by page for long ones. | No |
| `brain_list` | Lists files and folders. Shows up to 1,000 entries and says so when there are more. | No |
| `brain_note` | Saves a new note to `inbox/` with a date, title, and which agent sent it. Never overwrites. | Adds one file |

## From the terminal

Point the commands at your own notes folder first. Without that, they use the example `vault/` in this repo.

```bash
export ROCKETBRAIN_DIR=~/RocketBrain    # Windows PowerShell: $env:ROCKETBRAIN_DIR = "$HOME/RocketBrain"

node src/cli.js context                 # the starting context
node src/cli.js search opening hours    # search
node src/cli.js read projects/booking-page.md
node src/cli.js list brain
node src/cli.js note "Idea" "Try a pickup reminder email"
node src/cli.js doctor                  # check the folder and setup
```

## Settings

Copy `rocketbrain.config.example.json` to `rocketbrain.config.json` if you want settings in a file. The notes folder is picked in this order: `--dir`, then `ROCKETBRAIN_DIR`, then `"dir"` in the config file, then the example `vault/`.

| Setting | Default | Meaning |
|---|---|---|
| `dir` | `./vault` | The notes folder. |
| `inbox` | `inbox` | Where new notes go. |
| `context` | the four `brain/` files | What `brain_context` returns. |
| `git` | `false` | When `true`, each new note is committed, and pushed if the folder has a remote. |

### Git sync across machines

Make your notes folder a private git repo with a remote, set `"git": true`, and every note an agent saves is committed and pushed. Before a read, the server pulls notes your other machines pushed (at most once every 30 seconds, and never while the folder has uncommitted changes; it fast-forwards, or replays only its own unpushed notes, and your commits are never rebased). If the folder has commits of yours that are not pushed yet, the note is still saved and committed, but not pushed, and your commits are left exactly as they are. Push when you are ready and the next note carries it along. When a note is not shared, the result says why in `syncNote`.

## A few habits that make it work

- Keep `brain/north-star.md` short and true. It is read first, so a stale one misleads every session.
- Let agents write to the inbox, and file notes into `decisions/` or `projects/` yourself or at wrap-up.
- One topic per file, dates in filenames.
- Keep your real notes in a private repo. This template is the only part meant to be public.

## Tests

```bash
npm test
```

The tests cover search ranking, paging, the folder boundary (including links and hidden files), append-only notes, front matter that a title cannot forge, git sync between two machines, your own unpushed commits staying untouched, and a full MCP client session over stdio.

The same tests and the demo run on GitHub Actions for pushes to main and pull requests.

## License

[MIT](LICENSE)

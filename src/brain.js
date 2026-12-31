// The notes folder: search, read, list, and add. Notes are only ever added, never changed,
// and new notes only land in the inbox folder.
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { git } from "./git.js";

const TEXT = new Set([".md", ".markdown", ".mdx", ".txt", ".org", ".rst", ".adoc", ".json", ".yaml", ".yml", ".csv"]);
const FILE_MAX = 2_000_000;
const FILES_MAX = 20_000;
const CONTEXT_MAX = 60_000;
const PAGE_MAX = 60_000;
const HITS_PER_FILE = 5;
const NOTE_PREFIX = "rocketbrain note: ";
const PULL_TIMEOUT_MS = 15_000;
const NETWORK_TIMEOUT_MS = 30_000;
const LIST_MAX = 1000;

export const cap = (s, max) => (s.length > max ? s.slice(0, max) : s);
export const oneLine = (s, max) => cap(String(s).replace(/\s+/g, " ").trim(), max);

function inside(path, root) {
  const norm = (p) => (process.platform === "linux" ? resolve(p) : resolve(p).toLowerCase());
  const [p, r] = [norm(path), norm(root)];
  return p === r || p.startsWith(r.endsWith(sep) ? r : r + sep);
}

export class Brain {
  constructor(options, log = () => {}, now = Date.now) {
    const dir = options.dir;
    if (!existsSync(dir)) throw new Error(`the notes folder does not exist: ${dir}`);
    this.root = realpathSync.native(dir);
    this.inbox = options.inbox ?? "inbox";
    this.contextFiles = options.context ?? [];
    this.useGit = options.git ?? false;
    this.log = log;
    this.now = now;
    this.lastPull = 0;
    this.uncommitted = new Map();
    this.queue = Promise.resolve();
  }

  /** One writer at a time, so two notes saved together never race for the same file name. */
  serial(fn) {
    const next = this.queue.then(fn, fn);
    this.queue = next.catch(() => {});
    return next;
  }

  /** The real path of something inside the folder. Hidden files, such as .git, count as absent. */
  locate(path) {
    const missing = () => new Error(`there is no ${cap(String(path), 200)} in the notes`);
    if (typeof path !== "string") throw missing();
    const windowsOnly = process.platform === "win32" && /[:~]/.test(path);
    if (isAbsolute(path) || windowsOnly || path.split(/[\\/]/).some((p) => p !== "." && p.startsWith("."))) throw missing();
    let real;
    try {
      real = realpathSync.native(resolve(this.root, path));
    } catch {
      throw missing();
    }
    if (!inside(real, this.root) || this.name(real).split("/").some((p) => p.startsWith("."))) throw missing();
    return real;
  }

  name(file) {
    return relative(this.root, file).split(sep).join("/");
  }

  *files(dir, left) {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.name.startsWith(".") || e.name === "node_modules") continue;
      const p = join(dir, e.name);
      if (e.isDirectory()) yield* this.files(p, left);
      else if (e.isFile() && TEXT.has(extname(e.name).toLowerCase())) {
        if (left.n-- > 0) yield p;
        else left.skipped++;
      }
    }
  }

  /** The files the owner picked as the starting context. Missing ones are skipped. */
  context() {
    const out = [];
    let left = CONTEXT_MAX;
    let truncated = false;
    for (const path of this.contextFiles) {
      try {
        const full = readFileSync(this.locate(path), "utf8");
        if (full.length > left) truncated = true;
        const text = cap(full, left);
        left -= text.length;
        out.push({ path, text });
      } catch {
        // a file the owner has not written yet
      }
    }
    out.truncated = truncated;
    return out;
  }

  /** Best files first: the whole phrase, then how many of the words a file or its name holds. */
  async search(query, under = "", limit = 30) {
    const phrase = String(query ?? "").toLowerCase().trim();
    const words = [...new Set(phrase.split(/\s+/).filter(Boolean))];
    if (!words.length) throw new Error("nothing to search for");
    limit = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const found = [];
    const left = { n: FILES_MAX, skipped: 0 };
    const start = under ? this.locate(under) : this.root;
    if (!statSync(start).isDirectory()) throw new Error("that is a file; search takes a folder");
    for (const file of this.files(start, left)) {
      const s = statSync(file, { throwIfNoEntry: false });
      if (!s) continue;
      if (s.size > FILE_MAX) {
        left.skipped++;
        continue;
      }
      const path = this.name(file);
      let text;
      try {
        text = readFileSync(file, "utf8");
      } catch {
        left.skipped++;
        continue;
      }
      const low = text.toLowerCase();
      const name = path.toLowerCase();
      const have = words.filter((w) => low.includes(w) || name.includes(w)).length;
      if (!have) continue;
      const score =
        have / words.length +
        (have === words.length ? 1 : 0) +
        (low.includes(phrase) ? 2 : 0) +
        words.filter((w) => name.includes(w)).length / words.length;
      const lines = text.split("\n").map((t, i) => {
        const l = t.toLowerCase();
        return { path, line: i + 1, text: oneLine(t, 300), n: words.filter((w) => l.includes(w)).length + (l.includes(phrase) ? words.length : 0) };
      });
      const best = lines.filter((l) => l.n > 0).sort((a, b) => b.n - a.n).slice(0, HITS_PER_FILE);
      found.push({ score, at: s.mtimeMs, hits: (best.length ? best : lines.slice(0, 1)).map(({ n: _n, ...h }) => h) });
    }
    found.sort((a, b) => b.score - a.score || (a.hits[0].path < b.hits[0].path ? -1 : a.hits[0].path > b.hits[0].path ? 1 : 0));
    const hits = found.flatMap((f) => f.hits);
    return { files: found.length, truncated: hits.length > limit, skipped: left.skipped, hits: hits.slice(0, limit) };
  }

  read(path, offset = 1, limit = 500) {
    const file = this.locate(path);
    const s = statSync(file);
    if (!s.isFile()) throw new Error("that is a folder; use brain_list");
    if (s.size > FILE_MAX || !TEXT.has(extname(file).toLowerCase())) throw new Error("only text notes up to 2 MB can be read");
    offset = Math.max(Number(offset) || 1, 1);
    limit = Math.min(Math.max(Number(limit) || 500, 1), 2000);
    const lines = readFileSync(file, "utf8").split("\n");
    const page = [];
    let size = 0;
    for (const l of lines.slice(offset - 1, offset - 1 + limit)) {
      if (page.length && size + l.length > PAGE_MAX) break;
      page.push(cap(l, PAGE_MAX));
      size += l.length + 1;
    }
    const next = offset + page.length;
    return { path: this.name(file), lines: lines.length, offset, ...(next <= lines.length ? { nextOffset: next } : {}), text: page.join("\n") };
  }

  list(path = "") {
    const dir = path ? this.locate(path) : this.root;
    if (!statSync(dir).isDirectory()) throw new Error("that is a file; use brain_read");
    const entries = readdirSync(dir, { withFileTypes: true })
      .filter((e) => !e.name.startsWith("."))
      .map((e) => ({ name: e.name, folder: e.isDirectory() }));
    entries.sort((a, b) => Number(b.folder) - Number(a.folder) || (a.name < b.name ? -1 : 1));
    const name = this.name(dir) || ".";
    if (entries.length > LIST_MAX) return { path: name, entries: entries.slice(0, LIST_MAX), truncated: true, total: entries.length };
    return { path: name, entries };
  }

  /** Saves a new note in the inbox. An existing note is never overwritten. */
  note(title, text, tags = [], by = "agent") {
    return this.serial(async () => {
      title = oneLine(title ?? "", 200);
      if (!title) throw new Error("a note needs a title");
      if (typeof text !== "string" || !text.trim()) throw new Error("a note needs a body");
      tags = (Array.isArray(tags) ? tags : []).map((t) => oneLine(t, 40)).filter(Boolean).slice(0, 10);
      const at = new Date(this.now());
      const parts = this.inbox.split(/[\\/]+/).filter(Boolean);
      if (!parts.length || isAbsolute(this.inbox) || parts.some((p) => p === ".." || p.startsWith(".") || /[:~]/.test(p))) throw new Error("the inbox setting must be a folder inside the notes");
      const dir = join(this.root, ...parts);
      mkdirSync(dir, { recursive: true });
      if (!inside(realpathSync.native(dir), this.root)) throw new Error("the inbox folder leads out of the notes folder");
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "note";
      // JSON quoting is valid YAML, so a title cannot add front matter of its own.
      const head = ["---", `title: ${JSON.stringify(title)}`, `date: ${at.toISOString()}`, `from: ${JSON.stringify(oneLine(by, 60))}`, ...(tags.length ? [`tags: ${JSON.stringify(tags)}`] : []), "---", "", ""].join("\n");
      for (let n = 1; ; n++) {
        const file = join(dir, `${localDate(at)}-${clock(at)}-${slug}${n > 1 ? `-${n}` : ""}.md`);
        let fd;
        try {
          fd = openSync(file, "wx");
        } catch (e) {
          if (e.code === "EEXIST" && n < 1000) continue;
          throw e;
        }
        writeSync(fd, head + text.trimEnd() + "\n");
        closeSync(fd);
        const path = this.name(file);
        if (!this.useGit) return { path };
        const sync = await this.commit(path, title);
        return { path, shared: sync.shared, ...(sync.reason ? { syncNote: sync.reason } : {}) };
      }
    });
  }

  /** Pulls notes other machines pushed. Skipped while the folder has uncommitted changes, and never rewrites the owner's own commits. */
  refresh() {
    if (!this.useGit) return Promise.resolve();
    // Reads that overlap share one pull, and it waits for a save in progress.
    this.pulling ??= this.serial(() => this.pull()).finally(() => {
      this.pulling = undefined;
    });
    return this.pulling;
  }

  async pull() {
    if (Date.now() - this.lastPull < 30_000) return;
    this.lastPull = Date.now();
    await this.retryUncommitted();
    if ((await git(this.root, ["rev-parse", "--abbrev-ref", "@{u}"])).code !== 0) return;
    if ((await git(this.root, ["status", "--porcelain", "--untracked-files=no"])).stdout.trim()) return;
    if ((await git(this.root, ["fetch", "-q"], PULL_TIMEOUT_MS)).code !== 0) return;
    if ((await git(this.root, ["rev-list", "--count", "HEAD..@{u}"])).stdout.trim() === "0") return;
    if ((await git(this.root, ["merge", "-q", "--ff-only", "@{u}"])).code === 0) return;
    // Local commits not pushed yet. Replay them only if they are all this server's own notes.
    const ahead = (await git(this.root, ["log", "--format=%s", "@{u}..HEAD"])).stdout.split("\n").filter(Boolean);
    if (!ahead.every((m) => m.startsWith(NOTE_PREFIX))) return;
    if ((await git(this.root, ["rebase", "-q", "@{u}"])).code !== 0) {
      await git(this.root, ["rebase", "--abort"]);
      this.log("could not combine local notes with the ones from another machine");
    }
  }

  /** Where notes whose commit failed are remembered between runs: inside the git folder, not among the notes. */
  async pendingFile() {
    const r = await git(this.root, ["rev-parse", "--git-path", "rocketbrain-pending.json"]);
    return r.code === 0 ? resolve(this.root, r.stdout.trim()) : undefined;
  }

  async loadPending() {
    const file = await this.pendingFile();
    if (file && existsSync(file)) {
      try {
        for (const [path, title] of Object.entries(JSON.parse(readFileSync(file, "utf8")))) {
          if (!this.uncommitted.has(path)) this.uncommitted.set(path, String(title));
        }
      } catch {
        this.log("could not read the list of uncommitted notes");
      }
    }
    return file;
  }

  savePending(file) {
    if (!file) return;
    try {
      if (this.uncommitted.size) writeFileSync(file, JSON.stringify(Object.fromEntries(this.uncommitted)) + "\n");
      else rmSync(file, { force: true });
    } catch (e) {
      this.log("could not save the list of uncommitted notes: " + (e instanceof Error ? e.message : String(e)));
    }
  }

  /** Notes whose commit failed, for example with no git identity set. Tried again on the next pull or save. */
  async retryUncommitted() {
    const file = await this.loadPending();
    if (!this.uncommitted.size) return;
    for (const [path, title] of [...this.uncommitted]) {
      const tracked = (await git(this.root, ["ls-files", "--error-unmatch", "--", path])).code === 0;
      if (!tracked && existsSync(resolve(this.root, path))) {
        const add = await git(this.root, ["add", "--", path]);
        const c = add.code === 0 ? await git(this.root, ["commit", "-q", "-m", NOTE_PREFIX + oneLine(title, 60), "--", path]) : add;
        if (c.code !== 0) {
          await git(this.root, ["reset", "-q", "--", path]);
          continue;
        }
      }
      this.uncommitted.delete(path);
    }
    this.savePending(file);
  }

  /**
   * Commits the note and pushes it. The note is on disk either way; one that cannot be shared yet goes out
   * with the next. The owner's own work in the folder is theirs: nothing is stashed, their commits are never
   * rebased, and their unpushed commits are not pushed for them.
   */
  async commit(path, title) {
    const run = async (...args) => {
      const r = await git(this.root, args);
      if (r.code !== 0) throw new Error("git " + args[0] + ": " + oneLine(r.stderr, 200));
      return r.stdout.trim();
    };
    const network = async (...args) => {
      const r = await git(this.root, args, NETWORK_TIMEOUT_MS);
      if (r.code !== 0) throw new Error("git " + args[0] + ": " + (oneLine(r.stderr, 200) || "the remote did not answer in time"));
      return r.stdout.trim();
    };
    const notShared = (reason) => {
      this.log("note " + path + " saved but not shared: " + reason);
      return { shared: false, reason };
    };
    const pending = await this.loadPending();
    if (this.uncommitted.size) await this.retryUncommitted();
    try {
      await run("add", "--", path);
      await run("commit", "-q", "-m", NOTE_PREFIX + oneLine(title, 60), "--", path);
    } catch (e) {
      // Leave nothing staged: a staged note would block every later pull.
      await git(this.root, ["reset", "-q", "--", path]);
      this.uncommitted.set(path, title);
      this.savePending(pending);
      return notShared(e instanceof Error ? e.message : String(e));
    }
    try {
      if ((await git(this.root, ["rev-parse", "--abbrev-ref", "@{u}"])).code !== 0) return { shared: false, reason: "committed locally; the folder has no remote" };
      await network("fetch", "-q");
      const subjects = async (range) => (await run("log", "--format=%s", range)).split("\n").filter(Boolean);
      // Check the owner's unpushed commits before touching history.
      const unpushed = await subjects("@{u}..HEAD");
      if (!unpushed.every((m) => m.startsWith(NOTE_PREFIX))) return notShared("there are other commits that were not pushed yet; push them yourself");
      if ((await run("rev-list", "--count", "HEAD..@{u}")) !== "0") {
        if (await run("status", "--porcelain", "--untracked-files=no")) return notShared("others added notes, and this folder has uncommitted changes");
        // Only this server's own note commits are ever replayed.
        const ff = await git(this.root, ["merge", "-q", "--ff-only", "@{u}"]);
        if (ff.code !== 0) {
          try {
            await run("rebase", "-q", "@{u}");
          } catch (e) {
            await git(this.root, ["rebase", "--abort"]);
            return notShared("a note conflicts with one from another machine; sort it out yourself");
          }
        }
      }
      await network("push", "-q");
      this.lastPull = Date.now();
      return { shared: true };
    } catch (e) {
      return notShared(e instanceof Error ? e.message : String(e));
    }
  }
}

/** Local date, so a note saved in the evening is not dated tomorrow in UTC. */
function localDate(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
}

/** Local time as HHMMSS, so two machines saving the same title on the same day rarely pick the same file name. */
function clock(d) {
  const pad = (n) => String(n).padStart(2, "0");
  return pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds());
}

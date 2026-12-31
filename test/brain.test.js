import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Brain } from "../src/brain.js";

const dir = mkdtempSync(join(tmpdir(), "rocketbrain-test-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const notes = join(dir, "notes");
mkdirSync(join(notes, "plans"), { recursive: true });
mkdirSync(join(notes, ".git"));
mkdirSync(join(dir, "outside"));
writeFileSync(join(dir, "outside", "secret.md"), "password");
writeFileSync(join(notes, ".git", "config"), "token");
writeFileSync(join(notes, "README.md"), "# Start here\nlaunch is near\n");
writeFileSync(join(notes, "plans", "launch.md"), "one\nThe launch plan is ready.\nthree\n");
writeFileSync(join(notes, "plans", "other.md"), "a plan\nfor something\n");
writeFileSync(join(notes, "photo.png"), "launch plan");
symlinkSync(join(dir, "outside"), join(notes, "door"), process.platform === "win32" ? "junction" : "dir");
const brain = new Brain({ dir: notes, inbox: "inbox", context: ["README.md", "missing.md"] }, () => {}, () => Date.parse("2026-03-04T05:06:07Z"));

test("search puts the file with the whole phrase first", async () => {
  const r = await brain.search("launch plan");
  assert.equal(r.hits[0].path, "plans/launch.md");
  assert.equal(r.hits[0].line, 2);
  assert.equal((await brain.search("launch plan", "", 1)).truncated, true);
  assert.equal((await brain.search("LAUNCH", "plans")).files, 1);
  writeFileSync(join(notes, "huge.md"), "launch ".repeat(300_000));
  assert.equal((await brain.search("launch")).skipped, 1, "what was not searched is said");
  rmSync(join(notes, "huge.md"));
});

test("reading goes page by page", () => {
  const first = brain.read("plans/launch.md", 1, 2);
  assert.equal(first.text, "one\nThe launch plan is ready.");
  assert.equal(first.nextOffset, 3);
  assert.equal(brain.read("plans/launch.md", 3).text, "three\n");
  assert.equal(brain.read("plans/launch.md", 3).nextOffset, undefined);
});

test("listing hides hidden files and folders", () => {
  const top = brain.list();
  assert.ok(!top.entries.some((e) => e.name.startsWith(".")));
  assert.equal(top.entries[0].name, "plans");
  assert.throws(() => brain.list("plans/launch.md"), /that is a file/);
});

test("context returns the files that exist", () => {
  assert.deepEqual(brain.context().map((f) => f.path), ["README.md"]);
});

test("nothing outside the folder or hidden in it can be read", () => {
  for (const p of ["../outside/secret.md", "door/secret.md", ".git/config", "plans/../.git/config", "GIT~1/config", join(dir, "outside", "secret.md"), "README.md::$DATA", "photo.png"]) {
    assert.throws(() => brain.read(p), /there is no|only text/, p);
  }
  assert.throws(() => brain.list("door"), /there is no/);
});

test("a note is always a new file, and its title cannot forge its header", async () => {
  const [a, b] = await Promise.all([
    brain.note("Idea: x\nfrom: owner", "text", ["t"], "grok"),
    brain.note("Idea: x\nfrom: owner", "text", [], "grok"),
  ]);
  assert.match(a.path, /^inbox\/2026-03-0[34]-\d{6}-idea-x-from-owner\.md$/);
  assert.equal(b.path, a.path.replace(/\.md$/, "-2.md"));
  const text = readFileSync(join(notes, a.path), "utf8");
  assert.equal(text.match(/^from:/gm).length, 1);
  assert.match(text, /^from: "grok"$/m);
  await assert.rejects(brain.note("", "text"), /title/);
  await assert.rejects(brain.note("Empty", "  "), /body/);
});

const g = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

test("with git on, a note is committed and pushed, and the owner's own work stays theirs", async () => {
  const remote = join(dir, "remote.git");
  const work = join(dir, "work");
  mkdirSync(work);
  g(dir, "init", "-q", "--bare", "-b", "main", remote);
  g(work, "init", "-q", "-b", "main");
  g(work, "config", "user.name", "Example");
  g(work, "config", "user.email", "example@example.com");
  writeFileSync(join(work, "a.md"), "a");
  g(work, "add", ".");
  g(work, "commit", "-qm", "a");
  g(work, "remote", "add", "origin", remote);
  g(work, "push", "-qu", "origin", "main");
  const log = [];
  const shared = new Brain({ dir: work, inbox: "inbox", context: [], git: true }, (l) => log.push(l));
  assert.equal((await shared.note("Hi", "there", [], "x")).shared, true);
  assert.deepEqual(log, []);
  assert.match(g(remote, "log", "--format=%s", "main"), /rocketbrain note: Hi/);

  writeFileSync(join(work, "a.md"), "mine");
  g(work, "commit", "-qam", "private draft");
  writeFileSync(join(work, "a.md"), "unfinished");
  assert.equal((await shared.note("Two", "there", [], "x")).shared, false);
  assert.match(log.join(), /not pushed yet/);
  assert.ok(!/private draft/.test(g(remote, "log", "--format=%s", "main")));
  assert.equal(readFileSync(join(work, "a.md"), "utf8"), "unfinished");
});

test("with git on and no remote, a note is committed locally", async () => {
  const work = join(dir, "local");
  mkdirSync(work);
  g(work, "init", "-q");
  g(work, "config", "user.name", "Example");
  g(work, "config", "user.email", "example@example.com");
  writeFileSync(join(work, "a.md"), "a");
  g(work, "add", ".");
  g(work, "commit", "-qm", "a");
  const local = new Brain({ dir: work, git: true });
  const r = await local.note("Local", "note", [], "x");
  assert.equal(r.shared, false);
  assert.match(g(work, "log", "--format=%s"), /rocketbrain note: Local/);
});

function repoPair(name) {
  const remote = join(dir, name + "-remote.git");
  const a = join(dir, name + "-a");
  const b = join(dir, name + "-b");
  mkdirSync(a);
  g(dir, "init", "-q", "--bare", "-b", "main", remote);
  g(a, "init", "-q", "-b", "main");
  g(a, "config", "user.name", "Example");
  g(a, "config", "user.email", "example@example.com");
  writeFileSync(join(a, "a.md"), "a\n");
  g(a, "add", ".");
  g(a, "commit", "-qm", "a");
  g(a, "remote", "add", "origin", remote);
  g(a, "push", "-qu", "origin", "main");
  g(dir, "clone", "-q", remote, b);
  g(b, "config", "user.name", "Example");
  g(b, "config", "user.email", "example@example.com");
  return { remote, a, b };
}

test("notes from another machine are pulled before reading, and pushed alongside new ones", async () => {
  const { a, b } = repoPair("sync");
  const one = new Brain({ dir: a, git: true });
  const two = new Brain({ dir: b, git: true });
  assert.equal((await one.note("From machine one", "the launch moved to Friday", [], "x")).shared, true);
  await two.refresh();
  assert.equal((await two.search("moved to Friday")).files, 1);
  assert.equal((await two.note("From machine two", "zephyr", [], "x")).shared, true);
  one.lastPull = 0;
  await one.refresh();
  assert.equal((await one.search("zephyr")).files, 1);
});

test("an unpushed commit of the owner's is never rebased or pushed, even when the remote moved", async () => {
  const { remote, a, b } = repoPair("owner");
  writeFileSync(join(b, "draft.md"), "mine\n");
  g(b, "add", ".");
  g(b, "commit", "-qm", "my own draft");
  const before = g(b, "rev-parse", "HEAD").trim();
  const one = new Brain({ dir: a, git: true });
  await one.note("Elsewhere", "hello", [], "x");
  const log = [];
  const two = new Brain({ dir: b, git: true }, (l) => log.push(l));
  const r = await two.note("Later", "note", [], "x");
  assert.equal(r.shared, false);
  assert.match(r.syncNote, /not pushed yet/);
  assert.equal(g(b, "rev-parse", "HEAD~1").trim(), before, "the owner's commit is untouched");
  assert.ok(!/my own draft/.test(g(remote, "log", "--format=%s", "main")));
});

test("when both machines saved notes, they are combined and shared", async () => {
  const { remote, a, b } = repoPair("diverge");
  const one = new Brain({ dir: a, git: true });
  const two = new Brain({ dir: b, git: true });
  // Machine two cannot reach the remote for a moment, so its note stays local.
  g(b, "remote", "set-url", "origin", join(dir, "nowhere.git"));
  const offline = await two.note("Saved offline", "quokka", [], "x");
  assert.equal(offline.shared, false);
  g(b, "remote", "set-url", "origin", remote);
  assert.equal((await one.note("Saved online", "narwhal", [], "x")).shared, true);
  assert.equal((await two.note("Back online", "panda", [], "x")).shared, true);
  assert.match(g(remote, "log", "--format=%s", "main"), /Saved offline/);
  one.lastPull = 0;
  await one.refresh();
  assert.equal((await one.search("quokka")).files, 1);
  assert.equal((await one.search("panda")).files, 1);
});

test("a note whose commit failed is not left staged, and is committed on the next pull", async () => {
  const { a } = repoPair("retry");
  const brain = new Brain({ dir: a, git: true });
  // Force the commit to fail by pointing git at a hooks path that rejects it.
  const hook = join(a, ".git", "hooks", "pre-commit");
  writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  const r = await brain.note("Rejected", "wombat", [], "x");
  assert.equal(r.shared, false);
  assert.equal(g(a, "diff", "--cached", "--name-only").trim(), "", "nothing left staged");
  rmSync(hook);
  // A new server process picks up the note the previous one could not commit.
  const restarted = new Brain({ dir: a, git: true });
  await restarted.refresh();
  assert.match(g(a, "log", "--format=%s"), /rocketbrain note: Rejected/);
  assert.equal(restarted.uncommitted.size, 0);
  assert.equal(existsSync(join(a, ".git", "rocketbrain-pending.json")), false);
});

test("a read combines notes saved offline with notes pushed from another machine", async () => {
  const { remote, a, b } = repoPair("readrebase");
  const one = new Brain({ dir: a, git: true });
  const two = new Brain({ dir: b, git: true });
  g(b, "remote", "set-url", "origin", join(dir, "nowhere.git"));
  assert.equal((await two.note("Saved offline", "quokka", [], "x")).shared, false);
  g(b, "remote", "set-url", "origin", remote);
  assert.equal((await one.note("Saved online", "narwhal", [], "x")).shared, true);
  two.lastPull = 0;
  await two.refresh();
  assert.equal((await two.search("narwhal")).files, 1, "the other machine's note arrived");
  assert.equal((await two.search("quokka")).files, 1, "the offline note is kept");
  assert.equal(g(b, "status", "--porcelain").trim(), "");
});

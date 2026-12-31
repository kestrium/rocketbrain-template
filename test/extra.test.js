import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { Brain } from "../src/brain.js";
import { loadConfig, REPO_ROOT } from "../src/config.js";
import { startServer } from "../src/server.js";

const dir = mkdtempSync(join(tmpdir(), "rocketbrain-extra-"));
after(() => rmSync(dir, { recursive: true, force: true }));

test("listing says when a folder has more than 1,000 entries", () => {
  const notes = join(dir, "many");
  mkdirSync(notes);
  for (let i = 0; i < 1000; i++) writeFileSync(join(notes, "n" + String(i).padStart(4, "0") + ".md"), "");
  const brain = new Brain({ dir: notes });
  const full = brain.list();
  assert.equal(full.entries.length, 1000);
  assert.equal(full.truncated, undefined);
  writeFileSync(join(notes, "last.md"), "");
  const cut = brain.list();
  assert.equal(cut.entries.length, 1000);
  assert.equal(cut.truncated, true);
  assert.equal(cut.total, 1001);
});

test("a config file saved with a byte order mark is read, and a broken one names the file", () => {
  const config = join(dir, "config.json");
  const saved = process.env.ROCKETBRAIN_CONFIG;
  process.env.ROCKETBRAIN_CONFIG = config;
  try {
    writeFileSync(config, "\uFEFF" + JSON.stringify({ dir, git: false }));
    assert.equal(loadConfig([]).dir, dir);
    writeFileSync(config, "{ broken");
    assert.throws(() => loadConfig([]), (e) => e.message.includes(config));
    writeFileSync(config, "[]");
    assert.throws(() => loadConfig([]), /expected a JSON object/);
  } finally {
    if (saved === undefined) delete process.env.ROCKETBRAIN_CONFIG;
    else process.env.ROCKETBRAIN_CONFIG = saved;
  }
});

test("a batch gets one array reply, and a batch of notifications gets none", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  const replies = [];
  const waiters = [];
  createInterface({ input: output }).on("line", (l) => {
    replies.push(JSON.parse(l));
    waiters.shift()?.();
  });
  const server = startServer({ dir }, input, output);
  const next = () => new Promise((done) => waiters.push(done));
  try {
    input.write(JSON.stringify([
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", method: "notifications/unknown" },
    ]) + "\n");
    let got = next();
    input.write(JSON.stringify([]) + "\n");
    await got;
    assert.deepEqual(replies.shift(), { jsonrpc: "2.0", id: null, error: { code: -32600, message: "invalid request" } });

    got = next();
    input.write(JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "ping" },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      42,
    ]) + "\n");
    await got;
    const batch = replies.shift();
    assert.ok(Array.isArray(batch));
    assert.deepEqual(batch.map((m) => m.id), [1, 2, null]);
    assert.equal(batch[1].result.tools.length, 5);
    assert.equal(batch[2].error.code, -32600);
  } finally {
    server.close();
    input.end();
  }
});

test("CLI read starts at the line given by --offset", () => {
  const cli = (...a) => execFileSync(process.execPath, [join(REPO_ROOT, "src", "cli.js"), ...a], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.equal(cli("read", "brain/patterns.md", "--dir", join(REPO_ROOT, "vault"), "--offset", "6").split('\n')[0].trim(), "# Patterns (example)");
  assert.throws(() => cli("read", "brain/patterns.md", "--offset", "0"), /offset needs a line number/);
  writeFileSync(join(dir, "long.md"), Array.from({ length: 501 }, (_, i) => "line " + (i + 1)).join("\n"));
  assert.equal(cli("read", "long.md", "--dir", dir, "--offset=501").trim(), "line 501");
});

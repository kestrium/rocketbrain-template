import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { after, test } from "node:test";
import { REPO_ROOT } from "../src/config.js";

const dir = mkdtempSync(join(tmpdir(), "rocketbrain-mcp-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const notes = join(dir, "vault");
cpSync(join(REPO_ROOT, "vault"), notes, { recursive: true });

function client(args, env = {}) {
  const p = spawn(process.execPath, [join(REPO_ROOT, "src", "cli.js"), ...args], { stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, ...env } });
  const waiting = new Map();
  createInterface({ input: p.stdout }).on("line", (line) => {
    const m = JSON.parse(line);
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  let id = 0;
  const rpc = (method, params) => new Promise((done) => {
    const i = ++id;
    waiting.set(i, done);
    p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: i, method, params }) + "\n");
  });
  return { rpc, close: () => p.kill() };
}

test("an MCP client can list tools, read context, search, and add a note", async () => {
  const c = client(["serve", "--dir", notes]);
  try {
    const init = await c.rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test-client", version: "0" } });
    assert.equal(init.result.protocolVersion, "2025-03-26");
    assert.equal(init.result.serverInfo.name, "rocketbrain");
    const names = (await c.rpc("tools/list")).result.tools.map((t) => t.name);
    assert.deepEqual(names, ["brain_context", "brain_search", "brain_read", "brain_list", "brain_note"]);
    const ctx = await c.rpc("tools/call", { name: "brain_context", arguments: {} });
    assert.equal(ctx.result.structuredContent.files.length, 4);
    const s = await c.rpc("tools/call", { name: "brain_search", arguments: { query: "form service" } });
    assert.ok(s.result.structuredContent.hits.length > 0);
    const n = await c.rpc("tools/call", { name: "brain_note", arguments: { title: "From the test client", body: "hello" } });
    const path = n.result.structuredContent.path;
    assert.match(readNote(path), /^from: "test-client"$/m);
    const bad = await c.rpc("tools/call", { name: "brain_read", arguments: { path: "../../etc/passwd" } });
    assert.equal(bad.result.isError, true);
    const missing = await c.rpc("tools/call", { name: "brain_search", arguments: {} });
    assert.equal(missing.result.isError, true);
    const unknown = await c.rpc("nope", {});
    assert.equal(unknown.error.code, -32601);
  } finally {
    c.close();
  }
});

function readNote(path) {
  return readFileSync(join(notes, path), "utf8");
}

test("ROCKETBRAIN_DIR picks the notes folder", async () => {
  const c = client(["serve"], { ROCKETBRAIN_DIR: notes });
  try {
    const l = await c.rpc("tools/call", { name: "brain_list", arguments: { path: "brain" } });
    assert.ok(l.result.structuredContent.entries.some((e) => e.name === "north-star.md"));
  } finally {
    c.close();
  }
});

test("init makes a new notes folder and refuses a folder that is not empty", () => {
  const target = join(dir, "fresh");
  const cli = (...a) => execFileSync(process.execPath, [join(REPO_ROOT, "src", "cli.js"), ...a], { encoding: "utf8" });
  assert.match(cli("init", target), /Created/);
  assert.ok(existsSync(join(target, "brain", "north-star.md")));
  assert.throws(() => cli("init", target), /not empty/);
  assert.match(cli("search", "pickup", "--dir", target), /booking-page/);
  assert.match(cli("doctor", "--dir", target), /notes .* ok/);
});

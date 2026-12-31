#!/usr/bin/env node
// Quickstart check: copies the example vault to a temp folder, talks to the MCP server over stdio
// the way an agent would, and prints what came back. Nothing in the repo is changed.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { REPO_ROOT } from "../src/config.js";

const dir = mkdtempSync(join(tmpdir(), "rocketbrain-demo-"));
cpSync(join(REPO_ROOT, "vault"), dir, { recursive: true });

const server = spawn(process.execPath, [join(REPO_ROOT, "src", "cli.js"), "serve", "--dir", dir], { stdio: ["pipe", "pipe", "inherit"] });
const waiting = new Map();
createInterface({ input: server.stdout }).on("line", (line) => {
  const msg = JSON.parse(line);
  waiting.get(msg.id)?.(msg);
  waiting.delete(msg.id);
});
let nextId = 1;
const rpc = (method, params) =>
  new Promise((done) => {
    const id = nextId++;
    waiting.set(id, done);
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
const call = async (name, args = {}) => {
  const r = await rpc("tools/call", { name, arguments: args });
  if (r.result.isError) throw new Error(`${name}: ${r.result.content[0].text}`);
  return r.result.structuredContent;
};

try {
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "demo", version: "0" } });
  console.log(`connected to ${init.result.serverInfo.name} ${init.result.serverInfo.version}\n`);

  const tools = (await rpc("tools/list")).result.tools.map((t) => t.name);
  console.log(`tools: ${tools.join(", ")}\n`);

  const ctx = await call("brain_context");
  console.log(`brain_context: ${ctx.files.map((f) => f.path).join(", ")}\n`);

  const found = await call("brain_search", { query: "booking page" });
  console.log(`brain_search "booking page": ${found.files} files`);
  for (const h of found.hits.slice(0, 3)) console.log(`  ${h.path}:${h.line}  ${h.text}`);

  const note = await call("brain_note", { title: "Bakery confirmed opening hours", body: "Open 7am to 3pm, closed Mondays.", tags: ["booking-page"] });
  console.log(`\nbrain_note: saved ${note.path}`);

  const again = await call("brain_search", { query: "opening hours" });
  console.log(`brain_search "opening hours": ${again.hits[0].path}:${again.hits[0].line}  ${again.hits[0].text}`);

  const escape = await rpc("tools/call", { name: "brain_read", arguments: { path: "../package.json" } });
  console.log(`\nbrain_read "../package.json": ${escape.result.isError ? "refused" : "ALLOWED (bug)"}`);
  if (escape.result.isError !== true) {
    console.log("\ndemo FAILED");
    process.exitCode = 1;
  } else {
    console.log("\ndemo ok");
  }
} finally {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
}

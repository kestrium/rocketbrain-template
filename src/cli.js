#!/usr/bin/env node
// rocketbrain: serve the notes over MCP, or use them from the terminal.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { Brain } from "./brain.js";
import { loadConfig, REPO_ROOT } from "./config.js";
import { startServer, VERSION } from "./server.js";
import { callTool } from "./tools.js";

const HELP = `rocketbrain ${VERSION}

  rocketbrain serve [--dir <folder>]        run the MCP server over stdio (what your agent starts)
  rocketbrain init <folder>                 make a new notes folder from the example vault
  rocketbrain context [--dir <folder>]      print the starting context
  rocketbrain search <words> [--dir <f>]    search the notes
  rocketbrain read <path> [--offset <n>]    read one note, from line n
  rocketbrain list [folder] [--dir <f>]     list a folder
  rocketbrain note <title> <body> [--dir]   add a note to the inbox
  rocketbrain doctor [--dir <folder>]       check the folder, git and Node version

The notes folder comes from --dir, then ROCKETBRAIN_DIR, then rocketbrain.config.json, then ./vault.
`;

function positional(argv) {
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir") i++;
    else if (!argv[i].startsWith("--dir=")) out.push(argv[i]);
  }
  return out;
}

async function doctor(config) {
  const major = Number(process.versions.node.split(".")[0]);
  console.log("node      " + process.versions.node + (major >= 20 ? " ok" : " too old, need 20 or newer"));
  const there = existsSync(config.dir);
  console.log("notes     " + config.dir + (there ? " ok" : " missing, create it with: rocketbrain init " + config.dir));
  if (there) {
    const brain = new Brain(config);
    console.log("context   " + (brain.context().map((f) => f.path).join(", ") || "none found"));
  }
  console.log("config    " + (config.configPath ?? "none, using defaults"));
  if (!config.git) {
    console.log("git       off: notes are only saved to disk");
  } else if (!there) {
    console.log("git       on");
  } else {
    const { git } = await import("./git.js");
    if ((await git(config.dir, ["--version"])).code !== 0) console.log("git       on, but git is not installed");
    else if ((await git(config.dir, ["rev-parse", "--is-inside-work-tree"])).code !== 0) console.log("git       on, but the notes folder is not a git repo");
    else {
      const up = await git(config.dir, ["rev-parse", "--abbrev-ref", "@{u}"]);
      console.log("git       on, repo ok, " + (up.code === 0 ? "remote branch " + up.stdout.trim() : "no remote: notes are committed but not shared"));
    }
  }
  console.log("inbox     " + config.inbox + "/");
}

async function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] ?? "serve";
  const args = positional(argv.slice(1));
  if (cmd === "--help" || cmd === "-h" || cmd === "help") return console.log(HELP);
  if (cmd === "--version" || cmd === "-v") return console.log(VERSION);

  if (cmd === "init") {
    if (!args[0]) throw new Error("init needs a folder, for example: rocketbrain init ~/RocketBrain");
    const target = resolve(args[0].replace(/^~(?=$|[\\/])/, homedir()));
    if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} already exists and is not empty`);
    mkdirSync(target, { recursive: true });
    cpSync(join(REPO_ROOT, "vault"), target, { recursive: true });
    console.log(`Created ${target} from the example vault.`);
    console.log(`Point your agent at it with ROCKETBRAIN_DIR=${target}, or set "dir" in rocketbrain.config.json.`);
    console.log("Then replace the example notes with your own.");
    return;
  }

  const config = loadConfig(argv);
  if (cmd === "serve") return void startServer(config);
  if (cmd === "doctor") return doctor(config);
  if (!existsSync(config.dir)) throw new Error("the notes folder does not exist: " + config.dir + ". Create it with: rocketbrain init " + config.dir);

  const brain = new Brain(config, (l) => console.error(l));
  await brain.refresh();
  const print = (v) => console.log(typeof v === "string" ? v : JSON.stringify(v, null, 2));
  switch (cmd) {
    case "context":
      const files = brain.context();
      for (const f of files) console.log(`===== ${f.path}\n${f.text}`);
      if (files.truncated) console.error("(context cut at 60,000 characters)");
      return;
    case "search":
      return print(await callTool(brain, "brain_search", { query: args.join(" ") }));
    case "read": {
      const rest = [];
      let offset = 1;
      const input = argv.slice(1);
      for (let i = 0; i < input.length; i++) {
        if (input[i] === "--dir") { i++; continue; }
        if (input[i].startsWith("--dir=")) continue;
        let value;
        if (input[i] === "--offset") value = input[++i];
        else if (input[i].startsWith("--offset=")) value = input[i].slice(9);
        else { rest.push(input[i]); continue; }
        offset = Number(value);
        if (!Number.isInteger(offset) || offset < 1) throw new Error("--offset needs a line number, from 1");
      }
      const page = brain.read(rest[0], offset);
      print(page.text);
      if (page.nextOffset) console.error(`(showing part of ${page.lines} lines; add --offset ${page.nextOffset} to read the next part)`);
      return;
    }
    case "list":
      return print(brain.list(args[0] ?? ""));
    case "note":
      return print(await callTool(brain, "brain_note", { title: args[0], body: args.slice(1).join(" ") }, "cli"));
    default:
      throw new Error(`unknown command: ${cmd}\n\n${HELP}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});

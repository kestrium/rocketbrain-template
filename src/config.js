import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULTS = {
  inbox: "inbox",
  context: ["brain/north-star.md", "brain/key-decisions.md", "brain/patterns.md", "brain/gotchas.md"],
  git: false,
};

/**
 * Where the notes live, in order: --dir on the command line, ROCKETBRAIN_DIR, the "dir" in
 * rocketbrain.config.json next to this code, or the example vault that ships with the repo.
 */
export function loadConfig(argv = []) {
  let fromFlag;
  const i = argv.indexOf("--dir");
  if (i >= 0) {
    fromFlag = argv[i + 1];
    if (!fromFlag || fromFlag.startsWith("--")) throw new Error("--dir needs a folder");
  }
  const eq = argv.find((a) => a.startsWith("--dir="));
  if (eq) {
    fromFlag = eq.slice(6);
    if (!fromFlag) throw new Error("--dir needs a folder");
  }
  let file = {};
  const configPath = process.env.ROCKETBRAIN_CONFIG || join(REPO_ROOT, "rocketbrain.config.json");
  if (existsSync(configPath)) {
    // Some Windows editors start a UTF-8 file with a byte order mark.
    const text = readFileSync(configPath, "utf8").replace(/^\uFEFF/, "");
    try {
      file = JSON.parse(text);
    } catch (e) {
      throw new Error("could not read " + configPath + ": " + e.message);
    }
    if (!file || typeof file !== "object" || Array.isArray(file)) throw new Error("could not read " + configPath + ": expected a JSON object");
  }
  const raw = fromFlag || process.env.ROCKETBRAIN_DIR || file.dir || join(REPO_ROOT, "vault");
  const dir = resolve(raw.replace(/^~(?=$|[\\/])/, homedir()));
  return {
    dir,
    inbox: file.inbox ?? DEFAULTS.inbox,
    context: Array.isArray(file.context) ? file.context : DEFAULTS.context,
    git: file.git ?? DEFAULTS.git,
    configPath: existsSync(configPath) ? configPath : undefined,
  };
}

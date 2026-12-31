import { execFile } from "node:child_process";

/** Runs git in a folder and resolves with its exit code and output. Never throws. */
export function git(cwd, args, timeoutMs = 60_000) {
  return new Promise((done) => {
    execFile("git", args, { cwd, timeout: timeoutMs, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } }, (err, stdout, stderr) => {
      const code = err ? (typeof err.code === "number" ? err.code : 1) : 0;
      done({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? (err ? err.message : "")) });
    });
  });
}

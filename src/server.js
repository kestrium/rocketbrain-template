// A small MCP server over stdio. No dependencies: newline-delimited JSON-RPC 2.0.
import { createInterface } from "node:readline";
import { Brain } from "./brain.js";
import { TOOLS, callTool } from "./tools.js";

export const VERSION = "0.1.0";
const SUPPORTED = ["2025-06-18", "2025-03-26", "2024-11-05"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

export function startServer(config, input = process.stdin, output = process.stdout) {
  const brain = new Brain(config, (line) => process.stderr.write(line + "\n"));
  let caller = "agent";
  const send = (msg) => output.write(JSON.stringify(msg) + "\n");
  const ok = (id, result) => ({ jsonrpc: "2.0", id, result });
  const error = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

  /** The reply to one message, or undefined for a notification. */
  async function handle(msg, inBatch = false) {
    if (!isObject(msg) || typeof msg.method !== "string") {
      return error(isObject(msg) && msg.id !== undefined ? msg.id : null, -32600, "invalid request");
    }
    const { id, method, params } = msg;
    const isNotification = !Object.hasOwn(msg, "id");
    try {
      let reply;
      switch (method) {
        case "initialize": {
          if (inBatch) {
            reply = error(id ?? null, -32600, "initialize cannot be part of a batch");
            break;
          }
          const asked = params?.protocolVersion;
          caller = params?.clientInfo?.name ? String(params.clientInfo.name).slice(0, 60) : "agent";
          reply = ok(id, {
            protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "rocketbrain", version: VERSION },
            instructions: "Shared notes for the owner. Start with brain_context, find things with brain_search, and save new things with brain_note.",
          });
          break;
        }
        case "ping":
          reply = ok(id, {});
          break;
        case "tools/list":
          reply = ok(id, { tools: TOOLS.map(({ run, ...t }) => t) });
          break;
        case "tools/call": {
          try {
            const result = await callTool(brain, params?.name, params?.arguments ?? {}, caller);
            reply = ok(id, { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], structuredContent: result });
          } catch (e) {
            reply = ok(id, { content: [{ type: "text", text: e instanceof Error ? e.message : String(e) }], isError: true });
          }
          break;
        }
        default:
          reply = error(id ?? null, -32601, "method not found: " + method);
      }
      return isNotification ? undefined : reply;
    } catch (e) {
      return isNotification ? undefined : error(id ?? null, -32603, String(e?.message ?? e));
    }
  }

  const rl = createInterface({ input });
  rl.on("line", async (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return send(error(null, -32700, "parse error"));
    }
    if (Array.isArray(msg)) {
      if (!msg.length) return send(error(null, -32600, "invalid request"));
      const replies = [];
      for (const m of msg) {
        const reply = await handle(m, true);
        if (reply) replies.push(reply);
      }
      if (replies.length) send(replies);
      return;
    }
    const reply = await handle(msg);
    if (reply) send(reply);
  });
  return rl;
}

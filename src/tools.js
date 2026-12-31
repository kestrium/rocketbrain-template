// The MCP tools: five calls that read the notes or add to the inbox.

const str = (description, maxLength) => ({ type: "string", description, maxLength });
const int = (description, minimum, maximum) => ({ type: "integer", description, minimum, maximum });
const object = (properties, ...required) => ({ type: "object", properties, required, additionalProperties: false });

export const TOOLS = [
  {
    name: "brain_context",
    title: "Notes: start here",
    description: "The files the owner chose as the starting context of their notes: goals, key decisions, patterns and gotchas. Call it at the start of a conversation about their work.",
    annotations: { readOnlyHint: true },
    inputSchema: object({}),
    run: async (brain) => {
      await brain.refresh();
      const files = brain.context();
      return { files: [...files], ...(files.truncated ? { truncated: true } : {}) };
    },
  },
  {
    name: "brain_search",
    title: "Notes: search",
    description: "Search the notes. Files that hold the whole phrase or every word come first. Returns the path, line number and matching line.",
    annotations: { readOnlyHint: true },
    inputSchema: object(
      { query: str("Words or a phrase", 200), path: str("Only inside this folder", 300), limit: int("Lines to return, default 30", 1, 100) },
      "query",
    ),
    run: async (brain, a) => { await brain.refresh(); return brain.search(a.query, a.path ?? "", a.limit ?? 30); },
  },
  {
    name: "brain_read",
    title: "Notes: read",
    description: "Read one note. Long notes come in pages: pass nextOffset back as offset.",
    annotations: { readOnlyHint: true },
    inputSchema: object(
      { path: str("Path from brain_search or brain_list", 300), offset: int("First line, from 1", 1, 10_000_000), limit: int("Lines, default 500", 1, 2000) },
      "path",
    ),
    run: async (brain, a) => { await brain.refresh(); return brain.read(a.path, a.offset ?? 1, a.limit ?? 500); },
  },
  {
    name: "brain_list",
    title: "Notes: list a folder",
    description: "Files and folders in the notes folder. Shows up to 1,000 entries; truncated says when there are more.",
    annotations: { readOnlyHint: true },
    inputSchema: object({ path: str("Folder, default the top", 300) }),
    run: async (brain, a) => { await brain.refresh(); return brain.list(a.path ?? ""); },
  },
  {
    name: "brain_note",
    title: "Notes: add",
    description: "Save a new note to the inbox for the owner to file later. It never changes an existing note. If a save may have failed, search for the title before saving it again.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
    inputSchema: object(
      { title: str("Title", 200), body: str("Markdown", 100_000), tags: { type: "array", items: str("Tag", 40), maxItems: 10 } },
      "title",
      "body",
    ),
    run: async (brain, a, caller) => ({ status: "saved", ...(await brain.note(a.title, a.body, a.tags ?? [], caller)) }),
  },
];

export async function callTool(brain, name, args = {}, caller = "agent") {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool: ${name}`);
  for (const key of tool.inputSchema.required ?? []) {
    if (args[key] === undefined || args[key] === null) throw new Error(`${name} needs ${key}`);
  }
  return tool.run(brain, args, caller);
}

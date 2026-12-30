import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { AgentTool, ToolKind } from "../agent/tools.js";
import type { McpServerConfig } from "../config.js";
import { getSecret, resolveEnv } from "../secrets.js";
import { truncate, which } from "../util.js";

interface Connected {
  name: string;
  client: Client;
  tools: AgentTool[];
}

const READ_HINT = /^(get|list|search|read|fetch|find|query|show|view|describe|download)[_-]|[_-](get|list|search|read|fetch|find|query)([_-]|$)/i;

/** Connects to MCP servers (Jira, Azure DevOps, …) over stdio and exposes their tools to Claude. */
export class McpHub {
  private servers: Connected[] = [];
  status: { name: string; ok: boolean; detail: string }[] = [];

  async connect(configs: Record<string, McpServerConfig>): Promise<AgentTool[]> {
    const all: AgentTool[] = [];
    await Promise.all(
      Object.entries(configs).map(async ([name, cfg]) => {
        if (cfg.enabled === false) return;
        const env = resolveEnv(cfg.env);
        const missing = Object.entries(cfg.env ?? {}).filter(([k]) => !env[k]).map(([, v]) => v.replace("secret:", ""));
        const args = (cfg.args ?? []).map((a) => (a.startsWith("secret:") ? (getSecret(a.slice(7)) ?? "") : a));
        if (missing.length || args.some((a) => a === "")) {
          this.status.push({ name, ok: false, detail: `missing settings: ${[...missing, ...(cfg.args ?? []).filter((a) => a.startsWith("secret:") && !getSecret(a.slice(7))).map((a) => a.slice(7))].join(", ")}` });
          return;
        }
        if (args.some((a) => a.includes("@azure-devops/mcp")) && !args.includes("--authentication")) {
          // Azure DevOps auth: a PAT from Settings wins, then the Azure CLI login, else the server's browser sign-in.
          const pat = getSecret("AZURE_DEVOPS_PAT");
          if (pat) {
            args.push("--authentication", "pat");
            env.PERSONAL_ACCESS_TOKEN = Buffer.from(`:${pat}`).toString("base64");
          } else if (await which("az")) {
            args.push("--authentication", "azcli");
          }
        }
        try {
          const transport = new StdioClientTransport({
            command: cfg.command,
            args,
            env: { ...(process.env as Record<string, string>), ...env },
            stderr: "pipe",
          });
          const client = new Client({ name: "claude-bot", version: "0.1.0" });
          await withTimeout(client.connect(transport), 60_000, `${name} did not start within 60s`);
          const { tools } = await client.listTools();
          const readOnly = (cfg.readOnlyPatterns ?? []).map((p) => new RegExp(p, "i"));
          const wrapped = tools.map((t) => wrap(name, client, t, readOnly));
          this.servers.push({ name, client, tools: wrapped });
          all.push(...wrapped);
          this.status.push({ name, ok: true, detail: `${tools.length} tools` });
        } catch (e) {
          this.status.push({ name, ok: false, detail: (e as Error).message });
        }
      }),
    );
    return all;
  }

  async close(): Promise<void> {
    await Promise.all(this.servers.map((s) => s.client.close().catch(() => undefined)));
  }
}

type McpTool = Awaited<ReturnType<Client["listTools"]>>["tools"][number];

function wrap(server: string, client: Client, t: McpTool, readOnly: RegExp[]): AgentTool {
  const kind: ToolKind =
    t.annotations?.readOnlyHint === true || readOnly.some((r) => r.test(t.name)) || (t.annotations?.readOnlyHint !== false && READ_HINT.test(t.name)) ? "read" : "write";
  const name = `${server}__${t.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
  const schema = (t.inputSchema ?? { type: "object", properties: {} }) as AgentTool["inputSchema"];
  return {
    name,
    description: `[${server}] ${(t.description ?? t.title ?? t.name).slice(0, 1000)}`,
    inputSchema: { ...schema, type: "object" },
    kind,
    parse: (input) => (input && typeof input === "object" && !Array.isArray(input) ? { ok: true, data: input } : { ok: false, error: "input must be an object" }),
    describe: (input) => `${server}: ${t.name}\n${JSON.stringify(input, null, 2).slice(0, 1500)}`,
    async run(input, ctx) {
      const res = await client.callTool({ name: t.name, arguments: input as Record<string, unknown> }, undefined, { signal: ctx.signal, timeout: 120_000 });
      const content = (res.content ?? []) as { type: string; text?: string; data?: string; mimeType?: string }[];
      const text = content.map((c) => (c.type === "text" ? c.text : `[${c.type}${c.mimeType ? ` ${c.mimeType}` : ""}]`)).join("\n");
      if (res.isError) throw new Error(truncate(text, 2000));
      return text || JSON.stringify(res.structuredContent ?? "ok");
    },
  };
}

function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}

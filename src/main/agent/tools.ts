import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { ConfirmDecision, MainEvents } from "../../shared/types.js";
import type { JobManager } from "./jobs.js";

export type ToolKind =
  | "read" // runs immediately
  | "write" // shows a confirm card first
  | "local"; // writes local, easily-undone data (expenses) — no confirmation

export type ToolOutput = string | Exclude<Anthropic.Beta.BetaToolResultBlockParam["content"], undefined>;

/** What a call will do: the text for the card and log, optionally with a one-sentence version to say aloud. */
export type Description = string | { card: string; spoken: string };

export interface UiBridge {
  emit<K extends keyof MainEvents>(channel: K, payload: MainEvents[K]): void;
}

export interface ToolContext {
  signal: AbortSignal;
  ui: UiBridge;
  jobs: JobManager;
  /** Ask the user to approve an extra action from inside a tool (e.g. a computer-use task). */
  confirm(title: string, details: string): Promise<ConfirmDecision>;
  speak(text: string): void;
}

export interface AgentTool {
  name: string;
  description: string;
  inputSchema: Anthropic.Beta.BetaTool.InputSchema;
  kind: ToolKind;
  /** Parse and validate model input; returns an error string on failure. */
  parse(input: unknown): { ok: true; data: unknown } | { ok: false; error: string };
  /** Human description of what this call will do, for confirm cards and the log. May look things up; if it throws, the tool does not run. */
  describe(input: unknown): Description | Promise<Description>;
  run(input: unknown, ctx: ToolContext): Promise<ToolOutput>;
}

/** Define a tool from a zod schema: the schema both documents the input for Claude and validates it. */
export function defineTool<S extends z.ZodObject>(spec: {
  name: string;
  description: string;
  schema: S;
  kind: ToolKind;
  describe?: (input: z.infer<S>) => Description | Promise<Description>;
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolOutput>;
}): AgentTool {
  const json = z.toJSONSchema(spec.schema, { target: "draft-7" }) as Record<string, unknown>;
  delete json.$schema;
  return {
    name: spec.name,
    description: spec.description,
    inputSchema: json as Anthropic.Beta.BetaTool.InputSchema,
    kind: spec.kind,
    parse(input) {
      const r = spec.schema.safeParse(input);
      return r.success ? { ok: true, data: r.data } : { ok: false, error: z.prettifyError(r.error) };
    },
    describe: (input) => (spec.describe ? spec.describe(input as z.infer<S>) : `${spec.name} ${JSON.stringify(input)}`),
    run: (input, ctx) => spec.run(input as z.infer<S>, ctx),
  };
}

export class ToolRegistry {
  private tools = new Map<string, AgentTool>();

  add(...tools: AgentTool[]): void {
    for (const t of tools) this.tools.set(t.name, t);
  }

  remove(prefix: string): void {
    for (const k of [...this.tools.keys()]) if (k.startsWith(prefix)) this.tools.delete(k);
  }

  get(name: string): AgentTool | undefined {
    return this.tools.get(name);
  }

  list(): AgentTool[] {
    return [...this.tools.values()];
  }

  /** Tool definitions for the API, in a stable (sorted) order so the prompt cache prefix stays identical. */
  toApi(): Anthropic.Beta.BetaToolUnion[] {
    return this.list()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((t) => ({
        name: t.name,
        description: `${t.description}${t.kind === "write" ? " (Requires the user's approval: the app shows a confirmation card automatically. Do not ask for permission in text first.)" : ""}`,
        input_schema: t.inputSchema,
        eager_input_streaming: true,
      }));
  }
}

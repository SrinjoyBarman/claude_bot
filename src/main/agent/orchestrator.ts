import Anthropic from "@anthropic-ai/sdk";
import type { Settings } from "../config.js";
import type { ChatItem, OrbState } from "../../shared/types.js";
import { classifyAnswer } from "./answer.js";
import { ConfirmGate } from "./confirm.js";
import type { ConversationStore } from "./conversations.js";
import { JobManager } from "./jobs.js";
import { systemPrompt } from "./prompts.js";
import { activityFor, firstSentence } from "./activity.js";
import { ToolRegistry, type ToolContext, type ToolOutput, type UiBridge } from "./tools.js";
import { localDate, newId, truncate } from "../util.js";

type Msg = Anthropic.Beta.BetaMessageParam;
type ToolResult = Anthropic.Beta.BetaToolResultBlockParam;

const BETAS: Anthropic.Beta.AnthropicBeta[] = ["server-side-fallback-2026-07-01", "thinking-display-updates-2026-08-18"];

export interface TurnHooks {
  setOrb(state: OrbState): void;
  speak(text: string): Promise<void>;
  /**
   * What Claude is doing right now, for the panel's status line (null when done). `spoken` is a short version the
   * app may say aloud so a voice user knows it is still working.
   */
  activity(panel: string | null, spoken?: string): void;
  /** Listen for the user's answer ("answer", after a question) or an optional follow-up. Returns false if not listening. */
  listenForReply(kind: "answer" | "followup"): boolean;
}

/**
 * The agent loop: Messages API (beta namespace for fallbacks + progress updates), streamed,
 * with a manual tool loop so that write tools stop at the approval gate.
 */
export class Orchestrator {
  private messages: Msg[] = [];
  private lastTurnAt = 0;
  private abort: AbortController | null = null;
  private queue: string[] = [];
  private system: string;
  private notes: string[] = [];

  constructor(
    private client: () => Anthropic,
    private settings: Settings,
    readonly tools: ToolRegistry,
    readonly gate: ConfirmGate,
    readonly jobs: JobManager,
    private ui: UiBridge,
    private hooks: TurnHooks,
    private conversations: ConversationStore,
  ) {
    this.system = systemPrompt(settings);
  }

  get busy(): boolean {
    return this.abort !== null;
  }

  /** Start a new conversation. The current one stays saved and can be reopened from History. */
  reset(): void {
    if (this.busy) this.cancel();
    this.messages = [];
    this.conversations.start();
    this.ui.emit("chat:reset", null);
    this.ui.emit("conversations:changed", null);
  }

  /** Continue a saved conversation: restore its API history and show its transcript. */
  resume(id: string): boolean {
    if (this.busy) this.cancel();
    const conv = this.conversations.resume(id);
    if (!conv) return false;
    this.messages = conv.messages as Msg[];
    this.repairHistory();
    this.lastTurnAt = Date.now();
    this.ui.emit("chat:load", conv.items);
    this.ui.emit("conversations:changed", null);
    return true;
  }

  cancel(): void {
    this.queue = [];
    this.gate.rejectAll("cancelled by user");
    this.abort?.abort();
  }

  /**
   * Entry point for every command (voice or typed). For voice, `answers` is the approval request that was waiting
   * when the user started speaking (null if none), so a late "yes" can't approve a different action.
   */
  async handle(text: string, voice?: { answers: string | null; trusted: boolean }): Promise<void> {
    text = text.trim();
    if (!text) return;
    const pending = this.gate.currentId;
    if (pending && (!voice || voice.answers === pending)) {
      this.chat({ id: newId(), kind: "user", text, ts: Date.now() });
      this.gate.answer(text, Boolean(voice), voice?.trusted ?? true);
      return;
    }
    if (voice?.answers && ["approve", "reject"].includes(classifyAnswer(text))) return; // that request was already settled
    if (/^(stop|cancel|never ?mind|be quiet|shut up)[.!]?$/i.test(text)) {
      this.cancel();
      return;
    }
    if (this.busy) {
      this.queue.push(text);
      this.chat({ id: newId(), kind: "user", text: `${text}  (queued)`, ts: Date.now() });
      return;
    }
    await this.runTurn(text);
    const next = this.queue.shift();
    if (next) await this.handle(next);
  }

  private turn = 0;

  /** Inject a note (e.g. a background job finished) so Claude knows about it on the next turn. */
  note(text: string): void {
    this.notes.push(text);
  }

  private chat(item: ChatItem): void {
    this.ui.emit("chat:item", item);
  }

  private async runTurn(text: string): Promise<void> {
    const turn = ++this.turn;
    if (Date.now() - this.lastTurnAt > this.settings.idleResetMinutes * 60_000 && this.messages.length) {
      this.reset(); // long pause: fresh conversation; the old one is in History
    }
    this.lastTurnAt = Date.now();
    this.chat({ id: newId(), kind: "user", text, ts: Date.now() });
    const now = new Date();
    const notes = this.notes.splice(0).map((n) => `[App notice since the last turn, not from the user: ${n}]\n`).join("");
    this.messages.push({
      role: "user",
      content: `${notes}[${now.toLocaleString("en-IN", { dateStyle: "full", timeStyle: "short" })} · today=${localDate(now)}]\n${text}`,
    });

    const abort = new AbortController();
    this.abort = abort;
    this.hooks.setOrb("thinking");
    let finalText = "";
    let jsonRetries = 0;
    const ctx: ToolContext = {
      signal: abort.signal,
      ui: this.ui,
      jobs: this.jobs,
      confirm: (title, details) => this.gate.ask(title, details, "tool", abort.signal),
      speak: (t) => void this.hooks.speak(t),
    };

    try {
      for (let step = 0; step < 40; step++) {
        const replyId = newId();
        let started = false;
        this.hooks.activity(step === 0 ? "Thinking…" : "Reading the results…");
        // Progress notes ("I'll look up your sprint first…") stream into the panel as they are written.
        let note: { id: string; text: string; spoken: boolean } | null = null;
        const streamedNotes: string[] = [];
        const stream = this.client().beta.messages.stream(
          {
            model: this.settings.model,
            max_tokens: 32000,
            betas: BETAS,
            fallbacks: "default",
            thinking: { type: "adaptive", display: "updates" },
            output_config: { effort: this.settings.effort },
            cache_control: { type: "ephemeral" },
            system: this.system,
            tools: this.tools.toApi(),
            messages: this.messages,
          },
          { signal: abort.signal },
        );
        stream.on("streamEvent", (ev) => {
          if (ev.type === "content_block_start") {
            note = ev.content_block.type === "thinking" ? { id: newId(), text: "", spoken: false } : null;
            // Text followed by a tool call is a progress note ("I'll check your open work items."): say it now.
            const first = ev.content_block.type === "tool_use" && streamedText ? firstSentence(streamedText) : null;
            if (first && !spokeText) {
              spokeText = true;
              this.hooks.activity(first, first);
            }
          } else if (ev.type === "content_block_delta" && ev.delta.type === "thinking_delta" && note && ev.delta.thinking) {
            const n = note;
            n.text += ev.delta.thinking;
            const shown = n.text.trim();
            if (!shown) return;
            this.chat({ id: n.id, kind: "progress", text: shown, ts: Date.now() });
            const first = firstSentence(shown);
            this.hooks.activity(first ?? truncate(shown.split("\n")[0], 90), !n.spoken && first ? first : undefined);
            if (first) n.spoken = true;
          } else if (ev.type === "content_block_stop" && note) {
            if (note.text.trim()) streamedNotes.push(note.text.trim());
            note = null;
          }
        });
        let streamedText = "";
        let spokeText = false;
        stream.on("text", (delta) => {
          if (!started) {
            started = true;
            this.chat({ id: replyId, kind: "assistant", text: "", ts: Date.now(), streaming: true });
          }
          streamedText += delta;
          this.hooks.activity(truncate(streamedText.trim().split("\n")[0], 90) || "Writing…");
          this.ui.emit("chat:delta", { id: replyId, delta });
        });

        let message: Anthropic.Beta.BetaMessage;
        try {
          message = await stream.finalMessage();
          jsonRetries = 0;
        } catch (err) {
          if (abort.signal.aborted || err instanceof Anthropic.APIError || jsonRetries++ >= 2) throw err;
          continue; // unparseable tool input or dropped connection: re-issue the turn
        }

        for (const b of message.content) {
          if (b.type === "thinking" && b.thinking.trim() && !streamedNotes.includes(b.thinking.trim())) this.chat({ id: newId(), kind: "progress", text: b.thinking.trim(), ts: Date.now() });
        }
        const text = message.content
          .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
          .map((b) => b.text)
          .join("");
        if (text) finalText = text;

        if (message.stop_reason === "refusal") {
          this.messages.push({ role: "assistant", content: message.content });
          finalText = "I can't help with that request.";
          this.chat({ id: newId(), kind: "error", text: `Declined (${message.stop_details?.category ?? "policy"}).`, ts: Date.now() });
          break;
        }
        if (message.stop_reason === "pause_turn") {
          this.messages.push({ role: "assistant", content: message.content });
          continue;
        }
        const toolUses = message.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use");
        if (toolUses.length === 0) {
          this.messages.push({ role: "assistant", content: message.content });
          break;
        }
        if (message.stop_reason === "max_tokens") {
          // Never run tools on a truncated input; drop this response and stop.
          finalText = "That answer got too long and was cut off. Could you narrow the request?";
          break;
        }
        this.messages.push({ role: "assistant", content: message.content });
        // The text before these tool calls was a progress note, not the answer: show it as one.
        if (started && text.trim()) this.chat({ id: replyId, kind: "progress", text: text.trim(), ts: Date.now() });
        const results = await this.runTools(toolUses, ctx);
        this.messages.push({ role: "user", content: results });
        if (abort.signal.aborted) break;
        this.hooks.setOrb("thinking");
      }
    } catch (err) {
      if (abort.signal.aborted) {
        finalText = "";
        this.chat({ id: newId(), kind: "error", text: "Stopped.", ts: Date.now() });
      } else {
        finalText = "Sorry, something went wrong talking to Claude.";
        this.chat({ id: newId(), kind: "error", text: describeError(err), ts: Date.now() });
      }
      this.repairHistory();
    } finally {
      this.abort = null;
      this.hooks.activity(null);
      this.conversations.setMessages(this.messages);
      this.ui.emit("conversations:changed", null);
    }

    if (finalText && !abort.signal.aborted) {
      this.hooks.setOrb("speaking");
      await this.hooks.speak(finalText);
      if (this.turn !== turn) return; // a new request came in while this was being read out
      if (!this.queue.length && this.hooks.listenForReply(/\?\s*$/.test(finalText.trim()) ? "answer" : "followup")) return;
    }
    this.hooks.setOrb("idle");
  }

  /** Execute tool calls. Consecutive read-only calls run in parallel; writes wait for approval one by one. */
  private async runTools(calls: Anthropic.Beta.BetaToolUseBlock[], ctx: ToolContext): Promise<ToolResult[]> {
    const results: ToolResult[] = new Array(calls.length);
    let i = 0;
    while (i < calls.length) {
      if (ctx.signal.aborted) {
        results[i] = { type: "tool_result", tool_use_id: calls[i].id, is_error: true, content: "Cancelled by the user." };
        i++;
        continue;
      }
      const tool = this.tools.get(calls[i].name);
      if (tool && tool.kind !== "write") {
        let j = i;
        const batch: number[] = [];
        while (j < calls.length && this.tools.get(calls[j].name) && this.tools.get(calls[j].name)!.kind !== "write") batch.push(j++);
        await Promise.all(batch.map(async (k) => (results[k] = await this.runOne(calls[k], ctx))));
        i = j;
      } else {
        results[i] = await this.runOne(calls[i], ctx);
        i++;
      }
    }
    return results;
  }

  private async runOne(call: Anthropic.Beta.BetaToolUseBlock, ctx: ToolContext): Promise<ToolResult> {
    const err = (content: string): ToolResult => ({ type: "tool_result", tool_use_id: call.id, is_error: true, content });
    const tool = this.tools.get(call.name);
    if (!tool) return err(`Unknown tool ${call.name}`);
    const parsed = tool.parse(call.input);
    if (!parsed.ok) return err(`INVALID_INPUT: ${parsed.error}`);
    const itemId = newId();
    let summary: string;
    let spoken: string | undefined;
    try {
      const d = await tool.describe(parsed.data);
      summary = typeof d === "string" ? d : d.card;
      spoken = typeof d === "string" ? undefined : d.spoken;
    } catch (e) {
      const message = (e as Error).message;
      this.chat({ id: itemId, kind: "tool", name: tool.name, status: "error", summary: `${titleFor(tool.name)} — ${message}`, ts: Date.now() });
      return err(`Error: ${message}`);
    }
    if (ctx.signal.aborted) return err("Cancelled by the user."); // stopped while the description was being prepared

    if (tool.kind === "write") {
      this.hooks.setOrb("confirm");
      const decision = await this.gate.ask(titleFor(tool.name), summary, tool.name, ctx.signal, spoken);
      this.hooks.setOrb("thinking");
      if (decision.decision === "reject") {
        this.chat({ id: itemId, kind: "tool", name: tool.name, status: "rejected", summary, ts: Date.now() });
        return err(decision.feedback && decision.feedback !== "cancelled" ? `The user did not approve. They said: "${decision.feedback}"` : "The user rejected this action.");
      }
    }
    const act = activityFor(tool.name);
    this.hooks.activity(`${act.panel}…`, act.spoken);
    this.chat({ id: itemId, kind: "tool", name: tool.name, status: "running", summary, ts: Date.now() });
    try {
      const out: ToolOutput = await tool.run(parsed.data, ctx);
      this.chat({ id: itemId, kind: "tool", name: tool.name, status: "done", summary, ts: Date.now() });
      return { type: "tool_result", tool_use_id: call.id, content: typeof out === "string" ? truncate(out, 40_000) : out };
    } catch (e) {
      this.chat({ id: itemId, kind: "tool", name: tool.name, status: "error", summary: `${summary} — ${(e as Error).message}`, ts: Date.now() });
      return err(`Error: ${(e as Error).message}`);
    }
  }

  /** After an abort or error, make sure every tool_use has a tool_result so the next request is valid. */
  private repairHistory(): void {
    const last = this.messages[this.messages.length - 1];
    if (last?.role !== "assistant" || typeof last.content === "string") return;
    const ids = last.content.filter((b) => b.type === "tool_use").map((b) => (b as Anthropic.Beta.BetaToolUseBlockParam).id);
    if (ids.length) {
      this.messages.push({
        role: "user",
        content: ids.map((id) => ({ type: "tool_result" as const, tool_use_id: id, is_error: true, content: "Not executed: the turn was cancelled." })),
      });
    }
  }
}

function titleFor(tool: string): string {
  const t = tool.replace(/^[a-z]+__/, "").replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

export function describeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return "Anthropic authentication failed: add your API key in Settings or run `ant auth login`.";
  if (err instanceof Anthropic.RateLimitError) return "Rate limited by the Anthropic API — try again in a moment.";
  if (err instanceof Anthropic.APIError) return `Anthropic API error ${err.status ?? ""}: ${err.message}`;
  if (err instanceof Error) return err.message;
  return String(err);
}

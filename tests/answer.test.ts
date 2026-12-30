import { describe, expect, it, vi } from "vitest";
import { classifyAnswer, sayAddresses, sayRecipients } from "../src/main/agent/answer";
import { ConfirmGate } from "../src/main/agent/confirm";

describe("answers to an approval", () => {
  it.each(["Yes.", "yeah", "Approve.", "Go forward.", "Go ahead.", "Yes, yes.", "Yes, please, go ahead", "Okay, send it.", "sounds good", "Sure, do it", "- Um, yes, please.", "Claude, approve it", "That's fine", "No problem, go ahead", "Proceed", "continue"])("approve: %s", (t) => expect(classifyAnswer(t)).toBe("approve"));
  it.each(["No.", "nope", "Reject.", "Don't.", "Don't send it.", "do not approve", "Please don’t do it", "No, no, cancel it", "never mind", "not now", "I don't approve"])("reject: %s", (t) => expect(classifyAnswer(t)).toBe("reject"));
  it.each(["change the time to 5", "Yes, but add Priya", "yes but make it 5", "no, the other Rahul", "Don't invite Priya", "okay, use my work email instead"])("change: %s", (t) => expect(classifyAnswer(t)).toBe("change"));
  it.each(["", "Oh, yes, uncle.", "- Go ahead and tell us about that.", "yes no", "Approve or reject?", "(upbeat music)", "what time is it", "is that right", "yes I was at the shop"])("unclear: %s", (t) => expect(classifyAnswer(t)).toBe("unclear"));
});

it("says addresses so that a wrong one can be heard", () => {
  expect(sayAddresses("a_b@x.co.in")).toBe("a underscore b at x dot co dot in");
  expect(sayRecipients('"Shah, Rahul" <r@x.com>, p@x.com', undefined)).toBe("Shah, Rahul r at x dot com and p at x dot com");
});

describe("approval gate", () => {
  const make = () => {
    const gate = new ConfirmGate({ emit: vi.fn() });
    const hooks = { onAsk: vi.fn(), onUnclear: vi.fn(), onSettled: vi.fn() };
    gate.hooks = hooks;
    return { gate, hooks };
  };
  it("an unclear spoken answer keeps waiting; then yes approves", async () => {
    const { gate, hooks } = make();
    const p = gate.ask("Send", "x", "gmail_send");
    gate.answer("Oh, yes, uncle.", true);
    expect(hooks.onUnclear).toHaveBeenCalledOnce();
    expect(gate.hasPending).toBe(true);
    gate.answer("go forward", true);
    expect(await p).toEqual({ decision: "approve" });
    expect(hooks.onSettled).toHaveBeenCalledOnce();
  });
  it("changes and typed text are passed back as feedback", async () => {
    const { gate } = make();
    const a = gate.ask("Send", "x", "t");
    gate.answer("yes but make it 5", true);
    expect(await a).toEqual({ decision: "reject", feedback: "yes but make it 5" });
    const b = gate.ask("Send", "x", "t");
    gate.answer("tomorrow", false);
    expect(await b).toEqual({ decision: "reject", feedback: "tomorrow" });
  });
  it("a click settles it, and asks about the next one", async () => {
    const { gate, hooks } = make();
    const a = gate.ask("A", "", "t");
    const b = gate.ask("B", "", "t");
    expect(hooks.onAsk).toHaveBeenCalledTimes(1);
    gate.decide(gate.currentId!, { decision: "approve" });
    expect(await a).toEqual({ decision: "approve" });
    expect(hooks.onAsk.mock.calls[1][0].title).toBe("B");
    gate.rejectAll();
    expect((await b).decision).toBe("reject");
  });
  it("cancelling rejects everything without asking again", async () => {
    const { gate, hooks } = make();
    const stop = new AbortController();
    const a = gate.ask("A", "", "t", stop.signal);
    const b = gate.ask("B", "", "t");
    gate.rejectAll();
    expect([(await a).decision, (await b).decision]).toEqual(["reject", "reject"]);
    expect(hooks.onAsk).toHaveBeenCalledTimes(1);
    stop.abort();
    expect((await gate.ask("C", "", "t", stop.signal)).decision).toBe("reject");
  });
});

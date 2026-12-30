import { describe, expect, it } from "vitest";
import { Markdown } from "../src/renderer/components/Markdown";

// Each case used to hang the renderer (infinite loop → out-of-memory) before the fix.
const tricky = [
  "| Category | Amou", // table row still streaming in
  "Summary:\n| Food | ₹2,000",
  "|",
  "| a | b |\n| c | d", // complete row followed by an incomplete one
  "-",
  "1.",
  "#",
  "text\n```",
];

describe("Markdown", () => {
  for (const text of tricky) {
    it(`terminates on ${JSON.stringify(text)}`, () => {
      const el = Markdown({ text }) as { props: { children: unknown[] } };
      expect(Array.isArray(el.props.children)).toBe(true);
      expect(el.props.children.length).toBeLessThan(10);
    });
  }
});

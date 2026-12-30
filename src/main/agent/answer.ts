/** Understanding a spoken answer to "Approve or reject?". No Electron import, so it can be unit tested. */

export type Answer = "approve" | "reject" | "change" | "unclear";

const list = (s: string) => s.split("|").map((p) => p.split(" "));
// Apostrophes are removed before matching ("that's" → "thats").
const YES = list(
  "yes|yeah|yep|yup|yea|ya|sure|sure thing|of course|absolutely|definitely|certainly|ok|okay|alright|all right|fine|right|correct|perfect|great|good|" +
    "approve|approved|i approve|approve it|accept|accepted|accept it|confirm|confirmed|i confirm|confirm it|agreed|i agree|" +
    "go|go forward|go ahead|go on|go for it|move forward|proceed|continue|carry on|do it|do that|do so|please do|you can|" +
    "send|send it|send that|create it|book it|post it|submit it|sounds good|looks good|all good|thats fine|thats good|thats right|thats correct|its fine|its good|it is fine|no problem",
);
const NO = list(
  "no|nope|nah|no way|no thanks|no thank you|reject|rejected|reject it|i reject|decline|declined|decline it|deny|denied|disapprove|disapproved|refuse|" +
    "cancel|cancel it|cancel that|stop|stop it|abort|never mind|nevermind|forget it|leave it|skip it|not now|not yet|negative",
);
const NEGATION = list("dont|do not|not|never|dont you|please dont|i dont|cant|cannot|wont");
const CHANGE = new Set("change make move use add remove replace set shift rename update edit put but instead except only without".split(" "));
const FILLER = new Set("um uh er erm hmm mm oh ah well so then just now please thanks thank you claude hey hi".split(" "));

/** Length of the longest phrase that starts at `i`, or 0. */
function match(words: string[], i: number, phrases: string[][]): number {
  let best = 0;
  for (const p of phrases) if (p.length > best && p.every((w, k) => words[i + k] === w)) best = p.length;
  return best;
}

/**
 * Approves only if the whole answer is positive: "yes, but make it 5" is a change, and "Oh, yes, uncle"
 * (someone else in the room) is unclear.
 */
export function classifyAnswer(text: string): Answer {
  const words = text
    .toLowerCase()
    .replace(/\([^)]*\)|\[[^\]]*\]/g, " ") // whisper's sound tags: "(music)"
    .replace(/['’‘]/g, "")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
  let yes = 0;
  let no = 0;
  let firstNo = -1;
  const rest: string[] = [];
  for (let i = 0; i < words.length; ) {
    const y = match(words, i, YES);
    const n = match(words, i, NO);
    const neg = match(words, i, NEGATION);
    if (Math.max(n, neg) > 0 && Math.max(n, neg) >= y) {
      if (firstNo < 0) firstNo = yes + rest.length;
      no++;
      // "don't send it", "do not approve": the negation takes the positive phrase with it.
      i += neg >= n ? neg + match(words, i + neg, YES) : n;
    } else if (y) {
      yes++;
      i += y;
    } else {
      if (!FILLER.has(words[i])) rest.push(words[i]);
      i++;
    }
  }
  if (!rest.length) return yes && !no ? "approve" : no && !yes ? "reject" : "unclear";
  if (rest.some((w) => CHANGE.has(w))) return "change";
  return firstNo === 0 && !yes ? "change" : "unclear"; // "no, the other Rahul": not approved, and Claude hears why
}

/** Read addresses the way people say them; the full stops would also end the sentence early. */
export function sayAddresses(text: string): string {
  return text.replace(/<?([^\s<>,;]+@[^\s<>,;]+)>?/g, (_m, a: string) => a.replace(/@/g, " at ").replace(/\./g, " dot ").replace(/_/g, " underscore ").replace(/-/g, " dash ").replace(/\s+/g, " ").trim());
}

/** "a, b and c", or the first three "and 2 more". */
export function sayPeople(people: string[]): string {
  const shown = people.slice(0, 3).map(sayAddresses);
  if (people.length > 3) return `${shown.join(", ")} and ${people.length - 3} more`;
  return shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : (shown[0] ?? "");
}

/** Recipients in a To or Cc line (commas inside quotes do not split). */
export const sayRecipients = (...lines: (string | undefined)[]) =>
  sayPeople(lines.flatMap((l) => (l ?? "").match(/(?:"[^"]*"|[^",;])+/g) ?? []).map((p) => p.replace(/"/g, "").trim()).filter(Boolean));

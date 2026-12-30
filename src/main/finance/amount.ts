/**
 * Parse an Indian-English spoken/typed amount into rupees.
 * "2000", "2,000", "₹2.5k", "1.2 lakh", "1 lac", "2 crore", "two thousand five hundred", "fifteen hundred".
 */
const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};
const SCALES: Record<string, number> = { hundred: 100, thousand: 1_000, k: 1_000, lakh: 100_000, lakhs: 100_000, lac: 100_000, lacs: 100_000, l: 100_000, crore: 10_000_000, crores: 10_000_000, cr: 10_000_000, million: 1_000_000, m: 1_000_000 };

export function parseAmount(input: string | number): number | null {
  if (typeof input === "number") return Number.isFinite(input) && input > 0 ? round2(input) : null;
  if (/^\s*[-−]/.test(input)) return null; // negative amounts are never valid
  let s = input.toLowerCase().replace(/₹|rs\.?|inr|rupees?|bucks/g, " ").replace(/,/g, "").replace(/-/g, " ").trim();
  s = s.replace(/(\d)\s*(k|l|cr|m)\b/g, "$1 $2");
  if (!s) return null;
  const tokens = s.split(/\s+/).filter((t) => t && t !== "and");
  let total = 0;
  let current = 0;
  let seen = false;
  for (const tok of tokens) {
    if (/^\d+(\.\d+)?$/.test(tok)) {
      current += parseFloat(tok);
      seen = true;
    } else if (tok in UNITS) {
      current += UNITS[tok];
      seen = true;
    } else if (tok in SCALES) {
      const scale = SCALES[tok];
      if (!seen && current === 0) current = 1; // "a lakh"
      if (scale === 100) current *= 100;
      else {
        total += current * scale;
        current = 0;
      }
      seen = true;
    } else if (tok === "a" || tok === "point") {
      continue;
    } else {
      return null;
    }
  }
  const value = total + current;
  return seen && value > 0 ? round2(value) : null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function formatInr(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

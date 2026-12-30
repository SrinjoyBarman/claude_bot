/** Pure helpers for finding a recipient by name. */

export interface Match { name: string; email: string; sources: string[] }

/** Parse a From/To/Cc header into names and addresses (commas inside quotes do not split). */
export function parseAddresses(header: string): { name: string; email: string }[] {
  return (header.match(/(?:"(?:\\.|[^"\\])*"|[^,"])+/g) ?? []).flatMap((part) => {
    const m = part.match(/^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/);
    if (m) return [{ name: m[1].replace(/^"|"$/g, "").replace(/\\(.)/g, "$1"), email: m[2] }];
    const bare = part.trim();
    return /^[^\s@]+@[^\s@]+$/.test(bare) ? [{ name: "", email: bare }] : [];
  });
}

/** Every word of the query appears in the name or address. */
export function matches(query: string, c: { name: string; email: string }): boolean {
  const hay = `${c.name} ${c.email}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

/** One entry per address, keeping the first real name and every place it was found. */
export function dedupe(found: { name: string; email: string; source: string }[]): Match[] {
  const by = new Map<string, Match>();
  for (const f of found) {
    const key = f.email.toLowerCase();
    const m = by.get(key);
    if (!m) by.set(key, { name: f.name, email: f.email, sources: [f.source] });
    else {
      if (!m.name) m.name = f.name;
      if (!m.sources.includes(f.source)) m.sources.push(f.source);
    }
  }
  return [...by.values()];
}

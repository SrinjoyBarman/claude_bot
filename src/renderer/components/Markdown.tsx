import { Fragment, type ReactNode } from "react";

/** Minimal, safe markdown renderer (no HTML injection): paragraphs, lists, headings, tables, code, bold/italic, links as text. */
export function Markdown({ text }: { text: string }) {
  const lines = text.replace(/\r/g, "").split("\n");
  const out: ReactNode[] = [];
  let i = 0;
  let key = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      const code: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      out.push(<pre key={key++}>{code.join("\n")}</pre>);
    } else if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split("|").map((c) => c.trim()));
        i++;
      }
      out.push(
        <table key={key++}>
          <tbody>
            {rows.map((r, ri) => (
              <tr key={ri}>{r.map((c, ci) => (ri === 0 ? <th key={ci}>{inline(c)}</th> : <td key={ci}>{inline(c)}</td>))}</tr>
            ))}
          </tbody>
        </table>,
      );
    } else if (/^\s*([-*+]|\d+\.)\s+/.test(line)) {
      const ordered = /^\s*\d+\./.test(line);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*+]|\d+\.)\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*+]|\d+\.)\s+/, ""));
      const L = ordered ? "ol" : "ul";
      out.push(<L key={key++}>{items.map((it, k) => <li key={k}>{inline(it)}</li>)}</L>);
    } else if (/^#{1,4}\s/.test(line)) {
      out.push(<h4 key={key++}>{inline(line.replace(/^#+\s*/, ""))}</h4>);
      i++;
    } else if (!line.trim()) {
      i++;
    } else {
      // Always take the current line: it matched none of the blocks above (e.g. a half-streamed "| a | b" row),
      // so it is text. Stopping before it would never advance `i` and loop forever.
      const para: string[] = [lines[i++]];
      while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) para.push(lines[i++]);
      out.push(<p key={key++}>{inline(para.join(" "))}</p>);
    }
  }
  return <div className="md">{out}</div>;
}

/** True if this line opens one of the block types Markdown() handles itself (must match its branch tests). */
function startsBlock(line: string): boolean {
  return line.startsWith("```") || /^\s*\|.*\|\s*$/.test(line) || /^\s*([-*+]|\d+\.)\s+/.test(line) || /^#{1,4}\s/.test(line);
}

function inline(s: string): ReactNode {
  const parts = s.split(/(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g);
  return parts.map((p, i) => {
    if (/^`[^`]+`$/.test(p)) return <code key={i}>{p.slice(1, -1)}</code>;
    if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i}>{p.slice(2, -2)}</strong>;
    if (/^\*[^*]+\*$/.test(p)) return <em key={i}>{p.slice(1, -1)}</em>;
    const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(p);
    if (link) return <span key={i} className="link" title={link[2]}>{link[1]}</span>;
    return <Fragment key={i}>{p}</Fragment>;
  });
}

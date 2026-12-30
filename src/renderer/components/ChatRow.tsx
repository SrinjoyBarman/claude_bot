import { useEffect, useState } from "react";
import type { ChatItem } from "../../shared/types";
import { fmtTime, toolLabel } from "../panelState";
import { Burst, Icon } from "./Icons";
import { Markdown } from "./Markdown";

export function ChatRow({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "user":
      return (
        <div className="turn">
          <span className="avatar"><Icon name="user" /></span>
          <div className="msg user">
            <span className="msg-text">{item.text}</span>
            <time>{fmtTime(item.ts)}</time>
          </div>
        </div>
      );
    case "assistant":
      return (
        <div className="turn">
          <span className="avatar claude"><Burst size={22} /></span>
          <div className="msg assistant">
            <time>{fmtTime(item.ts)}</time>
            <Markdown text={item.text} />
            {!item.streaming && item.text && <CopyButton text={item.text} />}
          </div>
        </div>
      );
    case "progress":
      return <div className="msg progress">{item.text}</div>;
    case "tool":
      return (
        <div className={`msg tool tool-${item.status}`} title={item.summary}>
          <span>{item.status === "running" ? "◌" : item.status === "done" ? "✓" : item.status === "rejected" ? "⊘" : "!"}</span> {toolLabel(item.name)}
          <span className="muted"> {item.summary.split("\n")[0].slice(0, 70)}</span>
        </div>
      );
    case "error":
      return <div className="msg error">{item.text}</div>;
  }
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  return (
    <button className="icon-btn copy" title={copied ? "Copied" : "Copy"} aria-label={copied ? "Copied" : "Copy"} onClick={() => void window.bot.copyText(text).then(() => setCopied(true))}>
      <Icon name={copied ? "check" : "copy"} size={15} />
    </button>
  );
}

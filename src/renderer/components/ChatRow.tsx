import type { ChatItem } from "../../shared/types";
import { Markdown } from "./Markdown";

export function ChatRow({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "user":
      return <div className="msg user">{item.text}</div>;
    case "assistant":
      return (
        <div className="msg assistant">
          <Markdown text={item.text} />
        </div>
      );
    case "progress":
      return <div className="msg progress">{item.text}</div>;
    case "tool":
      return (
        <div className={`msg tool tool-${item.status}`} title={item.summary}>
          <span>{item.status === "running" ? "◌" : item.status === "done" ? "✓" : item.status === "rejected" ? "⊘" : "!"}</span> {item.name.replace(/__/g, " › ").replace(/_/g, " ")}
          <span className="muted"> {item.summary.split("\n")[0].slice(0, 70)}</span>
        </div>
      );
    case "error":
      return <div className="msg error">{item.text}</div>;
  }
}

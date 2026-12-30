/** Turn a tool call into a short "what I'm doing now" line for the panel and a shorter one to say aloud. */

const SERVICES: [RegExp, string][] = [
  [/^azure_devops__|^ado__/, "Azure DevOps"],
  [/^jira__/, "Jira"],
  [/^github/, "GitHub"],
  [/^gmail_/, "Gmail"],
  [/^calendar_/, "Google Calendar"],
  [/^contacts_/, "Google Contacts"],
  [/^outlook_/, "Outlook"],
  [/^copilot_/, "Copilot"],
  [/^(claude_code_|review_changes|discard_job|dev_jobs|raise_pr)/, "Claude Code"],
  [/^computer/, "the screen"],
];

const VERBS: Record<string, string> = {
  search: "Searching",
  list: "Listing",
  get: "Fetching",
  read: "Reading",
  find: "Finding",
  query: "Querying",
  fetch: "Fetching",
  download: "Downloading",
  create: "Creating",
  add: "Adding",
  update: "Updating",
  delete: "Deleting",
  cancel: "Cancelling",
  respond: "Replying",
  send: "Sending",
  assign: "Assigning",
  start: "Starting",
  open: "Opening",
  save: "Saving",
  raise: "Raising",
  review: "Reviewing",
  link: "Linking",
  unread: "Checking",
};

/** Words that only name the service or are abbreviations, so they add nothing when read. */
const DROP = new Set(["jira", "ado", "azure", "devops", "gmail", "outlook", "github", "core", "mcp", "computer"]);
const EXPAND: Record<string, string> = { wit: "work items", workitem: "work item", workitems: "work items", pr: "pull request", prs: "pull requests", repo: "repo", repos: "repos" };

export function activityFor(toolName: string): { panel: string; spoken: string } {
  const service = SERVICES.find(([re]) => re.test(toolName))?.[1];
  const serviceWords = new Set((service ?? "").toLowerCase().split(" "));
  const bare = toolName.replace(/^[a-z]+(?:_[a-z]+)?__/, "");
  let words = bare.toLowerCase().split(/[_-]+/).filter((w) => w && !DROP.has(w) && !serviceWords.has(w) && w !== "task");
  const vi = words.findIndex((w) => VERBS[w]);
  const verbWord = vi >= 0 ? words[vi] : "";
  if (vi >= 0) words.splice(vi, 1);
  if (verbWord === "unread") words.unshift("unread", "mail");
  if (words.includes("work")) words = words.filter((w) => w !== "wit");
  const object = words.map((w) => (w === "my" ? "your" : EXPAND[w] ?? w)).join(" ");
  const verb = VERBS[verbWord] ?? (words[0] === "my" ? "Fetching" : "Checking");

  const panel = [verb, object, service ? (object ? `in ${service}` : service) : ""].filter(Boolean).join(" ");
  const reading = !verbWord || READS.has(verbWord);
  const spoken = service && reading ? `${verbWord === "search" ? "Searching" : "Checking"} ${service}.` : `${panel}.`;
  return { panel, spoken };
}

const READS = new Set(["search", "list", "get", "read", "find", "query", "fetch", "download", "unread", "review"]);

/** The first sentence of a progress note, if it is short enough to say aloud. */
export function firstSentence(text: string, max = 140): string | null {
  const m = text.trim().match(/^[^.!?\n]{3,}[.!?](?=\s|$)/);
  return m && m[0].length <= max ? m[0] : null;
}

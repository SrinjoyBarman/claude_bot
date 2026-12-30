import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { defineTool, type AgentTool } from "../agent/tools.js";
import { loadRepos, saveRepo } from "../config.js";
import { expandHome } from "../util.js";

export function repoTools(): AgentTool[] {
  return [
    defineTool({
      name: "list_repos",
      description: "List the user's configured code repositories (name, local path, default branch, platform, Jira/ADO projects, frontend flag).",
      kind: "read",
      schema: z.object({}),
      describe: () => "list repos",
      async run() {
        const repos = loadRepos();
        return Object.keys(repos).length ? JSON.stringify(repos, null, 1) : "No repositories configured yet. Ask the user for the repo name and local path, then call save_repo.";
      },
    }),
    defineTool({
      name: "save_repo",
      description: "Remember a repository (or update one) in ~/.claude_bot/repos.yaml.",
      kind: "local",
      schema: z.object({
        name: z.string().regex(/^[\w.-]+$/),
        path: z.string().describe("Absolute local path or ~/…"),
        defaultBranch: z.string().optional(),
        platform: z.enum(["github", "azure"]).optional(),
        projects: z.array(z.string()).optional(),
        frontend: z.boolean().optional(),
        testCommand: z.string().optional(),
        lintCommand: z.string().optional(),
      }),
      describe: (i) => `save repo ${i.name} → ${i.path}`,
      async run(i) {
        const p = path.resolve(expandHome(i.path));
        if (!fs.existsSync(path.join(p, ".git"))) return `${p} is not a git repository. Ask the user to check the path.`;
        const { name, ...entry } = i;
        saveRepo(name, { ...entry, path: p });
        return `Saved repo ${name} at ${p}.`;
      },
    }),
  ];
}

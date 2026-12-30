import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";
// Its own folder, so tests never write to the real ~/.claude_bot (or its voice log).
const CLAUDE_BOT_HOME = path.join(os.tmpdir(), "claude-bot-test-home");
export default defineConfig({ test: { env: { CLAUDE_BOT_HOME }, include: ["tests/**/*.test.ts"], environment: "node" } });

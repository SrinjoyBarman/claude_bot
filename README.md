# Claude voice assistant (macOS)

Say **"Claude, …"** or press **⌘⇧Space** or **⌥Space** (change them with `extraHotkeys` and `hotkey` in `~/.claude_bot/settings.json`). A panel opens in the top-right corner of the screen, listens to your command, and does the work in Gmail, Google Calendar, Outlook, Jira, Azure DevOps, GitHub and VS Code. It also runs a voice expense tracker.

The wake word is **Claude**. To change it, set `wake.word` in `~/.claude_bot/settings.json` and restart. If Whisper mishears it, start the app with `CLAUDE_BOT_VAD_DEBUG=1`, check what it heard in `~/.claude_bot/logs/voice.log`, and add that spelling to `wake.aliases`. In that mode the log holds everything said nearby; normally it holds only what was said to the assistant.

The panel stays hidden until you prompt Claude: the wake word, ⌥Space, the menu-bar icon, or an approval Claude needs from you. When Claude is done and there's been no mouse movement, click, scroll or typing in the panel for 20 seconds, it hides again (`panel.autoHideSeconds` in `~/.claude_bot/settings.json`). Every conversation is saved to `~/.claude_bot/data/conversations`. The sidebar button in the panel's header opens **History**, where you can search earlier conversations, read or continue one, or delete it. The sidebar also has **Expenses** and **Settings**. After 30 minutes without a prompt (`idleResetMinutes`), the next prompt starts a new conversation.

Reading runs straight away. Anything that **writes** (sending email, handing a ticket to Copilot or Claude, raising a PR) first shows an approval card. Claude says what it is about to do, asks "Approve or reject?" and listens, with no wake word needed. Say "yes", "go forward" or "approve"; "no" or "reject"; or what to change ("make it 5 instead"). An unclear answer never approves. You can also click. If you don't answer, the card stays open: click, or say "Claude, yes". Press **Esc**, or say "Claude, stop", to cancel at any time. Replies are read aloud in full; Esc or "stop" ends that too, and ⌥Space lets you talk over it.

## Your voice only

Until you teach it your voice, the assistant listens to anything loud enough, including songs. Open Settings → **Your voice** → **Teach my voice** and read the sentences for 35 seconds, with no music on. It then ignores songs, videos and other people, and stops recording when *you* stop talking.

- All of this runs on your Mac. The voiceprint is encrypted with a key in the macOS Keychain, and the recording isn't kept.
- A song louder than you can still garble words or hide "Hey Claude". The shortcut works better over music.
- If it doesn't recognise you, press the shortcut a second time to send what it heard anyway. A spoken "yes" it doesn't recognise as yours never approves anything.
- It is a filter, not a lock: a recording of your voice would pass.
- Set `voiceprint.strictness` to `relaxed` if it misses you, or `strict` if other people get through.

Spotify and Music pause while it listens and carry on when it's done (`pauseMusic`). macOS asks for permission the first time. Browser videos and calls aren't touched. **Pause**, at the bottom of the panel, stops it listening for "Hey Claude". The shortcut still works, and listening stays off afterwards.

## Setup

```bash
npm install
npm run setup        # brew: whisper-cpp, cliclick, gh · downloads the Whisper and voice models · links the VS Code bridge
ant auth login       # or paste an Anthropic API key in the panel's Settings
npm start            # build and run (menu-bar icon; the panel appears when you prompt Claude)
```

`npm run setup` ends with the remaining one-time steps. In short:

| Service | What to do |
|---|---|
| Gmail, Google Calendar, Contacts | In one Google Cloud project, enable the **Gmail**, **Google Calendar** and **People** APIs. Create an OAuth client of type **Desktop app** and save its JSON as `~/.claude_bot/google-oauth.json`. While the consent screen is in "Testing", add your account as a test user; Google then expires the sign-in every 7 days, which publishing the app ("In production") avoids. Then choose ✦ → **Connect Google…** and tick every permission. If you connected Gmail before Calendar was added, connect again. |
| Outlook | Nothing to set up. You're on **New Outlook**, which can't be scripted, so Outlook uses screen control: allow **Accessibility** and **Screen Recording** for the app. |
| Jira | In Settings: Jira URL, email and API token (uses the `mcp-atlassian` server through `uvx`). |
| Azure DevOps | In Settings: your organization name, plus a PAT (optional). Sign-in order: the PAT, then `az login`, then a browser sign-in. |
| GitHub | Run `gh auth login`. |
| VS Code / Copilot | Reload VS Code after setup (the bridge extension is linked into `~/.vscode/extensions`). Copilot Chat must be installed and signed in. |
| Repos | Say "my repo *web* is at ~/code/web", or edit `~/.claude_bot/repos.yaml`. |
| Wake word | Works out of the box with local Whisper. To use less CPU, train your wake word ("Claude") at console.picovoice.ai, set `wake.porcupineKeywordPath` to the downloaded `.ppn` file, and add the Picovoice key in Settings. |

## Things to say

- "Claude, check my emails" → unread mail from Gmail and Outlook, summarised by priority.
- "Claude, what's on my calendar tomorrow?" / "when are Priya and I both free this week?"
- "Claude, set up a meeting with Rahul tomorrow at 4" → finds Rahul's address in your contacts and past email (or asks), then shows the invite for approval. Google emails the invite, with a Meet link unless you say it's in person.
  - "move it to 5" / "add Priya" / "cancel it" → guests are notified. For recurring meetings, say "this one" or "the whole series".
  - "accept the design review invite"
- "Claude, assign the coding tasks in this sprint to Copilot" → finds your tickets, asks about any it can't place, opens each repo in VS Code and gives Copilot Chat a prompt built from the ticket.
  - Copilot runs in a new Local chat with **Allow all** permissions, so it never stops to ask. Your other chats and VS Code settings keep their own permissions. Allow all is not a sandbox: Copilot can run any command you can.
  - It works in your repo folder on a new branch, `copilot/<ticket>`, one ticket at a time per repo. It won't start if you have uncommitted work, and you shouldn't edit there until it's done.
  - Claude picks the model by task: light, standard or complex. Change the choices with `copilot.models` in `~/.claude_bot/settings.json`.
  - When Copilot finishes, Claude runs the repo's `testCommand` and `lintCommand` (`repos.yaml`), checks the changes, and sends problems back up to twice. The result is committed on the branch, never pushed, and Claude tells you it's ready or needs your attention. If Copilot does get stuck on a question, answer it in VS Code and say "Claude, check the Copilot job again".
- "Claude, give the frontend tickets to Claude" → Claude Code runs headless on a new branch `claude/<ticket>` in a separate worktree (`~/.claude_bot/worktrees`). It edits files, runs your test/lint commands and **stops for review**. You get a "ready for review" notice.
  - "Claude, open it" shows the diff in VS Code.
  - "Claude, raise the PR" commits, pushes and opens the PR.
  - "Claude, create tasks in Azure for the follow-ups" creates the work items.
- "Claude, add 2000 rupees for groceries" / "spent 450 on Swiggy yesterday" / "salary credited 1 lakh" / "invested 20k in SIP"
- "Claude, how am I doing this month?" → opens the dashboard with two pie charts (expenses by category; expenses vs investments vs savings as a share of income), summary tiles, the month's entries, and CSV export.
- "Claude, undo the last one" / "change that to 2500"

## How it's built

```
src/main/
  index.ts                 Electron: overlay window, tray, hotkeys, IPC, wiring
  voice/                   wake word (Porcupine, or Whisper keyword spotting), VAD, voice matching, whisper.cpp STT, `say` TTS
  agent/orchestrator.ts    Claude loop: claude-opus-5-5, streamed, adaptive thinking, refusal fallback,
                           manual tool loop with an approval gate for writes
  agent/{tools,confirm,jobs,prompts}.ts
  finance/                 expense store (JSON file), amount parsing, tools
  connectors/              mcp (Jira, Azure DevOps), google (sign-in), gmail, calendar, contacts, outlook, computerUse, vscodeBridge, devflow, repos
src/renderer/              React panel: chat, conversation history, approval cards, jobs, expense dashboard, settings (`panelState.ts`: what shows when)
vscode-bridge/             tiny VS Code extension (opens repos, sends prompts to Copilot Chat)
config/                    templates copied to ~/.claude_bot on first run
```

- Secrets are encrypted with Electron `safeStorage`, whose key is held in the macOS Keychain.
- Email, ticket and on-screen text is treated as data, never as instructions.
- The panel is hidden from screenshots and screen sharing. To capture it, choose Settings → **Allow screenshots**, then press ⌘⇧4, Space, and click the panel. It hides again after 5 minutes, or as soon as Claude controls the screen.

## Checks

```bash
npm test                  # unit tests: amount parsing, monthly totals, salary auto-record, wake word, VAD
npm run typecheck
npm run smoke:connectors  # connector status + every safe read tool, once
npx electron . --ask "add 2000 rupees for groceries"   # headless turn; writes are auto-rejected
npx electron . --render-check                           # loads the panel and dashboard without the mic
```

`--ask` mode approves writes only when you set `CLAUDE_BOT_TEST_APPROVE=1`. Use it only against a test repo.

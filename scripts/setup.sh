#!/usr/bin/env bash
# One-time machine setup for the Claude voice assistant.
set -euo pipefail
HOME_DIR="${CLAUDE_BOT_HOME:-$HOME/.claude_bot}"
MODELS="$HOME_DIR/models"
mkdir -p "$MODELS"

echo "==> Homebrew packages (whisper.cpp, cliclick, GitHub CLI)"
for pkg in whisper-cpp cliclick gh; do
  brew list --formula "$pkg" >/dev/null 2>&1 || brew install "$pkg"
done

echo "==> Whisper speech models"
base="https://huggingface.co/ggerganov/whisper.cpp/resolve/main"
for m in small.en base.en; do
  f="$MODELS/ggml-$m.bin"
  [ -s "$f" ] || curl -L --fail --progress-bar -o "$f" "$base/ggml-$m.bin"
done

echo "==> Voice model (so it listens to your voice only)"
VOICE_MODEL="$MODELS/wespeaker_en_voxceleb_CAM++.onnx"
VOICE_SHA="00eddc01af58afef93d870df1138e41711619b4b7c1c505b48106ee003daa833"
if [ ! -s "$VOICE_MODEL" ]; then
  # ("recongition" is how the release is spelt)
  curl -L --fail --progress-bar -o "$VOICE_MODEL.part" "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_CAM++.onnx"
  if [ "$(shasum -a 256 "$VOICE_MODEL.part" | cut -d' ' -f1)" = "$VOICE_SHA" ]; then
    mv "$VOICE_MODEL.part" "$VOICE_MODEL"
  else
    rm -f "$VOICE_MODEL.part"
    echo "    the download doesn't match its checksum, so it was not installed" >&2
    exit 1
  fi
fi

echo "==> VS Code bridge extension"
EXT_DIR="$HOME/.vscode/extensions/local.claude-bot-bridge-0.1.0"
ln -sfn "$(cd "$(dirname "$0")/.." && pwd)/vscode-bridge" "$EXT_DIR"
echo "    linked $EXT_DIR (reload open VS Code windows)"

echo "==> Optional: Jira MCP server needs uv (uvx mcp-atlassian)"
command -v uvx >/dev/null || echo "    uv not found: brew install uv"

cat <<MSG

Done. Remaining one-time steps:
  1. Anthropic: run  ant auth login   (or paste an API key in the panel's ⚙︎ Settings)
  2. gh auth login                     (for raising GitHub PRs)
  3. Google: enable the Gmail, Calendar and People APIs, create an OAuth "Desktop app" client, save its JSON as
     $HOME_DIR/google-oauth.json, then menu-bar ✦ → Connect Google… (tick every permission)
  4. Jira / Azure DevOps: enter URL, email, token, org in ⚙︎ Settings, then restart.
  5. Wake word: by default "Claude" is detected with local Whisper. For lower CPU use,
     train the keyword "Claude" at console.picovoice.ai, save it as
     $HOME_DIR/claude_mac.ppn and add your Picovoice access key in Settings.
  6. On first run macOS asks for Microphone access. For screen control also allow
     Accessibility + Screen Recording (System Settings → Privacy & Security) for
     Electron (dev) or Claude (packaged), and Automation → Microsoft Outlook.
MSG

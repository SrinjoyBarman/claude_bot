import { safeStorage } from "electron";
import fs from "node:fs";
import path from "node:path";
import { CONFIG_DIR } from "./config.js";
import type { SecretField } from "../shared/types.js";

/**
 * Secrets are encrypted with Electron safeStorage, whose key lives in the macOS Keychain.
 * Nothing is written in plain text. Environment variables of the same name take precedence.
 */
const FILE = path.join(CONFIG_DIR, "secrets.bin");

export const SECRET_FIELDS: Omit<SecretField, "set">[] = [
  { key: "ANTHROPIC_API_KEY", label: "Anthropic API key", help: "Or run `ant auth login` and leave this empty" },
  { key: "PICOVOICE_ACCESS_KEY", label: "Picovoice access key", help: "console.picovoice.ai — optional, lighter on CPU; needs a keyword file trained for your wake word" },
  { key: "JIRA_URL", label: "Jira URL", help: "e.g. https://yourcompany.atlassian.net" },
  { key: "JIRA_USERNAME", label: "Jira email" },
  { key: "JIRA_API_TOKEN", label: "Jira API token", help: "id.atlassian.com → Security → API tokens" },
  { key: "AZURE_DEVOPS_ORG", label: "Azure DevOps organization", help: "the <org> in dev.azure.com/<org>" },
  { key: "AZURE_DEVOPS_PAT", label: "Azure DevOps PAT (optional)", help: "dev.azure.com → User settings → Personal access tokens. Leave empty to use `az login`, or a browser sign-in if the Azure CLI is not installed" },
];

let cache: Record<string, string> = {};
let writes: Promise<void> = Promise.resolve();

/** Decrypt the secrets file once at startup (after app ready); reads are then served from memory. */
export async function initSecrets(): Promise<void> {
  if (!fs.existsSync(FILE) || !(await safeStorage.isAsyncEncryptionAvailable())) return;
  try {
    const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(fs.readFileSync(FILE));
    cache = JSON.parse(result) as Record<string, string>;
    if (shouldReEncrypt) persist();
  } catch (e) {
    console.error(`Could not read ${FILE}: ${(e as Error).message}`);
    cache = {};
  }
}

/** Write the encrypted file; writes are queued so they land in order. */
function persist(): void {
  const snapshot = JSON.stringify(cache);
  writes = writes
    .then(async () => {
      const buf = await safeStorage.encryptStringAsync(snapshot);
      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      fs.writeFileSync(FILE, buf, { mode: 0o600 });
    })
    .catch((e) => console.error(`Could not save secrets: ${(e as Error).message}`));
}

export function getSecret(key: string): string | undefined {
  return process.env[key] || cache[key] || undefined;
}

export function setSecret(key: string, value: string): void {
  if (value) cache[key] = value;
  else delete cache[key];
  persist();
}

export function listSecretFields(): SecretField[] {
  return SECRET_FIELDS.map((f) => ({ ...f, set: Boolean(getSecret(f.key)) }));
}

/** Resolve "secret:NAME" references inside a config env map. */
export function resolveEnv(env: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(env ?? {})) {
    out[k] = v.startsWith("secret:") ? (getSecret(v.slice(7)) ?? "") : v;
  }
  return out;
}

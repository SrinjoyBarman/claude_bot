/** Google permissions and error messages. No Electron import, so it can be unit tested. */

export type GoogleService = "gmail" | "calendar" | "contacts";

const S = "https://www.googleapis.com/auth/";
export const REQUIRED: Record<GoogleService, string[]> = {
  gmail: [`${S}gmail.modify`],
  calendar: [`${S}calendar.events`, `${S}calendar.readonly`], // read-only: calendar list and free/busy
  contacts: [`${S}contacts.readonly`, `${S}contacts.other.readonly`],
};
export const SCOPES = Object.values(REQUIRED).flat();
export const SERVICE_NAME: Record<GoogleService, string> = { gmail: "Gmail", calendar: "Google Calendar", contacts: "Google Contacts" };

/** Did the user grant this service? Tokens without a recorded scope come from the Gmail-only version of the app. */
export function hasService(scope: string | null | undefined, service: GoogleService): boolean {
  const granted = new Set((scope ?? REQUIRED.gmail[0]).split(/\s+/));
  return REQUIRED[service].every((s) => granted.has(s));
}

export const RECONNECT = "choose ✦ in the menu bar → Connect Google… and tick every permission";

interface GoogleErrorBody {
  message?: string;
  errors?: { reason?: string }[];
  details?: { reason?: string; metadata?: Record<string, string> }[];
}

export function isExpired(err: unknown): boolean {
  const e = err as { message?: string; response?: { data?: { error?: unknown } } };
  return e?.response?.data?.error === "invalid_grant" || /invalid_grant/.test(e?.message ?? "");
}

/** Turn a Google API failure into a message that says what to do next. */
export function googleErrorMessage(err: unknown, service: GoogleService): string {
  const name = SERVICE_NAME[service];
  if (isExpired(err)) return `The Google sign-in has expired or was revoked. Ask the user to ${RECONNECT}.`;
  const raw = (err as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  const body: GoogleErrorBody = raw && typeof raw === "object" ? raw : {};
  const message = body.message ?? (err as Error)?.message ?? String(err);
  const reasons = [...(body.errors ?? []), ...(body.details ?? [])].map((d) => d.reason);
  if (reasons.includes("SERVICE_DISABLED") || reasons.includes("accessNotConfigured")) {
    const url = body.details?.find((d) => d.metadata?.activationUrl)?.metadata?.activationUrl ?? message.match(/https:\/\/console\.\S+/)?.[0];
    return `The ${name} API is not enabled in the user's Google Cloud project. Enable it${url ? ` at ${url}` : " in the Google Cloud console"}, wait a minute, then try again.`;
  }
  if (reasons.includes("ACCESS_TOKEN_SCOPE_INSUFFICIENT") || reasons.includes("insufficientPermissions")) {
    return `${name} permission was not granted. Ask the user to ${RECONNECT}.`;
  }
  return `${name}: ${message}`;
}

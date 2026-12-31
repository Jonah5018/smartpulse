import { createSign } from "node:crypto";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const GOOGLE_TOKEN_URI = "https://oauth2.googleapis.com/token";
const FCM_TIMEOUT_MS = 10_000;

interface FirebaseServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

export interface FcmMessagePayload {
  token: string;
  title: string;
  body: string;
  data?: Record<string, string>;
  channelId?: string;
}

export interface FcmSendResult {
  ok: boolean;
  configured: boolean;
  messageId?: string;
  error?: string;
  shouldDeactivateToken?: boolean;
}

let cachedAccessToken: { token: string; expiresAt: number; projectId: string } | null =
  null;
let warnedMissingConfig = false;

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replace(/=+$/, "");
}

function parseServiceAccount(): FirebaseServiceAccount | null {
  if (typeof window !== "undefined") {
    return null;
  }

  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) {
    return null;
  }

  const tryDecode = (value: string): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      try {
        const decoded = Buffer.from(value, "base64").toString("utf8");
        return JSON.parse(decoded);
      } catch {
        return null;
      }
    }
  };

  const parsed = tryDecode(raw) as Partial<FirebaseServiceAccount> | null;
  if (
    !parsed ||
    typeof parsed.project_id !== "string" ||
    typeof parsed.client_email !== "string" ||
    typeof parsed.private_key !== "string"
  ) {
    return null;
  }

  return {
    project_id: parsed.project_id.trim(),
    client_email: parsed.client_email.trim(),
    private_key: parsed.private_key.replace(/\\n/g, "\n"),
    token_uri: parsed.token_uri?.trim() || GOOGLE_TOKEN_URI,
  };
}

export function isFcmConfigured(): boolean {
  return parseServiceAccount() !== null;
}

function createSignedJwt(account: FirebaseServiceAccount, nowSec: number): string {
  const header = base64UrlEncode(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: account.client_email,
      sub: account.client_email,
      aud: account.token_uri || GOOGLE_TOKEN_URI,
      scope: FCM_SCOPE,
      iat: nowSec,
      exp: nowSec + 3600,
    }),
  );

  const signingInput = `${header}.${claimSet}`;
  const signer = createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64UrlEncode(signer.sign(account.private_key));

  return `${signingInput}.${signature}`;
}

async function getAccessToken(
  account: FirebaseServiceAccount,
): Promise<string> {
  const now = Date.now();
  if (
    cachedAccessToken &&
    cachedAccessToken.projectId === account.project_id &&
    cachedAccessToken.expiresAt > now + 60_000
  ) {
    return cachedAccessToken.token;
  }

  const assertion = createSignedJwt(account, Math.floor(now / 1000));
  const tokenUri = account.token_uri || GOOGLE_TOKEN_URI;

  const response = await fetch(tokenUri, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as {
    access_token?: string;
    expires_in?: number;
    error_description?: string;
    error?: string;
  } | null;

  if (!response.ok || !payload?.access_token) {
    throw new Error(
      payload?.error_description ||
        payload?.error ||
        `OAuth2 token exchange failed (${response.status}).`,
    );
  }

  const expiresInSec = Math.max(60, Number(payload.expires_in) || 3600);
  cachedAccessToken = {
    token: payload.access_token,
    projectId: account.project_id,
    expiresAt: now + expiresInSec * 1000,
  };

  return payload.access_token;
}

function isPermanentTokenError(
  status: number,
  payload: Record<string, unknown> | null,
): boolean {
  if (status === 404) return true;
  const serialized = payload ? JSON.stringify(payload) : "";
  return /UNREGISTERED|REGISTRATION_TOKEN_NOT_REGISTERED|INVALID_REGISTRATION/i.test(
    serialized,
  );
}

/**
 * Sends a single FCM HTTP v1 notification using `FIREBASE_SERVICE_ACCOUNT_JSON`.
 * Degrades cleanly without throwing when FCM credentials are not configured.
 */
export async function sendFcmMessage(
  message: FcmMessagePayload,
): Promise<FcmSendResult> {
  const account = parseServiceAccount();
  if (!account) {
    if (!warnedMissingConfig) {
      warnedMissingConfig = true;
      console.warn(
        "smartpulse.notifications.fcm_unconfigured: FIREBASE_SERVICE_ACCOUNT_JSON is not set; push delivery skipped.",
      );
    }
    return {
      ok: false,
      configured: false,
      error: "Push notifications are not configured on the server yet.",
    };
  }

  try {
    const accessToken = await getAccessToken(account);
    const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`;

    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        message: {
          token: message.token,
          notification: {
            title: message.title,
            body: message.body,
          },
          data: message.data ?? {},
          android: {
            priority: "HIGH",
            notification: {
              channel_id: message.channelId ?? "smartpulse_alerts",
              sound: "default",
              color: "#00D4FF",
            },
          },
        },
      }),
      signal: AbortSignal.timeout(FCM_TIMEOUT_MS),
      cache: "no-store",
    });

    const payload = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    if (!response.ok) {
      const errorObj = payload?.error as { message?: string } | undefined;
      return {
        ok: false,
        configured: true,
        error: errorObj?.message || `FCM HTTP v1 error (${response.status}).`,
        shouldDeactivateToken: isPermanentTokenError(response.status, payload),
      };
    }

    return {
      ok: true,
      configured: true,
      messageId: typeof payload?.name === "string" ? payload.name : undefined,
    };
  } catch (error) {
    return {
      ok: false,
      configured: true,
      error: error instanceof Error ? error.message : "FCM delivery failed.",
    };
  }
}

export function resetFcmCacheForTesting(): void {
  cachedAccessToken = null;
  warnedMissingConfig = false;
}

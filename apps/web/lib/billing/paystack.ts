import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SubscriptionPlan } from "./entitlement";

const PAYSTACK_API_BASE = "https://api.paystack.co";
const PAYSTACK_TIMEOUT_MS = 15000;

export interface PaystackInitializeParams {
  email: string;
  amountKobo: number;
  reference: string;
  callbackUrl: string;
  metadata: {
    user_id: string;
    plan: SubscriptionPlan;
    usd_amount: number;
    fx_rate: number;
  };
}

export interface PaystackInitializeResponse {
  authorization_url: string;
  access_code: string;
  reference: string;
}

export interface PaystackVerifyData {
  id: number | string;
  status: string;
  reference: string;
  amount: number;
  currency: string;
  channel?: string | null;
  paid_at?: string | null;
  customer?: {
    customer_code?: string | null;
    email?: string | null;
  } | null;
  metadata?: {
    user_id?: string;
    plan?: string;
    usd_amount?: number | string;
    fx_rate?: number | string;
  } | null;
}

export function getPaystackSecretKey(): string {
  const key = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!key) {
    throw new Error("PAYSTACK_SECRET_KEY is not configured on the server.");
  }
  return key;
}

export function isPaystackConfigured(): boolean {
  return Boolean(process.env.PAYSTACK_SECRET_KEY?.trim());
}

export function generatePaymentReference(plan: SubscriptionPlan): string {
  const stamp = Date.now().toString(36);
  const rand = randomBytes(8).toString("hex");
  return `sp_${plan}_${stamp}_${rand}`;
}

export async function initializePaystackTransaction(
  params: PaystackInitializeParams,
): Promise<PaystackInitializeResponse> {
  const secretKey = getPaystackSecretKey();

  const response = await fetch(`${PAYSTACK_API_BASE}/transaction/initialize`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${secretKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      email: params.email,
      amount: params.amountKobo,
      currency: "NGN",
      reference: params.reference,
      callback_url: params.callbackUrl,
      metadata: params.metadata,
    }),
    signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
    cache: "no-store",
  });

  const payload = (await response.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: PaystackInitializeResponse;
  } | null;

  if (!response.ok || !payload?.status || !payload.data?.authorization_url) {
    const message =
      payload?.message || `Paystack initialization failed (${response.status}).`;
    throw new Error(message);
  }

  return payload.data;
}

export async function verifyPaystackTransaction(
  reference: string,
): Promise<PaystackVerifyData> {
  const secretKey = getPaystackSecretKey();

  const response = await fetch(
    `${PAYSTACK_API_BASE}/transaction/verify/${encodeURIComponent(reference)}`,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(PAYSTACK_TIMEOUT_MS),
      cache: "no-store",
    },
  );

  const payload = (await response.json().catch(() => null)) as {
    status?: boolean;
    message?: string;
    data?: PaystackVerifyData;
  } | null;

  if (!response.ok || !payload?.status || !payload.data) {
    const message =
      payload?.message || `Paystack verification failed (${response.status}).`;
    throw new Error(message);
  }

  return payload.data;
}

function timingSafeHexMatch(expectedHex: string, receivedHex: string): boolean {
  const normalizedExpected = expectedHex.trim().toLowerCase();
  const normalizedReceived = receivedHex.trim().toLowerCase();

  if (
    !normalizedReceived ||
    normalizedReceived.length !== normalizedExpected.length ||
    !/^[0-9a-f]+$/.test(normalizedReceived)
  ) {
    return false;
  }

  const expectedBuf = Buffer.from(normalizedExpected, "hex");
  const receivedBuf = Buffer.from(normalizedReceived, "hex");

  if (expectedBuf.length !== receivedBuf.length || expectedBuf.length === 0) {
    return false;
  }

  return timingSafeEqual(expectedBuf, receivedBuf);
}

/**
 * Verifies a Paystack webhook signature over the raw request body bytes using
 * HMAC-SHA512 and constant-time comparison.
 *
 * Checks `x-paystack-signature` against `PAYSTACK_SECRET_KEY`, and also
 * supports `Paystack-Signature` / `PAYSTACK_WEBHOOK_SECRET` when configured.
 */
export function verifyPaystackWebhookSignature(
  rawBody: Buffer,
  headers: Headers,
  options?: {
    secretKey?: string;
    webhookSecret?: string;
  },
): boolean {
  if (!rawBody || rawBody.length === 0) {
    return false;
  }

  const xSignature = headers.get("x-paystack-signature")?.trim() ?? "";
  const altSignature = headers.get("paystack-signature")?.trim() ?? "";

  const secretKey =
    options?.secretKey ?? process.env.PAYSTACK_SECRET_KEY?.trim() ?? "";
  const webhookSecret =
    options?.webhookSecret ?? process.env.PAYSTACK_WEBHOOK_SECRET?.trim() ?? "";

  if (secretKey && xSignature) {
    const digest = createHmac("sha512", secretKey).update(rawBody).digest("hex");
    if (timingSafeHexMatch(digest, xSignature)) {
      return true;
    }
  }

  if (webhookSecret) {
    const digest = createHmac("sha512", webhookSecret)
      .update(rawBody)
      .digest("hex");

    if (altSignature && timingSafeHexMatch(digest, altSignature)) {
      return true;
    }

    if (xSignature && timingSafeHexMatch(digest, xSignature)) {
      return true;
    }
  }

  return false;
}

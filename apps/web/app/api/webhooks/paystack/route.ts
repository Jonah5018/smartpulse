import { NextResponse } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { verifyPaystackWebhookSignature } from "@/lib/billing/paystack";

export const runtime = "nodejs";

interface PaystackWebhookEvent {
  event?: string;
  data?: {
    id?: number | string;
    reference?: string;
    status?: string;
    amount?: number;
    currency?: string;
    channel?: string | null;
    paid_at?: string | null;
    customer?: {
      customer_code?: string | null;
    } | null;
    metadata?: {
      user_id?: string;
      plan?: string;
      usd_amount?: number | string;
    } | null;
  };
}

export async function POST(request: Request) {
  // Read raw request bytes BEFORE JSON parsing for exact HMAC-SHA512 verification.
  const rawBody = Buffer.from(await request.arrayBuffer());

  if (!verifyPaystackWebhookSignature(rawBody, request.headers)) {
    return NextResponse.json(
      { error: "Invalid webhook signature." },
      { status: 401 },
    );
  }

  let payload: PaystackWebhookEvent;
  try {
    payload = JSON.parse(rawBody.toString("utf8")) as PaystackWebhookEvent;
  } catch {
    return NextResponse.json(
      { error: "Malformed JSON webhook payload." },
      { status: 400 },
    );
  }

  const eventType = payload.event ?? "";
  const data = payload.data;

  if (!data?.reference) {
    return NextResponse.json({ received: true, ignored: true });
  }

  const admin = getAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Billing storage unavailable." },
      { status: 503 },
    );
  }

  const reference = data.reference.trim();

  if (eventType === "charge.failed") {
    await admin
      .from("payment_transactions")
      .update({ status: "failed" })
      .eq("reference", reference)
      .eq("status", "pending");

    return NextResponse.json({ received: true });
  }

  if (eventType !== "charge.success") {
    return NextResponse.json({ received: true, ignored: true });
  }

  const { data: tx, error: lookupError } = await admin
    .from("payment_transactions")
    .select("id, user_id, reference, plan, currency, amount_minor, status")
    .eq("reference", reference)
    .maybeSingle();

  if (lookupError) {
    console.error("smartpulse.billing.webhook.lookup_failed", {
      code: lookupError.code,
    });
    return NextResponse.json(
      { error: "Transaction lookup failed." },
      { status: 500 },
    );
  }

  if (!tx) {
    console.warn("smartpulse.billing.webhook.unknown_reference", {
      reference,
    });
    return NextResponse.json({ received: true, ignored: true });
  }

  const amountMatches = Number(data.amount) === Number(tx.amount_minor);
  const currencyMatches =
    data.currency?.toUpperCase() === tx.currency?.toUpperCase();
  const metadataUserMatches =
    !data.metadata?.user_id || data.metadata.user_id === tx.user_id;
  const metadataPlanMatches =
    !data.metadata?.plan || data.metadata.plan === tx.plan;

  if (
    !amountMatches ||
    !currencyMatches ||
    !metadataUserMatches ||
    !metadataPlanMatches
  ) {
    console.error("smartpulse.billing.webhook.integrity_mismatch", {
      reference,
      amountMatches,
      currencyMatches,
      metadataUserMatches,
      metadataPlanMatches,
    });
    return NextResponse.json({ received: true, rejected: "integrity_mismatch" });
  }

  const { error: fulfillError } = await admin.rpc(
    "fulfill_paystack_transaction",
    {
      p_reference: reference,
      p_amount_minor: Number(data.amount),
      p_currency: (data.currency ?? "NGN").toUpperCase(),
      p_paystack_transaction_id: data.id ? String(data.id) : null,
      p_paystack_channel: data.channel ?? null,
      p_paystack_customer_code: data.customer?.customer_code ?? null,
      p_paid_at: data.paid_at ?? null,
    },
  );

  if (fulfillError) {
    console.error("smartpulse.billing.webhook.fulfill_failed", {
      reference,
      code: fulfillError.code,
    });
    return NextResponse.json(
      { error: "Unable to apply subscription entitlement." },
      { status: 500 },
    );
  }

  return NextResponse.json({ received: true, fulfilled: true });
}

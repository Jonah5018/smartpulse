import { NextResponse, type NextRequest } from "next/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { verifyPaystackTransaction } from "@/lib/billing/paystack";
import { getSiteUrl } from "@/lib/config/site-url";

export const runtime = "nodejs";

const REFERENCE_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

function billingRedirect(params: Record<string, string>): NextResponse {
  const url = new URL("/billing", getSiteUrl());
  for (const [key, value] of Object.entries(params)) {
    url.searchParams.set(key, value);
  }
  return NextResponse.redirect(url, { status: 302 });
}

export async function GET(request: NextRequest) {
  const reference =
    request.nextUrl.searchParams.get("reference")?.trim() ||
    request.nextUrl.searchParams.get("trxref")?.trim() ||
    "";

  if (!reference || !REFERENCE_PATTERN.test(reference)) {
    return billingRedirect({
      status: "error",
      reason: "missing_reference",
    });
  }

  const admin = getAdminClient();
  if (!admin) {
    return billingRedirect({
      status: "error",
      reason: "storage_unavailable",
    });
  }

  const { data: tx, error: lookupError } = await admin
    .from("payment_transactions")
    .select("id, user_id, reference, plan, currency, amount_minor, status")
    .eq("reference", reference)
    .maybeSingle();

  if (lookupError || !tx) {
    return billingRedirect({
      status: "error",
      reason: "unknown_reference",
    });
  }

  let verified;
  try {
    verified = await verifyPaystackTransaction(reference);
  } catch (error) {
    console.error("smartpulse.billing.callback.verify_failed", {
      reference,
      message: error instanceof Error ? error.message : "unknown",
    });
    return billingRedirect({
      status: "error",
      reason: "verification_failed",
    });
  }

  const normalizedStatus = verified.status?.toLowerCase();

  if (normalizedStatus === "abandoned") {
    await admin
      .from("payment_transactions")
      .update({ status: "abandoned" })
      .eq("reference", reference)
      .eq("status", "pending");

    return billingRedirect({
      status: "cancelled",
      reference,
    });
  }

  if (normalizedStatus === "failed") {
    await admin
      .from("payment_transactions")
      .update({ status: "failed" })
      .eq("reference", reference)
      .eq("status", "pending");

    return billingRedirect({
      status: "failed",
      reference,
    });
  }

  if (normalizedStatus !== "success") {
    return billingRedirect({
      status: "pending",
      reference,
    });
  }

  const amountMatches = Number(verified.amount) === Number(tx.amount_minor);
  const currencyMatches =
    verified.currency?.toUpperCase() === tx.currency?.toUpperCase();
  const metadataUserMatches =
    !verified.metadata?.user_id || verified.metadata.user_id === tx.user_id;
  const metadataPlanMatches =
    !verified.metadata?.plan || verified.metadata.plan === tx.plan;

  if (
    verified.reference !== reference ||
    !amountMatches ||
    !currencyMatches ||
    !metadataUserMatches ||
    !metadataPlanMatches
  ) {
    console.error("smartpulse.billing.callback.integrity_mismatch", {
      reference,
      amountMatches,
      currencyMatches,
      metadataUserMatches,
      metadataPlanMatches,
    });
    return billingRedirect({
      status: "error",
      reason: "verification_mismatch",
    });
  }

  const { error: fulfillError } = await admin.rpc(
    "fulfill_paystack_transaction",
    {
      p_reference: reference,
      p_amount_minor: Number(verified.amount),
      p_currency: verified.currency.toUpperCase(),
      p_paystack_transaction_id: verified.id ? String(verified.id) : null,
      p_paystack_channel: verified.channel ?? null,
      p_paystack_customer_code: verified.customer?.customer_code ?? null,
      p_paid_at: verified.paid_at ?? null,
    },
  );

  if (fulfillError) {
    console.error("smartpulse.billing.callback.fulfill_failed", {
      reference,
      code: fulfillError.code,
    });
    return billingRedirect({
      status: "error",
      reason: "activation_failed",
    });
  }

  return billingRedirect({
    status: "success",
    plan: tx.plan,
    reference,
  });
}

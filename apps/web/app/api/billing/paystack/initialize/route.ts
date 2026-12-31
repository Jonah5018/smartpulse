import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { getAdminClient } from "@/lib/supabase/admin";
import { getEffectiveEntitlement } from "@/lib/billing/entitlement";
import { getUsdFxRates } from "@/lib/billing/fx";
import {
  PLAN_CATALOG,
  convertUsdToNgnKobo,
  isSubscriptionPlan,
} from "@/lib/billing/pricing";
import {
  generatePaymentReference,
  initializePaystackTransaction,
  isPaystackConfigured,
} from "@/lib/billing/paystack";
import { getSiteUrl } from "@/lib/config/site-url";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!isPaystackConfigured()) {
    return NextResponse.json(
      { error: "Paystack checkout is not configured on this server." },
      { status: 503 },
    );
  }

  const admin = getAdminClient();
  if (!admin) {
    return NextResponse.json(
      { error: "Billing storage is temporarily unavailable." },
      { status: 503 },
    );
  }

  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user || !user.email) {
    return NextResponse.json(
      { error: "Authentication required to start checkout." },
      { status: 401 },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON request body." },
      { status: 400 },
    );
  }

  const selectedPlan =
    body && typeof body === "object" && "plan" in body
      ? (body as { plan?: unknown }).plan
      : null;

  if (!isSubscriptionPlan(selectedPlan)) {
    return NextResponse.json(
      { error: "Invalid plan selected. Expected basic, pro, or elite." },
      { status: 400 },
    );
  }

  const entitlement = await getEffectiveEntitlement(supabase);
  if (entitlement.isPermanent) {
    return NextResponse.json(
      { error: "This account already has permanent Elite access." },
      { status: 409 },
    );
  }

  const planDef = PLAN_CATALOG[selectedPlan];
  const fxSnapshot = await getUsdFxRates();
  const conversion = convertUsdToNgnKobo(
    planDef.usdMonthlyPrice,
    fxSnapshot.rates.NGN,
  );

  const reference = generatePaymentReference(selectedPlan);
  const metadata = {
    user_id: user.id,
    plan: selectedPlan,
    usd_amount: planDef.usdMonthlyPrice,
    fx_rate: conversion.fxRate,
  };

  const { error: insertError } = await admin
    .from("payment_transactions")
    .insert({
      user_id: user.id,
      provider: "paystack",
      reference,
      plan: selectedPlan,
      usd_amount: planDef.usdMonthlyPrice,
      fx_rate: conversion.fxRate,
      currency: "NGN",
      amount_minor: conversion.koboAmount,
      status: "pending",
      raw_metadata: {
        ...metadata,
        fx_source: fxSnapshot.source,
      },
    });

  if (insertError) {
    console.error("smartpulse.billing.init.db_insert_failed", {
      code: insertError.code,
    });
    return NextResponse.json(
      { error: "Unable to create payment session. Please try again." },
      { status: 500 },
    );
  }

  const callbackUrl = `${getSiteUrl()}/api/billing/paystack/callback`;

  try {
    const initialized = await initializePaystackTransaction({
      email: user.email,
      amountKobo: conversion.koboAmount,
      reference,
      callbackUrl,
      metadata,
    });

    await admin
      .from("payment_transactions")
      .update({
        paystack_authorization_url: initialized.authorization_url,
        paystack_access_code: initialized.access_code,
      })
      .eq("reference", reference);

    return NextResponse.json({
      authorization_url: initialized.authorization_url,
      reference: initialized.reference,
      usd_amount: planDef.usdMonthlyPrice,
      ngn_amount: conversion.ngnAmount,
      fx_rate: conversion.fxRate,
    });
  } catch (error) {
    await admin
      .from("payment_transactions")
      .update({ status: "failed" })
      .eq("reference", reference)
      .eq("status", "pending");

    console.error("smartpulse.billing.init.paystack_error", {
      reference,
      message: error instanceof Error ? error.message : "unknown",
    });

    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Unable to connect to Paystack checkout.",
      },
      { status: 502 },
    );
  }
}

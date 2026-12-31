import { createHmac } from "node:crypto";
import { describe, expect, it, vi, afterEach } from "vitest";
import {
  PLAN_CATALOG,
  convertUsdToNgnKobo,
  detectPreferredCurrency,
  formatLocalizedPrice,
  isSubscriptionPlan,
} from "./pricing";
import {
  FALLBACK_USD_FX_RATES,
  getUsdFxRates,
  resetFxCacheForTesting,
} from "./fx";
import {
  generatePaymentReference,
  verifyPaystackWebhookSignature,
} from "./paystack";

describe("billing pricing & FX helpers", () => {
  afterEach(() => {
    resetFxCacheForTesting();
    vi.restoreAllMocks();
  });

  it("defines canonical USD monthly prices for basic, pro, and elite", () => {
    expect(PLAN_CATALOG.basic.usdMonthlyPrice).toBe(19);
    expect(PLAN_CATALOG.pro.usdMonthlyPrice).toBe(49);
    expect(PLAN_CATALOG.elite.usdMonthlyPrice).toBe(99);
    expect(isSubscriptionPlan("basic")).toBe(true);
    expect(isSubscriptionPlan("pro")).toBe(true);
    expect(isSubscriptionPlan("elite")).toBe(true);
    expect(isSubscriptionPlan("free")).toBe(false);
  });

  it("converts USD plan amounts to integer NGN kobo cleanly", () => {
    const basic = convertUsdToNgnKobo(19, 1550);
    expect(basic.ngnAmount).toBe(29450);
    expect(basic.koboAmount).toBe(2945000);

    const elite = convertUsdToNgnKobo(99, 1600.25);
    expect(elite.ngnAmount).toBe(158425);
    expect(elite.koboAmount).toBe(15842500);
  });

  it("detects preferred currency from timezone and locale", () => {
    expect(detectPreferredCurrency("en-US", "Africa/Lagos")).toBe("NGN");
    expect(detectPreferredCurrency("en-US", "Africa/Accra")).toBe("GHS");
    expect(detectPreferredCurrency("en-US", "Africa/Johannesburg")).toBe("ZAR");
    expect(detectPreferredCurrency("en-US", "Europe/London")).toBe("GBP");
    expect(detectPreferredCurrency("en-US", "America/Toronto")).toBe("CAD");
    expect(detectPreferredCurrency("en-US", "Europe/Berlin")).toBe("EUR");
    expect(detectPreferredCurrency("en-NG", "UTC")).toBe("NGN");
    expect(detectPreferredCurrency("en-US", "America/New_York")).toBe("USD");
  });

  it("formats localized prices across supported currencies", () => {
    expect(formatLocalizedPrice(19, "USD", FALLBACK_USD_FX_RATES)).toContain("19");
    expect(formatLocalizedPrice(49, "NGN", FALLBACK_USD_FX_RATES)).toContain("75,950");
    expect(formatLocalizedPrice(99, "GBP", FALLBACK_USD_FX_RATES)).toContain("78");
  });

  it("falls back safely when the upstream FX API fails", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("network down"));
    const snapshot = await getUsdFxRates({ forceRefresh: true });
    expect(snapshot.source).toBe("fallback");
    expect(snapshot.rates.NGN).toBe(FALLBACK_USD_FX_RATES.NGN);
  });

  it("caches valid live FX rates from the upstream API", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          rates: {
            NGN: 1620,
            GHS: 15.8,
            ZAR: 18.2,
            CAD: 1.39,
            GBP: 0.78,
            EUR: 0.91,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const first = await getUsdFxRates({ forceRefresh: true });
    expect(first.source).toBe("live");
    expect(first.rates.NGN).toBe(1620);

    const second = await getUsdFxRates();
    expect(second.rates.NGN).toBe(1620);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("Paystack signature verification & reference generation", () => {
  const secretKey = "sk_test_super_secret_key_for_unit_tests";
  const webhookSecret = "whsec_custom_paystack_secret_key";
  const payload = Buffer.from(
    JSON.stringify({
      event: "charge.success",
      data: { reference: "sp_pro_test_123456", amount: 7595000, currency: "NGN" },
    }),
    "utf8",
  );

  it("accepts a valid x-paystack-signature signed with PAYSTACK_SECRET_KEY", () => {
    const sig = createHmac("sha512", secretKey).update(payload).digest("hex");
    const headers = new Headers({ "x-paystack-signature": sig });
    expect(
      verifyPaystackWebhookSignature(payload, headers, { secretKey }),
    ).toBe(true);
  });

  it("accepts a valid Paystack-Signature signed with PAYSTACK_WEBHOOK_SECRET", () => {
    const sig = createHmac("sha512", webhookSecret).update(payload).digest("hex");
    const headers = new Headers({ "Paystack-Signature": sig });
    expect(
      verifyPaystackWebhookSignature(payload, headers, {
        secretKey,
        webhookSecret,
      }),
    ).toBe(true);
  });

  it("rejects tampered payloads, wrong signatures, and missing headers", () => {
    const sig = createHmac("sha512", secretKey).update(payload).digest("hex");
    const tampered = Buffer.from(payload.toString("utf8").replace("7595000", "100"), "utf8");

    expect(
      verifyPaystackWebhookSignature(
        tampered,
        new Headers({ "x-paystack-signature": sig }),
        { secretKey },
      ),
    ).toBe(false);

    expect(
      verifyPaystackWebhookSignature(
        payload,
        new Headers({ "x-paystack-signature": "deadbeef" }),
        { secretKey },
      ),
    ).toBe(false);

    expect(
      verifyPaystackWebhookSignature(payload, new Headers(), { secretKey }),
    ).toBe(false);
  });

  it("generates unique URL-safe transaction references", () => {
    const a = generatePaymentReference("pro");
    const b = generatePaymentReference("pro");
    expect(a).toMatch(/^sp_pro_[a-z0-9]+_[a-f0-9]{16}$/);
    expect(a).not.toBe(b);
  });
});

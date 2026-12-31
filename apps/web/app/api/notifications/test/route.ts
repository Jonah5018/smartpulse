import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { isFcmConfigured, sendFcmMessage } from "@/lib/notifications/fcm";

export const runtime = "nodejs";

export async function POST() {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  if (authError || !user) {
    return NextResponse.json(
      { error: "Authentication required." },
      { status: 401 },
    );
  }

  const { data: tokens, error: tokenError } = await supabase
    .from("device_push_tokens")
    .select("id, token, platform")
    .eq("user_id", user.id)
    .eq("is_active", true);

  if (tokenError) {
    return NextResponse.json(
      { error: "Unable to load registered devices. Make sure the latest database migration is applied." },
      { status: 500 },
    );
  }

  if (!tokens || tokens.length === 0) {
    return NextResponse.json(
      {
        error:
          "No active device registered yet. Open SmartPulse on your Android device and allow notifications first.",
      },
      { status: 400 },
    );
  }

  if (!isFcmConfigured()) {
    return NextResponse.json(
      {
        error:
          "Push delivery is not configured on the server yet (FIREBASE_SERVICE_ACCOUNT_JSON missing).",
        configured: false,
      },
      { status: 503 },
    );
  }

  let sent = 0;
  let failed = 0;
  const staleIds: string[] = [];

  for (const row of tokens) {
    const result = await sendFcmMessage({
      token: row.token,
      title: "SmartPulse Test Alert",
      body: "Background push notifications are active on this device.",
      data: {
        type: "test",
        url: "/intelligence",
      },
    });

    if (result.ok) {
      sent++;
    } else {
      failed++;
      if (result.shouldDeactivateToken) {
        staleIds.push(row.id);
      }
    }
  }

  if (staleIds.length > 0) {
    await supabase
      .from("device_push_tokens")
      .update({ is_active: false })
      .eq("user_id", user.id)
      .in("id", staleIds);
  }

  return NextResponse.json(
    {
      ok: sent > 0,
      sent,
      failed,
      total: tokens.length,
    },
    { status: sent > 0 ? 200 : 502 },
  );
}

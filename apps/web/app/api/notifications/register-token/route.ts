import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

const VALID_PLATFORMS = new Set(["android", "web"]);

export async function POST(request: Request) {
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  const record =
    body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const token = typeof record.token === "string" ? record.token.trim() : "";
  const platform =
    typeof record.platform === "string" ? record.platform.trim().toLowerCase() : "";
  const deviceLabelRaw =
    typeof record.device_label === "string" ? record.device_label.trim() : null;
  const deviceLabel = deviceLabelRaw ? deviceLabelRaw.slice(0, 120) : null;

  if (token.length < 16 || token.length > 512) {
    return NextResponse.json(
      { error: "Invalid push token length." },
      { status: 400 },
    );
  }

  if (!VALID_PLATFORMS.has(platform)) {
    return NextResponse.json(
      { error: "Platform must be android or web." },
      { status: 400 },
    );
  }

  const { error: upsertError } = await supabase
    .from("device_push_tokens")
    .upsert(
      {
        user_id: user.id,
        token,
        platform,
        device_label: deviceLabel,
        is_active: true,
      },
      { onConflict: "user_id,token" },
    );

  if (upsertError) {
    console.error("smartpulse.notifications.register_token_failed", {
      code: upsertError.code,
      message: upsertError.message,
    });
    const detail =
      upsertError.code === "42P01" || upsertError.code === "PGRST205"
        ? "Push tokens table is missing in Supabase. Run `npx supabase db push`."
        : `Unable to save device push token (${upsertError.code ?? "db_error"}: ${upsertError.message}).`;
    return NextResponse.json({ error: detail }, { status: 500 });
  }

  const { count } = await supabase
    .from("device_push_tokens")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id)
    .eq("is_active", true);

  return NextResponse.json({
    registered: true,
    platform,
    activeDeviceCount: typeof count === "number" ? count : 1,
  });
}

export async function DELETE(request: Request) {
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

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json(
      { error: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  const token =
    body && typeof body === "object" && "token" in body && typeof (body as { token?: unknown }).token === "string"
      ? (body as { token: string }).token.trim()
      : "";

  if (!token) {
    return NextResponse.json({ error: "Token is required." }, { status: 400 });
  }

  await supabase
    .from("device_push_tokens")
    .update({ is_active: false })
    .eq("user_id", user.id)
    .eq("token", token);

  return NextResponse.json({ unregistered: true });
}

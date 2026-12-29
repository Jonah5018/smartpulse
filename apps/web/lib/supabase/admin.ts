import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let cachedClient: SupabaseClient | null = null;
let cachedKey = "";
let testClientOverride: SupabaseClient | null | undefined = undefined;

/**
 * Returns a server-only Supabase admin client authenticated with
 * `SUPABASE_SERVICE_ROLE_KEY`, or `null` when running in the browser,
 * in unit tests without an injected mock, or when credentials are unset.
 */
export function getAdminClient(): SupabaseClient | null {
  if (testClientOverride !== undefined) {
    return testClientOverride;
  }

  if (typeof window !== "undefined") {
    return null;
  }

  // Prevent unit tests from accidentally talking to a live remote Supabase
  // project through a developer's local `.env.local`.
  if (process.env.VITEST === "true" || process.env.NODE_ENV === "test") {
    return null;
  }

  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

  if (!url || !serviceRoleKey) {
    return null;
  }

  const signature = `${url}|${serviceRoleKey}`;
  if (cachedClient && cachedKey === signature) {
    return cachedClient;
  }

  cachedClient = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedKey = signature;
  return cachedClient;
}

/**
 * Test hook for injecting a mocked Supabase admin client (or `null` to force
 * fallback mode). Pass `undefined` to restore default environment resolution.
 */
export function setAdminClientForTesting(
  client: SupabaseClient | null | undefined,
): void {
  testClientOverride = client;
}

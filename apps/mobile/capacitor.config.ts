import type { CapacitorConfig } from "@capacitor/cli";

const DEFAULT_SERVER_URL = "https://smartpulse.vercel.app";

function resolveServerUrl(): string {
  const raw = process.env.CAPACITOR_SERVER_URL?.trim();
  if (!raw) {
    return DEFAULT_SERVER_URL;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(
      `Invalid CAPACITOR_SERVER_URL "${raw}". Expected a full http(s):// URL.`,
    );
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(
      `Invalid CAPACITOR_SERVER_URL protocol "${parsed.protocol}". Expected https: or http:.`,
    );
  }

  return parsed.toString().replace(/\/$/, "");
}

const serverUrl = resolveServerUrl();
const serverHost = new URL(serverUrl).hostname;
const isCleartext = serverUrl.startsWith("http://");

const allowNavigation = [
  ...new Set([
    serverHost,
    "*.supabase.co",
    "challenges.cloudflare.com",
    "checkout.paystack.com",
    "*.paystack.com",
    "*.paystack.co",
  ]),
];

const config: CapacitorConfig = {
  appId: "com.smartpulse.app",
  appName: "SmartPulse",
  webDir: "web-fallback",
  server: {
    url: serverUrl,
    cleartext: isCleartext,
    androidScheme: "https",
    allowNavigation,
  },
  android: {
    backgroundColor: "#0B1220",
  },
  plugins: {
    SystemBars: {
      insetsHandling: "css",
      initialViewportFitValueHint: "cover",
      style: "DARK",
    },
    PushNotifications: {
      presentationOptions: ["badge", "sound", "alert"],
    },
    LocalNotifications: {
      smallIcon: "ic_launcher_foreground",
      iconColor: "#00D4FF",
    },
  },
};

export default config;

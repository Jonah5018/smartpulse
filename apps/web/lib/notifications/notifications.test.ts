import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isWithinQuietHours } from "./quiet-hours";
import {
  isFcmConfigured,
  resetFcmCacheForTesting,
  sendFcmMessage,
} from "./fcm";
import {
  ALL_KILLZONE_NOTIFICATION_IDS,
  KILLZONE_DEFINITIONS,
  computeKillzoneLocalTime,
  syncOfflineKillzoneAlerts,
  type NativeLocalNotificationsWindowLike,
} from "@/lib/native/killzone-scheduler";
import {
  attachNativePushNotifications,
  registerNativePushDeviceNow,
  resolveNotificationDeepLink,
  resolvePushNotificationsPlugin,
  unregisterServiceWorkersOnNative,
  type NativePushWindowLike,
} from "@/lib/native/push-notifications";

describe("quiet hours evaluation", () => {
  it("handles overnight windows crossing midnight in user timezone (Africa/Lagos = UTC+1)", () => {
    // 22:30 Lagos == 21:30 UTC -> inside 22:00-06:00
    expect(
      isWithinQuietHours(
        "22:00",
        "06:00",
        "Africa/Lagos",
        new Date("2026-01-15T21:30:00Z"),
      ),
    ).toBe(true);

    // 05:45 Lagos == 04:45 UTC -> inside 22:00-06:00
    expect(
      isWithinQuietHours(
        "22:00",
        "06:00",
        "Africa/Lagos",
        new Date("2026-01-15T04:45:00Z"),
      ),
    ).toBe(true);

    // 08:00 Lagos == 07:00 UTC -> outside 22:00-06:00
    expect(
      isWithinQuietHours(
        "22:00",
        "06:00",
        "Africa/Lagos",
        new Date("2026-01-15T07:00:00Z"),
      ),
    ).toBe(false);
  });

  it("handles same-day quiet windows and unset values", () => {
    expect(
      isWithinQuietHours(
        "13:00",
        "15:00",
        "UTC",
        new Date("2026-01-15T14:00:00Z"),
      ),
    ).toBe(true);

    expect(
      isWithinQuietHours(
        "13:00",
        "15:00",
        "UTC",
        new Date("2026-01-15T15:00:00Z"),
      ),
    ).toBe(false);

    expect(isWithinQuietHours(null, null, "UTC")).toBe(false);
  });
});

describe("offline ICT Killzone scheduler", () => {
  it("converts NY Killzone opens to Africa/Lagos across winter EST and summer EDT", () => {
    const london = KILLZONE_DEFINITIONS.find((z) => z.id === "london")!;
    const ny = KILLZONE_DEFINITIONS.find((z) => z.id === "ny")!;
    const asian = KILLZONE_DEFINITIONS.find((z) => z.id === "asian")!;

    // Winter EST (NY = UTC-5, Lagos = UTC+1 => +6h offset)
    const winterDate = new Date("2026-01-15T12:00:00Z");
    expect(computeKillzoneLocalTime(london, "Africa/Lagos", winterDate).formattedLocalTime).toBe("08:00");
    expect(computeKillzoneLocalTime(ny, "Africa/Lagos", winterDate).formattedLocalTime).toBe("13:00");
    expect(computeKillzoneLocalTime(asian, "Africa/Lagos", winterDate).formattedLocalTime).toBe("02:00");

    // Summer EDT (NY = UTC-4, Lagos = UTC+1 => +5h offset)
    const summerDate = new Date("2026-07-15T12:00:00Z");
    expect(computeKillzoneLocalTime(london, "Africa/Lagos", summerDate).formattedLocalTime).toBe("07:00");
    expect(computeKillzoneLocalTime(ny, "Africa/Lagos", summerDate).formattedLocalTime).toBe("12:00");
    expect(computeKillzoneLocalTime(asian, "Africa/Lagos", summerDate).formattedLocalTime).toBe("01:00");
  });

  it("cancels existing killzone IDs and schedules only enabled zones via LocalNotifications", async () => {
    const cancel = vi.fn().mockResolvedValue(undefined);
    const schedule = vi.fn().mockResolvedValue(undefined);
    const createChannel = vi.fn().mockResolvedValue(undefined);

    const mockWin: NativeLocalNotificationsWindowLike = {
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          LocalNotifications: {
            checkPermissions: vi.fn().mockResolvedValue({ display: "granted" }),
            requestPermissions: vi.fn().mockResolvedValue({ display: "granted" }),
            cancel,
            schedule,
            createChannel,
          },
        },
      },
      location: { assign: vi.fn() },
    };

    const result = await syncOfflineKillzoneAlerts(
      mockWin,
      {
        killzone_alerts_enabled: true,
        london_killzone: true,
        ny_killzone: true,
        asian_killzone: false,
      },
      "Africa/Lagos",
      new Date("2026-01-15T12:00:00Z"),
    );

    expect(result).toEqual({ scheduled: 2, native: true });
    expect(cancel).toHaveBeenCalledWith({
      notifications: ALL_KILLZONE_NOTIFICATION_IDS.map((id) => ({ id })),
    });
    expect(schedule).toHaveBeenCalledTimes(1);
    const scheduledItems = schedule.mock.calls[0][0].notifications;
    expect(scheduledItems).toHaveLength(2);
    expect(scheduledItems[0].id).toBe(7101);
    expect(scheduledItems[0].schedule.on).toEqual({ hour: 8, minute: 0 });
    expect(scheduledItems[1].id).toBe(7102);
    expect(scheduledItems[1].schedule.on).toEqual({ hour: 13, minute: 0 });
  });
});

describe("FCM HTTP v1 sender", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    resetFcmCacheForTesting();
  });

  it("degrades gracefully without throwing when FIREBASE_SERVICE_ACCOUNT_JSON is unset", async () => {
    vi.stubEnv("FIREBASE_SERVICE_ACCOUNT_JSON", "");
    expect(isFcmConfigured()).toBe(false);

    const result = await sendFcmMessage({
      token: "sample_device_token_1234567890",
      title: "Test",
      body: "Body",
    });

    expect(result.ok).toBe(false);
    expect(result.configured).toBe(false);
  });

  it("signs JWT, exchanges OAuth2 token, sends FCM HTTP v1 push, and detects UNREGISTERED tokens", async () => {
    const { privateKey } = generateKeyPairSync("rsa", {
      modulusLength: 2048,
      privateKeyEncoding: { type: "pkcs8", format: "pem" },
      publicKeyEncoding: { type: "spki", format: "pem" },
    });

    vi.stubEnv(
      "FIREBASE_SERVICE_ACCOUNT_JSON",
      JSON.stringify({
        project_id: "smartpulse-prod",
        client_email: "fcm@smartpulse-prod.iam.gserviceaccount.com",
        private_key: privateKey,
      }),
    );

    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ access_token: "ya29.test-token", expires_in: 3600 }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ name: "projects/smartpulse-prod/messages/msg-123" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              code: 404,
              message: "Requested entity was not found.",
              details: [{ errorCode: "UNREGISTERED" }],
            },
          }),
          { status: 404, headers: { "Content-Type": "application/json" } },
        ),
      );

    const first = await sendFcmMessage({
      token: "valid_fcm_device_token_1234567890",
      title: "SmartPulse · EUR/USD",
      body: "Setup forming",
      data: { url: "/intelligence?symbol=EUR%2FUSD" },
    });

    expect(first.ok).toBe(true);
    expect(first.messageId).toContain("msg-123");

    // Second send reuses cached OAuth2 access token and detects UNREGISTERED token
    const second = await sendFcmMessage({
      token: "stale_fcm_device_token_1234567890",
      title: "SmartPulse · EUR/USD",
      body: "Setup forming",
    });

    expect(second.ok).toBe(false);
    expect(second.shouldDeactivateToken).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(3); // 1 OAuth + 2 FCM sends
  });
});

describe("native push registration & deep-link safety", () => {
  it("sanitizes deep-link URLs and rejects external or protocol-relative links", () => {
    expect(resolveNotificationDeepLink({ url: "/intelligence?symbol=EUR%2FUSD" })).toBe(
      "/intelligence?symbol=EUR%2FUSD",
    );
    expect(resolveNotificationDeepLink({ symbol: "GBP/USD" })).toBe(
      "/intelligence?symbol=GBP%2FUSD",
    );
    expect(resolveNotificationDeepLink({ url: "https://evil.example.com" })).toBeNull();
    expect(resolveNotificationDeepLink({ url: "//evil.example.com" })).toBeNull();
  });

  it("awaits registration & registrationError listeners BEFORE register() and navigates on tap", async () => {
    const listeners = new Map<string, (payload: unknown) => void>();
    const callOrder: string[] = [];
    const navigate = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ registered: true, activeDeviceCount: 1 }), {
        status: 200,
      }),
    );

    const mockWin: NativePushWindowLike = {
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          PushNotifications: {
            checkPermissions: vi.fn().mockResolvedValue({ receive: "granted" }),
            requestPermissions: vi.fn().mockResolvedValue({ receive: "granted" }),
            register: vi.fn(async () => {
              callOrder.push("register");
              listeners.get("registration")?.({
                value: "fcm_android_token_abcdefghij123456",
              });
            }),
            createChannel: vi.fn().mockRejectedValue(new Error("Unavailable on API 24")),
            addListener: vi.fn(async (event, cb) => {
              callOrder.push(`addListener:${event}`);
              listeners.set(event, cb);
              return { remove: vi.fn() };
            }),
          },
        },
      },
      location: { assign: vi.fn() },
    };

    const detach = attachNativePushNotifications(mockWin, {
      enabled: true,
      onNavigate: navigate,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/notifications/register-token",
        expect.objectContaining({ method: "POST", credentials: "include" }),
      );
    });

    expect(callOrder.indexOf("addListener:registration")).toBeLessThan(
      callOrder.indexOf("register"),
    );
    expect(callOrder.indexOf("addListener:registrationError")).toBeLessThan(
      callOrder.indexOf("register"),
    );

    listeners.get("pushNotificationActionPerformed")?.({
      notification: { data: { symbol: "XAU/USD" } },
    });
    expect(navigate).toHaveBeenCalledWith("/intelligence?symbol=XAU%2FUSD");

    detach();
  });

  it("surfaces registrationError and API errors cleanly from registerNativePushDeviceNow", async () => {
    const listeners = new Map<string, (payload: unknown) => void>();

    const makeWin = (
      onRegister: () => void,
    ): NativePushWindowLike => ({
      Capacitor: {
        isNativePlatform: () => true,
        getPlatform: () => "android",
        Plugins: {
          PushNotifications: {
            checkPermissions: vi.fn().mockResolvedValue({ receive: "granted" }),
            requestPermissions: vi.fn().mockResolvedValue({ receive: "granted" }),
            register: vi.fn(async () => onRegister()),
            createChannel: vi.fn().mockResolvedValue(undefined),
            addListener: vi.fn(async (event, cb) => {
              listeners.set(event, cb);
              return { remove: vi.fn() };
            }),
          },
        },
      },
      location: { assign: vi.fn() },
    });

    // 1. Firebase registrationError bubbles directly to UI
    const errRes = await registerNativePushDeviceNow(
      makeWin(() => {
        listeners.get("registrationError")?.({ error: "FIS_AUTH_ERROR" });
      }),
    );
    expect(errRes).toEqual({
      ok: false,
      stage: "fcm",
      error: "Firebase registrationError: FIS_AUTH_ERROR",
    });

    // 2. API error bubbles directly to UI
    const apiErrRes = await registerNativePushDeviceNow(
      makeWin(() => {
        listeners.get("registration")?.({
          value: "fcm_token_manual_1234567890abcdef",
        });
      }),
      {
        fetchImpl: vi.fn().mockResolvedValue(
          new Response(JSON.stringify({ error: "Push tokens table missing" }), {
            status: 500,
          }),
        ) as unknown as typeof fetch,
      },
    );
    expect(apiErrRes).toEqual({
      ok: false,
      stage: "api",
      error: "Push tokens table missing",
    });

    // 3. Successful manual registration returns token preview + count
    const okRes = await registerNativePushDeviceNow(
      makeWin(() => {
        listeners.get("registration")?.({
          value: "fcm_token_manual_1234567890abcdef",
        });
      }),
      {
        fetchImpl: vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({ registered: true, activeDeviceCount: 1 }),
            { status: 200 },
          ),
        ) as unknown as typeof fetch,
      },
    );
    expect(okRes).toEqual({
      ok: true,
      tokenPreview: "…90abcdef",
      activeDeviceCount: 1,
    });
  });

  it("falls back to PluginHeaders/isPluginAvailable bridge proxy and reports loaded plugins when missing", async () => {
    const nativePromise = vi.fn().mockResolvedValue({ receive: "granted" });
    const addListener = vi.fn().mockResolvedValue({ remove: vi.fn() });

    const headerOnlyWin: NativePushWindowLike = {
      Capacitor: {
        isNativePlatform: () => true,
        isPluginAvailable: (name) => name === "PushNotifications",
        PluginHeaders: [{ name: "PushNotifications" }],
        Plugins: {},
        nativePromise,
        addListener,
      },
      location: { assign: vi.fn() },
    };

    const proxy = resolvePushNotificationsPlugin(headerOnlyWin);
    expect(proxy).not.toBeNull();
    await proxy!.checkPermissions();
    expect(nativePromise).toHaveBeenCalledWith(
      "PushNotifications",
      "checkPermissions",
      {},
    );

    const missingWin: NativePushWindowLike = {
      Capacitor: {
        isNativePlatform: () => true,
        isPluginAvailable: () => false,
        Plugins: { App: {}, SystemBars: {} },
        PluginHeaders: [{ name: "App" }],
      },
      location: { assign: vi.fn() },
    };

    const missingRes = await registerNativePushDeviceNow(missingWin);
    expect(missingRes.ok).toBe(false);
    if (!missingRes.ok) {
      expect(missingRes.stage).toBe("plugin");
      expect(missingRes.error).toContain("Plugins=[App, SystemBars]");
      expect(missingRes.error).toContain("isPluginAvailable=false");
    }
  });

  it("unregisters any stale Service Workers when running inside native Capacitor", async () => {
    const unregister = vi.fn().mockResolvedValue(true);
    const nativeWin: NativePushWindowLike = {
      Capacitor: { isNativePlatform: () => true },
      navigator: {
        serviceWorker: {
          getRegistrations: vi.fn().mockResolvedValue([{ unregister }]),
        },
      },
      location: { assign: vi.fn() },
    };

    const count = await unregisterServiceWorkersOnNative(nativeWin);
    expect(count).toBe(1);
    expect(unregister).toHaveBeenCalledTimes(1);
  });
});

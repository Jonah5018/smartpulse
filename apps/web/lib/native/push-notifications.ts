import type { CapacitorListenerHandle } from "./android-back-handler";

export interface PushPermissionStatus {
  receive: "prompt" | "prompt-with-rationale" | "granted" | "denied";
}

export interface PushRegistrationToken {
  value: string;
}

export interface PushNotificationSchema {
  title?: string;
  body?: string;
  data?: Record<string, unknown>;
}

export interface PushActionPerformed {
  notification: PushNotificationSchema;
}

export interface CapacitorPushNotificationsPlugin {
  checkPermissions: () => Promise<PushPermissionStatus>;
  requestPermissions: () => Promise<PushPermissionStatus>;
  register: () => Promise<void>;
  createChannel?: (channel: {
    id: string;
    name: string;
    description?: string;
    importance?: number;
    visibility?: number;
    vibration?: boolean;
  }) => Promise<void>;
  addListener: (
    eventName:
      | "registration"
      | "registrationError"
      | "pushNotificationReceived"
      | "pushNotificationActionPerformed",
    listenerFunc: (payload: unknown) => void,
  ) => Promise<CapacitorListenerHandle> | CapacitorListenerHandle;
}

export interface NativePushWindowLike {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    Plugins?: {
      PushNotifications?: CapacitorPushNotificationsPlugin;
    };
  };
  navigator?: { userAgent?: string };
  sessionStorage?: Storage;
  location: { assign: (url: string) => void };
}

const REGISTERED_TOKEN_KEY = "sp.push.registered_token";
const ALLOWED_DEEP_LINK_PREFIXES = [
  "/intelligence",
  "/alerts",
  "/markets",
  "/dashboard",
  "/watchlist",
  "/journal",
  "/billing",
  "/settings",
];

export function isNativeCapacitorRuntime(
  win: NativePushWindowLike | undefined,
): boolean {
  return Boolean(win?.Capacitor?.isNativePlatform?.());
}

/**
 * Sanitizes notification deep-link payloads so taps can only navigate to
 * trusted internal SmartPulse paths (never arbitrary external URLs).
 */
export function resolveNotificationDeepLink(
  data: Record<string, unknown> | undefined,
): string | null {
  if (!data) return null;

  const rawUrl = typeof data.url === "string" ? data.url.trim() : "";
  if (
    rawUrl.startsWith("/") &&
    !rawUrl.startsWith("//") &&
    ALLOWED_DEEP_LINK_PREFIXES.some(
      (prefix) => rawUrl === prefix || rawUrl.startsWith(`${prefix}?`) || rawUrl.startsWith(`${prefix}/`),
    )
  ) {
    return rawUrl;
  }

  const symbol = typeof data.symbol === "string" ? data.symbol.trim() : "";
  if (symbol && /^[A-Za-z0-9/_-]{3,20}$/.test(symbol)) {
    return `/intelligence?symbol=${encodeURIComponent(symbol)}`;
  }

  return null;
}

export interface InitNativePushOptions {
  enabled: boolean;
  onNavigate?: (path: string) => void;
  onForegroundNotification?: (notification: PushNotificationSchema) => void;
  fetchImpl?: typeof fetch;
}

/**
 * Initializes Capacitor FCM Push Notifications on Android:
 * - Requests runtime POST_NOTIFICATIONS permission
 * - Creates the high-priority `smartpulse_alerts` Android channel
 * - Registers the FCM token with `POST /api/notifications/register-token`
 * - Deep-links notification taps directly to the relevant pair/Intelligence page
 *
 * Complete no-op on standard web browsers.
 */
export function attachNativePushNotifications(
  win: NativePushWindowLike | undefined,
  options: InitNativePushOptions,
): () => void {
  const pushPlugin = win?.Capacitor?.Plugins?.PushNotifications;
  if (!win || !isNativeCapacitorRuntime(win) || !pushPlugin || !options.enabled) {
    return () => {};
  }

  let disposed = false;
  const handles: CapacitorListenerHandle[] = [];
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const registerHandle = (
    maybePromise: Promise<CapacitorListenerHandle> | CapacitorListenerHandle,
  ) => {
    if (maybePromise && "then" in maybePromise) {
      void maybePromise.then((handle) => {
        if (disposed) {
          void handle.remove();
        } else {
          handles.push(handle);
        }
      });
    } else if (maybePromise) {
      handles.push(maybePromise);
    }
  };

  registerHandle(
    pushPlugin.addListener("registration", (raw) => {
      const token = (raw as PushRegistrationToken | undefined)?.value?.trim();
      if (!token || disposed) return;

      try {
        if (win.sessionStorage?.getItem(REGISTERED_TOKEN_KEY) === token) {
          return;
        }
      } catch {
        // Continue registration even if sessionStorage is unavailable
      }

      const deviceLabel = win.navigator?.userAgent
        ? `Android · ${win.navigator.userAgent.slice(0, 60)}`
        : "SmartPulse Android";

      void fetchFn("/api/notifications/register-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token,
          platform: "android",
          device_label: deviceLabel,
        }),
      })
        .then((res) => {
          if (res.ok) {
            try {
              win.sessionStorage?.setItem(REGISTERED_TOKEN_KEY, token);
            } catch {
              // Ignore storage errors
            }
          }
        })
        .catch(() => {
          // Non-fatal: will retry on next app boot
        });
    }),
  );

  registerHandle(
    pushPlugin.addListener("pushNotificationReceived", (raw) => {
      if (disposed) return;
      options.onForegroundNotification?.(raw as PushNotificationSchema);
    }),
  );

  registerHandle(
    pushPlugin.addListener("pushNotificationActionPerformed", (raw) => {
      if (disposed) return;
      const action = raw as PushActionPerformed | undefined;
      const target = resolveNotificationDeepLink(action?.notification?.data);
      if (!target) return;

      if (options.onNavigate) {
        options.onNavigate(target);
      } else {
        win.location.assign(target);
      }
    }),
  );

  void (async () => {
    try {
      let permission = await pushPlugin.checkPermissions();
      if (permission.receive === "prompt" || permission.receive === "prompt-with-rationale") {
        permission = await pushPlugin.requestPermissions();
      }

      if (disposed || permission.receive !== "granted") {
        return;
      }

      await pushPlugin.createChannel?.({
        id: "smartpulse_alerts",
        name: "SmartPulse Alerts",
        description: "High-probability setups, alerts, and institutional market signals",
        importance: 4,
        visibility: 1,
        vibration: true,
      });

      if (!disposed) {
        await pushPlugin.register();
      }
    } catch {
      // Safe fail: missing google-services.json or denied permission must never crash UI
    }
  })();

  return () => {
    disposed = true;
    for (const handle of handles) {
      void handle.remove();
    }
    handles.length = 0;
  };
}

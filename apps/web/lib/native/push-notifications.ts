import type { CapacitorListenerHandle } from "./android-back-handler";

export interface PushPermissionStatus {
  receive: "prompt" | "prompt-with-rationale" | "granted" | "denied";
}

export interface PushRegistrationToken {
  value: string;
}

export interface PushRegistrationError {
  error?: string;
  message?: string;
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

export interface CapacitorPluginHeader {
  name: string;
  methods?: Array<{ name: string; rtype?: string }>;
}

export interface NativePushWindowLike {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
    isPluginAvailable?: (name: string) => boolean;
    nativePromise?: <T = unknown>(
      pluginName: string,
      methodName: string,
      options?: Record<string, unknown>,
    ) => Promise<T>;
    addListener?: (
      pluginName: string,
      eventName: string,
      callback: (payload: unknown) => void,
    ) => Promise<CapacitorListenerHandle> | CapacitorListenerHandle;
    PluginHeaders?: CapacitorPluginHeader[];
    Plugins?: {
      PushNotifications?: CapacitorPushNotificationsPlugin;
      [key: string]: unknown;
    };
  };
  navigator?: {
    userAgent?: string;
    serviceWorker?: {
      getRegistrations?: () => Promise<Array<{ unregister: () => Promise<boolean> }>>;
    };
  };
  sessionStorage?: Storage;
  location: { assign: (url: string) => void };
  dispatchEvent?: (event: Event) => boolean;
}

export const PUSH_REGISTERED_EVENT = "sp-push-device-registered";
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

export function isNativeAndroidRuntime(
  win: NativePushWindowLike | undefined,
): boolean {
  if (!isNativeCapacitorRuntime(win)) return false;
  const platform = win?.Capacitor?.getPlatform?.();
  return !platform || platform === "android";
}

/**
 * Unregisters any stale Service Workers when running inside a native Capacitor
 * WebView so cached Service Workers can never interfere with Capacitor JS
 * plugin injection. Safe no-op on regular web browsers.
 */
export async function unregisterServiceWorkersOnNative(
  win: NativePushWindowLike | undefined,
): Promise<number> {
  if (!win || !isNativeCapacitorRuntime(win)) return 0;
  const getRegs = win.navigator?.serviceWorker?.getRegistrations;
  if (typeof getRegs !== "function") return 0;

  try {
    const registrations = await getRegs.call(win.navigator!.serviceWorker);
    let count = 0;
    for (const reg of registrations) {
      try {
        if (await reg.unregister()) count++;
      } catch {
        // Ignore individual unregister errors
      }
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Resolves the native Capacitor `PushNotifications` plugin via:
 * 1. `Capacitor.Plugins.PushNotifications` (standard injected proxy)
 * 2. `Capacitor.isPluginAvailable("PushNotifications")` / `PluginHeaders`
 *    direct bridge fallback if `nativePromise` + `addListener` are present.
 */
export function resolvePushNotificationsPlugin(
  win: NativePushWindowLike | undefined,
): CapacitorPushNotificationsPlugin | null {
  const cap = win?.Capacitor;
  if (!cap) return null;

  const direct = cap.Plugins?.PushNotifications;
  if (direct && typeof direct.register === "function") {
    return direct;
  }

  const availableByFlag = cap.isPluginAvailable?.("PushNotifications") === true;
  const availableInHeaders = Boolean(
    cap.PluginHeaders?.some((h) => h.name === "PushNotifications"),
  );

  if (
    (availableByFlag || availableInHeaders) &&
    typeof cap.nativePromise === "function" &&
    typeof cap.addListener === "function"
  ) {
    return {
      checkPermissions: () =>
        cap.nativePromise!<PushPermissionStatus>(
          "PushNotifications",
          "checkPermissions",
          {},
        ),
      requestPermissions: () =>
        cap.nativePromise!<PushPermissionStatus>(
          "PushNotifications",
          "requestPermissions",
          {},
        ),
      register: () =>
        cap.nativePromise!<void>("PushNotifications", "register", {}),
      createChannel: (channel) =>
        cap.nativePromise!<void>("PushNotifications", "createChannel", channel),
      addListener: (eventName, listenerFunc) =>
        cap.addListener!("PushNotifications", eventName, listenerFunc),
    };
  }

  return null;
}

export function describeCapacitorPluginState(
  win: NativePushWindowLike | undefined,
): string {
  const cap = win?.Capacitor;
  if (!cap) return "Capacitor runtime not present";
  const pluginKeys = Object.keys(cap.Plugins ?? {});
  const headerNames = (cap.PluginHeaders ?? []).map((h) => h.name);
  const available = cap.isPluginAvailable?.("PushNotifications");
  return `isPluginAvailable=${String(available)}, Plugins=[${pluginKeys.join(", ") || "none"}], Headers=[${headerNames.join(", ") || "none"}]`;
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
      (prefix) =>
        rawUrl === prefix ||
        rawUrl.startsWith(`${prefix}?`) ||
        rawUrl.startsWith(`${prefix}/`),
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

function formatRegistrationError(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const obj = raw as PushRegistrationError;
    if (typeof obj.error === "string" && obj.error.trim()) return obj.error.trim();
    if (typeof obj.message === "string" && obj.message.trim()) return obj.message.trim();
    try {
      return JSON.stringify(raw);
    } catch {
      return "Unknown Firebase registration error.";
    }
  }
  return "Unknown Firebase registration error.";
}

async function postPushTokenToServer(
  win: NativePushWindowLike,
  token: string,
  fetchFn: typeof fetch,
): Promise<
  | { ok: true; activeDeviceCount?: number }
  | { ok: false; error: string }
> {
  const deviceLabel = win.navigator?.userAgent
    ? `Android · ${win.navigator.userAgent.slice(0, 60)}`
    : "SmartPulse Android";

  try {
    const response = await fetchFn("/api/notifications/register-token", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        token,
        platform: "android",
        device_label: deviceLabel,
      }),
    });

    const payload = (await response.json().catch(() => null)) as {
      registered?: boolean;
      activeDeviceCount?: number;
      error?: string;
    } | null;

    if (!response.ok || !payload?.registered) {
      return {
        ok: false,
        error:
          payload?.error ||
          `Server rejected token registration (HTTP ${response.status}).`,
      };
    }

    try {
      win.sessionStorage?.setItem(REGISTERED_TOKEN_KEY, token);
    } catch {
      // Ignore storage errors
    }

    try {
      if (typeof CustomEvent !== "undefined" && win.dispatchEvent) {
        win.dispatchEvent(
          new CustomEvent(PUSH_REGISTERED_EVENT, {
            detail: { activeDeviceCount: payload.activeDeviceCount },
          }),
        );
      }
    } catch {
      // Ignore event dispatch failures
    }

    return { ok: true, activeDeviceCount: payload.activeDeviceCount };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Network error saving push token: ${error.message}`
          : "Network error saving push token.",
    };
  }
}

export interface InitNativePushOptions {
  enabled: boolean;
  onNavigate?: (path: string) => void;
  onForegroundNotification?: (notification: PushNotificationSchema) => void;
  onRegistered?: (activeDeviceCount?: number) => void;
  onError?: (message: string) => void;
  fetchImpl?: typeof fetch;
}

/**
 * Initializes Capacitor FCM Push Notifications on Android:
 * - Attaches and awaits `registration`, `registrationError`, foreground, and
 *   tap listeners STRICTLY BEFORE calling `PushNotifications.register()`
 * - Requests runtime POST_NOTIFICATIONS permission
 * - Best-effort creates the `smartpulse_alerts` Android channel
 * - Registers the FCM token with `POST /api/notifications/register-token`
 *
 * Complete no-op on standard web browsers.
 */
export function attachNativePushNotifications(
  win: NativePushWindowLike | undefined,
  options: InitNativePushOptions,
): () => void {
  const pushPlugin = resolvePushNotificationsPlugin(win);
  if (!win || !isNativeCapacitorRuntime(win) || !pushPlugin || !options.enabled) {
    return () => {};
  }

  let disposed = false;
  const handles: CapacitorListenerHandle[] = [];
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

  const attachListener = async (
    eventName:
      | "registration"
      | "registrationError"
      | "pushNotificationReceived"
      | "pushNotificationActionPerformed",
    callback: (payload: unknown) => void,
  ) => {
    const handle = await Promise.resolve(
      pushPlugin.addListener(eventName, callback),
    );
    if (disposed) {
      await Promise.resolve(handle.remove());
    } else if (handle) {
      handles.push(handle);
    }
  };

  void (async () => {
    try {
      // 1. Attach & await ALL listeners strictly BEFORE calling register().
      await Promise.all([
        attachListener("registration", (raw) => {
          const token = (raw as PushRegistrationToken | undefined)?.value?.trim();
          if (!token || disposed) return;

          try {
            if (win.sessionStorage?.getItem(REGISTERED_TOKEN_KEY) === token) {
              return;
            }
          } catch {
            // Continue registration if sessionStorage is unavailable
          }

          void postPushTokenToServer(win, token, fetchFn).then((result) => {
            if (disposed) return;
            if (result.ok) {
              options.onRegistered?.(result.activeDeviceCount);
            } else {
              console.warn("smartpulse.push.save_failed", result.error);
              options.onError?.(result.error);
            }
          });
        }),
        attachListener("registrationError", (raw) => {
          if (disposed) return;
          const message = formatRegistrationError(raw);
          console.warn("smartpulse.push.registration_error", message);
          options.onError?.(`FCM registration error: ${message}`);
        }),
        attachListener("pushNotificationReceived", (raw) => {
          if (disposed) return;
          options.onForegroundNotification?.(raw as PushNotificationSchema);
        }),
        attachListener("pushNotificationActionPerformed", (raw) => {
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
      ]);

      if (disposed) return;

      // 2. Check / request runtime notification permission.
      let permission = await pushPlugin.checkPermissions();
      if (
        permission.receive === "prompt" ||
        permission.receive === "prompt-with-rationale"
      ) {
        permission = await pushPlugin.requestPermissions();
      }

      if (disposed || permission.receive !== "granted") {
        if (!disposed && permission.receive === "denied") {
          options.onError?.("Notification permission was denied on this device.");
        }
        return;
      }

      // 3. Best-effort channel creation (must NEVER block register()).
      try {
        await pushPlugin.createChannel?.({
          id: "smartpulse_alerts",
          name: "SmartPulse Alerts",
          description:
            "High-probability setups, alerts, and institutional market signals",
          importance: 4,
          visibility: 1,
          vibration: true,
        });
      } catch {
        // Non-fatal on older Android versions or if channel already exists
      }

      // 4. Register with FCM only after listeners are guaranteed attached.
      if (!disposed) {
        await pushPlugin.register();
      }
    } catch (error) {
      if (!disposed) {
        const message =
          error instanceof Error ? error.message : "Push initialization failed.";
        console.warn("smartpulse.push.init_error", message);
        options.onError?.(message);
      }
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

export type ManualPushRegistrationResult =
  | {
      ok: true;
      tokenPreview: string;
      activeDeviceCount?: number;
    }
  | {
      ok: false;
      stage: "plugin" | "permission" | "fcm" | "api" | "timeout";
      error: string;
    };

/**
 * Manually triggers permission check + FCM `PushNotifications.register()`,
 * attaches `registration` & `registrationError` listeners BEFORE calling
 * `register()`, saves the token via `/api/notifications/register-token`, and
 * returns a detailed diagnostic result for the Settings UI.
 */
export async function registerNativePushDeviceNow(
  win: NativePushWindowLike | undefined,
  options?: {
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
  },
): Promise<ManualPushRegistrationResult> {
  if (!win || !isNativeCapacitorRuntime(win)) {
    return {
      ok: false,
      stage: "plugin",
      error:
        "This action requires the SmartPulse Android app (native Capacitor runtime not detected).",
    };
  }

  const pushPlugin = resolvePushNotificationsPlugin(win);
  if (!pushPlugin) {
    return {
      ok: false,
      stage: "plugin",
      error: `Capacitor PushNotifications plugin is not available in this APK (${describeCapacitorPluginState(win)}). Reinstall the latest APK built after running \`npm run cap:sync\`.`,
    };
  }

  const fetchFn = options?.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options?.timeoutMs ?? 15_000;

  try {
    let permission = await pushPlugin.checkPermissions();
    if (
      permission.receive === "prompt" ||
      permission.receive === "prompt-with-rationale"
    ) {
      permission = await pushPlugin.requestPermissions();
    }

    if (permission.receive !== "granted") {
      return {
        ok: false,
        stage: "permission",
        error: `Notification permission is "${permission.receive}". Enable notifications for SmartPulse in Android App Settings and try again.`,
      };
    }
  } catch (error) {
    return {
      ok: false,
      stage: "permission",
      error:
        error instanceof Error
          ? `Permission check failed: ${error.message}`
          : "Permission check failed.",
    };
  }

  try {
    await pushPlugin.createChannel?.({
      id: "smartpulse_alerts",
      name: "SmartPulse Alerts",
      description:
        "High-probability setups, alerts, and institutional market signals",
      importance: 4,
      visibility: 1,
      vibration: true,
    });
  } catch {
    // Non-fatal; never block registration
  }

  // Clear session dedupe cache so manual registration always writes to server
  try {
    win.sessionStorage?.removeItem(REGISTERED_TOKEN_KEY);
  } catch {
    // Ignore storage errors
  }

  const handles: CapacitorListenerHandle[] = [];

  try {
    const tokenOutcome = await new Promise<
      { ok: true; token: string } | { ok: false; stage: "fcm" | "timeout"; error: string }
    >((resolve) => {
      let settled = false;
      const finish = (
        value:
          | { ok: true; token: string }
          | { ok: false; stage: "fcm" | "timeout"; error: string },
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      };

      const timer = setTimeout(() => {
        finish({
          ok: false,
          stage: "timeout",
          error:
            "Timed out waiting for Firebase Cloud Messaging token (15s). Confirm google-services.json was present when building the APK and Google Play Services is available.",
        });
      }, timeoutMs);

      void (async () => {
        try {
          const [regHandle, errHandle] = await Promise.all([
            Promise.resolve(
              pushPlugin.addListener("registration", (raw) => {
                const token = (raw as PushRegistrationToken | undefined)?.value?.trim();
                if (!token) {
                  finish({
                    ok: false,
                    stage: "fcm",
                    error: "Firebase returned an empty device token.",
                  });
                  return;
                }
                finish({ ok: true, token });
              }),
            ),
            Promise.resolve(
              pushPlugin.addListener("registrationError", (raw) => {
                finish({
                  ok: false,
                  stage: "fcm",
                  error: `Firebase registrationError: ${formatRegistrationError(raw)}`,
                });
              }),
            ),
          ]);

          if (regHandle) handles.push(regHandle);
          if (errHandle) handles.push(errHandle);

          await pushPlugin.register();
        } catch (error) {
          finish({
            ok: false,
            stage: "fcm",
            error:
              error instanceof Error
                ? `PushNotifications.register() failed: ${error.message}`
                : "PushNotifications.register() failed.",
          });
        }
      })();
    });

    if (!tokenOutcome.ok) {
      return tokenOutcome;
    }

    const saved = await postPushTokenToServer(win, tokenOutcome.token, fetchFn);
    if (!saved.ok) {
      return {
        ok: false,
        stage: "api",
        error: saved.error,
      };
    }

    const preview =
      tokenOutcome.token.length > 10
        ? `…${tokenOutcome.token.slice(-8)}`
        : tokenOutcome.token;

    return {
      ok: true,
      tokenPreview: preview,
      activeDeviceCount: saved.activeDeviceCount,
    };
  } finally {
    for (const handle of handles) {
      void handle.remove();
    }
  }
}

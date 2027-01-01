"use client";

import { useActionState, useEffect, useState, useSyncExternalStore } from "react";
import { useRouter } from "next/navigation";
import { Bell, Clock, Loader2, Send, Smartphone } from "lucide-react";
import { updateNotificationPreferences } from "@/app/(protected)/settings/actions";
import type { NotificationPreferences } from "@/lib/notifications/preferences";
import {
  computeAllKillzoneSchedules,
  syncOfflineKillzoneAlerts,
  type NativeLocalNotificationsWindowLike,
} from "@/lib/native/killzone-scheduler";
import {
  PUSH_REGISTERED_EVENT,
  isNativeAndroidRuntime,
  registerNativePushDeviceNow,
  type NativePushWindowLike,
} from "@/lib/native/push-notifications";

interface NotificationSettingsPanelProps {
  initialPreferences: NotificationPreferences;
  timezone: string;
  activeDevices: {
    total: number;
    android: number;
    web: number;
  };
}

function subscribeNoop() {
  return () => {};
}

function readIsNativeAndroid(): boolean {
  if (typeof window === "undefined") return false;
  return isNativeAndroidRuntime(window as unknown as NativePushWindowLike);
}

export function NotificationSettingsPanel({
  initialPreferences,
  timezone,
  activeDevices,
}: NotificationSettingsPanelProps) {
  const router = useRouter();
  const isNativeAndroid = useSyncExternalStore(
    subscribeNoop,
    readIsNativeAndroid,
    () => false,
  );

  const [state, formAction, pending] = useActionState(
    updateNotificationPreferences,
    {},
  );
  const [pushEnabled, setPushEnabled] = useState(initialPreferences.push_enabled);
  const [setupAlerts, setSetupAlerts] = useState(
    initialPreferences.setup_alerts_enabled,
  );
  const [highImpactNews, setHighImpactNews] = useState(
    initialPreferences.high_impact_news_alerts,
  );
  const [killzonesEnabled, setKillzonesEnabled] = useState(
    initialPreferences.killzone_alerts_enabled,
  );
  const [londonKillzone, setLondonKillzone] = useState(
    initialPreferences.london_killzone,
  );
  const [nyKillzone, setNyKillzone] = useState(initialPreferences.ny_killzone);
  const [asianKillzone, setAsianKillzone] = useState(
    initialPreferences.asian_killzone,
  );

  const [deviceCountOverride, setDeviceCountOverride] = useState<number | null>(
    null,
  );
  const displayedDeviceCount = deviceCountOverride ?? activeDevices.total;

  const [registeringDevice, setRegisteringDevice] = useState(false);
  const [registerFeedback, setRegisterFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);

  const [testingPush, setTestingPush] = useState(false);
  const [testFeedback, setTestFeedback] = useState<{
    kind: "success" | "error";
    message: string;
  } | null>(null);

  useEffect(() => {
    const onRegistered = (event: Event) => {
      const detail = (event as CustomEvent<{ activeDeviceCount?: number }>)
        .detail;
      if (typeof detail?.activeDeviceCount === "number") {
        setDeviceCountOverride(detail.activeDeviceCount);
      } else {
        setDeviceCountOverride((prev) => Math.max(prev ?? activeDevices.total, 1));
      }
      router.refresh();
    };

    window.addEventListener(PUSH_REGISTERED_EVENT, onRegistered);
    return () => window.removeEventListener(PUSH_REGISTERED_EVENT, onRegistered);
  }, [activeDevices.total, router]);

  const killzoneSchedules = computeAllKillzoneSchedules(timezone);
  const scheduleById = Object.fromEntries(
    killzoneSchedules.map((item) => [item.id, item]),
  );

  function handleSaveSync() {
    void syncOfflineKillzoneAlerts(
      window as unknown as NativeLocalNotificationsWindowLike,
      {
        killzone_alerts_enabled: killzonesEnabled,
        london_killzone: londonKillzone,
        ny_killzone: nyKillzone,
        asian_killzone: asianKillzone,
      },
      timezone,
    );
  }

  async function handleRegisterThisDevice() {
    if (registeringDevice) return;
    setRegisteringDevice(true);
    setRegisterFeedback(null);

    try {
      const result = await registerNativePushDeviceNow(
        window as unknown as NativePushWindowLike,
      );

      if (result.ok) {
        if (typeof result.activeDeviceCount === "number") {
          setDeviceCountOverride(result.activeDeviceCount);
        } else {
          setDeviceCountOverride((prev) => Math.max(prev ?? activeDevices.total, 1));
        }
        setRegisterFeedback({
          kind: "success",
          message: `Device registered for push notifications (token ${result.tokenPreview}).`,
        });
        router.refresh();
      } else {
        setRegisterFeedback({
          kind: "error",
          message: `[${result.stage}] ${result.error}`,
        });
      }
    } catch (error) {
      setRegisterFeedback({
        kind: "error",
        message:
          error instanceof Error
            ? `Device registration failed: ${error.message}`
            : "Device registration failed.",
      });
    } finally {
      setRegisteringDevice(false);
    }
  }

  async function handleSendTestPush() {
    if (testingPush) return;
    setTestingPush(true);
    setTestFeedback(null);

    try {
      const response = await fetch("/api/notifications/test", {
        method: "POST",
        credentials: "include",
      });

      const payload = (await response.json().catch(() => null)) as {
        ok?: boolean;
        sent?: number;
        total?: number;
        error?: string;
      } | null;

      if (!response.ok || !payload?.ok) {
        setTestFeedback({
          kind: "error",
          message:
            payload?.error || "Could not send test notification right now.",
        });
      } else {
        setTestFeedback({
          kind: "success",
          message: `Test notification sent to ${payload.sent} active ${
            payload.sent === 1 ? "device" : "devices"
          }.`,
        });
      }
    } catch {
      setTestFeedback({
        kind: "error",
        message: "Network error while sending test notification.",
      });
    } finally {
      setTestingPush(false);
    }
  }

  return (
    <form
      action={formAction}
      onSubmit={handleSaveSync}
      className="sp-panel space-y-6"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex items-center gap-2.5">
            <Bell size={18} className="text-cyan-400" aria-hidden="true" />
            <h2 className="text-lg font-semibold">Notifications &amp; Alerts</h2>
          </div>
          <p className="mt-1 text-sm text-slate-400">
            Configure background FCM push alerts and offline ICT Killzone
            reminders tuned to <span className="text-slate-200">{timezone}</span>.
          </p>
        </div>

        <span className="inline-flex items-center gap-1.5 self-start rounded-full border border-slate-700 bg-slate-900/70 px-3 py-1 text-xs text-slate-300">
          <Smartphone size={13} className="text-cyan-400" aria-hidden="true" />
          {displayedDeviceCount > 0
            ? `${displayedDeviceCount} active ${
                displayedDeviceCount === 1 ? "device" : "devices"
              }`
            : "No device registered yet"}
        </span>
      </div>

      {/* Master Switch */}
      <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/60 p-4">
        <div>
          <span className="block text-sm font-semibold text-slate-100">
            Push Notifications
          </span>
          <span className="mt-1 block text-xs text-slate-400">
            Master switch for background SmartPulse alerts delivered to your
            Android device.
          </span>
        </div>
        <input
          type="checkbox"
          name="push_enabled"
          checked={pushEnabled}
          onChange={(e) => setPushEnabled(e.target.checked)}
          className="mt-1 size-5 accent-cyan-400"
        />
      </label>

      {/* Server-pushed alert categories */}
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-slate-800/80 bg-slate-900/30 p-4">
          <div>
            <span className="block text-sm font-medium text-slate-100">
              High-Probability Setup Alerts
            </span>
            <span className="mt-1 block text-xs text-slate-400">
              Background alerts when monitored pairs shift into confirmed setups.
            </span>
          </div>
          <input
            type="checkbox"
            name="setup_alerts_enabled"
            checked={setupAlerts}
            onChange={(e) => setSetupAlerts(e.target.checked)}
            disabled={!pushEnabled}
            className="mt-1 size-4 accent-cyan-400 disabled:opacity-40"
          />
        </label>

        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-slate-800/80 bg-slate-900/30 p-4">
          <div>
            <span className="block text-sm font-medium text-slate-100">
              High-Impact News Alerts
            </span>
            <span className="mt-1 block text-xs text-slate-400">
              Heads-up before red-folder macro releases (CPI, NFP, FOMC).
            </span>
          </div>
          <input
            type="checkbox"
            name="high_impact_news_alerts"
            checked={highImpactNews}
            onChange={(e) => setHighImpactNews(e.target.checked)}
            disabled={!pushEnabled}
            className="mt-1 size-4 accent-cyan-400 disabled:opacity-40"
          />
        </label>
      </div>

      {/* Offline ICT Killzone Reminders */}
      <div className="space-y-4 rounded-xl border border-slate-800 bg-slate-950/50 p-4">
        <label className="flex cursor-pointer items-start justify-between gap-4">
          <div>
            <span className="block text-sm font-semibold text-slate-100">
              Offline ICT Killzone Reminders
            </span>
            <span className="mt-1 block text-xs text-slate-400">
              Scheduled locally on Android so session reminders fire on time even
              when your phone is completely offline.
            </span>
          </div>
          <input
            type="checkbox"
            name="killzone_alerts_enabled"
            checked={killzonesEnabled}
            onChange={(e) => setKillzonesEnabled(e.target.checked)}
            className="mt-1 size-5 accent-cyan-400"
          />
        </label>

        <div className="grid gap-3 pt-1 sm:grid-cols-3">
          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-900/50 p-3">
            <div>
              <span className="block text-xs font-semibold text-slate-200">
                London Open
              </span>
              <span className="mt-0.5 block text-[11px] text-cyan-300">
                {scheduleById.london?.formattedLocalTime} {timezone}
              </span>
              <span className="block text-[10px] text-slate-500">
                {scheduleById.london?.nyWindowLabel}
              </span>
            </div>
            <input
              type="checkbox"
              name="london_killzone"
              checked={londonKillzone}
              onChange={(e) => setLondonKillzone(e.target.checked)}
              disabled={!killzonesEnabled}
              className="mt-0.5 size-4 accent-cyan-400 disabled:opacity-40"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-900/50 p-3">
            <div>
              <span className="block text-xs font-semibold text-slate-200">
                New York Open
              </span>
              <span className="mt-0.5 block text-[11px] text-cyan-300">
                {scheduleById.ny?.formattedLocalTime} {timezone}
              </span>
              <span className="block text-[10px] text-slate-500">
                {scheduleById.ny?.nyWindowLabel}
              </span>
            </div>
            <input
              type="checkbox"
              name="ny_killzone"
              checked={nyKillzone}
              onChange={(e) => setNyKillzone(e.target.checked)}
              disabled={!killzonesEnabled}
              className="mt-0.5 size-4 accent-cyan-400 disabled:opacity-40"
            />
          </label>

          <label className="flex cursor-pointer items-start justify-between gap-3 rounded-lg border border-slate-800/80 bg-slate-900/50 p-3">
            <div>
              <span className="block text-xs font-semibold text-slate-200">
                Asian Session
              </span>
              <span className="mt-0.5 block text-[11px] text-cyan-300">
                {scheduleById.asian?.formattedLocalTime} {timezone}
              </span>
              <span className="block text-[10px] text-slate-500">
                {scheduleById.asian?.nyWindowLabel}
              </span>
            </div>
            <input
              type="checkbox"
              name="asian_killzone"
              checked={asianKillzone}
              onChange={(e) => setAsianKillzone(e.target.checked)}
              disabled={!killzonesEnabled}
              className="mt-0.5 size-4 accent-cyan-400 disabled:opacity-40"
            />
          </label>
        </div>
      </div>

      {/* Quiet Hours */}
      <div className="space-y-3 rounded-xl border border-slate-800/80 bg-slate-900/30 p-4">
        <div className="flex items-center gap-2 text-sm font-medium text-slate-200">
          <Clock size={15} className="text-slate-400" aria-hidden="true" />
          <span>Quiet Hours (optional · {timezone})</span>
        </div>
        <p className="text-xs text-slate-400">
          Suppress background push deliveries during overnight rest hours (24h
          format, e.g. 22:00 to 06:00).
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="sp-label">
            Start time
            <input
              type="time"
              name="quiet_hours_start"
              defaultValue={initialPreferences.quiet_hours_start ?? ""}
              className="sp-input"
            />
          </label>
          <label className="sp-label">
            End time
            <input
              type="time"
              name="quiet_hours_end"
              defaultValue={initialPreferences.quiet_hours_end ?? ""}
              className="sp-input"
            />
          </label>
        </div>
      </div>

      {state.error && (
        <p role="alert" className="sp-notice">
          {state.error}
        </p>
      )}
      {state.success && (
        <p role="status" className="text-sm text-emerald-300">
          {state.success}
        </p>
      )}
      {registerFeedback && (
        <p
          role={registerFeedback.kind === "error" ? "alert" : "status"}
          className={
            registerFeedback.kind === "error"
              ? "sp-notice"
              : "text-sm text-emerald-300"
          }
        >
          {registerFeedback.message}
        </p>
      )}
      {testFeedback && (
        <p
          role={testFeedback.kind === "error" ? "alert" : "status"}
          className={
            testFeedback.kind === "error"
              ? "sp-notice"
              : "text-sm text-cyan-300"
          }
        >
          {testFeedback.message}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
        <div className="flex flex-wrap items-center gap-3">
          {isNativeAndroid && (
            <button
              type="button"
              onClick={handleRegisterThisDevice}
              disabled={registeringDevice}
              className="sp-button-secondary border-cyan-500/40 text-cyan-200 hover:border-cyan-400"
            >
              {registeringDevice ? (
                <>
                  <Loader2
                    size={15}
                    className="animate-spin"
                    aria-hidden="true"
                  />
                  Registering device…
                </>
              ) : (
                <>
                  <Smartphone size={15} aria-hidden="true" />
                  Register This Device
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleSendTestPush}
            disabled={testingPush}
            className="sp-button-secondary"
          >
            {testingPush ? (
              <>
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                Sending test…
              </>
            ) : (
              <>
                <Send size={15} aria-hidden="true" />
                Send Test Notification
              </>
            )}
          </button>
        </div>

        <button type="submit" disabled={pending} className="sp-button-primary">
          {pending ? "Saving…" : "Save notification settings"}
        </button>
      </div>
    </form>
  );
}

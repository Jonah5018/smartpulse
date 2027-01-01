"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import type { NotificationPreferences } from "@/lib/notifications/preferences";
import {
  attachNativePushNotifications,
  unregisterServiceWorkersOnNative,
  type NativePushWindowLike,
} from "@/lib/native/push-notifications";
import {
  attachLocalNotificationTapHandler,
  syncOfflineKillzoneAlerts,
  type NativeLocalNotificationsWindowLike,
} from "@/lib/native/killzone-scheduler";

interface NativeNotificationsBridgeProps {
  preferences: NotificationPreferences;
  timezone: string;
}

/**
 * Bootstraps Capacitor Android FCM push registration, notification tap
 * deep-linking, and offline recurring ICT Killzone local notifications when
 * running inside the authenticated Android shell. No-op on standard web.
 */
export function NativeNotificationsBridge({
  preferences,
  timezone,
}: NativeNotificationsBridgeProps) {
  const router = useRouter();

  useEffect(() => {
    const win = window as unknown as NativePushWindowLike;
    void unregisterServiceWorkersOnNative(win);
    return attachNativePushNotifications(win, {
      enabled: preferences.push_enabled,
      onNavigate: (path) => router.push(path),
      onRegistered: () => router.refresh(),
    });
  }, [preferences.push_enabled, router]);

  useEffect(() => {
    const win = window as unknown as NativeLocalNotificationsWindowLike;
    const detachTap = attachLocalNotificationTapHandler(win, (path) =>
      router.push(path),
    );

    void syncOfflineKillzoneAlerts(
      win,
      {
        killzone_alerts_enabled: preferences.killzone_alerts_enabled,
        london_killzone: preferences.london_killzone,
        ny_killzone: preferences.ny_killzone,
        asian_killzone: preferences.asian_killzone,
      },
      timezone,
    );

    return detachTap;
  }, [
    preferences.killzone_alerts_enabled,
    preferences.london_killzone,
    preferences.ny_killzone,
    preferences.asian_killzone,
    timezone,
    router,
  ]);

  return null;
}

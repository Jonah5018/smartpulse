"use client";

import { ReactNode } from "react";
import { SessionManager } from "@/components/auth/session-manager";
import { NativeNotificationsBridge } from "@/components/native/native-notifications-bridge";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationPreferences,
} from "@/lib/notifications/preferences";

interface ProtectedProvidersProps {
  children: ReactNode;
  notificationPreferences?: NotificationPreferences;
  timezone?: string;
}

export function ProtectedProviders({
  children,
  notificationPreferences = DEFAULT_NOTIFICATION_PREFERENCES,
  timezone = "UTC",
}: ProtectedProvidersProps) {
  return (
    <>
      <SessionManager />
      <NativeNotificationsBridge
        preferences={notificationPreferences}
        timezone={timezone}
      />
      {children}
    </>
  );
}

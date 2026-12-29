"use client";

import { useEffect } from "react";
import {
  attachAndroidBackHandler,
  type CapacitorWindowLike,
} from "@/lib/native/android-back-handler";

/**
 * Wires Android hardware back-button navigation when SmartPulse runs inside
 * its Capacitor shell. Renders nothing and is a complete no-op on the web.
 */
export function AndroidBackHandler() {
  useEffect(() => {
    return attachAndroidBackHandler(
      window as unknown as CapacitorWindowLike,
    );
  }, []);

  return null;
}

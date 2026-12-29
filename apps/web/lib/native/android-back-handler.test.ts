import { describe, expect, it, vi } from "vitest";
import {
  attachAndroidBackHandler,
  handleAndroidBackPress,
  type CapacitorBackButtonEvent,
  type CapacitorWindowLike,
} from "./android-back-handler";

describe("handleAndroidBackPress", () => {
  it("closes an open dialog before navigating or exiting", () => {
    const closeTopDialog = vi.fn().mockReturnValue(true);
    const goBack = vi.fn();
    const exitApp = vi.fn();

    const action = handleAndroidBackPress(
      { canGoBack: true },
      {
        getPathname: () => "/intelligence",
        closeTopDialog,
        goBack,
        exitApp,
      },
    );

    expect(action).toBe("closed_dialog");
    expect(closeTopDialog).toHaveBeenCalledTimes(1);
    expect(goBack).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();
  });

  it("navigates back on inner routes when WebView history is available", () => {
    const goBack = vi.fn();
    const exitApp = vi.fn();

    const action = handleAndroidBackPress(
      { canGoBack: true },
      {
        getPathname: () => "/intelligence",
        closeTopDialog: () => false,
        goBack,
        exitApp,
      },
    );

    expect(action).toBe("navigated_back");
    expect(goBack).toHaveBeenCalledTimes(1);
    expect(exitApp).not.toHaveBeenCalled();
  });

  it.each(["/", "/dashboard", "/login"])(
    "exits app from root route %s even when canGoBack is true",
    (pathname) => {
      const goBack = vi.fn();
      const exitApp = vi.fn();

      const action = handleAndroidBackPress(
        { canGoBack: true },
        {
          getPathname: () => pathname,
          closeTopDialog: () => false,
          goBack,
          exitApp,
        },
      );

      expect(action).toBe("exited_app");
      expect(exitApp).toHaveBeenCalledTimes(1);
      expect(goBack).not.toHaveBeenCalled();
    },
  );

  it("exits app when WebView cannot go back", () => {
    const goBack = vi.fn();
    const exitApp = vi.fn();

    const action = handleAndroidBackPress(
      { canGoBack: false },
      {
        getPathname: () => "/markets",
        closeTopDialog: () => false,
        goBack,
        exitApp,
      },
    );

    expect(action).toBe("exited_app");
    expect(exitApp).toHaveBeenCalledTimes(1);
    expect(goBack).not.toHaveBeenCalled();
  });
});

describe("attachAndroidBackHandler", () => {
  it("is a safe no-op in regular web browsers without Capacitor", () => {
    const win: CapacitorWindowLike = {
      location: { pathname: "/dashboard" },
      history: { back: vi.fn() },
    };

    const cleanup = attachAndroidBackHandler(win);
    expect(() => cleanup()).not.toThrow();
  });

  it("registers and removes the Capacitor App backButton listener on native platforms", async () => {
    let listener: ((event: CapacitorBackButtonEvent) => void) | null = null;
    const remove = vi.fn();
    const exitApp = vi.fn();
    const back = vi.fn();
    const closeDialog = vi.fn();

    const win: CapacitorWindowLike = {
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          App: {
            addListener: (_eventName, cb) => {
              listener = cb;
              return Promise.resolve({ remove });
            },
            exitApp,
          },
        },
      },
      location: { pathname: "/markets" },
      history: { back },
      document: {
        querySelectorAll: () => [{ close: closeDialog }],
      },
    };

    const cleanup = attachAndroidBackHandler(win);
    await Promise.resolve();

    expect(listener).not.toBeNull();
    listener!({ canGoBack: true });
    expect(closeDialog).toHaveBeenCalledTimes(1);
    expect(back).not.toHaveBeenCalled();

    cleanup();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

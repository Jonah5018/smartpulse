export interface CapacitorBackButtonEvent {
  canGoBack: boolean;
}

export interface CapacitorListenerHandle {
  remove: () => Promise<void> | void;
}

export interface CapacitorAppPlugin {
  addListener: (
    eventName: "backButton",
    listenerFunc: (event: CapacitorBackButtonEvent) => void,
  ) => Promise<CapacitorListenerHandle> | CapacitorListenerHandle;
  exitApp: () => Promise<void> | void;
}

export interface CapacitorRuntime {
  isNativePlatform?: () => boolean;
  Plugins?: {
    App?: CapacitorAppPlugin;
  };
}

export interface CapacitorWindowLike {
  Capacitor?: CapacitorRuntime;
  location: { pathname: string };
  history: { back: () => void };
  document?: {
    querySelectorAll?: (selector: string) => Iterable<{
      close?: () => void;
    }>;
  };
}

export interface AndroidBackHandlerDeps {
  getPathname: () => string;
  closeTopDialog: () => boolean;
  goBack: () => void;
  exitApp: () => void;
}

export type AndroidBackAction =
  | "closed_dialog"
  | "navigated_back"
  | "exited_app";

const ROOT_APP_PATHS = new Set(["/", "/dashboard", "/login"]);

function normalizePath(pathname: string): string {
  if (!pathname || pathname === "/") {
    return "/";
  }
  return pathname.replace(/\/+$/, "") || "/";
}

/**
 * Pure decision function for Android hardware back-button presses inside a
 * Capacitor WebView.
 */
export function handleAndroidBackPress(
  event: CapacitorBackButtonEvent,
  deps: AndroidBackHandlerDeps,
): AndroidBackAction {
  if (deps.closeTopDialog()) {
    return "closed_dialog";
  }

  const currentPath = normalizePath(deps.getPathname());
  if (event.canGoBack && !ROOT_APP_PATHS.has(currentPath)) {
    deps.goBack();
    return "navigated_back";
  }

  deps.exitApp();
  return "exited_app";
}

/**
 * Attaches the Android hardware back-button listener when running inside a
 * native Capacitor shell. Safe no-op in regular web browsers.
 */
export function attachAndroidBackHandler(
  win: CapacitorWindowLike | undefined,
): () => void {
  const capacitor = win?.Capacitor;
  const appPlugin = capacitor?.Plugins?.App;

  if (!win || !capacitor?.isNativePlatform?.() || !appPlugin?.addListener) {
    return () => {};
  }

  let disposed = false;
  let resolvedHandle: CapacitorListenerHandle | null = null;

  const listenerResult = appPlugin.addListener("backButton", (event) => {
    handleAndroidBackPress(event, {
      getPathname: () => win.location.pathname,
      closeTopDialog: () => {
        const dialogs = Array.from(
          win.document?.querySelectorAll?.("dialog[open]") ?? [],
        );
        const topDialog = dialogs[dialogs.length - 1];
        if (topDialog && typeof topDialog.close === "function") {
          topDialog.close();
          return true;
        }
        return false;
      },
      goBack: () => {
        win.history.back();
      },
      exitApp: () => {
        void appPlugin.exitApp?.();
      },
    });
  });

  if (listenerResult && "then" in listenerResult) {
    void listenerResult.then((handle) => {
      if (disposed) {
        void handle.remove();
      } else {
        resolvedHandle = handle;
      }
    });
  } else if (listenerResult) {
    resolvedHandle = listenerResult;
  }

  return () => {
    disposed = true;
    if (resolvedHandle) {
      void resolvedHandle.remove();
      resolvedHandle = null;
    }
  };
}

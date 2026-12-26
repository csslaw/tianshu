import type { AppRouter } from "./router";

// The Android shell owns this one loopback WebView. Keep the router, sockets and drafts alive.
export function installPocketNavigation(router: AppRouter) {
  if (location.hostname !== "127.0.0.1" || !/Android/i.test(navigator.userAgent)) return;
  Object.assign(window, {
    __pocketNavigate(path: string) {
      if (
        typeof path !== "string" ||
        !/^\/(?!\/)/.test(path) ||
        /[?#\\\s]|%(?:2f|5c|00)/i.test(path)
      )
        return false;
      const target = new URL(path, location.origin);
      if (
        target.origin !== location.origin ||
        target.pathname !== path ||
        /^\/(api|pocket|auth|ws|assets)(\/|$)/.test(path)
      )
        return false;
      if (!router.state.matches.length || router.state.status === "pending") return false;
      void router.navigate({ href: path, replace: true }).catch(() => location.replace(path));
      return true;
    },
  });
}

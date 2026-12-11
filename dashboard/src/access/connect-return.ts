// This function also runs in the device sign-in page's inline script.
export function connectReturn(target: string | null, origin: string): string | null {
  if (!target || target.length > 16_384) return null;
  if (!/^\/oauth\/authorize(?:\?|$)/.test(target) || /[\\#\x00-\x1f\x7f-\x9f]/.test(target)) {
    return null;
  }
  try {
    const url = new URL(target, origin);
    return url.origin === origin && url.pathname === "/oauth/authorize" ? target : null;
  } catch {
    return null;
  }
}

export const dashboardHint = "Use an HTTPS dashboard URL without credentials. HTTP is allowed only on localhost, 127.0.0.1 or [::1].";

export function dashboardOrigin(input: string, allowPath = true): string {
  const url = URL.parse(input);
  if (!url || url.username || url.password) throw new Error(dashboardHint);
  if (!allowPath && (url.search || url.hash || url.pathname !== "/")) throw new Error(dashboardHint);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error(dashboardHint);
  return url.origin;
}

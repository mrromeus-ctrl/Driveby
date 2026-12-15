/** Where to go after logging in: only paths on this store, never the dashboard. */
export function nextPath(value: string | string[] | undefined): string {
  const next = typeof value === "string" ? value : "";
  return /^\/(?!\/)[\w\-/?=&.]*$/.test(next) && !next.startsWith("/admin") ? next : "/account";
}

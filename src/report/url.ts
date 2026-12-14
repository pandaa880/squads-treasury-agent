/** The one place a report URL is judged safe to link: https with a host, nothing else. */
export function safeHttpsUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && u.hostname !== "";
  } catch {
    return false;
  }
}

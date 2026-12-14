/**
 * Escape every string from the report: `& < > " '`, and drop format characters (bidi overrides,
 * zero-width) that could visually reorder text. Call on any untrusted value.
 */
export function esc(value: string): string {
  return value
    .replace(/\p{Cf}|(?![\n\t])\p{Cc}/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

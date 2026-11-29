export const escapeICS = (s: string) =>
  s
    .replace(/\\/g, "\\\\")
    .replace(/\r\n?|\n/g, "\\n")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,");
export function foldLine(s: string) {
  let lines = "",
    part = "",
    bytes = 0;
  for (const c of s) {
    const n = new TextEncoder().encode(c).length;
    if (bytes + n > 75) {
      lines += part + "\r\n";
      part = " ";
      bytes = 1;
    }
    part += c;
    bytes += n;
  }
  return lines + part;
}

export const icsInstant = (at: Date) => at.toISOString().replace(/[-:]|\.\d{3}/g, "");

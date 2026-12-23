const namePattern = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
export const reservedNames = ["www", "mail", "beam", "api", "admin", "smtp", "mx", "ftp"];

export function nameProblem(name: string): "format" | "reserved" | null {
  if (!namePattern.test(name)) return "format";
  return reservedNames.includes(name) ? "reserved" : null;
}

export function tunnelName(hostname: string, domain: string): string | null {
  const host = hostname.replace(/\.+$/, "");
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return null;
  return host.slice(0, -suffix.length);
}

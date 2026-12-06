const namePattern = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;
const reserved = new Set(["www", "mail", "beam", "api", "admin", "smtp", "mx", "ftp"]);

export function validName(name: string): boolean {
  return namePattern.test(name) && !reserved.has(name);
}

export function tunnelName(hostname: string, domain: string): string | null {
  const host = hostname.replace(/\.+$/, "");
  const suffix = `.${domain}`;
  if (!host.endsWith(suffix)) return null;
  return host.slice(0, -suffix.length);
}

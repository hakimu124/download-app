export function isPrivateHostname(hostname) {
  const host = (hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (!host) return true;
  if (host === "localhost" || host.endsWith(".local") || host === "0.0.0.0") return true;
  if (host === "::1" || host.startsWith("fe80:") || host.startsWith("fc00:") || host.startsWith("fd00:")) {
    return true;
  }
  const ipv4Match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (ipv4Match) {
    const [, a, b] = ipv4Match.map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
  }
  return false;
}

export function validateMediaUrl(raw) {
  if (typeof raw !== "string" || !raw.trim()) {
    return { valid: false, reason: "Paste a video or audio link first." };
  }
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    return { valid: false, reason: "Enter a valid http:// or https:// URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, reason: "Only http:// and https:// links are supported." };
  }
  if (isPrivateHostname(parsed.hostname)) {
    return { valid: false, reason: "Local and private network addresses are blocked for security." };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: "Links with embedded credentials are not allowed." };
  }
  return { valid: true, url: parsed.href, hostname: parsed.hostname };
}

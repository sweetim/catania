import type { Invitation } from "./types";

const MINIMUM_LOCAL_PORT = 1024;
const MAXIMUM_LOCAL_PORT = 65535;

export type LocalEndpoint = {
  host: string;
  port: number;
  endpoint: string;
};

/** Validates a private LAN or loopback IPv4 `host:port` endpoint for offline hotspot multiplayer. */
export function parsePrivateIpv4Endpoint(value: string): LocalEndpoint | null {
  const separatorIndex = value.lastIndexOf(":");
  if (separatorIndex <= 0 || separatorIndex === value.length - 1) return null;
  const host = value.slice(0, separatorIndex);
  const portText = value.slice(separatorIndex + 1);
  if (!/^[0-9]+$/.test(portText)) return null;
  if (portText.length > 1 && portText.startsWith("0")) return null;
  const port = Number(portText);
  if (!Number.isSafeInteger(port) || port < MINIMUM_LOCAL_PORT || port > MAXIMUM_LOCAL_PORT) return null;

  const parts = host.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^[0-9]+$/.test(part) || part.length > 3) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    octets.push(octet);
  }
  const first = octets[0]!;
  const second = octets[1]!;
  const third = octets[2]!;
  const fourth = octets[3]!;
  const isPrivate =
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 169 && second === 254) ||
    (first === 127 && second === 0 && third === 0 && fourth === 1);
  if (!isPrivate) return null;
  return { host, port, endpoint: `${host}:${port}` };
}

/** Builds an offline hotspot invitation URL pointing directly at the host app's local HTTP/WebSocket server. */
export function buildLocalInvitationUrl(endpoint: string, hostId: string, secret: string): string {
  return `http://${endpoint}/?multiplayer=1#host=${encodeURIComponent(hostId)}&secret=${encodeURIComponent(secret)}&local=${encodeURIComponent(endpoint)}`;
}

/** Parses a Catania invitation link (`?multiplayer=1#host=...&secret=...(&local=...)`); returns null for anything else. */
export function parseInvitationUrl(text: string): (Invitation & { url: URL }) | null {
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!url.searchParams.has("multiplayer")) return null;
  const parameters = new URLSearchParams(url.hash.slice(1));
  const hostId = parameters.get("host");
  const secret = parameters.get("secret");
  if (!hostId || !secret) return null;

  const rawLocal = parameters.get("local");
  let localServer: string | undefined;
  if (rawLocal !== null) {
    const parsedLocal = parsePrivateIpv4Endpoint(rawLocal);
    if (!parsedLocal) return null;
    if (url.protocol === "http:") {
      const originEndpoint = parsePrivateIpv4Endpoint(url.host);
      if (!originEndpoint || originEndpoint.endpoint !== parsedLocal.endpoint) return null;
    }
    localServer = parsedLocal.endpoint;
  }
  return { hostId, secret, ...(localServer ? { localServer } : {}), url };
}

import dns from "node:dns/promises";
import net from "node:net";

/** True for loopback, private, link-local and other non-public addresses (IPv4 and IPv6). */
export function isPrivateAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v.startsWith("::ffff:")) return isPrivateAddress(v.slice(7));
  return v === "::1" || v === "::" || v.startsWith("fc") || v.startsWith("fd") || v.startsWith("fe80");
}

/** Refuse URLs that point inside the network unless the admin allowed it. Resolves the name so a public name cannot hide a private address. */
export async function assertPublicUrl(raw: string, allowPrivate: boolean): Promise<URL> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error("That is not a valid address."); }
  if (!/^https?:$/.test(url.protocol)) throw new Error("Only http and https addresses are allowed.");
  if (allowPrivate) return url;
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true }).catch(() => [])).map((a) => a.address);
  if (!addrs.length) throw new Error("The address could not be resolved.");
  if (addrs.some(isPrivateAddress)) throw new Error("That address points inside a private network. Turn on \"Allow webhooks to private addresses\" in Settings if you really mean it.");
  return url;
}

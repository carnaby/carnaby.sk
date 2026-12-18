import { isIP } from 'node:net';

/** IPv4 ranges the server never fetches from: "this" network, private, CGNAT, loopback, link-local
 * (incl. cloud metadata 169.254.169.254), IETF/documentation, 6to4 relay anycast, benchmarking, multicast and reserved. */
const BLOCKED_V4: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 3],
];

function v4ToInt(ip: string): number | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    n = n * 256 + value;
  }
  return n;
}

function isPublicV4(n: number): boolean {
  return !BLOCKED_V4.some(([base, bits]) => {
    const size = 2 ** (32 - bits);
    return Math.floor(n / size) === Math.floor(v4ToInt(base)! / size);
  });
}

/** Eight 16-bit groups; the input was already validated by `net.isIP`. */
function v6Groups(address: string): number[] | null {
  let s = address.toLowerCase();
  const v4Tail = /(\d{1,3}(?:\.\d{1,3}){3})$/.exec(s);
  if (v4Tail) {
    const n = v4ToInt(v4Tail[1]!);
    if (n === null) return null;
    s = `${s.slice(0, v4Tail.index)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array<string>(fill).fill('0'), ...tail].map((g) => parseInt(g, 16));
  return groups.length === 8 && groups.every((g) => g >= 0 && g <= 0xffff) ? groups : null;
}

/** True only for a globally routable unicast address. Anything else -- including garbage -- is false,
 * so callers can use it as an allowlist check before connecting. */
export function isPublicAddress(ip: string): boolean {
  // A zone id (`fe80::1%eth0`) names an interface, which only non-global addresses need. Brackets come in pairs
  // around an IPv6 literal, as in a URL host.
  if (ip.includes('%')) return false;
  const bracketed = ip.startsWith('[') && ip.endsWith(']');
  const address = bracketed ? ip.slice(1, -1) : ip;
  const family = isIP(address);
  if (family === 4 && !bracketed) return isPublicV4(v4ToInt(address)!);
  if (family !== 6) return false;
  const g = v6Groups(address);
  if (!g) return false;
  // Forms that carry an IPv4 address reach that address, so they are as public as it is.
  const embeddedV4 = g[6]! * 65536 + g[7]!;
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isPublicV4(embeddedV4); // mapped ::ffff:a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return isPublicV4(embeddedV4); // NAT64
  // 6to4 2002::/16 is refused whatever IPv4 it carries: that IPv4 is the router, the address is a host behind it.
  if (g[0] === 0x2002) return false;
  // Everything outside global unicast 2000::/3 is special-purpose or unallocated: ::/96 (incl. ::, ::1 and the
  // deprecated IPv4-compatible form), SIIT ::ffff:0:0:0/96, local NAT64 64:ff9b:1::/48, discard 100::/64,
  // SRv6 5f00::/16, unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8.
  if ((g[0]! & 0xe000) !== 0x2000) return false;
  if (g[0] === 0x2001 && g[1]! < 0x0200) return false; // IETF protocol assignments 2001::/23, incl. Teredo 2001::/32
  if (g[0] === 0x2001 && g[1] === 0x0db8) return false; // documentation 2001:db8::/32
  if (g[0] === 0x3fff && g[1]! < 0x1000) return false; // documentation 3fff::/20
  return true;
}

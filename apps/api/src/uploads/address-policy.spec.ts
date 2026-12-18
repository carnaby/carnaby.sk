import { describe, expect, it } from 'vitest';
import { isPublicAddress } from './address-policy';

describe('isPublicAddress', () => {
  it.each([
    '127.0.0.1', '127.255.0.9', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.0.10', '169.254.169.254',
    '100.64.0.1', '0.0.0.0', '192.0.2.10', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '[::1]', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:192.168.0.20', '::127.0.0.1', '64:ff9b::a00:1', '2002:c0a8:101::1',
    'not-an-ip', '', '1.2.3', '999.1.1.1',
  ])('blocks %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    // IPv4-translated (SIIT) and IPv4-compatible forms, also with a public IPv4 inside
    '::ffff:0:7f00:1', '::ffff:0:a00:1', '::ffff:0:808:808', '::8.8.8.8', '::808:808',
    // local-use NAT64, discard-only, site-local, SRv6 SIDs, unallocated space outside 2000::/3
    '64:ff9b:1::a00:1', '100::1', 'fec0::1', 'feff::1', '5f00::1', '4000::1', 'e000::1', '1::1',
    // IETF protocol assignments incl. Teredo (2001::/23), documentation 3fff::/20, 6to4 relay anycast
    '2001::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:10::1', '2001:1ff:ffff::1', '3fff::1', '3fff:fff::1',
    '192.88.99.0', '192.88.99.1', '192.88.99.255', '::ffff:192.88.99.1', '64:ff9b::c058:6301',
    // 6to4 leads into the network behind the router whose IPv4 it carries, so it is blocked whatever that IPv4 is
    '2002:808:808::1', '2002:808:808:1::1', '2002:c058:6301::1', '2002:7f00:1::',
    // NAT64 and mapped forms need zero middle groups, also with a public IPv4 inside
    '64:ff9b:1::808:808', '64:ff9b::1:808:808', '0:1::ffff:808:808',
    // range edges
    '1fff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', '2001:1ff:ffff:ffff:ffff:ffff:ffff:ffff', '3fff:fff:ffff:ffff:ffff:ffff:ffff:ffff',
    // spellings: upper case, leading zeros, IPv4 tail
    '::FFFF:127.0.0.1', '0000:0000:0000:0000:0000:ffff:127.0.0.1', '0064:ff9b::7f00:1', '64:ff9b::127.0.0.1',
    '::ffff:0:127.0.0.1', 'FE80::1', '0:0:0:0:0:FFFF:7F00:0001',
  ])('blocks special-purpose range %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each([
    // a zone id names an interface, not a global address; brackets belong in pairs around IPv6 only
    '2606:4700::1111%lo', 'fe80::1%25eth0', '8.8.8.8%eth0', '2001:4860:4860::8888%', '[8.8.8.8]', '[8.8.8.8',
    '2606:4700::1111]', '[2606:4700::1111',
  ])('blocks malformed input %s', (ip) => {
    expect(isPublicAddress(ip)).toBe(false);
  });

  it.each(['1.1.1.1', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2a00:1450:4001:82a::200e', '::ffff:8.8.8.8', '[2606:4700::1111]',
    '2001:200::1', '3fff:1000::1', '64:ff9b::808:808', '0064:ff9b::808:808', '2c0f:fb50::1', '2000::1',
    '192.88.98.255', '192.88.100.0', '2A00:1450:4001:82A::200E', '2001:db9::1'])(
    'allows %s',
    (ip) => {
      expect(isPublicAddress(ip)).toBe(true);
    },
  );
});

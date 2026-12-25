import { checkUrl, parsePrivateHosts } from '@carnaby/safe-fetch';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import zlib from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { download } from './download';
import { BlockedUrlError, ResponseTooLargeError, UpstreamNotFoundError, UpstreamUnavailableError } from './errors';

/** Opens the local test server (plain http, any port) and nothing else. */
const LOCAL = parsePrivateHosts('127.0.0.1');

let base = '';
let server: http.Server;
let loopHits = 0;
let userAgent: string | undefined;
let endlessClosed: Promise<void> = Promise.resolve();
const timers: NodeJS.Timeout[] = [];
const zeros = Buffer.alloc(32 * 1024 * 1024);
const brBomb = zlib.brotliCompressSync(zeros);
const gzipBomb = zlib.gzipSync(zeros);

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const path = req.url ?? '/';
    if (path === '/ok') {
      userAgent = req.headers['user-agent'];
      return res.writeHead(200, { 'content-type': 'text/plain' }).end(`hello ${req.headers.accept}`);
    }
    if (path === '/redirect') return res.writeHead(302, { location: '/ok' }).end();
    if (path === '/loop') {
      loopHits++;
      return res.writeHead(302, { location: '/loop' }).end();
    }
    if (path === '/bomb-br') return res.writeHead(200, { 'content-encoding': 'br' }).end(brBomb);
    if (path === '/bomb-gzip') return res.writeHead(200, { 'content-encoding': 'gzip' }).end(gzipBomb);
    if (path === '/trickle' || path === '/trickle-500') {
      res.writeHead(path === '/trickle' ? 200 : 500);
      timers.push(setInterval(() => res.write('z'), 50));
      return;
    }
    if (path === '/endless') {
      res.writeHead(200, { 'content-type': 'text/html' });
      endlessClosed = new Promise<void>((resolve) => req.socket.on('close', () => resolve()));
      timers.push(setInterval(() => res.write('e'.repeat(600)), 10));
      return;
    }
    if (path === '/to-private') return res.writeHead(301, { location: 'http://10.0.0.1/secret' }).end();
    if (path === '/bad-location') return res.writeHead(302, { location: 'http://[' }).end();
    if (path === '/deflate') return res.writeHead(200, { 'content-encoding': 'deflate' }).end(zlib.deflateSync('x'));
    if (path === '/missing') return res.writeHead(404).end();
    if (path === '/gone') return res.writeHead(410).end();
    if (path === '/boom') return res.writeHead(500).end();
    if (path === '/big-declared') return res.writeHead(200, { 'content-length': '5000' }).end('x'.repeat(5000));
    if (path === '/big-chunked') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      for (let i = 0; i < 10; i++) res.write('y'.repeat(500));
      return res.end();
    }
    if (path === '/gzip') {
      return res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' }).end(zlib.gzipSync('<p>zipped</p>'));
    }
    if (path === '/hang') return; // never answers
    res.writeHead(400).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  timers.forEach(clearInterval);
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

describe('download from a local test server', () => {
  it('returns body, content type and final url, and says who asks', async () => {
    const res = await download(`${base}/ok`, { maxBytes: 1000, accept: 'text/html', privateHosts: LOCAL });
    expect(res.body.toString()).toBe('hello text/html');
    expect(res.contentType).toBe('text/plain');
    expect(res.url.pathname).toBe('/ok');
    expect(userAgent).toContain('carnaby.sk link preview');
  });

  it('follows a relative redirect and reports the final url', async () => {
    const res = await download(`${base}/redirect`, { maxBytes: 1000, privateHosts: LOCAL });
    expect(res.url.pathname).toBe('/ok');
  });

  it('stops after 3 redirects', async () => {
    loopHits = 0;
    await expect(download(`${base}/loop`, { maxBytes: 1000, privateHosts: LOCAL })).rejects.toBeInstanceOf(BlockedUrlError);
    expect(loopHits).toBe(4); // the first request plus 3 redirects
  });

  it('re-checks every redirect target', async () => {
    const result = download(`${base}/to-private`, { maxBytes: 1000, privateHosts: LOCAL });
    await expect(result).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(result).rejects.toThrow('10.0.0.1');
  });

  it.each(['/missing', '/gone'])('maps %s to UpstreamNotFoundError', async (path) => {
    await expect(download(`${base}${path}`, { maxBytes: 1000, privateHosts: LOCAL })).rejects.toBeInstanceOf(UpstreamNotFoundError);
  });

  it('maps 500 to UpstreamUnavailableError with the status', async () => {
    const result = download(`${base}/boom`, { maxBytes: 1000, privateHosts: LOCAL });
    await expect(result).rejects.toBeInstanceOf(UpstreamUnavailableError);
    await expect(result).rejects.toThrow('500');
  });

  it.each(['/big-declared', '/big-chunked', '/bomb-br', '/bomb-gzip'])('refuses the body of %s over the cap', async (path) => {
    await expect(download(`${base}${path}`, { maxBytes: 1000, privateHosts: LOCAL })).rejects.toBeInstanceOf(ResponseTooLargeError);
  });

  it.each(['/big-declared', '/big-chunked', '/bomb-br', '/bomb-gzip'])('keeps only the start of %s when asked to truncate', async (path) => {
    const res = await download(`${base}${path}`, { maxBytes: 1000, truncate: true, privateHosts: LOCAL });
    expect(res.body.length).toBe(1000);
  });

  it.each([true, false])('closes the connection at the cap (truncate: %s)', async (truncate) => {
    const result = download(`${base}/endless`, { maxBytes: 1000, truncate, privateHosts: LOCAL });
    if (truncate) expect((await result).body.length).toBe(1000);
    else await expect(result).rejects.toBeInstanceOf(ResponseTooLargeError);
    await expect(
      Promise.race([endlessClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('socket still open')), 500))]),
    ).resolves.toBeUndefined();
  });

  it('refuses a redirect to an address that does not parse', async () => {
    await expect(download(`${base}/bad-location`, { maxBytes: 1000, privateHosts: LOCAL })).rejects.toBeInstanceOf(BlockedUrlError);
  });

  it('refuses deflate, which the package can not decode within the cap', async () => {
    await expect(download(`${base}/deflate`, { maxBytes: 1000, privateHosts: LOCAL })).rejects.toThrow('unsupported_encoding');
  });

  it('decodes gzip', async () => {
    const res = await download(`${base}/gzip`, { maxBytes: 1000, privateHosts: LOCAL });
    expect(res.body.toString()).toBe('<p>zipped</p>');
  });

  it.each([
    ['/hang', false],
    ['/trickle', false],
    ['/trickle', true],
    ['/trickle-500', false],
  ])('gives up on %s at the deadline (truncate: %s)', async (path, truncate) => {
    const started = performance.now();
    await expect(
      download(`${base}${path}`, { maxBytes: 100_000, truncate, timeoutMs: 200, privateHosts: LOCAL }),
    ).rejects.toBeInstanceOf(UpstreamUnavailableError);
    expect(performance.now() - started).toBeLessThan(2000);
  });
});

/** The address rules live in the package; these cases pin what production relies on, so an upgrade can't loosen them unseen. */
describe('download with the default (production) rules', () => {
  it.each([
    'https://127.0.0.1/', 'https://2130706433/', 'https://10.0.0.1/', 'https://172.16.0.1/', 'https://192.168.1.41/',
    'https://100.64.0.1/', 'https://169.254.169.254/latest/meta-data/', 'https://0.0.0.0/', 'https://192.88.99.1/', 'https://224.0.0.1/',
    'https://[::]/', 'https://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:0:7f00:1]/', 'https://[::7f00:1]/',
    'https://[64:ff9b::a00:1]/', 'https://[64:ff9b:1::a00:1]/', 'https://[2002:a00:1::]/', 'https://[2001::1]/', 'https://[2001:db8::1]/',
    'https://[3fff::1]/', 'https://[5f00::1]/', 'https://[4000::1]/', 'https://[fc00::1]/', 'https://[fe80::1]/', 'https://[fec0::1]/', 'https://[ff02::1]/', 'https://[100::1]/',
    // a public IPv4 inside does not make these forms public
    'https://[2002:808:808:1::1]/', 'https://[64:ff9b::808:808]/', 'https://[64:ff9b:1::808:808]/', 'https://[::ffff:0:808:808]/', 'https://[::808:808]/',
    'https://example.com:8443/', 'http://example.com/', 'ftp://example.com/', 'file:///etc/passwd', 'https://user:pw@example.com/', 'not a url',
  ])('blocks %s before connecting', async (url) => {
    await expect(download(url, { maxBytes: 1000 })).rejects.toBeInstanceOf(BlockedUrlError);
  });

  it.each([
    'https://example.com/', 'https://1.1.1.1/', 'https://172.32.0.1/', 'https://100.128.0.1/', 'https://192.88.100.0/',
    'https://[2606:4700::1111]/', 'https://[2001:200::1]/', 'https://[2a00:1450:4001:82a::200e]/', 'https://[::ffff:8.8.8.8]/',
  ])('leaves %s open (checked without a request)', (url) => {
    expect(checkUrl(url, null).ok).toBe(true);
  });

  it.each(['http://example.com/', 'https://example.com:8443/'])('says what is allowed instead of %s', async (url) => {
    const result = download(url, { maxBytes: 1000 });
    await expect(result).rejects.toThrow('only https URLs on the default port are allowed');
    await expect(result).rejects.toThrow('example.com');
  });

  it('blocks a hostname that resolves to loopback', async () => {
    const result = download('https://localhost/', { maxBytes: 1000 });
    await expect(result).rejects.toBeInstanceOf(BlockedUrlError);
    await expect(result).rejects.toThrow('localhost');
  });

  it('does not open the local test server without the allowlist', async () => {
    await expect(download(`${base}/ok`, { maxBytes: 1000 })).rejects.toBeInstanceOf(BlockedUrlError);
  });

  it('reports a host that does not exist as unavailable, not as refused', async () => {
    const result = download('https://no-such-host.invalid/', { maxBytes: 1000 });
    await expect(result).rejects.toBeInstanceOf(UpstreamUnavailableError);
    await expect(result).rejects.toThrow('no-such-host.invalid');
  });
});

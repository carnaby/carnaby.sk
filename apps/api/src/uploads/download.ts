import { safeFetch, SafeFetchError, type PrivateHosts, type SafeFetchErrorCode } from '@carnaby/safe-fetch';

import { BlockedUrlError, ResponseTooLargeError, UpstreamNotFoundError, UpstreamUnavailableError } from './errors';

export interface DownloadOptions {
  /** Counts decoded bytes, so a small compressed body can't grow past it. */
  maxBytes: number;
  /** true: stop reading at `maxBytes` and return what arrived. false (default): throw ResponseTooLargeError. */
  truncate?: boolean;
  accept?: string;
  /** For the whole call, redirects and body included. Default 10 s. */
  timeoutMs?: number;
  /** Private hosts this download may reach. Production leaves it out: public addresses over https only.
   * Tests open their local server with `parsePrivateHosts('127.0.0.1')`. */
  privateHosts?: PrivateHosts | null;
}

export interface Download {
  /** Final URL after redirects. */
  url: URL;
  contentType: string;
  body: Buffer;
}

const USER_AGENT = 'Mozilla/5.0 (compatible; carnaby.sk link preview; +https://carnaby.sk)';

/** Refused addresses, bodies over the cap, and failures of the other side or the network. A record, so a code that a
 * new version of the package adds fails the type check until it gets a place here. */
const ERROR_CLASSES: Record<SafeFetchErrorCode, new (message: string) => Error> = {
  invalid_url: BlockedUrlError,
  plain_http_not_allowed: BlockedUrlError,
  port_not_allowed: BlockedUrlError,
  blocked_address: BlockedUrlError,
  redirect_rejected: BlockedUrlError,
  too_many_redirects: BlockedUrlError,
  too_large: ResponseTooLargeError,
  timeout: UpstreamUnavailableError,
  aborted: UpstreamUnavailableError,
  connect_failed: UpstreamUnavailableError,
  connection_lost: UpstreamUnavailableError,
  unsupported_encoding: UpstreamUnavailableError,
  failed: UpstreamUnavailableError,
};

/** The package words these two for callers with a list of private hosts, which we don't have. */
const HTTPS_ONLY: ReadonlySet<SafeFetchErrorCode> = new Set<SafeFetchErrorCode>(['plain_http_not_allowed', 'port_not_allowed']);

/** `lastHost` is the host of the last request: it can differ from the link's own (a redirect, an image on a CDN).
 * Only hosts go into messages, because the rest of a link can carry a token. */
function asDownloadError(error: unknown, lastHost: string | undefined): unknown {
  if (!(error instanceof SafeFetchError)) return error;
  const text = HTTPS_ONLY.has(error.code) ? 'only https URLs on the default port are allowed' : error.message;
  const details = [error.code, error.host ?? lastHost].filter(Boolean).join(', ');
  return new ERROR_CLASSES[error.code](`${text} (${details})`);
}

/** The first `limit` bytes; cancelling the rest closes the connection (over HTTP/2 only its stream). */
async function readStart(body: ReadableStream<Uint8Array> | null, limit: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  const reader = body?.getReader();
  try {
    for (let room = limit; reader && room > 0; ) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value.subarray(0, room));
      room -= value.byteLength;
    }
  } finally {
    await reader?.cancel();
  }
  return Buffer.concat(chunks);
}

/**
 * GET for URLs that come from users (MCP, admin editor). `@carnaby/safe-fetch` guards the address: https on port 443,
 * public IPs only (checked in the connection's own DNS lookup), at most 3 redirects, each one checked again.
 */
export async function download(rawUrl: string, options: DownloadOptions): Promise<Download> {
  let url: URL | undefined;
  try {
    const response = await safeFetch(
      rawUrl,
      { headers: { accept: options.accept ?? '*/*' } },
      {
        privateHosts: options.privateHosts ?? null,
        limits: 'streaming',
        // Not when truncating: a page that declares more than the cap would be refused instead of cut.
        maxBytes: options.truncate ? undefined : options.maxBytes,
        timeoutMs: options.timeoutMs ?? 10_000,
        userAgent: USER_AGENT,
        beforeHop: async (hop) => {
          url = hop;
        },
      },
    );
    if (!response.ok) {
      const details = `status ${response.status}, ${url?.host}`;
      if (response.status === 404 || response.status === 410) throw new UpstreamNotFoundError(`not found (${details})`);
      throw new UpstreamUnavailableError(`the server answered with an error (${details})`);
    }
    const body = options.truncate ? await readStart(response.body, options.maxBytes) : Buffer.from(await response.arrayBuffer());
    return { url: url ?? new URL(rawUrl), contentType: response.headers.get('content-type') ?? '', body };
  } catch (error) {
    throw asDownloadError(error, url?.host);
  }
}

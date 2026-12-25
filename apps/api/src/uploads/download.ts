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

/** The address itself was refused; every other code is a failure of the other side or of the network. */
const REFUSED: ReadonlySet<SafeFetchErrorCode> = new Set<SafeFetchErrorCode>([
  'invalid_url', 'plain_http_not_allowed', 'port_not_allowed', 'blocked_address', 'redirect_rejected', 'too_many_redirects',
]);

function asDownloadError(error: unknown): unknown {
  if (!(error instanceof SafeFetchError)) return error;
  const message = `${error.message} (${error.host ? `${error.code}, ${error.host}` : error.code})`;
  if (error.code === 'too_large') return new ResponseTooLargeError(message);
  return REFUSED.has(error.code) ? new BlockedUrlError(message) : new UpstreamUnavailableError(message);
}

/** The first `limit` bytes; cancelling the rest closes the connection. */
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
    if (response.status === 404 || response.status === 410) throw new UpstreamNotFoundError(`not found (status ${response.status})`);
    if (!response.ok) throw new UpstreamUnavailableError(`download failed with status ${response.status}`);
    const body = options.truncate ? await readStart(response.body, options.maxBytes) : Buffer.from(await response.arrayBuffer());
    return { url: url ?? new URL(rawUrl), contentType: response.headers.get('content-type') ?? '', body };
  } catch (error) {
    throw asDownloadError(error);
  }
}

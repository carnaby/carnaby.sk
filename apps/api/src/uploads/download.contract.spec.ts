import { SAFE_FETCH_ERROR_CODES, safeFetch, SafeFetchError, type SafeFetchErrorCode } from '@carnaby/safe-fetch';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { download } from './download';
import { BlockedUrlError, ResponseTooLargeError, UpstreamUnavailableError } from './errors';

vi.mock('@carnaby/safe-fetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@carnaby/safe-fetch')>()),
  safeFetch: vi.fn(),
}));

const mocked = vi.mocked(safeFetch);

beforeEach(() => {
  mocked.mockReset();
});

describe('what download asks the package for', () => {
  it('sends the production limits when the caller gives only the cap', async () => {
    mocked.mockResolvedValue(new Response('ok'));
    await download('https://a.sk/', { maxBytes: 1000 });
    expect(mocked.mock.calls[0]?.[2]).toMatchObject({ privateHosts: null, limits: 'streaming', maxBytes: 1000, timeoutMs: 10_000 });
  });

  it('keeps the time limit but drops the cap when truncating, so a long page is cut and not refused', async () => {
    mocked.mockResolvedValue(new Response('ok'));
    await download('https://a.sk/', { maxBytes: 1000, truncate: true });
    expect(mocked.mock.calls[0]?.[2]).toMatchObject({ privateHosts: null, limits: 'streaming', timeoutMs: 10_000 });
    expect(mocked.mock.calls[0]?.[2].maxBytes).toBeUndefined();
  });
});

describe('how download reports the errors of the package', () => {
  const refused: SafeFetchErrorCode[] = [
    'invalid_url', 'plain_http_not_allowed', 'port_not_allowed', 'blocked_address', 'redirect_rejected', 'too_many_redirects',
  ];

  it.each([...SAFE_FETCH_ERROR_CODES])('%s', async (code) => {
    const expected = code === 'too_large' ? ResponseTooLargeError : refused.includes(code) ? BlockedUrlError : UpstreamUnavailableError;
    mocked.mockRejectedValue(new SafeFetchError(code, 'why', { hop: 0, phase: 'url' }));
    const result = download('https://a.sk/', { maxBytes: 1000 });
    await expect(result).rejects.toBeInstanceOf(expected);
    await expect(result).rejects.toThrow(code);
  });
});

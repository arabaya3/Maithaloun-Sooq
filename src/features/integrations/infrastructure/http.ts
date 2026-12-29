import "server-only";

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export class ConnectorApiError extends Error {
  constructor(
    readonly code: string,
    readonly status: number | null = null,
  ) {
    super(code);
    this.name = "ConnectorApiError";
  }
}

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;

/** JSON request with a timeout; errors carry a short code only, never the response body. */
export async function requestJson<T = Record<string, unknown>>(
  fetcher: FetchLike,
  url: string,
  init: RequestInit & { errorCode: string },
): Promise<T> {
  const { errorCode, ...rest } = init;
  const response = await fetcher(url, {
    ...rest,
    signal: rest.signal ?? AbortSignal.timeout(15_000),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ConnectorApiError(errorCode, response.status);
  return (body ?? {}) as T;
}

/** Downloads a file with a byte cap, so a huge or endless response cannot fill memory. */
export async function downloadBytes(
  fetcher: FetchLike,
  url: string,
  init: RequestInit = {},
  maxBytes = MAX_ATTACHMENT_BYTES,
): Promise<{ bytes: Buffer; mimeType: string }> {
  const response = await fetcher(url, {
    ...init,
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) {
    throw new ConnectorApiError("DOWNLOAD_FAILED", response.status);
  }
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ConnectorApiError("FILE_TOO_LARGE");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new ConnectorApiError("FILE_TOO_LARGE");
    }
    chunks.push(Buffer.from(value));
  }
  return {
    bytes: Buffer.concat(chunks),
    mimeType:
      response.headers.get("content-type") ?? "application/octet-stream",
  };
}

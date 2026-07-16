export class ApiKeyPool {
  private index = 0;

  constructor(readonly keys: readonly string[]) {}

  static fromEnvironment(value = process.env.FIRECRAWL_API_KEYS):
    | ApiKeyPool
    | undefined {
    const keys = [...new Set((value ?? '').split(/[\s,]+/).filter(Boolean))];
    return keys.length > 0 ? new ApiKeyPool(keys) : undefined;
  }

  next(): string {
    const key = this.keys[this.index % this.keys.length];
    this.index += 1;
    return key;
  }

  nextCycle(): readonly string[] {
    const start = this.index % this.keys.length;
    this.index += 1;
    return this.keys.map((_, offset) =>
      this.keys[(start + offset) % this.keys.length]
    );
  }
}

function getStatus(error: unknown): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  if ('status' in error && (typeof error.status === 'number' || typeof error.status === 'string')) {
    const status = Number(error.status);
    return Number.isInteger(status) ? status : undefined;
  }
  if (
    'response' in error &&
    error.response &&
    typeof error.response === 'object' &&
    'status' in error.response &&
    (typeof error.response.status === 'number' || typeof error.response.status === 'string')
  ) {
    const status = Number(error.response.status);
    return Number.isInteger(status) ? status : undefined;
  }
  if ('message' in error && typeof error.message === 'string') {
    const match = error.message.match(/(?:status(?: code)?|HTTP)\s+(\d{3})/i);
    return match ? Number(match[1]) : undefined;
  }
  return undefined;
}

export function isRetryableFirecrawlError(error: unknown): boolean {
  const status = getStatus(error);
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  if (status !== undefined) return false;

  return (
    !error ||
    typeof error !== 'object' ||
    !('code' in error) ||
    error.code === 'ECONNABORTED' ||
    error.code === 'ETIMEDOUT' ||
    error.code === 'ECONNRESET' ||
    error.code === 'ENOTFOUND' ||
    error.code === 'EAI_AGAIN' ||
    error.code === 'ECONNREFUSED'
  );
}

export async function withApiKeyRetry<T>(
  apiKey: string | undefined,
  pool: ApiKeyPool | undefined,
  request: (apiKey: string | undefined) => Promise<T>,
  retry = true
): Promise<T> {
  const keys = pool ? (retry ? pool.nextCycle() : [pool.next()]) : [apiKey];
  let lastError: unknown;

  for (let attempt = 0; attempt < keys.length; attempt += 1) {
    const selectedKey = keys[attempt];
    try {
      return await request(selectedKey);
    } catch (error) {
      lastError = error;
      if (!pool || !retry || !isRetryableFirecrawlError(error) || attempt === keys.length - 1) {
        throw error;
      }
    }
  }

  throw lastError;
}

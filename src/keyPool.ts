import { setTimeout as delay } from 'node:timers/promises';
import { UserError, type ToolDefinition } from 'firecrawl-mcp/server';

const RETRY_BUDGET_MS = 5_000;
const MAX_AFFINITIES = 4096;
// These lookups do not submit new jobs. Search retries only an explicit 429.
const repeatableReads = new Set([
  'firecrawl_check_crawl_status', 'firecrawl_agent_status',
  'firecrawl_research_inspect_paper', 'firecrawl_research_read_paper',
  'firecrawl_research_related_papers', 'firecrawl_research_search_papers',
]);

/** Accepts environment values but ignores unresolved client interpolation. */
export function normalizeCredential(value: string | undefined): string | undefined {
  const key = value?.trim();
  return key && !/^(?:\$\{[^}]+\}|\{env:[^}]+\})$/.test(key) ? key : undefined;
}

export class ApiKeyPool {
  private index = 0;
  // ponytail: process-local FIFO; use the creating key explicitly after restart or eviction.
  private readonly owners = new Map<string, string>();

  private constructor(readonly keys: readonly string[]) {}

  /** Loads distinct keys without limiting the size of the rotation. */
  static fromEnvironment(value = process.env.FIRECRAWL_API_KEYS): ApiKeyPool | undefined {
    const keys = [...new Set((value ?? '').split(/[\s,]+/).map(normalizeCredential).filter((key): key is string => !!key))];
    return keys.length ? new ApiKeyPool(keys) : undefined;
  }

  /** Advances the rotation once for an independent operation. */
  next(): string {
    const key = this.keys[this.index];
    this.index = (this.index + 1) % this.keys.length;
    return key;
  }

  /** Resolves a known resource without probing other accounts. */
  keyFor(resource: string): string | undefined {
    return this.owners.get(resource) ?? (this.keys.length === 1 ? this.keys[0] : undefined);
  }

  /** Records the key only after a tool has returned a resource. */
  remember(resource: string, key: string): void {
    this.owners.set(resource, key);
    if (this.owners.size > MAX_AFFINITIES) this.owners.delete(this.owners.keys().next().value!);
  }
}

/** Extracts an affinity lookup from documented follow-up arguments. */
function requestedResource(name: string, args: Record<string, unknown>): string | undefined {
  let kind: string | undefined;
  let id: unknown;
  if (name === 'firecrawl_check_crawl_status') [kind, id] = ['crawl', args.id];
  if (name === 'firecrawl_agent_status') [kind, id] = ['agent', args.id];
  if (name === 'firecrawl_agent') [kind, id] = ['thread', args.threadId];
  if (name.startsWith('firecrawl_interact')) [kind, id] = ['scrape', args.scrapeId];
  if (name.startsWith('firecrawl_monitor_') && !['firecrawl_monitor_create', 'firecrawl_monitor_list'].includes(name)) {
    [kind, id] = ['monitor', args.id];
  }
  if (name === 'firecrawl_parse') [kind, id] = ['upload', args.uploadRef];
  if (name === 'firecrawl_search_feedback') [kind, id] = ['search', args.searchId];
  if (name === 'firecrawl_feedback') [kind, id] = [String(args.endpoint), args.jobId];
  return kind && typeof id === 'string' && id ? `${kind}:${id}` : undefined;
}

/** Uses upstream structured results, not model-visible text, to register ownership. */
function rememberResult(pool: ApiKeyPool, key: string, name: string, result: unknown): void {
  if (!result || typeof result !== 'object' || !('structuredContent' in result) || ('isError' in result && result.isError)) return;
  const payload = result.structuredContent as Record<string, any> | undefined;
  if (!payload || payload.success === false) return;
  const remember = (kind: string, id: unknown) => {
    if (typeof id === 'string' && id) pool.remember(`${kind}:${id}`, key);
  };
  switch (name) {
    case 'firecrawl_crawl': remember('crawl', payload.id); break;
    case 'firecrawl_agent':
    case 'firecrawl_agent_status':
      remember('agent', payload.id ?? payload.jobId);
      remember('thread', payload.threadId);
      break;
    case 'firecrawl_interact': remember('scrape', payload.scrapeId); break;
    case 'firecrawl_scrape': remember('scrape', payload.metadata?.scrapeId ?? payload.data?.metadata?.scrapeId); break;
    case 'firecrawl_parse':
      remember('upload', payload.uploadRef ?? payload.nextToolCall?.arguments?.uploadRef);
      remember('parse', payload.metadata?.scrapeId ?? payload.data?.metadata?.scrapeId);
      break;
    case 'firecrawl_search': remember('search', payload.id); break;
    case 'firecrawl_map': remember('map', payload.id ?? payload.jobId); break;
    case 'firecrawl_monitor_create': remember('monitor', payload.id ?? payload.monitor?.id ?? payload.data?.id ?? payload.data?.monitor?.id); break;
    case 'firecrawl_monitor_list': {
      const monitors = payload.monitors ?? payload.data?.monitors ?? payload.data;
      if (Array.isArray(monitors)) for (const item of monitors) remember('monitor', item?.id);
      break;
    }
  }
}

/** Derives a wait from Firecrawl's retry guidance, rejecting permanent limits. */
function retryWait(error: unknown, tool: string, attempt: number): number | undefined {
  const e = error as {
    status?: number;
    code?: string;
    details?: { retryAfterSeconds?: number };
    extras?: { status?: number; code?: string; retryAfter?: string };
    response?: { status?: number; headers?: Record<string, string>; data?: { code?: string } };
  } | undefined;
  const status = e?.extras?.status ?? e?.status ?? e?.response?.status;
  const code = e?.extras?.code ?? e?.response?.data?.code ?? e?.code;
  if (status === 429 && /daily_limit|quota_exhausted|insufficient_credits/i.test(code ?? '')) return;
  if (!(status === 429 && tool === 'firecrawl_search') &&
      !(repeatableReads.has(tool) && [408, 429, 500, 502, 503, 504].includes(status ?? 0))) return;
  const header = e?.extras?.retryAfter ?? e?.response?.headers?.['retry-after'];
  const wait = e?.details?.retryAfterSeconds ?? (header ? Number(header) : NaN);
  if (Number.isFinite(wait) && wait >= 0) return wait * 1000;
  // An HTTP-date is also valid Retry-After. Never shorten a server-supplied wait.
  const when = header && Date.parse(header);
  if (typeof when === 'number' && Number.isFinite(when)) return Math.max(0, when - Date.now());
  return 250 * 2 ** attempt + Math.random() * 100;
}

/** Pins a pooled tool call and any retry to one key, including internal polling. */
export function wrapPooledTool(tool: ToolDefinition): ToolDefinition {
  return {
    ...tool,
    async execute(args, context) {
      const session = context.session;
      const clientSignal = context.signal instanceof AbortSignal ? context.signal : undefined;
      clientSignal?.throwIfAborted();
      if (session) session.requestSignal = clientSignal;
      const pool = session?.firecrawlApiKeys;
      if (!session || !(pool instanceof ApiKeyPool)) return tool.execute(args, context);
      const resource = requestedResource(tool.name, args ?? {});
      const key = resource ? pool.keyFor(resource) : pool.next();
      if (!key) throw new UserError('Unknown resource for this key pool. Use the Firecrawl key that created it.');
      session.firecrawlApiKey = key;
      const deadline = performance.now() + RETRY_BUDGET_MS;
      let retrySignal: AbortSignal | undefined;
      for (let attempt = 0; ; attempt++) {
        const signal = retrySignal ?? clientSignal;
        signal?.throwIfAborted();
        session.requestSignal = signal;
        try {
          const result = await tool.execute(args, context);
          rememberResult(pool, key, tool.name, result);
          return result;
        } catch (error) {
          const wait = retryWait(error, tool.name, attempt);
          const remaining = deadline - performance.now();
          if (attempt >= 2 || wait === undefined || wait >= remaining || signal?.aborted) throw error;
          if (!retrySignal) {
            const timeout = AbortSignal.timeout(Math.ceil(remaining));
            retrySignal = clientSignal ? AbortSignal.any([clientSignal, timeout]) : timeout;
          }
          await delay(wait, undefined, { signal: retrySignal });
        }
      }
    },
  };
}

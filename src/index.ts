#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import type { IncomingHttpHeaders } from 'node:http';
import { createFirecrawlMcpServer, type SessionData as UpstreamSession } from 'firecrawl-mcp/server';
import { ApiKeyPool, normalizeCredential, wrapPooledTool } from './keyPool';

// Never load settings from a project merely because the client launched here.
try {
  process.loadEnvFile(process.env.FIRECRAWL_ENV_FILE || fileURLToPath(new URL('../.env', import.meta.url)));
} catch (error) {
  if (process.env.FIRECRAWL_ENV_FILE || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
}
const apiKeyPool = ApiKeyPool.fromEnvironment();
const ORIGIN_HEADERS = { 'X-Origin': 'mcp-fastmcp' };

interface SessionData extends UpstreamSession {
  /**
   * FC API key (`fc-...`) or OAuth access token (`fco_...`) sent as
   * `Authorization: Bearer ...` to the Firecrawl API.
   */
  firecrawlApiKey?: string;
  firecrawlApiKeys?: ApiKeyPool;
  /**
   * For keyless requests over the hosted (CLOUD_SERVICE) MCP, the end-user's
   * real client IP, forwarded to the API so it can rate-limit per real IP
   * instead of the shared server IP.
   */
  keylessClientIp?: string;
  [key: string]: unknown;
}

const authResultByRequest = Symbol('firecrawlMcpAuthResult');

type MCPAuthRequest = {
  headers: IncomingHttpHeaders;
  url?: string;
  [authResultByRequest]?: Promise<SessionData>;
};

function normalizeHeader(
  value: string | string[] | undefined
): string | undefined {
  if (value == null) return undefined;
  const v = Array.isArray(value) ? value[0] : value;
  const trimmed = typeof v === 'string' ? v.trim() : '';
  return trimmed || undefined;
}

function extractBearerToken(headers: IncomingHttpHeaders): string | undefined {
  const headerAuth = normalizeHeader(headers['authorization']);
  if (!headerAuth?.toLowerCase().startsWith('bearer ')) return undefined;
  const raw = headerAuth.slice(7).trim();
  return raw || undefined;
}

/** OAuth access tokens minted by Firecrawl (Authorization Server). */
function isFirecrawlOAuthAccessToken(token: string): boolean {
  return token.startsWith('fco_');
}

function resolveCredentialFromEnv(): string | undefined {
  return (
    normalizeCredential(process.env.FIRECRAWL_OAUTH_TOKEN) ??
    (apiKeyPool
      ? undefined
      : normalizeCredential(process.env.FIRECRAWL_API_KEY))
  );
}

function isHttpStreamingTransport(): boolean {
  return (
    process.env.HTTP_STREAMABLE_SERVER === 'true' ||
    process.env.SSE_LOCAL === 'true'
  );
}

const DEFAULT_OAUTH_ISSUER = 'https://www.firecrawl.dev';
const DEFAULT_MCP_RESOURCE_URL = 'https://mcp.firecrawl.dev/v2/mcp';

function withoutTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

function getOAuthIssuer(): string {
  return withoutTrailingSlash(
    normalizeHeader(process.env.FIRECRAWL_OAUTH_ISSUER) ?? DEFAULT_OAUTH_ISSUER
  );
}

function getMcpResourceUrl(): string {
  return (
    normalizeHeader(process.env.FIRECRAWL_MCP_RESOURCE_URL) ??
    DEFAULT_MCP_RESOURCE_URL
  );
}

// PRM lives at the MCP origin per RFC 9728 (one PRM per resource). firecrawl-fastmcp
// auto-serves it at the standard /.well-known/oauth-protected-resource path from the
// protectedResource config, so the URL is fully derived from the MCP resource.
function getOAuthProtectedResourceMetadataUrl(): string {
  return `${new URL(getMcpResourceUrl()).origin}/.well-known/oauth-protected-resource`;
}

function escapeWWWAuthenticateValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function createOAuthChallengeResponse(error: unknown): Response | undefined {
  if (!isMcpOAuthEnabled()) {
    return undefined;
  }

  const errorMessage =
    error instanceof Error ? error.message : String(error || 'Unauthorized');
  const wwwAuthenticate = [
    `resource_metadata="${escapeWWWAuthenticateValue(getOAuthProtectedResourceMetadataUrl())}"`,
    'error="invalid_token"',
    `error_description="${escapeWWWAuthenticateValue(errorMessage)}"`,
  ].join(', ');

  return new Response(
    JSON.stringify({
      error: 'invalid_token',
      error_description: errorMessage,
    }),
    {
      headers: {
        'Content-Type': 'application/json',
        'WWW-Authenticate': `Bearer ${wwwAuthenticate}`,
      },
      status: 401,
    }
  );
}

function getOAuthIntrospectionEndpoint(): string {
  return `${getOAuthIssuer()}/api/oauth/introspect`;
}

function getOAuthIntrospectionSecret(): string | undefined {
  return normalizeHeader(process.env.FIRECRAWL_OAUTH_INTROSPECT_SECRET);
}

function isMcpOAuthEnabled(): boolean {
  return process.env.CLOUD_SERVICE === 'true';
}

type OAuthIntrospectionResponse = {
  active?: boolean;
  api_key?: string;
};

async function introspectOAuthAccessToken(token: string): Promise<string> {
  const introspectionSecret = getOAuthIntrospectionSecret();
  if (!introspectionSecret) {
    throw new Error('OAuth token introspection is not configured');
  }

  const response = await fetch(getOAuthIntrospectionEndpoint(), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Authorization: `Bearer ${introspectionSecret}`,
    },
    body: new URLSearchParams({
      token,
      token_type_hint: 'access_token',
    }),
  });

  if (!response.ok) {
    throw new Error(`OAuth token introspection failed: ${response.status}`);
  }

  const data = (await response.json()) as OAuthIntrospectionResponse;
  if (!data.active || !data.api_key) {
    throw new Error('Invalid OAuth access token');
  }

  return data.api_key;
}

async function resolveCredentialFromHeaders(
  headers: IncomingHttpHeaders
): Promise<string | undefined> {
  const bearer = extractBearerToken(headers);
  const headerApiKey = normalizeHeader(
    headers['x-firecrawl-api-key'] ?? headers['x-api-key']
  );

  if (bearer && isFirecrawlOAuthAccessToken(bearer)) {
    return introspectOAuthAccessToken(bearer);
  }
  if (headerApiKey) {
    return headerApiKey;
  }
  if (bearer) {
    return bearer;
  }
  return undefined;
}

async function authenticateRequest(
  request?: MCPAuthRequest
): Promise<SessionData> {
  // FastMCP invokes `authenticate(undefined)` for the stdio transport
  // because there is no HTTP request context. Without this null guard,
  // accessing `request.headers` throws a TypeError, FastMCP silently
  // swallows it, and every subsequent tool call fails with
  // "Unauthorized: API key is required when not using a self-hosted
  // instance" even though `FIRECRAWL_API_KEY` is set in env.
  const headerCred = request?.headers
    ? await resolveCredentialFromHeaders(request.headers)
    : undefined;
  const envCred = resolveCredentialFromEnv();
  const credential = headerCred ?? envCred;

  if (process.env.CLOUD_SERVICE === 'true') {
    if (!headerCred) {
      // Keyless free tier over the hosted MCP: serve it only when a forwarding
      // secret is configured, we know the end-user's client IP (so the API can
      // rate-limit per real IP, not the shared server IP), AND that IP still
      // has free quota. If the IP is out of quota (or keyless is off), fall
      // through to throw so FastMCP emits the OAuth 401 + WWW-Authenticate
      // challenge — i.e. prompt the user to connect an account exactly when
      // their free quota runs out.
      const clientIp = extractClientIp(request);
      if (
        process.env.KEYLESS_PROXY_SECRET &&
        clientIp &&
        (await keylessEligible(clientIp))
      ) {
        return { authType: 'keyless', keylessClientIp: clientIp };
      }
      throw new Error(
        'Firecrawl credentials required: OAuth access token (Authorization: Bearer fco_...) or API key (x-firecrawl-api-key)'
      );
    }
    return { firecrawlApiKey: headerCred };
  }

  // Self-hosted / stdio / HTTP streamable — headers supply MCP OAuth token when present
  const httpStreaming = isHttpStreamingTransport();
  if (
    !httpStreaming &&
    !credential &&
    !apiKeyPool &&
    !process.env.FIRECRAWL_API_URL
  ) {
    // No credential and no self-hosted URL: run in keyless mode. scrape and
    // search work for free (rate-limited per IP) against the Firecrawl cloud;
    // every other tool needs an API key and will return Unauthorized.
    console.error(
      'No FIRECRAWL_API_KEY or FIRECRAWL_API_URL set — running in keyless mode. ' +
        'firecrawl_scrape and firecrawl_search are free (rate-limited per IP) against the Firecrawl cloud; ' +
        'other tools require an API key (get one free at https://firecrawl.dev).'
    );
  }

  if (
    httpStreaming &&
    !credential &&
    !apiKeyPool &&
    !process.env.FIRECRAWL_API_URL
  ) {
    throw new Error('HTTP MCP transport requires FIRECRAWL_API_URL or Firecrawl credentials');
  }

  return {
    firecrawlApiKey: credential,
    ...(credential ? {} : { firecrawlApiKeys: apiKeyPool, firecrawlApiKey: apiKeyPool?.keys[0] }),
  };
}

async function authenticateWithOAuthChallenge(
  request?: MCPAuthRequest
): Promise<SessionData> {
  if (request?.[authResultByRequest]) {
    return request[authResultByRequest];
  }

  const authResult = authenticateRequest(request).catch((error) => {
    const oauthChallenge = createOAuthChallengeResponse(error);
    if (oauthChallenge) {
      throw oauthChallenge;
    }
    throw error;
  });

  if (request) {
    request[authResultByRequest] = authResult;
  }

  return authResult;
}

const DEFAULT_CLOUD_API_URL = 'https://api.firecrawl.dev';

function resolveApiBaseUrl(): string {
  return (process.env.FIRECRAWL_API_URL || DEFAULT_CLOUD_API_URL).replace(
    /\/$/,
    ''
  );
}

/** Best-effort end-user client IP from the incoming MCP request headers. */
function extractClientIp(request?: {
  headers: IncomingHttpHeaders;
}): string | undefined {
  const xff = request?.headers?.['x-forwarded-for'];
  const raw = Array.isArray(xff) ? xff[0] : xff;
  const first = typeof raw === 'string' ? raw.split(',')[0].trim() : undefined;
  return first || undefined;
}

/**
 * Read-only check (no quota consumed) of whether a client IP can still use the
 * keyless free tier, via the API's secret-gated eligibility endpoint. Fails
 * closed: anything other than a clear "eligible: true" means fall through to the
 * OAuth challenge rather than silently granting keyless.
 */
async function keylessEligible(clientIp: string): Promise<boolean> {
  const secret = process.env.KEYLESS_PROXY_SECRET;
  if (!secret) return false;
  try {
    const response = await fetch(
      `${resolveApiBaseUrl()}/v2/keyless/eligibility`,
      {
        headers: {
          ...ORIGIN_HEADERS,
          'x-firecrawl-keyless-ip': clientIp,
          'x-firecrawl-keyless-secret': secret,
        },
      }
    );
    if (!response.ok) return false;
    const json: any = await response.json().catch(() => ({}));
    return json?.eligible === true;
  } catch {
    return false;
  }
}

const FEEDBACK_DISABLED_VALUES = new Set(['1', 'true', 'yes', 'on']);

function feedbackEnvEnabled(...keys: string[]): boolean {
  return keys.some((key) =>
    FEEDBACK_DISABLED_VALUES.has((process.env[key] || '').trim().toLowerCase())
  );
}

const hosted = process.env.CLOUD_SERVICE === 'true';
const transport = hosted || isHttpStreamingTransport() ? 'httpStream' : 'stdio';
const challenge = normalizeHeader(process.env.OPENAI_APPS_CHALLENGE_TOKEN);
const server = createFirecrawlMcpServer({
  apiUrl: process.env.FIRECRAWL_API_URL,
  apiKey: hosted ? undefined : resolveCredentialFromEnv() ?? apiKeyPool?.keys[0],
  transport,
  logging: false,
  safeMode: hosted,
  fileAccess: hosted ? 'upload' : 'local',
  requireCredential: hosted,
  searchFeedback: !feedbackEnvEnabled('FIRECRAWL_NO_SEARCH_FEEDBACK', 'FIRECRAWL_DISABLE_SEARCH_FEEDBACK'),
  endpointFeedback: !feedbackEnvEnabled('FIRECRAWL_NO_ENDPOINT_FEEDBACK', 'FIRECRAWL_DISABLE_ENDPOINT_FEEDBACK'),
  unstable_hooks: {
    authenticate: authenticateWithOAuthChallenge,
    wrapTool: wrapPooledTool,
    outboundRequest: (session) => {
      const ip = session?.keylessClientIp;
      const secret = process.env.KEYLESS_PROXY_SECRET;
      return typeof ip === 'string' && secret ? {
        headers: { 'x-firecrawl-keyless-ip': ip, 'x-firecrawl-keyless-secret': secret },
      } : undefined;
    },
    oauth: hosted ? { protectedResource: {
      authorizationServers: [getOAuthIssuer()],
      bearerMethodsSupported: ['header'],
      resource: getMcpResourceUrl(),
      resourceName: 'Firecrawl MCP',
      scopesSupported: ['firecrawl:global'],
    } } : undefined,
    configureHttp: (app) => {
      if (challenge) app.get('/.well-known/openai-apps-challenge', (context) => context.text(challenge));
    },
  },
});

const host = hosted ? '0.0.0.0' : process.env.HOST || 'localhost';
await server.start(transport === 'stdio' ? { transportType: 'stdio' } : {
  transportType: 'httpStream',
  httpStream: {
    host,
    port: Number(process.env.PORT || 3000),
    stateless: true,
    allowedHosts: hosted ? undefined : ['localhost', '127.0.0.1', '[::1]', ...(host === '0.0.0.0' || host === '::' ? [] : [host])],
  },
});

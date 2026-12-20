# Firecrawl MCP Multiple Keys

A Firecrawl MCP server with built-in support for multiple API keys. It exposes Firecrawl's web search, scraping, crawling, extraction, browser interaction, monitoring, and research tools to OpenCode and other MCP clients.

This fork is useful when you want one local Firecrawl MCP server that rotates across a pool of API keys instead of configuring several separate MCP server entries.

## Highlights

- Local `stdio` MCP server by default
- Optional Streamable HTTP transport for hosted or local HTTP usage
- Multi-key rotation with `FIRECRAWL_API_KEYS`
- Single-key fallback with `FIRECRAWL_API_KEY`
- Process-local round-robin key selection
- Retry/failover across pooled keys for retryable Firecrawl errors where safe
- Firecrawl cloud and self-hosted API support
- TypeScript source bundled with `tsup`

## Requirements

- Node.js 22 or newer
- pnpm
- One or more Firecrawl API keys
- OpenCode or another MCP-compatible client

## Install

```bash
git clone https://github.com/47advait/firecrawl-mcp-multiple-keys.git
cd firecrawl-mcp-multiple-keys
pnpm install --frozen-lockfile
```

The install builds `dist/index.js`. Use pnpm: the lockfile applies a small patch to the pinned upstream runtime that disables automatic SDK replays of job submissions and passes through cancellation.

## Install with AI Agent

Paste this prompt into an AI coding agent with terminal and file access. It asks the agent to configure your chosen MCP client, which may be different from the agent performing the installation.

```text
Install Firecrawl MCP Multiple Keys from:
https://github.com/47advait/firecrawl-mcp-multiple-keys

First ask which MCP client I want to configure and whether installation should
be user-wide or project-only. Detect my OS and check the client's installed
version. Read this repository's README and installer before running anything;
verify the client's supported MCP configuration rather than guessing.

1. Ask where to keep the server checkout, then clone it there. If a checkout
   already exists, verify its remote and status; do not overwrite local changes.
2. Check the Node.js and pnpm requirements in package.json and the README.
   Ask before installing missing prerequisites. Use pnpm and the frozen lockfile
   so the required upstream runtime patch is applied; do not substitute the
   upstream firecrawl-mcp npm command for this fork.
3. For Claude Code, preview scripts/install-mcp.mjs with --client claude --dry-run,
   then run it after confirming the target and scope. For local scope, invoke it
   by absolute path from my target project's directory. For another client, use
   its verified native registration command or carefully merge only this server's
   entry into its configuration. Back up any config file before editing it, keep
   the backup private, preserve unrelated entries, and ask before replacing a
   conflicting server entry. Use absolute executable and server paths.
4. Help me supply FIRECRAWL_API_KEYS (any number of comma- or whitespace-separated
   keys), or FIRECRAWL_API_KEY for one key, through the client's supported secret
   or environment configuration. Alternatively, use a private env file selected
   with FIRECRAWL_ENV_FILE. Do not ask me to paste keys into this chat, print them,
   put them in command arguments, commit them, or write them into shared config.
   Explain how I can enter them privately and verify presence without showing
   values. Do not edit shell startup files without permission.
5. Run the repository tests and verify the client's MCP connection and tool
   discovery. Ask before making a live Firecrawl call that can consume credits.
   If this agent cannot access my machine or configure the client, provide the
   exact manual steps instead of claiming installation succeeded.

Report the installed commit, checkout path, client and scope, checks performed,
and any reload or restart I must do. Do not commit, push, or publish anything.
```

## Update with AI Agent

Paste this into an agent with access to your existing checkout and MCP client. Updating a checkout rebuilds the server; it should not require replacing your credentials or unrelated client settings.

```text
Update my existing Firecrawl MCP Multiple Keys installation from:
https://github.com/47advait/firecrawl-mcp-multiple-keys

1. Locate the checkout and identify the MCP client, registration scope, executable
   path, current commit, branch, and configured update source. Do not display
   secret values. If there are multiple installations, ask which one to update.
2. Read the current README, package.json, lockfile, runtime patch, and relevant
   migration notes. Check git status and the remote URL. Stop and ask if there
   are local changes, an unexpected remote, or a detached checkout. Never reset,
   clean, stash, switch branches, or discard changes automatically.
3. Fetch updates from the verified remote, show the proposed commit or release,
   and ask me to confirm the target. Do not assume main contains an unmerged
   upgrade branch. Record the old commit for rollback; update by fast-forward
   only when appropriate, and stop if histories diverge.
4. Preserve my API keys, private env files, and existing client settings. Back up
   config privately before any necessary edit. Do not re-register a working
   server unless its path or configuration must change, and ask before doing so.
5. Use pnpm install --frozen-lockfile and the repository's documented build and
   tests. Ensure the pinned dependency patch applies. Do not bypass a lockfile
   or patch failure, upgrade dependencies independently, or use the upstream
   firecrawl-mcp npm command in place of this fork. If validation fails, report
   the failure and help restore the old commit and build without losing changes.
6. Ask before restarting a client or interrupting active jobs. Explain that
   credential affinity is process-local: after restarting the MCP server, an
   existing job may need the key that originally created it. Verify connection
   and tool discovery after reload; ask before any credit-consuming live call.

Report the old and new commits, checks performed, configuration changes (without
secrets), rollback steps, and anything I must do manually. Do not claim success
for checks you could not run. Do not commit, push, or publish anything.
```

## Configure API Keys

Set `FIRECRAWL_API_KEYS` to one or more keys separated by commas or whitespace. Duplicate keys are removed. Alternatively, use `FIRECRAWL_API_KEY` for a single key.

For local requests, credential precedence is: explicit HTTP request credential → `FIRECRAWL_OAUTH_TOKEN` → nonempty `FIRECRAWL_API_KEYS` pool → `FIRECRAWL_API_KEY`. Existing process environment values take precedence over values loaded from `.env`.

Supply keys through the client's per-server environment or secret reference, or export `FIRECRAWL_API_KEYS` in the environment that starts the client. An export in `~/.bashrc` only helps when that shell is actually used to launch the client and its environment reaches the server. Restart the launching client after changes. GUI apps, services, and cloud sessions can have different environments and filesystems; configure and verify them separately. A local clone and shell export do not configure a cloud session.

The server loads `.env` from the server checkout, not the launching project. For a private file elsewhere, set `FIRECRAWL_ENV_FILE` to its absolute path. Do not put keys in command arguments, shared configuration, or commits.

## Key Rotation Behavior

At startup, the server loads `FIRECRAWL_API_KEYS` into a process-local key pool. Each request that uses the pool starts with the next key in sequence.

```text
request 1 -> key 1
request 2 -> key 2
request 3 -> key 1
request 4 -> key 2
```

Independent calls rotate across keys. Retries stay on the selected key: a rate-limited search or an eligible read can make at most three attempts, with a five-second retry budget measured from tool start. The server respects `Retry-After` and cancels retry waits when the MCP client cancels the request. It does not replay an ambiguous job submission.

Known crawl jobs, agent jobs and threads, browser sessions, monitors, and feedback IDs stay with their creating key. This mapping is bounded and process-local. For an unknown ID after restart or eviction, use the original key in single-key mode (or as an explicit HTTP credential).

Header credentials and `FIRECRAWL_OAUTH_TOKEN` bypass the environment key pool.

## Client Setup

Build this checkout first, then use absolute paths to Node and this fork's `dist/index.js` below. Replace the example paths with paths on the machine running the client. These client recipes have not been smoke-tested with specific versions.

### Claude Code

After cloning, preview and run the installer. It builds the checkout and registers a user-scoped server without modifying your shell startup files or handling API keys:

```bash
node scripts/install-mcp.mjs --client claude --dry-run
node scripts/install-mcp.mjs --client claude
```

Alternatively, build and register manually using [Claude Code's MCP CLI](https://code.claude.com/docs/en/mcp):

```bash
claude mcp add --transport stdio --scope user firecrawl-multi -- \
  /absolute/path/to/node /absolute/path/to/firecrawl-mcp-multiple-keys/dist/index.js
claude mcp list
```

Supply credentials in the launching environment as described above. User scope is available across projects. For a private entry limited to one project, run the installer by its absolute path **from that project's directory** with `--scope local`. Restart Claude Code and check `/mcp` for connection and tool discovery. A configured entry alone does not prove a tool call works.

### OpenCode

Choose the format for your installed version. In [OpenCode V2](https://opencode.ai/docs/mcp-servers/#local), add the following to `opencode.json` and ensure the variable is available to the OpenCode process:

```json
{
  "mcp": {
    "servers": {
      "firecrawl": {
        "type": "local",
        "command": ["/absolute/path/to/node", "/absolute/path/to/firecrawl-mcp-multiple-keys/dist/index.js"],
        "environment": {
          "FIRECRAWL_API_KEYS": "{env:FIRECRAWL_API_KEYS}"
        }
      }
    }
  }
}
```

Older OpenCode installations use the legacy `mcp.<name>` shape instead of `mcp.servers`; retain this format only for versions that support it:

```json
{
  "mcp": {
    "firecrawl": {
      "type": "local",
      "command": ["/absolute/path/to/node", "/absolute/path/to/firecrawl-mcp-multiple-keys/dist/index.js"],
      "enabled": true
    }
  }
}
```

For the legacy example, export the keys to the process that launches OpenCode, or use that version's documented per-server environment configuration. Restart OpenCode and check `opencode mcp list`; verify tool discovery and a harmless call in your actual session.

### Hermes Agent

In the Hermes `config.yaml`, add the following under `mcp_servers`, merging with existing entries. Put the key list in the active profile's secret scope (for the default profile, `~/.hermes/.env`) and use the explicit mapping rather than assuming shell inheritance. See the [Hermes MCP reference](https://hermes-agent.nousresearch.com/docs/reference/mcp-config-reference).

```yaml
mcp_servers:
  firecrawl:
    command: /absolute/path/to/node
    args: ["/absolute/path/to/firecrawl-mcp-multiple-keys/dist/index.js"]
    env:
      FIRECRAWL_API_KEYS: "${FIRECRAWL_API_KEYS}"
```

Reload with `/reload-mcp` or restart Hermes, then verify tool discovery and a harmless call in the target session.

### OpenClaw

For versions supporting the [native outbound MCP registry](https://docs.openclaw.ai/cli/mcp/registry), make the keys available securely to the process that launches the server, then register this checkout:

```bash
openclaw mcp add firecrawl --command /absolute/path/to/node \
  --arg /absolute/path/to/firecrawl-mcp-multiple-keys/dist/index.js
openclaw mcp probe firecrawl
```

The documented probe requires the Gateway to be stopped; with the Gateway running, `add` requires `--no-probe`, and a later probe still requires stopping it. Ensure both the probe and target runtime receive the keys through their own supported environment or secret configuration. Restart the relevant launching process after changes. The native registry is separate from mcporter; a saved entry or successful probe does not guarantee that a particular runtime adapter exposes its tools. Verify discovery and a harmless call in the actual runtime.

## Environment Variables

| Variable | Required | Description |
| --- | --- | --- |
| `FIRECRAWL_API_KEYS` | No | Comma- or whitespace-separated API keys for round-robin rotation |
| `FIRECRAWL_API_KEY` | No | Single Firecrawl API key fallback |
| `FIRECRAWL_OAUTH_TOKEN` | No | Static Firecrawl OAuth access token for stdio usage |
| `FIRECRAWL_API_URL` | No | Custom Firecrawl API URL for self-hosted instances |
| `HTTP_STREAMABLE_SERVER` | No | Set to `true` to use Streamable HTTP transport |
| `SSE_LOCAL` | No | Set to `true` to use local HTTP stream behavior |
| `CLOUD_SERVICE` | No | Set to `true` for hosted cloud-service behavior |
| `PORT` | No | HTTP transport port, default `3000` |
| `HOST` | No | HTTP transport host, default `localhost` outside cloud mode |

## Transport Modes

By default, the server starts on stdio:

```bash
node dist/index.js
```

For local Streamable HTTP transport:

```bash
HTTP_STREAMABLE_SERVER=true node dist/index.js
```

Direct terminal execution of the stdio server will wait for MCP protocol input. For normal usage, run it through OpenCode or another MCP client.

## Tools

### Core Firecrawl Tools

| Tool | Description |
| --- | --- |
| `firecrawl_scrape` | Scrape a single URL with markdown, JSON, HTML, screenshots, or other formats |
| `firecrawl_map` | Discover URLs on a website |
| `firecrawl_search` | Search the web, news, images, GitHub, research, or PDFs |
| `firecrawl_search_feedback` | Send feedback for a previous Firecrawl search result |
| `firecrawl_feedback` | Send generic endpoint feedback for scrape, parse, map, or search jobs |
| `firecrawl_crawl` | Crawl multiple pages from a site or section |
| `firecrawl_check_crawl_status` | Check an existing crawl job status |
| `firecrawl_extract` | Deprecated upstream; use `firecrawl_scrape` or `firecrawl_agent` |
| `firecrawl_agent` | Start an autonomous web research agent job |
| `firecrawl_agent_status` | Poll an agent job until completion |
| `firecrawl_interact` | Interact with a web page in a browser session |
| `firecrawl_interact_stop` | Stop an interaction session |
| `firecrawl_parse` | Parse uploaded or local documents, including PDFs |

The pinned 3.41.0 runtime also offers new tools such as `jobs_search` and Alexandria library discovery. Availability depends on the Firecrawl API and account. Search results now include `source` and `position`.

### Monitor Tools

| Tool | Description |
| --- | --- |
| `firecrawl_monitor_create` | Create a recurring monitor for pages or searches |
| `firecrawl_monitor_list` | List monitors |
| `firecrawl_monitor_get` | Get one monitor by ID |
| `firecrawl_monitor_update` | Update monitor settings |
| `firecrawl_monitor_delete` | Delete a monitor |
| `firecrawl_monitor_run` | Trigger a monitor check immediately |
| `firecrawl_monitor_checks` | List historical monitor checks |
| `firecrawl_monitor_check` | Inspect one monitor check and its page diffs |

### Research Tools

| Tool | Description |
| --- | --- |
| `firecrawl_research_search_papers` | Search research papers by topic |
| `firecrawl_research_inspect_paper` | Fetch metadata for one paper |
| `firecrawl_research_related_papers` | Expand from seed papers through citation graph similarity |
| `firecrawl_research_read_paper` | Read relevant full-text passages for one paper |
| `firecrawl_research_search_github` | Search GitHub issues, pull requests, and readmes |

## Development

Install dependencies:

```bash
pnpm install
```

Build:

```bash
pnpm run build
```

Test:

```bash
pnpm test
```

Lint:

```bash
pnpm run lint
```

Format:

```bash
pnpm run format
```

Run the compiled stdio server:

```bash
pnpm start
```

## Security

Never put real Firecrawl API keys in source files, README examples, screenshots, issues, or commits. Keep keys in your MCP client environment config, shell environment, or a local `.env` file that is not committed.

If a key is exposed, revoke it in Firecrawl and create a replacement key.

## License

MIT

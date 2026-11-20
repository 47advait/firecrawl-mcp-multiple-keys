# Firecrawl MCP versioning

The fork embeds the pinned [`firecrawl-mcp@3.41.0`](https://github.com/firecrawl/firecrawl-mcp-server/tree/83d3cb7c9996dbc4b0e5d9ecbbb5ab354eb6bca6) runtime. Install with pnpm so the lockfile applies `patches/firecrawl-mcp@3.41.0.patch`. The patch sets the SDK to one HTTP attempt and passes MCP cancellation and retry timing into the fork's retry policy. Recheck the patch and run the smoke suite before moving the upstream pin.

The default transport is stdio. Streamable HTTP still uses `FASTMCP_ENDPOINT` if set (default `/mcp`); hosted deployments can keep their existing `/v2/mcp` configuration. This fork does not enable the upstream second hosted search listener or experimental MCP Tasks.

Upstream now deprecates `firecrawl_extract`; use `firecrawl_scrape` for known pages or `firecrawl_agent` for multi-source research. Search results include source and position metadata.

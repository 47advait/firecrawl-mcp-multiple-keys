#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const entry = path.join(root, 'dist', 'index.js');
const node = process.execPath;
const name = 'firecrawl-multi';

/** Read a configuration without exposing its contents in diagnostics. */
function readConfig(file) {
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw new Error('Cannot safely read Claude configuration; resolve it before installing.');
  }
}

/** Find an executable on PATH without invoking a shell. */
function executable(name) {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    const candidate = path.resolve(dir || '.', name);
    try { accessSync(candidate, constants.X_OK); return candidate; } catch { /* try next */ }
  }
  throw new Error(`${name} is required on PATH.`);
}

/** Run a setup command while suppressing potentially sensitive output. */
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'pipe', encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`${path.basename(command)} ${args[0]} failed; check the configuration before retrying.`);
  return result.stdout;
}

/** Check all relevant scopes before allowing a registration. */
function existing(scope) {
  const configPath = process.env.CLAUDE_CONFIG_DIR
    ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
    : path.join(homedir(), '.claude.json');
  const config = readConfig(configPath);
  const cwd = realpathSync(process.cwd());
  const servers = [['user', config.mcpServers?.[name]]];
  // Local entries can be keyed by the project root rather than the current directory.
  let dir = cwd;
  while (true) {
    servers.push(['local', config.projects?.[dir]?.mcpServers?.[name]]);
    servers.push(['project', readConfig(path.join(dir, '.mcp.json')).mcpServers?.[name]]);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const found = servers.filter(([, value]) => value !== undefined);
  if (!found.length) return false;
  const identical = found.length === 1 && found[0][0] === scope &&
    found[0][1]?.command === node && JSON.stringify(found[0][1]?.args) === JSON.stringify([entry]) &&
    (found[0][1]?.type === 'stdio' || found[0][1]?.type === undefined) &&
    Object.keys(found[0][1]).every((key) => ['type', 'command', 'args', 'env'].includes(key)) &&
    (!found[0][1].env || Object.keys(found[0][1].env).length === 0);
  if (!identical) throw new Error('A conflicting firecrawl-multi entry exists; resolve it manually before installing.');
  return true;
}

/** Validate arguments and install only after a locked install and successful build. */
function main() {
  const args = process.argv.slice(2);
  let client, scope = 'user', dryRun = false;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--client') client = args[++i];
    else if (args[i] === '--scope') scope = args[++i];
    else if (args[i] === '--dry-run') dryRun = true;
    else throw new Error('Usage: node scripts/install-mcp.mjs --client claude [--scope user|local] [--dry-run]');
  }
  if (client !== 'claude' || !['user', 'local'].includes(scope)) throw new Error('Choose --client claude and --scope user or local.');
  if (!['linux', 'darwin'].includes(process.platform)) throw new Error('Only Linux, macOS and WSL are supported.');
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Node.js 22 or newer is required.');
  const pnpm = executable('pnpm');
  const claude = executable('claude');
  const add = ['mcp', 'add', '--transport', 'stdio', '--scope', scope, name, '--', node, entry];
  const manual = ['claude', ...add].map((part) => `'${part.replaceAll("'", "'\\''")}'`).join(' ');
  console.log(`Manual registration after a successful build: ${manual}`);
  const alreadyInstalled = existing(scope);
  if (dryRun) {
    console.log(`Dry run: would run locked install and build${alreadyInstalled ? '; registration already matches.' : ', then register.'}`);
    return;
  }
  // Build explicitly even when pnpm lifecycle scripts are disabled.
  run(pnpm, ['install', '--frozen-lockfile', '--ignore-scripts'], root);
  run(pnpm, ['run', 'build'], root);
  try { accessSync(entry, constants.R_OK); } catch { throw new Error('Build did not produce dist/index.js; no registration was attempted.'); }
  if (existing(scope)) { console.log('Matching registration already exists.'); return; }
  run(claude, add, process.cwd());
  console.log('Registration submitted. Check it with claude mcp list and /mcp.');
}

try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }

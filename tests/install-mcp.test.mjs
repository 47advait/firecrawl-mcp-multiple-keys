import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const installer = fileURLToPath(new URL('../scripts/install-mcp.mjs', import.meta.url));

/** Create an isolated checkout, profile and fake executables for each test. */
function fixture(t) {
  const base = mkdtempSync(path.join(tmpdir(), 'installer test '));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'checkout space');
  const home = path.join(base, 'home');
  const bin = path.join(base, 'bin');
  for (const dir of [path.join(root, 'scripts'), home, bin]) mkdirSync(dir, { recursive: true });
  copyFileSync(installer, path.join(root, 'scripts', 'install-mcp.mjs'));
  const config = path.join(home, '.claude.json');
  const log = path.join(base, 'calls');
  const fake = `#!${process.execPath}\nimport { appendFileSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';\nimport path from 'node:path';\nconst args = process.argv.slice(2);\nappendFileSync(process.env.LOG, JSON.stringify([path.basename(process.argv[1]), ...args]) + '\\n');\nif (path.basename(process.argv[1]) === 'pnpm') { if (process.env.FAIL_BUILD) process.exit(1); mkdirSync('dist', {recursive:true}); writeFileSync('dist/index.js', ''); }\nelse { const data = JSON.parse(readFileSync(process.env.CONFIG, 'utf8')); const scope = args[args.indexOf('--scope')+1]; const target = scope === 'user' ? data : ((data.projects ??= {})[process.cwd()] ??= {}); (target.mcpServers ??= {})['firecrawl-multi'] = {type:'stdio', command:args.at(-2), args:[args.at(-1)], env:{}}; writeFileSync(process.env.CONFIG, JSON.stringify(data)); }\n`;
  for (const command of ['pnpm', 'claude']) writeFileSync(path.join(bin, command), fake, { mode: 0o755 });
  writeFileSync(config, JSON.stringify({ mcpServers: { other: { command: 'other', env: { TOKEN: 'secret-value' } } } }));
  const env = { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: home, PATH: bin, LOG: log, CONFIG: config, FIRECRAWL_API_KEYS: 'secret-value' };
  /** Invoke the installer without inheriting any real client configuration. */
  function run(args = [], extra = {}, cwd = root) {
    return spawnSync(process.execPath, [path.join(root, 'scripts', 'install-mcp.mjs'), '--client', 'claude', ...args], { cwd, env: { ...env, ...extra }, encoding: 'utf8' });
  }
  return { root, home, bin, config, log, run };
}

test('dry run is read-only and apply is idempotent with paths containing spaces', (t) => {
  const f = fixture(t);
  const before = readFileSync(f.config, 'utf8');
  let result = f.run(['--dry-run']);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(f.config, 'utf8'), before);
  assert.equal(existsSync(f.log), false);
  result = f.run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(f.run().status, 0);
  const calls = readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.filter((call) => call[0] === 'claude').length, 1);
  assert.deepEqual(calls[0], ['pnpm', 'install', '--frozen-lockfile', '--ignore-scripts']);
  assert.deepEqual(calls[1], ['pnpm', 'run', 'build']);
  assert.deepEqual(calls[2].slice(-2), [process.execPath, path.join(f.root, 'dist/index.js')]);
  assert.equal(JSON.parse(readFileSync(f.config)).mcpServers.other.env.TOKEN, 'secret-value');
  assert.doesNotMatch(result.stdout + result.stderr + readFileSync(f.log, 'utf8'), /secret-value/);
});

test('conflicts across scopes are rejected without revealing configuration', (t) => {
  const f = fixture(t);
  writeFileSync(f.config, JSON.stringify({ projects: { [f.root]: { mcpServers: { 'firecrawl-multi': { command: 'secret-value' } } } } }));
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /conflicting/);
  assert.doesNotMatch(result.stdout + result.stderr, /secret-value/);
  assert.equal(existsSync(f.log), false);
});

test('local scope registers privately and does not modify project config', (t) => {
  const f = fixture(t);
  assert.equal(f.run(['--scope', 'local'], {}, f.home).status, 0);
  assert.equal(f.run(['--scope', 'local'], {}, f.home).status, 0);
  assert.equal(existsSync(path.join(f.home, '.mcp.json')), false);
  assert.ok(JSON.parse(readFileSync(f.config)).projects[f.home].mcpServers['firecrawl-multi']);
  assert.notEqual(f.run([], {}, f.home).status, 0);
});

test('missing CLI and failed install never register', (t) => {
  const f = fixture(t);
  rmSync(path.join(f.bin, 'claude'));
  let result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /claude is required/);
  assert.equal(existsSync(f.log), false);
  writeFileSync(path.join(f.bin, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  result = f.run([], { FAIL_BUILD: '1' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /pnpm install failed/);
  assert.equal(readFileSync(f.log, 'utf8').trim().split('\n').length, 1);
});

test('malformed configuration is rejected and secrets are not printed', (t) => {
  const f = fixture(t);
  writeFileSync(f.config, 'secret-value invalid json');
  const result = f.run(['--dry-run']);
  assert.notEqual(result.status, 0);
  assert.doesNotMatch(result.stderr + result.stdout, /secret-value/);
});

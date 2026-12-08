// Manage invited testers (multi-user). Runs wrangler against the live KV namespace. Requires `npx wrangler login`.
//   npm run users -w backend -- list
//   npm run users -w backend -- add <name> [--cap 1] [--tz America/New_York] [--type]   (makes a passcode unless --type)
//   npm run users -w backend -- passcode <name> [--type]   new passcode; signs out their devices
//   npm run users -w backend -- cap <name> <usd>          monthly AI limit (their scans bill to your Anthropic key)
//   npm run users -w backend -- tz <name> <IANA zone>
//   npm run users -w backend -- disable <name> | enable <name>   disable = signed out at once, can't log in
//   npm run users -w backend -- remove <name>             deletes their record and every key of theirs in KV
// Their Google Sheet stays in their own Drive; removing them never touches it.
// See docs/testers.md.

import { pbkdf2Sync, randomBytes, randomInt } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const backendDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ITERATIONS = 20000; // must match DEFAULT_PBKDF2_ITERATIONS in src/crypto.ts
const ID_RE = /^[a-z0-9-]{2,20}$/;
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function hashPasscode(passcode) {
  const salt = randomBytes(16);
  return `pbkdf2_sha256$${ITERATIONS}$${b64url(salt)}$${b64url(pbkdf2Sync(passcode, salt, ITERATIONS, 32, 'sha256'))}`;
}

/** e.g. "mk7q-2xpa-r9tb": easy to read out, ~62 bits. */
function makePasscode() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  const group = () => Array.from({ length: 4 }, () => abc[randomInt(abc.length)]).join('');
  return `${group()}-${group()}-${group()}`;
}

function ask(prompt) {
  return new Promise((ok, fail) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    if (!stdin.isTTY) return fail(new Error('Run this in a terminal (PowerShell).'));
    stdin.setRawMode(true); stdin.resume(); stdin.setEncoding('utf8');
    let v = '';
    const done = () => { stdin.off('data', on); stdin.setRawMode(false); stdin.pause(); process.stdout.write('\n'); };
    function on(chunk) {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') { done(); return ok(v); }
        if (c === '\u0003') { done(); return fail(new Error('Cancelled')); }
        if (c === '\u007f' || c === '\b') { v = v.slice(0, -1); continue; }
        v += c; process.stdout.write('*');
      }
    }
    stdin.on('data', on);
  });
}

function wrangler(args, input) {
  const r = spawnSync(`npx wrangler ${args}`, { cwd: backendDir, shell: true, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  if (r.status !== 0) {
    console.error((r.stderr || r.stdout || '').trim());
    process.exit(1);
  }
  return r.stdout;
}

const KV = '--binding PLATES_KV --remote';
const q = (s) => `"${s.replace(/"/g, '')}"`;

function kvGet(key) {
  const r = spawnSync(`npx wrangler kv key get ${q(key)} ${KV} --text`, { cwd: backendDir, shell: true, encoding: 'utf8' });
  if (r.status !== 0) return null;
  const out = r.stdout.trim();
  return out && !/^Value not found/i.test(out) ? out : null;
}

function withTempFile(content, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'plates-'));
  const file = join(dir, 'value.json');
  try {
    writeFileSync(file, content, { mode: 0o600 });
    return fn(file);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const kvPut = (key, value) => withTempFile(value, (file) => wrangler(`kv key put ${q(key)} ${KV} --path ${q(file)}`));
const kvDelete = (key) => wrangler(`kv key delete ${q(key)} ${KV}`);
const kvList = (prefix) => JSON.parse(wrangler(`kv key list ${KV} --prefix ${q(prefix)}`)).map((k) => k.name);

function idFrom(name) {
  const id = String(name ?? '').trim().toLowerCase().replace(/\s+/g, '-');
  if (!ID_RE.test(id) || id === 'owner') {
    console.error('Name must be 2–20 letters, numbers or dashes (and not "owner").');
    process.exit(1);
  }
  return id;
}

function load(id) {
  const raw = kvGet(`user:${id}`);
  if (!raw) { console.error(`No tester called "${id}".`); process.exit(1); }
  return JSON.parse(raw);
}
const save = (u) => kvPut(`user:${u.id}`, JSON.stringify(u));

function validTz(tz) {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

function flag(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function newPasscode(args) {
  if (!args.includes('--type')) {
    const p = makePasscode();
    console.log(`\nTheir passcode: ${p}\nSend it to them privately (not in a public place). It isn't stored anywhere; run "passcode" again to make a new one.\n`);
    return p;
  }
  for (;;) {
    const a = await ask('Passcode for them (8+ characters): ');
    if (a.length < 8) { console.log('Too short.'); continue; }
    if (a !== (await ask('Type it again: '))) { console.log("They don't match."); continue; }
    return a;
  }
}

const [cmd, nameArg, ...rest] = process.argv.slice(2);
const args = [nameArg, ...rest].filter((a) => a !== undefined);

switch (cmd) {
  case 'list': {
    const ids = kvList('user:').map((k) => k.slice(5));
    if (!ids.length) console.log('No testers yet.');
    for (const id of ids) {
      const u = load(id);
      console.log(`${u.name} (${u.id})  cap $${u.ai_cap_usd}/mo  ${u.tz}${u.disabled ? '  DISABLED' : ''}  added ${u.created.slice(0, 10)}`);
    }
    break;
  }
  case 'add': {
    const id = idFrom(nameArg);
    if (kvGet(`user:${id}`)) { console.error(`"${id}" already exists.`); process.exit(1); }
    const cap = Number(flag(args, '--cap') ?? 1);
    const tz = flag(args, '--tz') ?? 'America/Chicago';
    if (!(cap >= 0 && cap <= 20)) { console.error('--cap must be 0–20 (US dollars a month).'); process.exit(1); }
    if (!validTz(tz)) { console.error(`Unknown time zone "${tz}". Use one like America/New_York.`); process.exit(1); }
    const passcode = await newPasscode(args);
    save({ id, name: String(nameArg).trim(), passcode_hash: hashPasscode(passcode), ai_cap_usd: cap, tz, created: new Date().toISOString() });
    console.log(`Added ${id}. They log in with name "${id}" and that passcode. See docs/testers.md for what to send them.`);
    break;
  }
  case 'passcode': {
    const u = load(idFrom(nameArg));
    u.passcode_hash = hashPasscode(await newPasscode(args));
    save(u);
    kvPut(`u:${u.id}:auth:sessions_valid_after`, String(Math.floor(Date.now() / 1000)));
    console.log('Passcode changed. Their devices are signed out within about a minute.');
    break;
  }
  case 'cap': {
    const u = load(idFrom(nameArg));
    const cap = Number(rest[0]);
    if (!(cap >= 0 && cap <= 20)) { console.error('Cap must be 0–20 (US dollars a month).'); process.exit(1); }
    u.ai_cap_usd = cap; save(u);
    console.log(`${u.id}: AI cap $${cap}/month.`);
    break;
  }
  case 'tz': {
    const u = load(idFrom(nameArg));
    if (!validTz(rest[0])) { console.error('Unknown time zone. Use one like America/New_York.'); process.exit(1); }
    u.tz = rest[0]; save(u);
    console.log(`${u.id}: time zone ${u.tz}.`);
    break;
  }
  case 'disable':
  case 'enable': {
    const u = load(idFrom(nameArg));
    u.disabled = cmd === 'disable'; save(u);
    console.log(`${u.id} ${cmd}d.${cmd === 'disable' ? ' Their devices are signed out within about a minute.' : ''}`);
    break;
  }
  case 'remove': {
    const u = load(idFrom(nameArg));
    const keyHash = kvGet(`u:${u.id}:shortcut:key_hash`);
    if (keyHash) kvDelete(`skey:${keyHash}`);
    const keys = kvList(`u:${u.id}:`);
    if (keys.length) withTempFile(JSON.stringify(keys), (file) => wrangler(`kv bulk delete ${q(file)} ${KV} --force`));
    kvDelete(`user:${u.id}`);
    console.log(`Removed ${u.id} and ${keys.length} stored item(s). Their Google Sheet is still in their own Drive.`);
    break;
  }
  default:
    console.log('Usage: npm run users -w backend -- list | add <name> [--cap 1] [--tz Zone] [--type] | passcode <name> | cap <name> <usd> | tz <name> <Zone> | disable <name> | enable <name> | remove <name>');
}

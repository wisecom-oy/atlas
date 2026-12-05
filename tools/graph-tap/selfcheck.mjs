/**
 * End-to-end self-check for graph-tap. No network, no credentials.
 *
 * Runs the real tap over a child process talking to a local server, then asserts
 * on the capture it produced. The first assertion is the one that matters: a
 * bearer token must never reach a capture file. The rest cover the parsing that
 * makes a capture readable -- token elision, id templating, and gzip error
 * decoding, which is easy to break and silently degrades to binary noise.
 *
 * Run with: tools/graph-tap/graph-tap selfcheck
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { gzipSync } from 'node:zlib';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalize_url } from './redact.mjs';
import { header_value, pick_headers } from './headers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const work = mkdtempSync(join(tmpdir(), 'graph-tap-selfcheck-'));
const capture = join(work, 'capture.jsonl');
const TOKEN = 'eyJ0eXAiOiJKV1QiLCJhbGciOiJSUzI1NiJ9.SECRET_BEARER_TOKEN.signature';

const server = createServer((req, res) => {
  if (req.url.startsWith('/error')) {
    // Graph gzips its error payloads; the tap must inflate before parsing.
    const body = gzipSync(
      JSON.stringify({
        error: { code: 'ErrorItemNotFound', message: 'The specified object\n  was not found.' },
      }),
    );
    res.writeHead(404, {
      'content-type': 'application/json',
      'content-encoding': 'gzip',
      'retry-after': '17',
      'x-ms-ags-diagnostic': JSON.stringify({ ServerInfo: { DataCenter: 'West Europe' } }),
    });
    res.end(body);
    return;
  }
  // Answers 202 with headers, then never finishes the body it promised. The caller cancels the
  // body it does not need, which is what a chunked upload does (issue #373).
  if (req.url.startsWith('/accepted-then-stalls')) {
    res.writeHead(202, { 'content-type': 'application/json', 'content-length': '100000' });
    res.flushHeaders();
    res.write('{');
    return;
  }
  // Promises more than it sends, then drops the connection: a genuinely truncated body.
  if (req.url.startsWith('/truncated')) {
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': '100000' });
    res.write('{"value":[');
    setTimeout(() => res.destroy(), 10);
    return;
  }
  // Drops the socket before writing any status line, so the failure lands before headers.
  if (req.url.startsWith('/no-headers')) {
    req.socket.destroy();
    return;
  }
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"value":[]}');
});

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

const long_id = 'AAMkAGI2THVSAAA' + 'x'.repeat(60);
const child = join(work, 'child.mjs');
writeFileSync(
  child,
  `
const auth = { Authorization: 'Bearer ${TOKEN}' };
await fetch('${base}/v1.0/users/user@example.com/messages/${long_id}', { headers: auth });
await fetch('${base}/v1.0/users/user@example.com/messages/delta?$deltatoken=${'D'.repeat(500)}&$select=id,subject', { headers: auth });
await fetch('${base}/error/v1.0/users/00000000-1111-2222-3333-444444444444/drive', { headers: auth });
await fetch('${base}/v1.0/upload?tempauth=${'T'.repeat(200)}', { method: 'POST', headers: auth, body: '{"hello":"world"}' });

// A 202 whose body the caller deliberately cancels: the status is known and must survive.
const accepted = await fetch('${base}/accepted-then-stalls', { method: 'PUT', headers: auth, body: 'chunk' });
if (accepted.status !== 202) throw new Error('expected 202, got ' + accepted.status);
await accepted.body.cancel();

// A body that really is truncated: still a 200, still a failure.
await fetch('${base}/truncated', { headers: auth }).then((r) => r.text()).catch(() => {});

// Nothing listening, so the failure lands before any response header.
await fetch('${base}/no-headers', { headers: auth }).catch(() => {});

// Give the tap's error subscribers a tick to land before the process exits.
await new Promise((resolve) => setTimeout(resolve, 150));
`,
);

// Must be async: spawnSync would block this process's event loop, so the local
// server could never answer the child and the two would deadlock.
const child_proc = spawn(process.execPath, [child], {
  env: {
    ...process.env,
    NODE_OPTIONS: `--import="${join(here, 'tap.mjs')}"`,
    GRAPH_TAP_OUT: capture,
    GRAPH_TAP_ALL: '1', // the local server is not a Microsoft host
    GRAPH_TAP_QUIET: '1',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let child_err = '';
child_proc.stderr.on('data', (d) => (child_err += d));
const status = await new Promise((resolve, reject) => {
  child_proc.on('error', reject);
  child_proc.on('close', resolve);
});
server.closeAllConnections();
server.close();
assert.equal(status, 0, `child process failed: ${child_err}`);

const raw = readFileSync(capture, 'utf8');
const records = raw
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));

const checks = [];
const skipped = [];
const check = (name, fn) => {
  fn();
  checks.push(name);
};

/**
 * The `undici:request:bodyChunkSent` and `bodyChunkReceived` channels do not fire on every Node
 * release, and where they do not, the tap sees no body bytes at all: no `tx`, no `rx`, and no
 * buffered error payload to decode. The checks that read those are reported as skipped rather
 * than asserted, so the self-check stays usable and the gap stays visible instead of being
 * quietly asserted away.
 */
const body_chunks_observable = records.some((r) => (r.rx ?? 0) > 0 || (r.tx ?? 0) > 0);
const check_body = (name, fn) => {
  if (!body_chunks_observable) {
    skipped.push(name);
    return;
  }
  check(name, fn);
};

check('bearer token never reaches the capture', () => {
  assert.ok(!raw.includes('SECRET_BEARER_TOKEN'), 'token found in capture');
  assert.ok(!raw.toLowerCase().includes('authorization'), 'authorization header recorded');
});

check('every request was captured, once each', () => assert.equal(records.length, 7));

check('a cancelled 202 body keeps its status and its reason (issue #373)', () => {
  const rec = records.find((r) => r.url.includes('accepted-then-stalls'));
  assert.ok(rec, 'no record for the cancelled 202');
  assert.equal(rec.status, 202, 'HTTP status was discarded by the body cancellation');
  assert.ok(rec.failed, 'a cancelled body must not read as a clean 202');
});

check('a truncated body keeps its status and its reason', () => {
  const rec = records.find((r) => r.url.includes('truncated'));
  assert.ok(rec, 'no record for the truncated response');
  assert.equal(rec.status, 200);
  assert.ok(rec.failed, 'a truncated body must not read as a complete 200');
});

check('a failure before any response header carries no status', () => {
  const rec = records.find((r) => r.url.includes('no-headers'));
  assert.ok(rec, 'no record for the connection failure');
  assert.equal(rec.status, undefined, 'invented a status for a request that never got one');
  assert.ok(rec.failed);
});

check('long opaque ids are templated', () => {
  assert.ok(
    records.some((r) => r.url.includes('/messages/{id}')),
    `expected {id} template, got: ${records.map((r) => r.url).join(' ')}`,
  );
});

check('upns and guids are templated', () => {
  assert.ok(records.every((r) => !r.url.includes('user@example.com')));
  assert.ok(records.some((r) => r.url.includes('{upn}')));
  assert.ok(records.some((r) => r.url.includes('{guid}')));
});

check('delta tokens are elided to a byte count', () => {
  const delta = records.find((r) => r.url.includes('$deltatoken'));
  assert.match(delta.url, /\$deltatoken=<500b>/);
  assert.ok(delta.url.includes('$select=id,subject'), 'useful params must survive');
});

check('download-url credentials are elided', () => {
  const upload = records.find((r) => r.url.includes('tempauth'));
  assert.match(upload.url, /tempauth=<200b>/);
  assert.ok(!upload.url.includes('TTTT'));
});

check_body('gzipped graph errors are decoded and flattened', () => {
  const err = records.find((r) => r.status === 404);
  assert.equal(err.graph_error.code, 'ErrorItemNotFound');
  assert.equal(err.graph_error.message, 'The specified object was not found.');
});

check('throttling headers kept, diagnostic noise dropped', () => {
  const err = records.find((r) => r.status === 404);
  assert.equal(err.res_headers['retry-after'], '17');
  assert.ok(!('x-ms-ags-diagnostic' in err.res_headers));
  assert.ok(!('content-type' in (err.res_headers ?? {})), 'plain JSON content-type is noise');
});

check('timing is recorded', () => {
  const upload = records.find((r) => r.method === 'POST');
  assert.equal(typeof upload.ms, 'number');
});

check_body('byte counts are recorded', () => {
  const upload = records.find((r) => r.method === 'POST');
  assert.equal(upload.tx, 17, 'request body bytes'); // {"hello":"world"} is 17 bytes
  const answered = records.filter((r) => r.status !== undefined);
  assert.ok(
    answered.every((r) => r.rx > 0),
    'a request that got a response recorded no bytes',
  );
});

check('request bodies are not recorded without --bodies', () => {
  assert.ok(!raw.includes('hello'), 'body captured despite --bodies being off');
});

/**
 * Tenant content in URLs, checked directly against the shared redaction module:
 * these shapes need real Microsoft 365 hosts, which a local server cannot be.
 */
const G1 = '11111111-2222-3333-4444-555555555555';
const G2 = '66666666-7777-8888-9999-000000000000';
const TENANT_SHAPES = [
  [
    'https://graph.microsoft.com',
    '/v1.0/users/jane@contoso.com/drive/root:/Finance/Q1%20budget.xlsx:/content',
    'graph.microsoft.com/v1.0/users/{upn}/drive/root:/{path}:/content',
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/sites/contoso.sharepoint.com:/sites/finance-team',
    'graph.microsoft.com/v1.0/sites/{host}:/{path}',
  ],
  [
    'https://graph.microsoft.com',
    `/v1.0/sites/contoso.sharepoint.com,${G1},${G2}/drives`,
    'graph.microsoft.com/v1.0/sites/{site}/drives',
  ],
  [
    'https://contoso-my.sharepoint.com',
    `/personal/jane_contoso_com/_api/v2.0/drives/b!AbC123/items/01ABCDEF/uploadSession?guid='${G1}'&tempauth=xyz`,
    "{tenant}-my.sharepoint.com/personal/{upn}/_api/v2.0/drives/{id}/items/{id}/uploadSession?guid='{value}'&tempauth=<3b>",
  ],
  [
    'https://contoso.sharepoint.com',
    '/sites/finance-team/Shared%20Documents/Q1%20budget.xlsx',
    '{tenant}.sharepoint.com/sites/{site}/{path}/{path}',
  ],
  [
    'https://graph.microsoft.com',
    `/v1.0/users?$filter=startswith(displayName,'finance')&$search="budget"`,
    "graph.microsoft.com/v1.0/users?$filter=startswith(displayName,'{value}')&$search={value}",
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/users/jane/mailFolders/inbox/messages/AAMk1/attachments',
    'graph.microsoft.com/v1.0/users/{id}/mailFolders/inbox/messages/{id}/attachments',
  ],
  [
    'https://login.microsoftonline.com',
    '/contoso.onmicrosoft.com/oauth2/v2.0/token',
    'login.microsoftonline.com/{tenant}/oauth2/v2.0/token',
  ],
  [
    'https://login.microsoftonline.com',
    '/common/discovery/instance',
    'login.microsoftonline.com/common/discovery/instance',
  ],
  [
    'https://outlook.office.com',
    "/api/v2.0/Users('jane@contoso.com')/Messages('AAMk')/AttachmentSessions('x')?authtoken=abcd",
    "outlook.office.com/api/v2.0/Users('{value}')/Messages('{value}')/AttachmentSessions('{value}')?authtoken=<4b>",
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/users/x/messages?$filter=from/emailAddress/address eq jane@contoso.com',
    'graph.microsoft.com/v1.0/users/{id}/messages?$filter=from/emailAddress/address eq {upn}',
  ],
  [
    'https://graph.microsoft.com',
    '/v1.0/users/jane@contoso.com/messages/AAMk1',
    'graph.microsoft.com/v1.0/users/{upn}/messages/{id}',
  ],
];

/** Teams thread ids contain an `@` but are not UPNs; Atlas sends them percent-encoded. */
const TEAMS_THREAD_SHAPES = [
  [
    `/v1.0/teams/${G1}/channels/19%3Aabc123%40thread.tacv2/messages/1700000000000/hostedContents/aWQ9eF8wLHR5cGU9MSx1cmw9aHR0cHM6Ly9leGFtcGxl/$value`,
    'graph.microsoft.com/v1.0/teams/{guid}/channels/{channel}/messages/{n}/hostedContents/{id}/$value',
  ],
  [
    `/v1.0/teams/${G1}/channels/19:abc123@thread.skype/messages/delta`,
    'graph.microsoft.com/v1.0/teams/{guid}/channels/{channel}/messages/delta',
  ],
  [
    `/v1.0/chats/19:${G1}_${G2}@unq.gbl.spaces/messages`,
    'graph.microsoft.com/v1.0/chats/{thread}/messages',
  ],
  [
    '/v1.0/chats/19:meeting_abc123@thread.v2/members',
    'graph.microsoft.com/v1.0/chats/{thread}/members',
  ],
];

check('teams thread ids are templated as channels or threads, not upns', () => {
  for (const [path, expected] of TEAMS_THREAD_SHAPES) {
    assert.equal(normalize_url('https://graph.microsoft.com', path), expected);
  }
});

check('tenant content in urls is templated (paths, sites, hosts, literals, tenants)', () => {
  for (const [origin, path, expected] of TENANT_SHAPES) {
    const got = normalize_url(origin, path);
    assert.equal(got, expected);
    assert.ok(!/contoso|finance|budget|jane/i.test(got), `tenant content survived: ${got}`);
  }
});

/**
 * Response headers as undici publishes them over HTTP/2, which is how fetch reaches Graph. The
 * local server above speaks HTTP/1.1 only, and an HTTP/2 server would need a TLS certificate, so
 * this shape is checked directly against the header reader (issue #1026).
 */
check('http/2 response headers are read like http/1.1 ones', () => {
  const allow = new Set(['retry-after', 'x-ms-throttle-scope']);
  const h1 = ['Retry-After', '108', 'Content-Encoding', 'gzip', 'Request-Id', 'abc'].map((v) =>
    Buffer.from(v),
  );
  const h2 = Object.assign(Object.create(null), {
    'retry-after': '108',
    'content-encoding': 'gzip',
    'x-ms-throttle-scope': ['Mailbox/App', 'Mailbox/App/Concurrency'],
    'request-id': 'abc',
  });

  assert.deepEqual(pick_headers(h1, allow), { 'retry-after': '108' });
  assert.deepEqual(pick_headers(h2, allow), {
    'retry-after': '108',
    'x-ms-throttle-scope': 'Mailbox/App/Concurrency',
  });
  assert.equal(header_value(h1, 'content-encoding'), 'gzip');
  assert.equal(header_value(h2, 'content-encoding'), 'gzip');
  assert.equal(header_value(h2, 'location'), undefined);
  assert.deepEqual(pick_headers(undefined, allow), {});
});

for (const name of checks) console.log(`  ok  ${name}`);
for (const name of skipped)
  console.log(`  --  ${name} (this runtime emits no response body chunks)`);
console.log(
  `\n${checks.length} checks passed${skipped.length ? `, ${skipped.length} skipped` : ''}`,
);

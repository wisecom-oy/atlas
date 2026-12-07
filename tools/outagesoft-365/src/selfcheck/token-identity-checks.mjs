/**
 * End-to-end checks that a client's retries of the token request are one request.
 *
 * MSAL puts a fresh `client-request-id` on the token URL for every getToken, so a
 * client that retries token acquisition sends a different URL each time. The child
 * here does the same through `node:https`, the way `@azure/identity` does, under an
 * identity outage. Verdict 7, the outage table and replay must all treat those
 * attempts as one request; a client that gives up and exits 0 must still fail verdict 7.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { write_report } from '../report/write-report.mjs';
import { read_run, run_cli, write_script } from './run-harness.mjs';

/** Posts to the token endpoint up to TOKEN_ATTEMPTS times, 150 ms apart, until one returns 200. */
const TOKEN_CHILD = `
import https from 'node:https';
import { randomUUID } from 'node:crypto';
const TOKEN = 'https://login.microsoftonline.com/organizations/oauth2/v2.0/token';
const post = () => new Promise((resolve) => {
  const req = https.request(TOKEN + '?client-request-id=' + randomUUID(), {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); res.on('error', () => resolve(null)); });
  req.on('error', () => resolve(null));
  req.end('grant_type=client_credentials&scope=https%3A%2F%2Fgraph.microsoft.com%2F.default');
});
let status = null;
for (let i = 0; i < Number(process.env.TOKEN_ATTEMPTS) && status !== 200; i += 1) {
  if (i) await new Promise((r) => setTimeout(r, 150));
  status = await post();
}
`;

/** Runs the token child once with `args` and returns the run's files and its report. */
async function run_token_child({ work, fake, script, name, args, attempts }) {
  const run_dir = join(work, name);
  const result = await run_cli(
    [
      'run',
      ...args,
      '--upstream',
      fake.base,
      '--quiet',
      '--out',
      run_dir,
      '--',
      process.execPath,
      script,
    ],
    { cwd: work, env: { TOKEN_ATTEMPTS: String(attempts) } },
  );
  assert.equal(result.code, 0, `${name} failed:\n${result.stderr}`);
  await write_report(run_dir);
  const report = JSON.parse(readFileSync(join(run_dir, 'report.json'), 'utf8'));
  return { ...read_run(run_dir), run_dir, report };
}

/** The verdict row with this number from a report. */
function verdict(report, number) {
  return report.verdicts.find((v) => v.number === number);
}

/** The occurrences of the faulted attempts, in arrival order. */
function faulted_occurrences(entries) {
  return entries.filter((e) => e.fault && !e.fault.skipped).map((e) => e.occurrence);
}

/** Runs the token retry scenarios and registers their checks. */
export async function run_token_identity_checks({ work, fake, check }) {
  const script = write_script(work, 'token-child.mjs', TOKEN_CHILD);
  const outage = ['--profile', 'passthrough', '--seed', 'token'];
  const recovered = await run_token_child({
    work,
    fake,
    script,
    name: 'run-token-recovered',
    args: [...outage, '--outage', 'identity:0ms:700ms:connection_reset'],
    attempts: 50,
  });
  const tokens = recovered.entries.filter((e) => e.service === 'identity');

  await check('token retries with a new client-request-id each share one identity', () => {
    assert.ok(tokens.length >= 3, `only ${tokens.length} token requests`);
    assert.equal(new Set(tokens.map((e) => e.url_key)).size, tokens.length);
    assert.equal(new Set(tokens.map((e) => e.identity_key)).size, 1);
    assert.deepEqual(
      tokens.map((e) => e.occurrence),
      tokens.map((_, i) => i + 1),
    );
    assert.ok(faulted_occurrences(tokens).length >= 2, 'the outage faulted too few attempts');
    assert.equal(tokens.at(-1).delivered.status, 200);
  });
  await check('verdict 7 passes when a later token retry succeeds', () => {
    const row = verdict(recovered.report, 7);
    assert.equal(row.verdict, 'PASS', row.summary);
    assert.equal(row.evidence.injected_failure_chains, 1);
  });
  await check(
    'the outage table counts every token retry as an attempt of one request and one chain',
    () => {
      const [window] = recovered.report.outages;
      assert.equal(window.service, 'identity');
      assert.equal(window.distinct_urls, 1);
      assert.equal(window.attempts_per_url.max, window.requests);
      assert.ok(window.requests >= 2);
      const { recovered: done, unrecovered, not_retried } = window.chains;
      assert.deepEqual([done, unrecovered, not_retried], [1, 0, 0]);
    },
  );

  const replay = await run_token_child({
    work,
    fake,
    script,
    name: 'run-token-replay',
    args: ['--replay', recovered.run_dir],
    attempts: 50,
  });
  await check(
    '--replay lands token faults on the same attempts despite new correlation ids',
    () => {
      const scheduled = faulted_occurrences(tokens).length;
      assert.deepEqual(replay.run.replay, {
        of: 'run-token-recovered',
        scheduled,
        applied: scheduled,
        not_encountered: 0,
        unscheduled_requests: 0,
      });
      assert.deepEqual(faulted_occurrences(replay.entries), faulted_occurrences(tokens));
    },
  );

  const swallowed = await run_token_child({
    work,
    fake,
    script,
    name: 'run-token-swallowed',
    args: [...outage, '--outage', 'identity:0ms:10s:connection_reset'],
    attempts: 3,
  });
  await check('verdict 7 fails when the token request never succeeds and the child exits 0', () => {
    assert.equal(faulted_occurrences(swallowed.entries).length, 3);
    const row = verdict(swallowed.report, 7);
    assert.equal(row.verdict, 'FAIL', row.summary);
    assert.equal(row.evidence.never_satisfied, 1);
  });
}

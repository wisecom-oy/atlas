/**
 * End-to-end checks for the status faults of issue #908 through the real `run` path: what the
 * client sees, a profile rate narrowed by --services, the journal and report categories, and an
 * exact replay.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { write_report } from '../report/write-report.mjs';
import {
  read_observations,
  read_run,
  run_cli,
  write_profile,
  write_script,
} from './run-harness.mjs';

/** Drive requests draw transient_403 at the 95 % cap with a chosen code; --services spares Outlook. */
const PROFILE = {
  id: 'status-faults',
  severity: 2,
  rates: { transient_403: 1 },
  params: { transient_403: { code: 'activityBlocked' } },
};

/** Forces each status fault once and makes two unforced requests the profile decides. */
const STATUS_CHILD = `
import { writeFileSync } from 'node:fs';
const G = 'https://graph.microsoft.com/v1.0';
const obs = {};
async function probe(name, url, fault) {
  const headers = fault ? { 'x-outagesoft-force': fault } : {};
  const res = await fetch(G + url, { headers });
  const text = await res.text();
  let code = null;
  try { code = JSON.parse(text).error?.code ?? null; } catch {}
  obs[name] = { status: res.status, retry_after: res.headers.get('retry-after'), code };
}
await probe('timeout_408', '/users?$top=7', 'request_timeout_408');
await probe('storage_507', '/users/user@example.com/messages?$top=7', 'insufficient_storage_507');
await probe('bandwidth_509', '/users/user@example.com/drive/root/children?$top=7', 'bandwidth_509');
await probe('bandwidth_509_bare', '/sites/s1/drive/root/children', 'bandwidth_509_no_retry_after');
await probe('forbidden_403', '/users/user@example.com/events', 'transient_403');
// The rate is clamped to 95 %, so the drive probe repeats until the profile lands, up to 6 times.
for (let i = 0; i < 6 && obs.drive_by_rate?.status !== 403; i += 1)
  await probe('drive_by_rate', '/users/user@example.com/drive/root/children');
await probe('outlook_filtered', '/users/user@example.com/messages');
writeFileSync(process.env.OBS_FILE, JSON.stringify(obs));
`;

/** Runs the child under the status profile, or replays `replay_of`; returns the run and observations. */
async function run_status(work, fake, name, replay_of) {
  const run_dir = join(work, name);
  const obs_file = join(work, `${name}.json`);
  const script = join(work, 'status-faults-child.mjs');
  const profile = join(work, 'status-faults-profile.json');
  const plan = replay_of
    ? ['--replay', replay_of]
    : ['--profile-file', profile, '--seed', 'status', '--services', 'onedrive,sharepoint'];
  const result = await run_cli(
    [
      'run',
      ...plan,
      '--upstream',
      fake.base,
      '--quiet',
      '--out',
      run_dir,
      '--',
      process.execPath,
      script,
    ],
    { cwd: work, env: { OBS_FILE: obs_file, OUTAGESOFT_TEST_FORCE: replay_of ? '0' : '1' } },
  );
  assert.equal(result.code, 0, `${name} failed:\n${result.stderr}`);
  return { run_dir, obs: read_observations(obs_file), ...read_run(run_dir) };
}

/** Registers the status-fault end-to-end checks. */
export async function run_status_fault_run_checks({ work, fake, check }) {
  write_script(work, 'status-faults-child.mjs', STATUS_CHILD);
  write_profile(work, 'status-faults-profile.json', PROFILE);
  const source = await run_status(work, fake, 'run-status-faults');

  await check('status faults reach the client with their status, code and Retry-After', () => {
    const { obs } = source;
    assert.deepEqual(obs.timeout_408, { status: 408, retry_after: null, code: 'UnknownError' });
    assert.deepEqual(obs.storage_507, {
      status: 507,
      retry_after: null,
      code: 'ErrorQuotaExceeded',
    });
    assert.equal(obs.bandwidth_509.status, 509);
    assert.match(String(obs.bandwidth_509.retry_after), /^\d+$/);
    assert.equal(obs.bandwidth_509.code, 'activityLimitReached');
    assert.deepEqual(
      [obs.bandwidth_509_bare.status, obs.bandwidth_509_bare.retry_after],
      [509, null],
    );
    assert.deepEqual([obs.forbidden_403.status, obs.forbidden_403.code], [403, 'activityBlocked']);
  });
  await check('a transient_403 rate lands on --services and spares the rest', () => {
    assert.deepEqual(
      [source.obs.drive_by_rate.status, source.obs.drive_by_rate.code],
      [403, 'activityBlocked'],
    );
    assert.equal(source.obs.outlook_filtered.status, 200);
    const by_rate = source.entries.find((e) => e.fault?.source === 'profile' && !e.fault.forced);
    assert.deepEqual(
      [by_rate?.fault.id, by_rate?.fault.params.code],
      ['transient_403', 'activityBlocked'],
    );
  });
  await check('the journal and report name each status fault in its category', async () => {
    const recorded = Object.fromEntries(
      source.entries
        .filter((e) => e.fault)
        .map((e) => [e.fault.id, [e.fault.category, e.graph_error]]),
    );
    assert.deepEqual(recorded, {
      request_timeout_408: ['server', 'UnknownError'],
      insufficient_storage_507: ['server', 'ErrorQuotaExceeded'],
      bandwidth_509: ['throttle', 'activityLimitReached'],
      bandwidth_509_no_retry_after: ['throttle', 'activityLimitReached'],
      transient_403: ['auth', 'activityBlocked'],
    });
    await write_report(source.run_dir);
    const report = readFileSync(join(source.run_dir, 'report.md'), 'utf8');
    for (const id of Object.keys(recorded)) assert.ok(report.includes(id), `report omits ${id}`);
  });
  await check('--replay reproduces every status fault on the same requests', async () => {
    const again = await run_status(work, fake, 'run-status-faults-replay', source.run_dir);
    assert.deepEqual(again.obs, source.obs);
    // Five forced faults plus at least one drawn by rate, all from the schedule this time.
    const faulted = source.entries.filter((e) => e.fault).length;
    assert.ok(faulted >= 6, `the source run recorded ${faulted} faults`);
    assert.equal(again.run.replay.scheduled, faulted);
    assert.equal(again.run.replay.applied, again.run.replay.scheduled);
    assert.equal(again.run.replay.unscheduled_requests, 0);
  });
}

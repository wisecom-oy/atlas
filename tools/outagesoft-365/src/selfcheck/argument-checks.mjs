/**
 * Checks of `run` option parsing and the validators it calls: bad values are named in the error,
 * values are taken inline or from the next argument, and repeats are refused.
 */
import assert from 'node:assert/strict';
import { parse_run_args } from '../cli/cli-args.mjs';
import { parse_outage_spec } from '../planning/outage-schedule.mjs';
import { validate_profile } from '../planning/profile-file.mjs';
import { parse_duration } from '../shared/duration.mjs';

const RUN = (...args) => parse_run_args([...args, '--', 'node', 'x.mjs']);

/** Option parsing: bad values are named, and both value forms are accepted. */
export async function run_argument_checks(check) {
  await check('invalid input is rejected with the bad value named', () => {
    assert.throws(() => RUN('--profile', 'stormy'), /stormy/);
    assert.throws(() => RUN('--faults', 'throttle_429,throtle_500'), /throtle_500/);
    assert.throws(() => RUN('--max-hold', '120'), /'120'/);
    assert.throws(() => RUN('--services', 'exchange'), /exchange/);
    assert.throws(() => RUN('--outage', 'outlook:30s:2m:slow_body'), /slow_body/);
    assert.throws(() => RUN('--intensity', '-1'), /-1/);
    assert.throws(() => RUN('--replay', 'x', '--seed', '1'), /--seed/);
    assert.throws(() => parse_run_args(['--profile', 'flaky']), /no command/);
    assert.throws(
      () => validate_profile({ id: 'x', severity: 1, rates: { throttle_429: 2 } }),
      /throttle_429/,
    );
    assert.throws(() => validate_profile({ id: 'x', severity: 1, rates: { nope: 0.1 } }), /nope/);
    assert.equal(parse_duration('1.5s'), 1500);
    assert.equal(parse_outage_spec('outlook:30s:2m:no_response').duration_ms, 120000);
  });
  await check('run options take a value inline or next, and a repeat is refused', () => {
    const inline = RUN('--seed=s1', '--max-hold=2s', '--outage=outlook:0s:1m:server_500');
    assert.deepEqual(
      inline.options,
      RUN('--seed', 's1', '--max-hold', '2s', ...['--outage', 'outlook:0s:1m:server_500']).options,
    );
    assert.equal(RUN('--quiet', '--quiet').options.quiet, true);
    assert.equal(RUN().options.profile, 'flaky');
    assert.equal(
      RUN('--outage', 'outlook:0s:1m:server_500', '--outage', 'teams:0s:1m:server_500').options
        .outages.length,
      2,
    );
    assert.throws(() => RUN('--seed', 's1', '--seed=s2'), /--seed given twice/);
    assert.throws(() => RUN('--quiet=yes'), /unknown option '--quiet'/);
    assert.throws(() => RUN('--seed='), /--seed needs a value/);
    assert.throws(() => parse_run_args(['--seed']), /--seed needs a value/);
    assert.throws(() => parse_run_args(['node', 'x.mjs']), /put -- before the command/);
  });
}

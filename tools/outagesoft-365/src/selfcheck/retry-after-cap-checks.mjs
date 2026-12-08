/**
 * Checks that the throttle faults sit on the side of Atlas's Retry-After cap they claim, and that
 * --max-hold caps an honoured Retry-After but never the one meant to cross the cap.
 *
 * The cap is read from Atlas's own source rather than restated here, so a change to it in
 * packages/m365-graph fails this check instead of silently turning a fail-fast fault into a long
 * wait (issue #905: a 315 to 3570 s range chosen against an old 300 s limit).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ATLAS_MAX_RETRY_AFTER_S } from '../faults/atlas-retry-after-cap.mjs';
import { FAULTS, RETRY_AFTER_PARAM, get_fault } from '../faults/fault-catalog.mjs';
import { plan_fault } from '../planning/fault-planner.mjs';
import { request_rng } from '../planning/seeded-random.mjs';

const ATLAS_RETRY_AFTER_SOURCE = new URL(
  '../../../../packages/m365-graph/src/retry/graph-retry-after.ts',
  import.meta.url,
);
const OVER_CAP_FAULT = 'throttle_429_retry_after_over_cap';
const REQUEST = { service: 'outlook', kind: 'read', method: 'GET' };

/** Reads `MAX_RETRY_AFTER_MS` from Atlas's source, in seconds; throws when its form changed. */
function read_atlas_max_retry_after_s() {
  const source = readFileSync(ATLAS_RETRY_AFTER_SOURCE, 'utf8');
  const match = /export const MAX_RETRY_AFTER_MS\s*=\s*([\d_\s*]+);/.exec(source);
  assert.ok(
    match,
    `MAX_RETRY_AFTER_MS is no longer a product of literals in ${source.length} chars`,
  );
  const factors = match[1].split('*').map((f) => Number(f.replaceAll('_', '').trim()));
  assert.ok(
    factors.every(Number.isFinite),
    `cannot read MAX_RETRY_AFTER_MS from '${match[1].trim()}'`,
  );
  return factors.reduce((product, f) => product * f, 1) / 1000;
}

/** The [min, max] a fault's default Retry-After can take. */
function retry_after_bounds(fault) {
  const spec = fault.params[RETRY_AFTER_PARAM];
  return Array.isArray(spec) ? spec : [spec, spec];
}

/** Plans one forced fault with the given --max-hold and returns its drawn Retry-After. */
function planned_retry_after(fault_id, max_hold_ms, seed) {
  const plan = {
    rates: {},
    params: {},
    outages: [],
    services_filter: null,
    max_hold_ms,
    replay: false,
  };
  const decision = plan_fault({
    request: REQUEST,
    elapsed_ms: 0,
    plan,
    rng: request_rng('s', `cap${seed}`, 1),
    forced_id: fault_id,
  });
  return decision.params[RETRY_AFTER_PARAM];
}

/** Registers the Retry-After cap checks. */
export async function run_retry_after_cap_checks(check) {
  await check("the tool's Retry-After cap matches MAX_RETRY_AFTER_MS in Atlas", () => {
    assert.equal(ATLAS_MAX_RETRY_AFTER_S, read_atlas_max_retry_after_s());
  });

  await check(
    'a fault marked as crossing the cap draws only above it; the rest stay at or under',
    () => {
      const cap_s = read_atlas_max_retry_after_s();
      assert.ok(get_fault(OVER_CAP_FAULT)?.crosses_retry_after_cap, OVER_CAP_FAULT);
      for (const fault of FAULTS.filter((f) => RETRY_AFTER_PARAM in f.params)) {
        const [min, max] = retry_after_bounds(fault);
        if (fault.crosses_retry_after_cap) {
          assert.ok(min > cap_s, `${fault.id} draws ${min} s, not above the ${cap_s} s cap`);
        } else {
          assert.ok(max <= cap_s, `${fault.id} draws ${max} s, above the ${cap_s} s cap`);
        }
      }
    },
  );

  await check('--max-hold caps an honoured Retry-After but not one meant to cross the cap', () => {
    const cap_s = read_atlas_max_retry_after_s();
    for (let seed = 0; seed < 20; seed += 1) {
      assert.equal(planned_retry_after('throttle_429_long_retry_after', 20_000, seed), 20);
      assert.ok(planned_retry_after('throttle_429', 1_500, seed) <= 1);
      assert.ok(planned_retry_after(OVER_CAP_FAULT, 20_000, seed) > cap_s);
    }
    const replayed = plan_fault({
      request: REQUEST,
      elapsed_ms: 0,
      plan: { max_hold_ms: 20_000, replay: true },
      rng: request_rng('s', 'replay', 1),
      replay_entry: { id: 'throttle_429_long_retry_after', params: { retry_after_s: 900 } },
    });
    assert.equal(replayed.params[RETRY_AFTER_PARAM], 20);
  });
}

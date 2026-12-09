/**
 * Pure checks for the opt-in status faults of issue #908: a 403 with a non-permission code, 408,
 * 507 and 509. They cover selection by rate, --services and outage, the code parameter, the wire
 * shapes, the report's classification, and that no built-in profile draws them.
 */
import assert from 'node:assert/strict';
import { FAULTS, get_fault } from '../faults/fault-catalog.mjs';
import { build_error_response } from '../faults/graph-error-responses.mjs';
import { plan_fault } from '../planning/fault-planner.mjs';
import { parse_outage_spec } from '../planning/outage-schedule.mjs';
import { validate_profile } from '../planning/profile-file.mjs';
import { PROFILES } from '../planning/profiles.mjs';
import { request_rng } from '../planning/seeded-random.mjs';
import { gaps_without_retry_after } from '../report/analysis/chain-analysis.mjs';
import { classify_attempt, fault_category } from '../report/analysis/fault-knowledge.mjs';

/** Each new fault, its category, its status, and one request it applies to. */
const STATUS_FAULTS = [
  ['transient_403', 'auth', 403, 'outlook'],
  ['request_timeout_408', 'server', 408, 'directory'],
  ['insufficient_storage_507', 'server', 507, 'onedrive'],
  ['bandwidth_509', 'throttle', 509, 'sharepoint'],
  ['bandwidth_509_no_retry_after', 'throttle', 509, 'transfer'],
];

const PLAN = {
  rates: {},
  params: {},
  outages: [],
  services_filter: null,
  max_hold_ms: 120000,
  replay: false,
};

/** Plans one GET on `service` under `plan`. */
function plan_get(plan, service, elapsed_ms = 0) {
  const request = { service, kind: 'read', method: 'GET' };
  return plan_fault({ request, elapsed_ms, plan, rng: request_rng('s908', service, 1) });
}

/** A profile file with one rate and optional params, validated like --profile-file. */
function profile_with(rates, params) {
  return validate_profile({ id: 'status', severity: 2, rates, params });
}

/** Builds the synthetic response for a fault on a service. */
function response_of(id, service, params = {}) {
  const context = { service, params: { sub_seed: '1', ...params }, origin: '', path: '' };
  return build_error_response(id, context);
}

/** Status faults are opt-in and land only where their rate, --services or outage puts them. */
async function run_status_fault_selection_checks(check) {
  await check('status faults are Graph-only, opt-in, and in no built-in profile', () => {
    for (const [id, category] of STATUS_FAULTS) {
      const fault = get_fault(id);
      assert.equal(fault.category, category, id);
      assert.equal(fault.opt_in, true, id);
      assert.equal(fault.forwards, false, id);
      assert.ok(!fault.services.includes('identity'), id);
      for (const profile of PROFILES) assert.ok(!(id in profile.rates), `${profile.id}: ${id}`);
    }
    const chaos = PROFILES.find((p) => p.id === 'chaos');
    const drawn = FAULTS.filter((f) => !f.opt_in).map((f) => f.id);
    assert.deepEqual(Object.keys(chaos.rates), drawn);
  });
  await check('status faults land by rate, respect --services, and are outage faults', () => {
    for (const [id, , , service] of STATUS_FAULTS) {
      const rates = profile_with({ [id]: 1 }).rates;
      assert.equal(plan_get({ ...PLAN, rates }, service)?.id, id);
      assert.equal(plan_get({ ...PLAN, rates }, 'identity'), null, `${id} reached identity`);
      const filtered = { ...PLAN, rates, services_filter: ['teams'] };
      assert.equal(plan_get(filtered, service), null, `${id} ignored --services`);
      const outage = parse_outage_spec(`${service}:0s:1m:${id}`);
      const during = plan_get({ ...PLAN, outages: [outage] }, service, 10);
      assert.deepEqual([during.id, during.source], [id, 'outage']);
    }
    const everywhere = parse_outage_spec('all:0s:1m:request_timeout_408');
    const token = plan_get({ ...PLAN, outages: [everywhere] }, 'identity', 10);
    assert.equal(token.id, 'token_endpoint_503');
    const identity_509 = parse_outage_spec('identity:0s:1m:bandwidth_509');
    assert.equal(
      plan_get({ ...PLAN, outages: [identity_509] }, 'identity', 10).id,
      'token_endpoint_429',
    );
    assert.throws(() => parse_outage_spec('outlook:0s:1m:bandwidth_509'), /does not apply/);
    assert.equal(plan_get({ ...PLAN, rates: { transient_403: 1 } }, 'transfer'), null);
  });
}

/** The transient_403 code parameter and its validation. */
async function run_status_fault_code_checks(check) {
  await check('transient_403 takes a code and refuses every missing-grant code', () => {
    const one = profile_with({ transient_403: 1 }, { transient_403: { code: 'activityBlocked' } });
    assert.equal(plan_get({ ...PLAN, ...one }, 'teams').params.code, 'activityBlocked');
    const choice = { code: { choice: ['aB1', 'cD2'] } };
    const two = profile_with({ transient_403: 1 }, { transient_403: choice });
    assert.ok(['aB1', 'cD2'].includes(plan_get({ ...PLAN, ...two }, 'teams').params.code));
    assert.equal(
      plan_get({ ...PLAN, rates: { transient_403: 1 } }, 'teams').params.code,
      'generalException',
    );
    for (const code of [
      'accessDenied',
      'ErrorAccessDenied',
      'Authorization_RequestDenied',
      'FORBIDDEN',
    ]) {
      const params = { transient_403: { code: { choice: ['ok', code] } } };
      assert.throws(() => profile_with({}, params), new RegExp(`'${code}' is a permission code`));
    }
    assert.throws(
      () => profile_with({}, { transient_403: { code: 'has space' } }),
      /not an error code/,
    );
    assert.throws(() => profile_with({}, { transient_403: { code: 7 } }), /error code/);
    assert.throws(
      () => profile_with({}, { bandwidth_509: { retry_after_s: 'x' } }),
      /non-negative/,
    );
  });
}

/** The wire shape of each status fault and how the report classifies it. */
async function run_status_fault_shape_and_report_checks(check) {
  await check('status faults have the wire shape of the service they land on', () => {
    const forbidden = response_of('transient_403', 'outlook', { code: 'activityBlocked' });
    assert.equal(forbidden.status, 403);
    assert.equal(JSON.parse(forbidden.body).error.code, 'activityBlocked');
    assert.match(JSON.parse(forbidden.body).error.innerError['request-id'], /^[0-9a-f-]{36}$/);
    const timeout = response_of('request_timeout_408', 'outlook');
    assert.deepEqual([timeout.status, timeout.retry_after_s], [408, undefined]);
    assert.equal(
      JSON.parse(response_of('insufficient_storage_507', 'outlook').body).error.code,
      'ErrorQuotaExceeded',
    );
    const full = JSON.parse(response_of('insufficient_storage_507', 'sharepoint').body).error;
    assert.equal(full.code, 'quotaLimitReached');
    const bandwidth = response_of('bandwidth_509', 'onedrive', { retry_after_s: 12 });
    assert.deepEqual([bandwidth.status, bandwidth.retry_after_s], [509, 12]);
    const inner = JSON.parse(bandwidth.body).error;
    assert.deepEqual(
      [inner.code, inner.innerError.code],
      ['activityLimitReached', 'throttledRequest'],
    );
    const bare = response_of('bandwidth_509_no_retry_after', 'onedrive', { retry_after_s: 12 });
    assert.deepEqual([bare.status, bare.headers['retry-after']], [509, undefined]);
  });
  await check('the report counts status faults as failures in their category', () => {
    for (const [id, category, status] of STATUS_FAULTS) {
      assert.equal(fault_category(id), category, id);
      const attempt = { outcome: 'complete', status, fault_id: id, fault_skipped: false };
      assert.equal(classify_attempt(attempt), 'failure', id);
    }
    const attempt = (status, t) => ({
      cls: 'failure',
      retry_after_s: null,
      status,
      t,
      total_ms: 5,
    });
    const chain = {
      attempts: [attempt(408, 0), attempt(509, 10), attempt(403, 20), attempt(200, 30)],
    };
    assert.deepEqual(gaps_without_retry_after(chain), [5, 5]);
  });
}

/** Registers the status-fault checks. */
export async function run_status_fault_unit_checks(check) {
  await run_status_fault_selection_checks(check);
  await run_status_fault_code_checks(check);
  await run_status_fault_shape_and_report_checks(check);
}

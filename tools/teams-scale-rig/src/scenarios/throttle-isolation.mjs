/**
 * Team-throttle isolation: team A is held to a fraction of its budget on the fake server while
 * team B backs up on the same container. B's wall time must stay close to its solo baseline.
 */
import { performance } from 'node:perf_hooks';
import { TENANT_ID } from '../fixture/generate-tenant.mjs';
import { open_session } from '../runner/rig-session.mjs';
import { backup_teams } from '../runner/backup-run.mjs';
import { start_process_sampler } from '../runner/process-sampler.mjs';
import {
  build_tenant,
  check,
  fresh_dir,
  measured_run,
  race_unrouted,
  start_server,
} from './shared.mjs';

const A_BUDGET_FRACTION = 0.5;
const SLOWDOWN_FACTOR = 1.5;
const SLOWDOWN_SLACK_MS = 2000;

/** Opens a backup session on a fresh store directory against the fake server. */
function open_fresh_store(server, store, name, { passphrase, args }) {
  return open_session({
    url: server.url,
    store_root: fresh_dir(store, name),
    passphrase,
    time_scale: args.time_scale,
  });
}

/** Backs up team B on its own, for the baseline wall time. */
function run_b_alone({ server, store, passphrase, args, team_b, options }) {
  return measured_run({
    container: open_fresh_store(server, store, 'throttle-solo', { passphrase, args }).container,
    server,
    team_ids: [team_b],
    options,
    time_scale: args.time_scale,
  });
}

/** Backs up A and B at once on one container, timing B on its own clock. */
async function back_up_both_timing_b({ server, container, team_a, team_b, options }) {
  let b_wall_ms = 0;
  const timed_b = async () => {
    const t0 = performance.now();
    const results = await backup_teams({
      container,
      tenant_id: TENANT_ID,
      team_ids: [team_b],
      options,
    });
    b_wall_ms = performance.now() - t0;
    return results;
  };
  const [a_results, b_results] = await race_unrouted(
    server,
    Promise.all([
      backup_teams({ container, tenant_id: TENANT_ID, team_ids: [team_a], options }),
      timed_b(),
    ]),
  );
  return { a_results, b_results, b_wall_ms };
}

/**
 * Holds team A to a fraction of its budget, then backs up A and B together on one container,
 * measuring the whole pass and B alone.
 */
async function run_a_throttled_with_b(context) {
  const { server, store, passphrase, args, team_a } = context;
  server.limiter.set_team_rate(team_a, A_BUDGET_FRACTION * args.time_scale);
  const { container } = open_fresh_store(server, store, 'throttle-concurrent', {
    passphrase,
    args,
  });
  server.stats.reset();
  const sampler = start_process_sampler();
  const started = performance.now();
  const { a_results, b_results, b_wall_ms } = await back_up_both_timing_b({
    ...context,
    container,
  }).catch((err) => {
    sampler.stop();
    throw err;
  });
  const channels = [...a_results, ...b_results].reduce((n, r) => n + r.summary.channels_scanned, 0);
  const wall_ms = performance.now() - started;
  const server_stats = server.stats.snapshot();
  return { wall_ms, server_stats, channels, b_wall_ms, mem: sampler.stop() };
}

/** The isolation checks: A was throttled, and B stayed within its bound of the solo baseline. */
function throttle_checks(alone, concurrent, team_a) {
  const { b_wall_ms } = concurrent;
  const a_throttled = concurrent.server_stats.throttled_by_team.get(team_a) ?? 0;
  const allowed_ms = alone.wall_ms * SLOWDOWN_FACTOR + SLOWDOWN_SLACK_MS;
  return [
    check('team A was actually throttled', a_throttled > 0, `${a_throttled} 429 for team A`),
    check(
      'team B is not slowed beyond the isolation bound',
      b_wall_ms <= allowed_ms,
      `B ${(b_wall_ms / 1000).toFixed(1)} s vs allowed ${(allowed_ms / 1000).toFixed(1)} s (solo ${(alone.wall_ms / 1000).toFixed(1)} s)`,
    ),
  ];
}

/**
 * @param {{args: object, store: string, passphrase: string}} run
 * @returns {Promise<{runs: object[], checks: object[]}>}
 */
export async function run_throttle_isolation({ args, store, passphrase }) {
  const tenant = build_tenant(args);
  if (tenant.teams.length < 2)
    throw new Error('throttle-isolation needs at least 2 teams (--teams 2)');
  const [team_a, team_b] = tenant.teams.map((t) => t.id);
  const options = { concurrency: args.concurrency };
  const server = await start_server(tenant, args.time_scale);
  try {
    const context = { server, store, passphrase, args, team_a, team_b, options };
    const alone = await run_b_alone(context);
    const concurrent = await run_a_throttled_with_b(context);
    return {
      runs: [
        { name: 'team B alone', ...alone },
        {
          name: 'team A throttled, team B concurrent',
          wall_ms: concurrent.wall_ms,
          server: concurrent.server_stats,
          channels: concurrent.channels,
          mem: concurrent.mem,
          time_scale: args.time_scale,
        },
      ],
      b_wall_ms: concurrent.b_wall_ms,
      checks: throttle_checks(alone, concurrent, team_a),
    };
  } finally {
    await server.close();
  }
}

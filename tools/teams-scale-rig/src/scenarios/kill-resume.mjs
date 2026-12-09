/**
 * Kill-resume: SIGKILLs a backup child once a quarter of the hosted images are downloaded, reruns
 * it on the same store, and checks the resumed run against the store at the kill. A blob the store
 * held at the kill must not be downloaded again. Every blob the converged snapshot references must
 * be stored at the kill or downloaded on resume. The converged snapshot must equal a control run on
 * a fresh store.
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TENANT_ID, expected_hosted_downloads } from '../fixture/generate-tenant.mjs';
import { tenant_store_dir } from '../runner/rig-session.mjs';
import { expire_dead_team_leases } from '../runner/dead-owner-leases.mjs';
import {
  diff_snapshots,
  list_hosted_blob_keys,
  resume_blob_problems,
} from '../runner/convergence.mjs';
import {
  build_tenant,
  check,
  fresh_dir,
  race_unrouted,
  read_store_snapshot,
  start_server,
} from './shared.mjs';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'kill-resume-child.mjs');
const KILL_FRACTION = 0.25;

/**
 * Runs a child on a fresh store until a quarter of the hosted images are downloaded, kills it, and
 * records the blobs stored at the kill. Then expires the lease the killed child could not release.
 */
async function run_killed_child({ server, config, tenant_store, expected }) {
  const kill_at = Math.max(1, Math.floor(expected * KILL_FRACTION));
  server.stats.reset();
  const killed = await run_child_until_kill(server, config, kill_at);
  const keys_at_kill = new Set(await list_hosted_blob_keys(tenant_store));
  // The killed child could not release its lease. Expire it as the TTL would, so the resume
  // takes it over (see dead-owner-leases.mjs) instead of waiting five minutes for it to run out.
  const dead_leases = await expire_dead_team_leases(tenant_store);
  return { kill_at, killed, keys_at_kill, dead_leases };
}

/** Reruns a child to completion on a store and returns its result with the server counters. */
async function run_measured_child(server, config) {
  server.stats.reset();
  const result = await run_child(server, config);
  return { result, stats: server.stats.snapshot() };
}

/** Reads the resumed and control stores back and lists every way they disagree. */
async function compare_with_control({ args, passphrase, server, team_ids }, dirs, phases) {
  const resumed_read = await read_store_snapshot(args, server, dirs.resume, passphrase, team_ids);
  const control_read = await read_store_snapshot(args, server, dirs.control, passphrase, team_ids);
  const problems = diff_snapshots(control_read.teams, resumed_read.teams);
  const blobs = resume_blob_problems({
    keys_at_kill: phases.kill.keys_at_kill,
    served_ids: phases.resume.stats.hosted_ids,
    hosted_keys: resumed_read.hosted_keys,
  });
  const unread = team_ids.filter((id) => !control_read.teams[id] || !resumed_read.teams[id]);
  return { problems, blobs, unread };
}

/** One line per child: the killed one, the resumed one and the control run. */
function kill_resume_runs({ kill, resume, control }) {
  return [
    {
      name: 'killed child',
      wall_ms: kill.killed.wall_ms,
      blobs_at_kill: kill.keys_at_kill.size,
      kill_at: kill.kill_at,
    },
    {
      name: 'resumed child',
      wall_ms: resume.result.wall_ms,
      hosted_downloads: resume.stats.hosted_downloads,
    },
    {
      name: 'control run',
      wall_ms: control.result.wall_ms,
      hosted_downloads: control.stats.hosted_downloads,
    },
  ];
}

/** The kill-resume checks: the kill, the lease, downloads on resume, and convergence. */
function kill_resume_checks({ kill, resume, control }, expected, { problems, blobs, unread }) {
  const { killed, dead_leases, keys_at_kill } = kill;
  const resume_stats = resume.stats;
  const control_downloads = control.stats.hosted_downloads;
  return [
    check(
      'child was killed before completing',
      killed.exit_code === null,
      `exit ${killed.exit_code}`,
    ),
    check(
      'killed child left a live lease for the resume to take over',
      dead_leases.length > 0,
      `${dead_leases.length} team lease(s) expired`,
    ),
    check(
      'control run downloads every reachable hosted image',
      control_downloads === expected,
      `${control_downloads} of ${expected}`,
    ),
    check(
      'every team has a readable snapshot on both stores',
      unread.length === 0,
      unread.length ? unread.join(', ') : 'all teams',
    ),
    check(
      'resume downloads no blob stored at the kill',
      blobs.reused.length === 0,
      `${blobs.reused.length} stored blobs downloaded again; ${resume_stats.hosted_downloads} downloaded on resume, ${keys_at_kill.size} stored at kill`,
    ),
    check(
      'every blob in the snapshot is stored at the kill or downloaded on resume',
      blobs.unaccounted.length === 0,
      `${blobs.unaccounted.length} blobs unaccounted for`,
    ),
    check(
      'every resumed download is referenced by the snapshot',
      blobs.unmapped.length === 0,
      `${blobs.unmapped.length} downloads with no referencing snapshot`,
    ),
    check(
      'resumed snapshot equals control snapshot',
      problems.length === 0,
      problems.join('; ') || 'converged',
    ),
  ];
}

/**
 * @param {{args: object, store: string, passphrase: string}} run
 * @returns {Promise<{runs: object[], checks: object[]}>}
 */
export async function run_kill_resume({ args, store, passphrase }) {
  const tenant = build_tenant(args);
  const team_ids = tenant.teams.map((t) => t.id);
  const expected = expected_hosted_downloads(tenant);
  const server = await start_server(tenant, args.time_scale);
  const config = {
    url: server.url,
    time_scale: args.time_scale,
    concurrency: args.concurrency,
    parallel_teams: args.parallel_teams,
    team_ids,
  };
  try {
    const dirs = { resume: fresh_dir(store, 'kill-resume') };
    const kill = await run_killed_child({
      server,
      config: { ...config, store_root: dirs.resume },
      tenant_store: tenant_store_dir(dirs.resume, TENANT_ID),
      expected,
    });
    const resume = await run_measured_child(server, { ...config, store_root: dirs.resume });
    dirs.control = fresh_dir(store, 'kill-resume-control');
    const control = await run_measured_child(server, { ...config, store_root: dirs.control });
    const phases = { kill, resume, control };
    const comparison = await compare_with_control(
      { args, passphrase, server, team_ids },
      dirs,
      phases,
    );
    return {
      runs: kill_resume_runs(phases),
      checks: kill_resume_checks(phases, expected, comparison),
    };
  } finally {
    await server.close();
  }
}

/**
 * Starts a child and SIGKILLs it once the server has served `kill_at` hosted downloads.
 * @returns {Promise<{exit_code: number|null, wall_ms: number}>}
 */
function run_child_until_kill(server, config, kill_at) {
  const child = spawn_child(config);
  const started = Date.now();
  const work = new Promise((resolve, reject) => {
    const poll = setInterval(() => {
      if (server.stats.snapshot().hosted_downloads >= kill_at) child.kill('SIGKILL');
    }, 50);
    child.on('error', (err) => {
      clearInterval(poll);
      reject(err);
    });
    child.on('exit', (code) => {
      clearInterval(poll);
      if (code === 0)
        reject(new Error('child finished before the kill point; increase the fixture size'));
      else resolve({ exit_code: code, wall_ms: Date.now() - started });
    });
  });
  return fail_fast(server, child, work);
}

/**
 * Runs a child to completion and returns its result line.
 * @returns {Promise<{wall_ms: number, channels: number, hosted_downloads: number}>}
 */
function run_child(server, config) {
  const child = spawn_child(config, 'pipe');
  let stdout = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
  });
  const work = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`child exited with ${code}`));
      const line = stdout.trim().split('\n').pop();
      resolve(JSON.parse(line));
    });
  });
  return fail_fast(server, child, work);
}

/** Races a child's run against the server's no-route signal, killing the child on failure. */
function fail_fast(server, child, work) {
  return race_unrouted(server, work).catch((err) => {
    child.kill('SIGKILL');
    throw err;
  });
}

function spawn_child(config, stdio = 'ignore') {
  return spawn(process.execPath, [CHILD, JSON.stringify(config)], {
    stdio: ['ignore', stdio, 'inherit'],
    env: process.env,
  });
}

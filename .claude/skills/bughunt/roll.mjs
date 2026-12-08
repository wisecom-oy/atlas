#!/usr/bin/env node
// Rolls the starting context for a bug hunt: strategy order, and for each strategy a
// package, an operation, entry files, a twin to compare against, and a live fault plan.
//
// The point is variety. Left to itself a model reads the same famous files and finds the
// same things every time; a seed it did not choose sends it somewhere else. The same seed
// on the same commit always produces the same roll, so a hunt can be replayed.
//
//   node .claude/skills/bughunt/roll.mjs              fresh random seed
//   node .claude/skills/bughunt/roll.mjs --seed 123   replay a roll
//   node .claude/skills/bughunt/roll.mjs --json       machine-readable

import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const MASK_64 = (1n << 64n) - 1n;
const ENTRY_FILES_PER_STRATEGY = 3;

const STRATEGIES = [
  {
    id: 'concurrency',
    name: 'Concurrency and race conditions',
    profiles: ['throttled', 'flaky', 'outage'],
  },
  {
    id: 'error-propagation',
    name: 'Error propagation and recovery',
    profiles: ['flaky', 'degraded', 'outage', 'lossy'],
  },
  {
    id: 'resource-lifecycle',
    name: 'Resource lifecycle and memory leaks',
    profiles: ['degraded', 'lossy'],
  },
  {
    id: 'data-integrity',
    name: 'Data consistency and integrity',
    profiles: ['inconsistent', 'lossy', 'flaky'],
  },
  { id: 'boundary-conditions', name: 'Boundary conditions', profiles: ['passthrough', 'flaky'] },
  {
    id: 'state-machine',
    name: 'State machine correctness',
    profiles: ['inconsistent', 'outage', 'throttled'],
  },
  {
    id: 'implicit-assumptions',
    name: 'Implicit architectural assumptions',
    profiles: ['inconsistent', 'degraded', 'passthrough'],
  },
  {
    id: 'security-isolation',
    name: 'Security and tenant isolation',
    profiles: ['passthrough', 'identity-outage'],
  },
];

// Operations each workload's CLI actually offers (docs/reference/cli.md).
const WORKLOAD_OPERATIONS = {
  outlook: [
    'backup',
    'incremental-backup',
    'restore',
    'verify',
    'save',
    'list',
    'status',
    'delete',
    'prune',
  ],
  onedrive: [
    'backup',
    'incremental-backup',
    'restore',
    'restore-version',
    'verify',
    'save',
    'list',
    'status',
    'delete',
    'prune',
  ],
  sharepoint: [
    'backup',
    'incremental-backup',
    'restore',
    'restore-version',
    'verify',
    'save',
    'list',
    'status',
    'delete',
    'prune',
  ],
  teams: ['backup', 'incremental-backup', 'verify', 'save', 'list', 'status', 'delete', 'prune'],
  calendar: [
    'backup',
    'incremental-backup',
    'restore',
    'verify',
    'save',
    'list',
    'delete',
    'prune',
  ],
  contacts: [
    'backup',
    'incremental-backup',
    'restore',
    'verify',
    'save',
    'list',
    'delete',
    'prune',
  ],
};
const WORKLOADS = Object.keys(WORKLOAD_OPERATIONS);

const TWINS = {
  onedrive: ['sharepoint'],
  sharepoint: ['onedrive'],
  drive: ['onedrive', 'sharepoint'],
  calendar: ['contacts'],
  contacts: ['calendar'],
  cli: ['sdk'],
  sdk: ['cli'],
};

// Packages whose bugs surface where they are implemented, not where they are declared.
const EXCLUDED_PACKAGES = new Set(['types']);

/** Builds a splitmix64 generator; deterministic for a given 64-bit seed. */
function create_rng(seed) {
  let state = BigInt.asUintN(64, seed);
  const next_u64 = () => {
    state = (state + 0x9e3779b97f4a7c15n) & MASK_64;
    let z = state;
    z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
    z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
    return z ^ (z >> 31n);
  };
  const below = (n) => Number(next_u64() % BigInt(n));
  return { next_u64, below };
}

/** Returns a shuffled copy using Fisher-Yates. */
function shuffled(rng, items) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = rng.below(i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/** Picks one element. */
function pick(rng, items) {
  return items[rng.below(items.length)];
}

/** Picks up to `count` distinct elements. */
function sample(rng, items, count) {
  return shuffled(rng, items).slice(0, count);
}

/** Runs git in the repository and returns trimmed stdout. */
function git(args) {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

/** Lists tracked source files a hunt may start from, grouped by package. */
function list_candidate_files_by_package() {
  const files = git(['ls-files', '--', 'packages/*/src/*.ts']).split('\n');
  const by_package = new Map();
  for (const file of files) {
    const match = /^packages\/([^/]+)\/src\/(.+)$/.exec(file);
    if (!match || EXCLUDED_PACKAGES.has(match[1])) continue;
    if (/(^|\/)(index|container)\.ts$|\.d\.ts$|\/testing\//.test(match[2])) continue;
    if (!by_package.has(match[1])) by_package.set(match[1], []);
    by_package.get(match[1]).push(file);
  }
  return by_package;
}

/** Chooses which workload a live run exercises for the rolled package. */
function roll_live_workload(rng, package_name) {
  if (WORKLOAD_OPERATIONS[package_name]) return package_name;
  if (package_name === 'drive') return pick(rng, ['onedrive', 'sharepoint']);
  return pick(rng, WORKLOADS);
}

/** Rolls one strategy's starting context from its own sub-seed and dealt package. */
function roll_strategy_context(strategy, sub_seed, package_name, files_by_package) {
  const rng = create_rng(sub_seed);
  const workload = roll_live_workload(rng, package_name);
  return {
    strategy: strategy.name,
    strategy_id: strategy.id,
    sub_seed: sub_seed.toString(),
    package: package_name,
    twin: TWINS[package_name] ?? [],
    operation: pick(rng, WORKLOAD_OPERATIONS[workload]),
    entry_files: sample(rng, files_by_package.get(package_name), ENTRY_FILES_PER_STRATEGY),
    live: {
      workload,
      fault_profile: pick(rng, strategy.profiles),
      fault_seed: `bh-${sub_seed.toString(36)}`,
    },
  };
}

/** Reads `--seed` (decimal or 0x hex) or draws a fresh one from the OS CSPRNG. */
function resolve_seed(argv) {
  const index = argv.indexOf('--seed');
  if (index === -1) return randomBytes(8).readBigUInt64BE();
  const raw = argv[index + 1];
  if (!raw || !/^(0x[0-9a-f]+|\d+)$/i.test(raw))
    throw new Error(`--seed needs a decimal or 0x hex integer, got '${raw}'`);
  return BigInt.asUintN(64, BigInt(raw));
}

/**
 * Builds the whole roll: shuffled strategies, each dealt a package and given its own sub-seed.
 * Packages are dealt without replacement while they last, so parallel hunters start apart.
 */
function build_roll(seed) {
  const files_by_package = list_candidate_files_by_package();
  const rng = create_rng(seed);
  const order = shuffled(rng, STRATEGIES);
  const deck = shuffled(rng, [...files_by_package.keys()].sort());
  return {
    seed: seed.toString(),
    commit: git(['rev-parse', '--short=12', 'HEAD']),
    order: order.map((strategy, i) =>
      roll_strategy_context(strategy, rng.next_u64(), deck[i % deck.length], files_by_package),
    ),
  };
}

/** Prints the roll for a human reader. */
function print_roll(roll) {
  console.log(`Investigation seed: ${roll.seed}  (commit ${roll.commit})`);
  roll.order.forEach((ctx, i) => {
    console.log(`\n${i + 1}. ${ctx.strategy}  [sub-seed ${ctx.sub_seed}]`);
    console.log(
      `   package:   ${ctx.package}${ctx.twin.length ? `  (twin: ${ctx.twin.join(', ')})` : ''}`,
    );
    console.log(`   operation: ${ctx.operation}`);
    console.log(`   start at:  ${ctx.entry_files.join('\n              ')}`);
    console.log(
      `   live:      ${ctx.live.workload} ${ctx.operation} under --profile ${ctx.live.fault_profile} --seed ${ctx.live.fault_seed}`,
    );
  });
}

try {
  const roll = build_roll(resolve_seed(process.argv.slice(2)));
  if (process.argv.includes('--json')) console.log(JSON.stringify(roll, null, 2));
  else print_roll(roll);
} catch (error) {
  console.error(`roll: ${error.message}`);
  process.exit(64);
}

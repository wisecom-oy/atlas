import type { GraphConfig, StoredConfig } from '@wisecom/atlas-core';
import {
  logger,
  assert_override_keeps_one_identity,
  find_graph_env_overrides,
  find_profile,
  merge_graph_sources,
  profile_names,
  read_env_overrides,
  select_profile_name,
  try_load_config_file,
  unknown_profile_message,
  warn_graph_env_overrides,
} from '@wisecom/atlas-core';
import { ConfigError } from '@wisecom/atlas-types';
import { complete_s3_config, probe_graph } from '@/commands/tenant/config-probes';
import { probe_bucket, resolve_profile_bucket } from '@/commands/tenant/bucket-probe';
import {
  has_graph_env_overrides,
  read_graph_env_overrides,
  read_store,
} from '@/commands/tenant/tenant-profile-store';

export interface ValidateProfilesOptions {
  readonly all?: boolean;
}

interface ValidateScope {
  readonly name: string | undefined;
  readonly all: boolean;
  readonly names: string[];
  readonly selected: string;
  readonly env_only: boolean;
}

/**
 * Live-checks the Graph credentials of one profile (the selected one by default) or of every
 * profile, then HeadBucket on each one's effective bucket: S3 settings are shared, but a profile
 * may name its own bucket. Sets exit code 1 on any failure.
 */
export async function execute_validate_profiles(
  global_profile: string | undefined,
  name: string | undefined,
  options: ValidateProfilesOptions,
): Promise<void> {
  if (name !== undefined && options.all === true) {
    throw new Error('Pass either a profile name or --all, not both.');
  }
  const file = try_load_config_file();
  const stored = read_store();
  const names = profile_names(file, stored);
  const selected = select_profile_name(global_profile, file, stored);
  // ATLAS_* Graph variables can stand in for a profile that is not stored (env-only setups).
  const targets = resolve_validate_targets({
    name,
    all: options.all === true,
    names,
    selected,
    env_only: has_graph_env_overrides(),
  });
  const env_graph = targets.includes(selected) ? read_graph_env_overrides() : {};
  if (targets.includes(selected)) {
    check_selected_profile_overrides(selected, find_profile(selected, file, stored), env_graph);
  }

  let ok = true;
  for (const target of targets) {
    const profile = find_profile(target, file, stored) ?? {};
    // ATLAS_* Graph variables describe the selected profile only, so they never reach the others.
    const credentials = target === selected ? merge_graph_sources(profile, env_graph) : profile;
    if (!(await probe_graph(credentials, target))) ok = false;
  }

  if (!(await probe_profile_buckets(targets, selected, file, stored))) ok = false;
  if (!ok) process.exitCode = 1;
}

/** HeadBucket on each target's effective bucket; `ATLAS_S3_BUCKET` applies to the selected one only. */
async function probe_profile_buckets(
  targets: readonly string[],
  selected: string,
  file: StoredConfig,
  stored: StoredConfig,
): Promise<boolean> {
  const config = complete_s3_config({ ...file, ...stored, ...read_env_overrides() });
  if (config === undefined) return false;
  let ok = true;
  for (const target of targets) {
    const sources = { file, secure: stored, apply_env: target === selected };
    const run = resolve_profile_bucket(target, sources);
    if (run === undefined) {
      logger.warn(`S3 [${target}]: no tenant ID, so no bucket to check`);
      ok = false;
      continue;
    }
    if (!(await probe_bucket(config, run.bucket, `S3 [${target}]`))) ok = false;
  }
  return ok;
}

/**
 * Applies the run-time override rules of `load_config` before any probe: a partial override that
 * changes the profile's tenant or client ID is a ConfigError (exit 6), and any other replaced
 * value is named in a warning.
 */
function check_selected_profile_overrides(
  selected: string,
  profile: Partial<GraphConfig> | undefined,
  env_graph: Partial<GraphConfig>,
): void {
  const overridden = find_graph_env_overrides(profile, env_graph);
  try {
    assert_override_keeps_one_identity(selected, env_graph, overridden);
  } catch (cause) {
    throw new ConfigError(`Cannot validate tenant profile "${selected}".`, { cause });
  }
  warn_graph_env_overrides(selected, overridden);
}

/** Picks the profiles to validate; a name must be stored, or be the selected profile backed by ATLAS_* credentials. */
function resolve_validate_targets(scope: ValidateScope): string[] {
  if (scope.all && scope.names.length === 0 && !scope.env_only) {
    throw new Error('No tenant profiles to validate. Add one with "atlas tenants add".');
  }
  // With no stored profiles, the ATLAS_* Graph variables describe the selected profile.
  let targets: string[];
  if (!scope.all) {
    targets = [scope.name ?? scope.selected];
  } else {
    targets = scope.names.length > 0 ? scope.names : [scope.selected];
  }
  for (const target of targets) {
    const from_env = target === scope.selected && scope.env_only;
    if (!scope.names.includes(target) && !from_env) {
      throw new Error(unknown_profile_message(target, scope.names));
    }
  }
  return targets;
}

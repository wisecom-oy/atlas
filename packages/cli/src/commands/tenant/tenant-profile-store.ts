import type { StoredConfig, TenantProfile } from '@wisecom/atlas-core';
import {
  CLIENT_CERTIFICATE_ENV_VAR,
  GRAPH_ENV_VARS,
  logger,
  normalize_stored_config,
  read_env_client_certificate,
  read_env_overrides,
  read_secure_config,
  update_secure_config,
} from '@wisecom/atlas-core';

/** Reads the encrypted store with legacy top-level Graph fields moved into `tenants.default`. */
export function read_store(): StoredConfig {
  return normalize_stored_config(read_secure_config());
}

/** Rewrites the store under its lock; `mutate` sees it normalized and may throw to abort. */
export function update_store(mutate: (stored: StoredConfig) => StoredConfig): StoredConfig {
  return update_secure_config((current) => mutate(normalize_stored_config(current)));
}

/**
 * Builds the store to persist: everything from `stored` except the profile map and active
 * profile, which are replaced. Empty fields are omitted so the file stays minimal.
 */
export function build_store(
  stored: StoredConfig,
  tenants: Record<string, Partial<TenantProfile>>,
  active_tenant: string | undefined,
): StoredConfig {
  const { tenants: _tenants, active_tenant: _active, ...shared } = stored;
  return {
    ...shared,
    ...(Object.keys(tenants).length > 0 ? { tenants } : {}),
    ...(active_tenant !== undefined ? { active_tenant } : {}),
  };
}

/** Whether any ATLAS_* Graph variable is set, without reading the certificate file one may name. */
export function has_graph_env_overrides(): boolean {
  const { tenant_id, client_id, client_secret } = read_env_overrides();
  const values = [tenant_id, client_id, client_secret, process.env[CLIENT_CERTIFICATE_ENV_VAR]];
  return values.some(Boolean);
}

/** Graph credentials supplied through ATLAS_* environment variables. */
export function read_graph_env_overrides(): Partial<TenantProfile> {
  const env = read_env_overrides();
  const client_certificate = read_env_client_certificate();
  return {
    ...(env.tenant_id !== undefined ? { tenant_id: env.tenant_id } : {}),
    ...(env.client_id !== undefined ? { client_id: env.client_id } : {}),
    ...(env.client_secret !== undefined ? { client_secret: env.client_secret } : {}),
    ...(client_certificate !== undefined ? { client_certificate } : {}),
  };
}

/** Warns when any ATLAS_* Graph variable is set, since each one overrides the selected profile. */
export function warn_graph_env_vars_set(): void {
  const present = Object.values(GRAPH_ENV_VARS).filter((name) => process.env[name]);
  if (present.length > 0) {
    logger.warn(
      `Environment ${present.join(', ')} override the selected profile's credentials for this run.`,
    );
  }
}

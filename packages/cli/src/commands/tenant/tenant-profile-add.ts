import type { TenantProfile } from '@wisecom/atlas-core';
import {
  PROFILE_NAME_RE,
  TENANT_KEYS,
  assert_valid_bucket_name,
  build_graph_credential,
  find_profile,
  list_profiles,
  logger,
  profile_names,
  read_certificate_file,
  try_load_config_file,
} from '@wisecom/atlas-core';
import { probe_graph } from '@/commands/tenant/config-probes';
import { build_store, update_store } from '@/commands/tenant/tenant-profile-store';
import { resolve_secret_option } from '@/utils/secret-option';

export interface AddProfileOptions {
  readonly tenantId: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly clientCertificatePath?: string;
  readonly clientCertificatePassword?: string;
  readonly bucket?: string;
  readonly replace?: boolean;
}

/**
 * Saves a named tenant profile to the encrypted store, activating it when it is the first
 * profile, then live-probes its Graph credentials.
 */
export async function execute_add_profile(name: string, options: AddProfileOptions): Promise<void> {
  if (!PROFILE_NAME_RE.test(name)) {
    throw new Error(
      `Invalid profile name "${name}". Use 1-32 lowercase letters, digits or dashes.`,
    );
  }

  const credentials = build_credentials(options);
  const file = try_load_config_file();
  let activate = false;
  // Checked and written under the store lock, so a parallel add cannot slip in between.
  update_store((stored) => {
    if (find_profile(name, file, stored) !== undefined && options.replace !== true) {
      throw new Error(
        `Tenant profile "${name}" already exists. Pass --replace to overwrite its credentials.`,
      );
    }
    activate = stored.active_tenant === undefined && profile_names(file, stored).length === 0;
    const tenants = { ...stored.tenants, [name]: credentials };
    return build_store(stored, tenants, activate ? name : stored.active_tenant);
  });
  logger.success(`Saved tenant profile "${name}" to the encrypted store`);
  if (credentials.bucket !== undefined) {
    logger.info(`"${name}" reads and writes bucket "${credentials.bucket}" for its tenant`);
  }
  if (activate) {
    logger.info(`"${name}" is the first profile, so it is now the active profile`);
  }
  if (list_profiles(file)[name] !== undefined) {
    logger.info(`The store copy of "${name}" now overrides the one in atlas.config.json`);
  }

  if (!(await probe_graph(credentials, name))) {
    process.exitCode = 1;
    logger.warn(
      `Profile "${name}" was saved despite the failed check. Fix the credentials and ` +
        're-run with --replace.',
    );
    return;
  }
  if (options.clientCertificatePath !== undefined) {
    logger.info(
      `The store holds the certificate and its key, so "${options.clientCertificatePath}" is no longer needed`,
    );
  }
}

/**
 * Resolves the secrets (`-` reads stdin) and validates the credentials and the optional bucket
 * before any write.
 */
function build_credentials(options: AddProfileOptions): TenantProfile {
  assert_one_credential_option(options);
  const client_secret = resolve_secret_option(options.clientSecret, '--client-secret');
  const inputs: Record<string, string | undefined> = {
    'tenant-id': options.tenantId,
    'client-id': options.clientId,
    'client-secret': client_secret,
  };
  for (const spec of TENANT_KEYS) {
    const value = inputs[spec.key];
    const error = value === undefined ? null : spec.validate(value);
    if (error !== null) {
      throw new Error(`Invalid --${spec.key}: ${error}`);
    }
  }
  if (options.bucket !== undefined) assert_valid_bucket_name(options.bucket, '--bucket');
  // Entra tenant IDs are case-insensitive, but the bucket named after one must be lowercase
  // (issue #598), and a second spelling of the same tenant would address a second bucket.
  return {
    tenant_id: options.tenantId.toLowerCase(),
    client_id: options.clientId,
    ...build_graph_credential(
      {
        ...(client_secret !== undefined ? { client_secret } : {}),
        ...(options.clientCertificatePath !== undefined
          ? {
              client_certificate: read_certificate_file(
                options.clientCertificatePath,
                '--client-certificate-path',
              ),
            }
          : {}),
      },
      { client_secret: '--client-secret', client_certificate: '--client-certificate-path' },
      resolve_secret_option(options.clientCertificatePassword, '--client-certificate-password'),
    ),
    ...(options.bucket !== undefined ? { bucket: options.bucket } : {}),
  };
}

/** Checks the flags alone, so a wrong combination never waits for stdin or opens a file. */
function assert_one_credential_option(options: AddProfileOptions): void {
  const has_certificate = options.clientCertificatePath !== undefined;
  if ((options.clientSecret !== undefined) === has_certificate) {
    throw new Error('Pass either --client-secret or --client-certificate-path.');
  }
  if (options.clientCertificatePassword !== undefined && !has_certificate) {
    throw new Error('--client-certificate-password needs --client-certificate-path.');
  }
}

import {
  assert_valid_bucket_name,
  build_s3_transport,
  type AtlasConfig,
  type BucketSelection,
  type S3TransportField,
} from '@wisecom/atlas-core';
import { ConfigError } from '@wisecom/atlas-types';
import {
  is_acceptable_passphrase,
  MIN_PASSPHRASE_BYTES,
} from '@wisecom/atlas-core/services/keys/passphrase-floor';
import type {
  AtlasInstanceConfig,
  OwnerExclusion,
  ThrottleCoordinator,
} from '@wisecom/atlas-types';
import { normalize_app_credential } from '@/instance-lifecycle/app-credential-options';

/** Validates explicit instance configuration without I/O and maps it to the internal config. */
export function normalize_config(config: AtlasInstanceConfig): AtlasConfig {
  if (!config || typeof config !== 'object') {
    throw new ConfigError('Atlas instance configuration must be an object.');
  }
  assert_required_field(config.tenantId, 'tenantId');
  assert_required_field(config.clientId, 'clientId');
  const credential = normalize_app_credential(config);
  assert_required_field(config.s3Endpoint, 's3Endpoint');
  assert_required_field(config.s3AccessKey, 's3AccessKey');
  assert_required_field(config.s3SecretKey, 's3SecretKey');
  assert_required_field(config.encryptionPassphrase, 'encryptionPassphrase');
  validate_endpoint(config.s3Endpoint);
  if (!is_acceptable_passphrase(config.encryptionPassphrase)) {
    throw new ConfigError(
      `encryptionPassphrase must contain at least ${MIN_PASSPHRASE_BYTES} UTF-8 bytes.`,
    );
  }
  if (config.onStorageRequest !== undefined && typeof config.onStorageRequest !== 'function') {
    throw new ConfigError('onStorageRequest must be a function.');
  }
  assert_throttle_coordinator(config.throttleCoordinator);
  assert_owner_exclusion(config.ownerExclusion);
  assert_teams_pacing_share(config.teamsPacingShare);
  const s3_bucket = bind_bucket_override(config.s3Bucket, config.tenantId);
  const s3_transport = build_s3_transport(
    {
      connection_timeout_ms: config.s3ConnectionTimeoutMs,
      idle_timeout_ms: config.s3IdleTimeoutMs,
      max_attempts: config.s3MaxAttempts,
    },
    S3_TRANSPORT_OPTION_NAMES,
  );

  return {
    tenant_id: config.tenantId,
    client_id: config.clientId,
    ...credential,
    s3_endpoint: config.s3Endpoint,
    s3_access_key: config.s3AccessKey,
    s3_secret_key: config.s3SecretKey,
    s3_region: config.s3Region || 'us-east-1',
    encryption_passphrase: config.encryptionPassphrase,
    ...(s3_bucket !== undefined ? { s3_bucket } : {}),
    ...(s3_transport !== undefined ? { s3_transport } : {}),
    ...(config.ownerExclusion !== undefined ? { writer_exclusion: 'host_exclusion' as const } : {}),
  };
}

/** The instance option behind each S3 transport setting, for validation messages. */
const S3_TRANSPORT_OPTION_NAMES: Readonly<Record<S3TransportField, keyof AtlasInstanceConfig>> = {
  connection_timeout_ms: 's3ConnectionTimeoutMs',
  idle_timeout_ms: 's3IdleTimeoutMs',
  max_attempts: 's3MaxAttempts',
};

/**
 * Binds `s3Bucket` to the instance's tenant. Exclusive: an instance has one tenant, so a restore
 * or key operation that opens another tenant is refused rather than pointed at this bucket.
 */
function bind_bucket_override(bucket: unknown, tenant_id: string): BucketSelection | undefined {
  if (bucket === undefined) return undefined;
  assert_required_field(bucket, 's3Bucket');
  assert_valid_bucket_name(bucket as string, 's3Bucket');
  return {
    run: { tenant_id, bucket: bucket as string, exclusive: true, set_by: 's3Bucket' },
    profiles: [],
  };
}

/** Rejects a Teams pacing share outside (0, 1]. */
function assert_teams_pacing_share(share: unknown): void {
  if (share === undefined) return;
  if (typeof share !== 'number' || !Number.isFinite(share) || share <= 0 || share > 1) {
    throw new ConfigError('teamsPacingShare must be a number above 0 and at most 1.');
  }
}

/** Rejects a throttle coordinator that does not provide both `wait` and `raise`. */
function assert_throttle_coordinator(
  coordinator: Partial<ThrottleCoordinator> | null | undefined,
): void {
  if (coordinator === undefined) return;
  if (typeof coordinator?.wait !== 'function' || typeof coordinator.raise !== 'function') {
    throw new ConfigError(
      'throttleCoordinator must provide wait(pool) and raise(pool, retry_after_ms) functions.',
    );
  }
}

/** Rejects an owner exclusion that does not provide `acquire`. */
function assert_owner_exclusion(exclusion: Partial<OwnerExclusion> | null | undefined): void {
  if (exclusion === undefined) return;
  if (typeof exclusion?.acquire !== 'function') {
    throw new ConfigError('ownerExclusion must provide an acquire(request) function.');
  }
}

function assert_required_field(value: unknown, field_name: keyof AtlasInstanceConfig): void {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ConfigError(`${field_name} must be a nonblank string.`);
  }
}

function validate_endpoint(endpoint: string): void {
  const message =
    's3Endpoint must be an absolute HTTP(S) URL with a hostname and no credentials, query or fragment.';
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ConfigError(message);
  }
  if (
    !/^https?:\/\/[^/\\\s]/i.test(endpoint) ||
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    !url.hostname ||
    url.username ||
    url.password ||
    endpoint.includes('?') ||
    endpoint.includes('#')
  ) {
    throw new ConfigError(message);
  }
}

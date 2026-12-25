import { camelize, snakeize } from '@wisecom/atlas-types/public/case-convert';
import type { S3Client } from '@aws-sdk/client-s3';
import { observe_storage_requests, S3_CLIENT_TOKEN } from '@wisecom/atlas-s3';
import { create_container_from_config } from '@/container';
import type {
  AtlasInstance,
  AtlasInstanceConfig,
  StorageCheckUseCase,
  StatsUseCase,
  UserIdentityResolver,
  IdentityRegistryRepository,
  DekRewrapUseCase,
  StorageUsageUseCase,
} from '@wisecom/atlas-types';
import {
  STORAGE_CHECK_USE_CASE_TOKEN,
  STATS_USE_CASE_TOKEN,
  USER_IDENTITY_RESOLVER_TOKEN,
  IDENTITY_REGISTRY_REPOSITORY_TOKEN,
  TENANT_CONTEXT_FACTORY_TOKEN,
  DEK_REWRAP_USE_CASE_TOKEN,
  STORAGE_USAGE_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import {
  DataKeyMissingError,
  NotFoundError,
  type TenantContextFactory,
} from '@wisecom/atlas-types';
import { create_outlook_api } from '@/namespaces/outlook/outlook-api.factory';
import { create_onedrive_api } from '@/namespaces/onedrive/onedrive-api.factory';
import { create_contacts_api } from '@/namespaces/contacts-api.factory';
import { create_keys_api } from '@/namespaces/keys-api.factory';
import { create_calendar_api } from '@/namespaces/calendar-api.factory';
import { create_sharepoint_api } from '@/namespaces/sharepoint/sharepoint-api.factory';
import { create_teams_api } from '@/namespaces/teams-api.factory';
import { create_disposer } from '@/instance-lifecycle/instance-disposal';
import { resolve_log_sink, scope_api_logging } from '@/instance-lifecycle/log-scope';
import { normalize_config } from '@/instance-lifecycle/instance-config';
import { validate_instance } from '@/instance-lifecycle/instance-validation';
import { OWNER_EXCLUSION_TOKEN, STORAGE_OBSERVER_TOKEN } from '@/restore-target/target-tenant';

/** Creates a tenant-bound Atlas SDK instance from explicit configuration values. */
export function createAtlasInstance(config: AtlasInstanceConfig): AtlasInstance {
  const atlas_config = normalize_config(config);
  const container = create_container_from_config(
    atlas_config,
    config.throttleCoordinator,
    { tenant_pacing_share: config.teamsPacingShare },
    config.ownerExclusion,
  );
  if (config.onStorageRequest) {
    const s3_client = container.get<S3Client>(S3_CLIENT_TOKEN);
    observe_storage_requests(s3_client, config.onStorageRequest);
    container.bind(STORAGE_OBSERVER_TOKEN).toConstantValue(config.onStorageRequest);
  }
  if (config.ownerExclusion) {
    container.bind(OWNER_EXCLUSION_TOKEN).toConstantValue(config.ownerExclusion);
  }
  const tenant_id = atlas_config.tenant_id;

  const storage_check = container.get<StorageCheckUseCase>(STORAGE_CHECK_USE_CASE_TOKEN);
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);
  const storage_usage = container.get<StorageUsageUseCase>(STORAGE_USAGE_USE_CASE_TOKEN);
  const identity_resolver = container.get<UserIdentityResolver>(USER_IDENTITY_RESOLVER_TOKEN);
  const identity_registry = container.get<IdentityRegistryRepository>(
    IDENTITY_REGISTRY_REPOSITORY_TOKEN,
  );
  const tenant_factory = container.get<TenantContextFactory>(TENANT_CONTEXT_FACTORY_TOKEN);
  const dek_rewrap = container.get<DekRewrapUseCase>(DEK_REWRAP_USE_CASE_TOKEN);
  const dispose = create_disposer(container);
  const sink = resolve_log_sink(config.logger);
  const scoped = <T extends object>(api: T): T => scope_api_logging(api, tenant_id, sink);

  // Typed explicitly: assigning to a `const` drops the contextual typing the
  // return position used to give the object literal's method parameters.
  const instance: Omit<AtlasInstance, typeof Symbol.asyncDispose> = scoped({
    outlook: scoped(create_outlook_api(tenant_id, container)),
    onedrive: scoped(create_onedrive_api(tenant_id, container)),
    sharepoint: scoped(create_sharepoint_api(tenant_id, container)),
    teams: scoped(create_teams_api(tenant_id, container)),
    contacts: scoped(create_contacts_api(tenant_id, container)),
    calendar: scoped(create_calendar_api(tenant_id, container)),
    keys: scoped(create_keys_api(tenant_id, atlas_config.encryption_passphrase, container)),

    async validate() {
      await validate_instance(container, tenant_id);
    },
    async checkStorage(request) {
      return camelize(await storage_check.check_storage(tenant_id, snakeize(request)));
    },
    async getBucketStats() {
      return camelize(await stats.get_bucket_stats(tenant_id));
    },
    async getStorageUsage(options = {}) {
      return camelize(
        await storage_usage.measure_storage_usage(tenant_id, {
          breakdown: options.breakdown,
          continuation_token: options.continuationToken,
          max_list_requests: options.maxListRequests,
          abort_signal: options.signal,
        }),
      );
    },
    async resolveUser(email) {
      return camelize(await identity_resolver.resolve_user(tenant_id, email));
    },
    async listUsers() {
      let ctx;
      try {
        ctx = await tenant_factory.create_readonly(tenant_id);
      } catch (err) {
        // No bucket or data key yet: nothing is registered, and nothing is provisioned to say so.
        // A lost key is not that: the registry is there and cannot be read (issue #1216).
        if (err instanceof NotFoundError && !(err instanceof DataKeyMissingError)) return undefined;
        throw err;
      }
      try {
        return camelize(await identity_registry.load(ctx));
      } finally {
        ctx.destroy();
      }
    },
    async rewrapDataKey(new_passphrase) {
      return camelize(await dek_rewrap.rewrap_tenant_dek(tenant_id, new_passphrase));
    },

    dispose,
  });

  // Attached after `scoped()`, not inside it: that wrapper iterates
  // Object.entries, which skips symbol keys, so an asyncDispose declared inside
  // the literal would be dropped and `await using` would silently do nothing.
  // Pointing at the scoped `dispose` also keeps both entry points identical,
  // including where their teardown warnings are logged.
  return { ...instance, [Symbol.asyncDispose]: instance.dispose };
}

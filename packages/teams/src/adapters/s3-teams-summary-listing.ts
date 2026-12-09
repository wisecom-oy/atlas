import {
  OwnerLeaseLostError,
  StorageError,
  TEAMS_FORMAT_VERSION,
  UnreadableContentError,
  UnsupportedFormatVersionError,
  type HeldOwnerLease,
  type TeamsSnapshotIndex,
  type TeamsSnapshotSummary,
  type TeamsSummaryListing,
  type TenantContext,
} from '@wisecom/atlas-types';
import { is_absent_object_error } from '@wisecom/atlas-core/services/shared/error-classification/absent-object';
import { UNLOCKED_STATE_WRITE } from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import { type SnapshotOwnerKeys } from '@wisecom/atlas-core/services/shared/snapshot-manifests/snapshot-owner-listing';
import {
  decode_encrypted_json,
  is_json_record,
} from '@wisecom/atlas-core/services/shared/stored-objects/stored-json-reader';
import { write_encrypted_json } from '@wisecom/atlas-core/services/shared/stored-objects/stored-json-writer';
import { logger } from '@wisecom/atlas-core';
import { throw_if_storage_full } from '@wisecom/atlas-core/services/shared/error-classification/storage-full';
import { all_index_keys, TEAMS_KEYS } from '@/services/shared/storage-keys';

const SUMMARY_FORMAT_VERSION = 1;
const INDEX_LABEL = 'Teams snapshot index';

interface CachedSummary extends TeamsSnapshotSummary {
  readonly key: string;
  readonly etag: string;
}

interface SummaryCache {
  readonly etag: string;
  readonly rows: ReadonlyMap<string, CachedSummary>;
}

type CheckIndex = (stored: unknown, key: string) => TeamsSnapshotIndex;

/** Reads compact rows only when they describe the exact version returned by the live listing. */
export async function read_team_summaries(
  ctx: TenantContext,
  owner: SnapshotOwnerKeys,
  check_index: CheckIndex,
): Promise<TeamsSummaryListing | undefined> {
  const cache = owner.prefix
    ? await load_summary_cache(ctx, owner.owner_id).catch(() => undefined)
    : undefined;
  const { listing, had_index } = await reconcile_team_summaries(ctx, owner, cache, check_index);
  return had_index ? listing : undefined;
}

/** Seeds missing rows and drops stale ones on backup. A failed rebuild only costs later reads. */
export async function refresh_summary_cache(
  ctx: TenantContext,
  team_id: string,
  lease: HeldOwnerLease,
  check_index: CheckIndex,
): Promise<void> {
  if (!ctx.storage.list_key_pages) return;
  try {
    const prefix = TEAMS_KEYS.manifest_prefix_for(team_id);
    const owner_id = prefix.slice(TEAMS_KEYS.manifest_root_prefix().length, -1);
    const cache = await load_summary_cache(ctx, owner_id);
    if (cache?.etag === '') return;
    const { rows } = await reconcile_team_summaries(
      ctx,
      { owner_id, prefix, keys: [] },
      cache,
      check_index,
    );
    if (
      rows.size === cache?.rows.size &&
      [...rows].every(([key, row]) => cache.rows.get(key) === row)
    )
      return;
    lease.assert_held();
    await write_encrypted_json(
      ctx,
      {
        key: TEAMS_KEYS.snapshot_summary_key(owner_id),
        label: 'Teams snapshot summary',
        reader_check: (value) => {
          require_cache_document(owner_id, value);
        },
        write: 'overwrite',
        expected_etag: cache?.etag ?? null,
        confirm_read_back: false,
        object_lock_policy: UNLOCKED_STATE_WRITE,
      },
      {
        format_version: SUMMARY_FORMAT_VERSION,
        teams_format_version: TEAMS_FORMAT_VERSION,
        owner_id,
        snapshots: [...rows.values()],
      },
    );
  } catch (err) {
    throw_if_storage_full(err);
    if (err instanceof OwnerLeaseLostError) throw err;
    logger.warn(`Teams snapshot summary for ${team_id} was not updated (${String(err)})`);
  }
}

async function reconcile_team_summaries(
  ctx: TenantContext,
  owner: SnapshotOwnerKeys,
  cache: SummaryCache | undefined,
  check_index: CheckIndex,
): Promise<{ listing: TeamsSummaryListing; rows: Map<string, CachedSummary>; had_index: boolean }> {
  const listing: TeamsSummaryListing = {
    team_id: owner.owner_id,
    summaries: [],
    unreadable_keys: [],
    unsupported_keys: [],
  };
  const rows = new Map<string, CachedSummary>();
  let had_index = false;
  for await (const { key, etag } of list_index_keys(ctx, owner)) {
    had_index = true;
    try {
      const cached = cache?.rows.get(key);
      const row =
        etag && cached?.etag === etag ? cached : await read_summary(ctx, key, check_index);
      if (!row) continue;
      if (row.etag) rows.set(key, row);
      listing.summaries.push(row);
    } catch (err) {
      if (err instanceof UnsupportedFormatVersionError) listing.unsupported_keys.push(key);
      else if (err instanceof UnreadableContentError) listing.unreadable_keys.push(key);
      else throw err;
    }
  }
  listing.summaries.sort((a, b) => b.created_at.getTime() - a.created_at.getTime());
  return { listing, rows, had_index };
}

async function* list_index_keys(
  ctx: TenantContext,
  owner: SnapshotOwnerKeys,
): AsyncGenerator<{ key: string; etag?: string | undefined }> {
  for (const key of all_index_keys(owner.keys)) yield { key };
  if (!owner.prefix || !ctx.storage.list_key_pages) return;
  for await (const page of ctx.storage.list_key_pages(owner.prefix)) {
    const keys = new Set(all_index_keys(page.keys.map((entry) => entry.key)));
    for (const entry of page.keys) if (keys.has(entry.key)) yield entry;
  }
}

async function read_summary(
  ctx: TenantContext,
  key: string,
  check_index: CheckIndex,
): Promise<CachedSummary | undefined> {
  let stored;
  try {
    stored = ctx.storage.list_key_pages
      ? await ctx.storage.get_with_etag(key)
      : { data: await ctx.storage.get(key), etag: '' };
  } catch (err) {
    if (is_absent_object_error(err)) return undefined;
    throw new StorageError(`Could not read the ${INDEX_LABEL} at ${key}`, { cause: err });
  }
  const index = check_index(decode_encrypted_json(ctx, key, INDEX_LABEL, stored.data), key);
  return {
    key,
    etag: stored.etag,
    team_id: index.team_id,
    team_display_name: index.team_display_name,
    snapshot_id: index.snapshot_id,
    created_at: index.created_at,
    total_channels: index.channels.length,
    size_bytes: index.totals.size_bytes,
  };
}

async function load_summary_cache(
  ctx: TenantContext,
  owner_id: string,
): Promise<SummaryCache | undefined> {
  const key = TEAMS_KEYS.snapshot_summary_key(owner_id);
  let stored;
  try {
    stored = await ctx.storage.get_with_etag(key);
  } catch (err) {
    if (is_absent_object_error(err)) return undefined;
    throw err;
  }
  const rows = new Map<string, CachedSummary>();
  try {
    const value = decode_encrypted_json(ctx, key, 'Teams snapshot summary', stored.data);
    for (const row of require_cache_document(owner_id, value)) {
      const parsed = parse_summary(row);
      if (parsed) rows.set(parsed.key, parsed);
    }
  } catch {
    // The summary is replaceable. Its ETag still guards the replacement.
    rows.clear();
  }
  return { etag: stored.etag, rows };
}

function require_cache_document(owner_id: string, value: unknown): readonly unknown[] {
  if (
    !is_json_record(value) ||
    value.format_version !== SUMMARY_FORMAT_VERSION ||
    value.teams_format_version !== TEAMS_FORMAT_VERSION ||
    value.owner_id !== owner_id ||
    !Array.isArray(value.snapshots)
  ) {
    throw new Error('Invalid Teams snapshot summary document');
  }
  return value.snapshots;
}

function parse_summary(value: unknown): CachedSummary | undefined {
  if (!is_json_record(value)) return undefined;
  const {
    key,
    etag,
    team_id,
    team_display_name,
    snapshot_id,
    created_at,
    total_channels,
    size_bytes,
  } = value;
  if (
    typeof key !== 'string' ||
    typeof etag !== 'string' ||
    !etag ||
    typeof team_id !== 'string' ||
    typeof snapshot_id !== 'string' ||
    (team_display_name !== undefined && typeof team_display_name !== 'string') ||
    typeof created_at !== 'string' ||
    !Number.isFinite(Date.parse(created_at)) ||
    typeof total_channels !== 'number' ||
    !Number.isSafeInteger(total_channels) ||
    total_channels < 0 ||
    typeof size_bytes !== 'number' ||
    !Number.isFinite(size_bytes)
  )
    return undefined;
  try {
    if (TEAMS_KEYS.manifest_key(team_id, snapshot_id) !== key) return undefined;
  } catch {
    return undefined;
  }
  return {
    key,
    etag,
    team_id,
    team_display_name,
    snapshot_id,
    created_at: new Date(created_at),
    total_channels,
    size_bytes,
  };
}

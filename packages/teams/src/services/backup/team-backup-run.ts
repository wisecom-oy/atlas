import type {
  HeldOwnerLease,
  ManifestObjectLockPolicy,
  TeamsBackupOptions,
  TeamsChannelCheckpointRepository,
  TeamsChannelCursorRepository,
  TeamsChannelShardRepository,
  TeamsConnector,
  TeamsGraphResource,
  TeamsIndexRepository,
  TenantContext,
} from '@wisecom/atlas-types';
import type { RetentionExtension } from '@wisecom/atlas-core/services/shared/object-lock/run-object-lock';
import type { TeamsBaseline } from '@/services/backup/team-baseline-loader';
import type { TeamsRequestStats } from '@/services/backup/teams-request-stats';
import type { UnlistedChannelProbe } from '@/services/backup/unlisted-channel-probe';

/** Per-run settings the team backup threads through its steps. */
export interface RunSettings {
  readonly stats: TeamsRequestStats;
  readonly concurrency: number;
  /** The tenant context without the run's Object Lock, for checkpoint writes. */
  readonly checkpoint_ctx?: TenantContext | undefined;
  /** Damaged newer indexes the baseline skipped, filled once it loads, for the failure path. */
  readonly unreadable_keys: string[];
  /** The retention the run applied, recorded on the index it writes. */
  readonly object_lock?: ManifestObjectLockPolicy | undefined;
  /** Present when the run also extends the retention of what its snapshot reuses. */
  readonly extension?: RetentionExtension | undefined;
}

/** The ports a team backup run reads from and writes through. */
export interface TeamBackupPorts {
  readonly connector: TeamsConnector;
  readonly indexes: TeamsIndexRepository;
  readonly shards: TeamsChannelShardRepository;
  readonly cursors: TeamsChannelCursorRepository;
  readonly checkpoints: TeamsChannelCheckpointRepository;
}

/** One team backup run: where it writes, the lease it holds, what it backs up, and how. */
export interface TeamBackupRun {
  /** The tenant context under the run's Object Lock. */
  readonly ctx: TenantContext;
  readonly lease: HeldOwnerLease;
  readonly ports: TeamBackupPorts;
  readonly tenant_id: string;
  readonly team_id: string;
  readonly options: TeamsBackupOptions;
  readonly settings: RunSettings;
  /** When the run started, stamped on the index and every entry it writes. */
  readonly backup_at: Date;
}

/** The team as Graph lists it, with the channels split by owning tenant. */
export interface TeamListing {
  readonly team: TeamsGraphResource;
  readonly members: TeamsGraphResource[];
  /** Every channel the listing returned, including those another tenant owns. */
  readonly all_channels: TeamsGraphResource[];
  /** The channels this tenant owns, which are the only ones the run backs up. */
  readonly owned: TeamsGraphResource[];
  /** One warning per channel another tenant owns. */
  readonly ownership_warnings: string[];
}

/** What a run starts from: the stored baseline and the backed-up channels the listing left out. */
export interface RunStartingPoint {
  readonly baseline: TeamsBaseline;
  readonly unlisted: UnlistedChannelProbe;
}

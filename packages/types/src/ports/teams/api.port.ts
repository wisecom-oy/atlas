import type {
  TeamsBackupOptions,
  TeamsBackupResult,
  TeamsVerificationResult,
} from '@/ports/teams/use-case.port';
import type { TeamsTeamStatus } from '@/ports/teams/status.port';
import type { TeamsGraphResource, TeamsSnapshotIndex } from '@/domain/teams/manifest';
import type { TeamsSnapshotListing } from '@/ports/teams/index-repository.port';
import type { DeletionResult } from '@/ports/deletion/use-case.port';
import type { VerificationOptions } from '@/ports/verification/use-case.port';
import type { SdkOperationOptions } from '@/ports/atlas/progress-event.port';
import type { TeamsSaveOptions, TeamsSaveResult } from '@/ports/teams/save.port';
import type {
  ReferencedContentSdkOptions,
  ReferencedContentSdkResult,
  SnapshotPruneSdkOptions,
  SnapshotPruneSdkResult,
} from '@/ports/retention/api.port';
import type {
  TeamsChannelPage,
  TeamsChannelPageOptions,
  TeamsStoredHostedContent,
} from '@/ports/teams/stored-item.port';
import type { Camelize } from '@/public/case-convert';
import type { SdkQuarantineResult } from '@/ports/storage/quarantine.port';

export type TeamsSdkBackupOptions = Camelize<
  Omit<TeamsBackupOptions, 'create_progress' | 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type TeamsSdkVerificationOptions = Camelize<
  Omit<VerificationOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type TeamsSdkBackupResult = Camelize<TeamsBackupResult>;
export type TeamsSdkVerificationResult = Camelize<TeamsVerificationResult>;
export type TeamsSdkSnapshotIndex = Camelize<TeamsSnapshotIndex>;
export type TeamsSdkSnapshotListing = Camelize<TeamsSnapshotListing>;
export type TeamsSdkTeamStatus = Camelize<TeamsTeamStatus>;
export type TeamsSdkDeletionResult = Camelize<DeletionResult>;
export type TeamsSdkSaveOptions = Camelize<
  Omit<TeamsSaveOptions, 'on_progress' | 'should_interrupt'>
> &
  SdkOperationOptions;
export type TeamsSdkSaveResult = Camelize<TeamsSaveResult>;
export type TeamsSdkChannelPageOptions = Camelize<TeamsChannelPageOptions>;
export type TeamsSdkChannelPage = Camelize<TeamsChannelPage>;
export type TeamsSdkStoredHostedContent = Camelize<TeamsStoredHostedContent>;

/** Teams as Graph returned them, unconverted: Graph's own camelCase fields are kept verbatim. */
export type TeamsSdkTeam = TeamsGraphResource;

/** Teams channel-message backup, one team per call. */
export interface TeamsApi {
  /** Backs up one team's channel messages. `channelId` in options limits the run to one channel. */
  backup(teamId: string, options?: TeamsSdkBackupOptions): Promise<TeamsSdkBackupResult>;
  verify(
    teamId: string,
    snapshotId: string,
    options?: TeamsSdkVerificationOptions,
  ): Promise<TeamsSdkVerificationResult>;
  /** Lists the teams in the tenant as Graph reports them. */
  listTeams(): Promise<TeamsSdkTeam[]>;
  /** Lists a team's snapshots; `unreadableKeys` names manifests that could not be read. */
  listSnapshots(teamId: string): Promise<TeamsSdkSnapshotListing>;
  /**
   * Returns one snapshot's index, the same object `listSnapshots` returns for that ID, reading
   * only that index. Reads storage only and makes no Graph request. Rejects with `NotFoundError`
   * for an ID the team has no snapshot for and `UnreadableObjectsError` for a damaged index.
   */
  getSnapshot(teamId: string, snapshotId: string): Promise<TeamsSdkSnapshotIndex>;
  /** Reports the last backup run recorded for each team in the tenant. */
  status(): Promise<TeamsSdkTeamStatus[]>;
  /** Deletes all backed-up data for a team, or only `snapshotId` when it is given. */
  delete(teamId: string, snapshotId?: string): Promise<TeamsSdkDeletionResult>;
  /** Exports one snapshot as a zip: team.json, per-channel messages.json, and HTML transcripts. */
  save(teamId: string, options: TeamsSdkSaveOptions): Promise<TeamsSdkSaveResult>;
  /**
   * Removes the team's snapshots created before `options.before` and the content no kept snapshot
   * references. The newest snapshot is always kept, and each kept one stays complete, so no
   * baseline is written and the next backup stays incremental. See `OutlookApi.pruneSnapshots`.
   */
  pruneSnapshots(teamId: string, options: SnapshotPruneSdkOptions): Promise<SnapshotPruneSdkResult>;
  /** Reports which of the team's content objects are still referenced; see `OutlookApi.findReferencedContent`. */
  findReferencedContent(
    teamId: string,
    options: ReferencedContentSdkOptions,
  ): Promise<ReferencedContentSdkResult>;
  /**
   * Reads one page of a channel's threads, as `save` writes them into `messages.json`. Reads
   * storage only and makes no Graph request. Follow `nextCursor` until it is absent to read every
   * thread once, in a stable order. A damaged message rejects with `UnreadableObjectsError`
   * naming its key, its `partialResult` holding the rest of the page.
   */
  readChannel(
    teamId: string,
    snapshotId: string,
    channelId: string,
    options?: TeamsSdkChannelPageOptions,
  ): Promise<TeamsSdkChannelPage>;
  /** Reads one captured hosted content (inline image or file) of a stored message. */
  readHostedContent(
    teamId: string,
    snapshotId: string,
    channelId: string,
    messageId: string,
    hostedContentId: string,
  ): Promise<TeamsSdkStoredHostedContent>;
  /**
   * Moves an unreadable snapshot index to `_quarantine/{storageKey}` so listings, status and
   * backups stop reporting it. Refuses an object that reads cleanly or does not exist.
   */
  quarantine(storageKey: string): Promise<SdkQuarantineResult>;
}

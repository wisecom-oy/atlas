export type {
  TeamsConnector,
  TeamsMessageLocator,
  TeamsMessageDeltaPage,
  TeamsMessageListPage,
  TeamsRootChange,
  TeamsRootFetchResult,
  TeamsHostedContent,
} from '@/ports/teams/connector.port';
export type { TeamRef, ChannelRef } from '@/ports/teams/team-ref.port';
export type {
  TeamsIndexRepository,
  TeamsLatestIndex,
  TeamsSnapshotListing,
  TeamsTeamListing,
  TeamsSnapshotSummary,
  TeamsSummaryListing,
} from '@/ports/teams/index-repository.port';
export type { TeamsChannelShardRepository } from '@/ports/teams/channel-shard-repository.port';
export type {
  TeamsChannelCursorRepository,
  TeamsCursorScan,
} from '@/ports/teams/channel-cursor-repository.port';
export type { TeamsChannelCheckpointRepository } from '@/ports/teams/channel-checkpoint-repository.port';
export type {
  TeamsBackupUseCase,
  TeamsBackupSummary,
  TeamsBackupResult,
  TeamsBackupOptions,
  TeamsCatalogUseCase,
  TeamsVerificationUseCase,
  TeamsVerificationResult,
  TeamsChannelRunOutcome,
  TeamsChannelRunReport,
  TeamsRequestClassReport,
  TeamsRequestReport,
} from '@/ports/teams/use-case.port';
export type { TeamsDeletionUseCase } from '@/ports/teams/deletion.port';
export type { TeamsStatusUseCase, TeamsTeamStatus } from '@/ports/teams/status.port';
export type { TeamsSaveUseCase, TeamsSaveOptions, TeamsSaveResult } from '@/ports/teams/save.port';
export type {
  TeamsApi,
  TeamsSdkBackupOptions,
  TeamsSdkBackupResult,
  TeamsSdkVerificationOptions,
  TeamsSdkVerificationResult,
  TeamsSdkSaveOptions,
  TeamsSdkSaveResult,
  TeamsSdkSnapshotIndex,
  TeamsSdkSnapshotListing,
  TeamsSdkTeamStatus,
  TeamsSdkTeam,
  TeamsSdkDeletionResult,
  TeamsSdkChannelPageOptions,
  TeamsSdkChannelPage,
  TeamsSdkStoredHostedContent,
} from '@/ports/teams/api.port';
export type {
  TeamsChannelPageOptions,
  TeamsChannelPage,
  TeamsStoredThread,
  TeamsStoredMessage,
  TeamsStoredHostedInfo,
  TeamsStoredHostedContent,
} from '@/ports/teams/stored-item.port';

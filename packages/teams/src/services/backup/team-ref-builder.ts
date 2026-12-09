import type { ChannelRef, TeamRef } from '@wisecom/atlas-types';

/** The team a backup run reads, built from the run's own tenant and team (issue #1083). */
export function team_ref_of(run: TeamRef): TeamRef {
  return { tenant_id: run.tenant_id, team_id: run.team_id };
}

/** One channel of the team a backup run reads. */
export function channel_ref_of(run: TeamRef, channel_id: string): ChannelRef {
  return { tenant_id: run.tenant_id, team_id: run.team_id, channel_id };
}

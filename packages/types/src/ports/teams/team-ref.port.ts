/**
 * The team a Teams connector call reads from (issue #1083). Team-level methods take it in place of
 * separate tenant and team strings, so the team id cannot be passed where the tenant belongs.
 */
export interface TeamRef {
  readonly tenant_id: string;
  /** The team's group id as Graph addresses it in `/teams/{id}`. */
  readonly team_id: string;
}

/**
 * One channel of a team. Channel-level methods take it, so a call names its team and channel by
 * field, and the pacing and throttle wrappers read both from the first argument.
 */
export interface ChannelRef extends TeamRef {
  readonly channel_id: string;
}

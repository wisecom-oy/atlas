/**
 * The tenant a Teams connector call targets. Team and channel calls carry it in their ref or
 * message locator (the first argument); `list_teams` takes the tenant id itself.
 */
export function tenant_id_of_call(args: readonly unknown[]): string | undefined {
  const first = args[0];
  return typeof first === 'string' ? first : ref_field(first, 'tenant_id');
}

/** The team a connector call targets: the `team_id` of its `TeamRef`, `ChannelRef` or locator. */
export function team_id_of_call(args: readonly unknown[]): string | undefined {
  return ref_field(args[0], 'team_id');
}

/** The channel a connector call targets: the `channel_id` of its `ChannelRef` or locator. */
export function channel_id_of_call(args: readonly unknown[]): string | undefined {
  return ref_field(args[0], 'channel_id');
}

/** Reads one string field of a ref object, or undefined when the value is not a ref. */
function ref_field(
  value: unknown,
  field: 'tenant_id' | 'team_id' | 'channel_id',
): string | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const found = (value as Record<string, unknown>)[field];
  return typeof found === 'string' ? found : undefined;
}

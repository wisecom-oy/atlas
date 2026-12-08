import { ConfigError } from '@wisecom/atlas-types';

/**
 * The channel ID `--channel` names, decoded when it was copied URL-encoded from a Teams link. A
 * stored channel ID never contains `%`, so decoding cannot change an ID that was given as stored.
 *
 * @throws ConfigError when the value carries a `%` that is not a valid URL encoding.
 */
export function decode_channel_id(input: string): string {
  if (!input.includes('%')) return input;
  try {
    return decodeURIComponent(input);
  } catch {
    throw invalid_channel_id(input);
  }
}

function invalid_channel_id(input: string): ConfigError {
  return new ConfigError(
    `--channel ${input} is not a channel ID or a valid URL-encoded one. ` +
      "Run atlas teams read without --channel to list the snapshot's channel IDs.",
  );
}

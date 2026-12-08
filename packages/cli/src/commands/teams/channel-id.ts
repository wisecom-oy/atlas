import { ConfigError } from '@wisecom/atlas-types';

/** A percent escape, as a channel link from the Teams client carries one (`19%3a...`). */
const PERCENT_ESCAPE = /%[0-9a-f]{2}/i;

/**
 * The channel ID `--channel` names, decoded when it was copied URL-encoded from a Teams link. A
 * stored channel ID never contains `%`, so decoding cannot change an ID that was given as stored.
 *
 * @throws ConfigError when the value carries a `%` that is not a valid URL encoding.
 */
export function decode_channel_id(input: string): string {
  if (!input.includes('%')) return input;
  if (!PERCENT_ESCAPE.test(input)) throw invalid_channel_id(input);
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

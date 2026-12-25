import { read_verified_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import {
  UnreadableContentError,
  type TeamsGraphResource,
  type TeamsStoredBlobRef,
  type TenantContext,
} from '@wisecom/atlas-types';

/**
 * Reads a stored Graph message or tombstone as parsed JSON. Damage to this message throws an
 * `UnreadableContentError`, which the export reports before it goes on. Any other storage error
 * propagates and ends the export.
 */
export async function read_message_content(
  ctx: TenantContext,
  ref: TeamsStoredBlobRef,
): Promise<TeamsGraphResource> {
  const plaintext = await read_verified_content(ctx, ref.storage_key, ref.checksum);
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString('utf8'));
  } catch (err) {
    throw new UnreadableContentError('stored message is not valid JSON', { cause: err });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new UnreadableContentError('stored message is not a JSON object');
  }
  return parsed as TeamsGraphResource;
}

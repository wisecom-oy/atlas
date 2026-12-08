import { createHash } from 'node:crypto';

const NAME_MAX_LENGTH = 60;
const ID_DIGEST_LENGTH = 8;

/**
 * A file or folder name for an archive entry: a readable name, then a short digest of the item's
 * stable ID so two items with the same name never share an entry.
 *
 * Only Unicode letters and digits survive from the name, which rules out path separators, dot
 * segments and characters Windows refuses in file names. The digest is taken over the whole ID
 * rather than a prefix of it, because Exchange IDs of one mailbox share long common prefixes.
 */
export function readable_archive_name(
  display_name: string | undefined,
  stable_id: string,
  fallback: string,
): string {
  const letters = (display_name ?? '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+/, '');
  // By code point, so a letter outside the Basic Multilingual Plane is never cut in half.
  const name = Array.from(letters).slice(0, NAME_MAX_LENGTH).join('').replace(/-+$/, '');
  const digest = createHash('sha256').update(stable_id).digest('hex').slice(0, ID_DIGEST_LENGTH);
  return `${name === '' ? fallback : name}-${digest}`;
}

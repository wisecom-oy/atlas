import { read_decrypted_content } from '@wisecom/atlas-core/services/shared/stored-objects/verified-content-read';
import {
  UnreadableContentError,
  type AttachmentEntry,
  type ManifestEntry,
  type TenantContext,
} from '@wisecom/atlas-types';
import { build_eml, build_eml_filename, deduplicate_filename } from '@/services/save/eml-builder';
import { verify_checksum } from '@/services/save/save-integrity-validator';
import type { SaveArchive } from '@/services/save/save-zip-writer';
import { add_eml_to_archive } from '@/services/save/save-zip-writer';
import { logger } from '@wisecom/atlas-core/utils/logger';
import { attachment_content_state } from '@/services/shared/attachment-content-state';

interface DecryptedAttachment {
  readonly name: string;
  readonly content_type: string;
  readonly content: Buffer;
  readonly is_inline: boolean;
  readonly content_id?: string;
}

/** The archive folder one message is written into, and the file names already used there. */
export interface ArchiveFolderSlot {
  readonly archive: SaveArchive;
  readonly folder_name: string;
  readonly used_names: Set<string>;
}

/** Per-entry counters accumulated while writing one message into the archive. */
export interface EntryResult {
  attachment_count: number;
  integrity_ok: number;
  integrity_fail: number;
  integrity_failures: string[];
}

/**
 * Writes an entry whose stored blob already is RFC 5322 MIME straight into the
 * archive, byte-for-byte. Graph embeds attachments in the MIME, so nothing is
 * parsed, rebuilt or fetched — that is what preserves the Received chain,
 * DKIM/ARC results, threading headers and S/MIME payloads.
 */
export async function save_mime_entry(
  entry: ManifestEntry,
  mime: Buffer,
  slot: ArchiveFolderSlot,
): Promise<void> {
  const raw_filename = build_eml_filename(entry.received_at, entry.subject);
  const filename = deduplicate_filename(raw_filename, slot.used_names);

  await add_eml_to_archive(slot.archive, slot.folder_name, filename, mime);
}

/**
 * Writes a legacy Graph JSON entry by decrypting its separately stored
 * attachments and reconstructing an EML from them. A message that cannot be
 * parsed or rebuilt throws an `UnreadableContentError`. A damaged attachment is
 * recorded and left out, and any other storage error propagates.
 */
export async function save_json_entry(
  ctx: TenantContext,
  entry: ManifestEntry,
  plaintext: Buffer,
  skip_integrity: boolean,
  slot: ArchiveFolderSlot,
  result: EntryResult,
): Promise<void> {
  const message_json = parse_message_json(plaintext);
  const attachments = await decrypt_entry_attachments(ctx, entry, skip_integrity, result);

  const eml = rebuild_eml(message_json, attachments);
  const filename = deduplicate_filename(eml.filename, slot.used_names);

  await add_eml_to_archive(slot.archive, slot.folder_name, filename, eml.content);
  result.attachment_count = attachments.length;
}

function parse_message_json(plaintext: Buffer): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(plaintext.toString('utf-8'));
  } catch (err) {
    throw new UnreadableContentError('stored message is not valid JSON', { cause: err });
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new UnreadableContentError('stored message is not a JSON object');
  }
  return parsed as Record<string, unknown>;
}

/** Builds the EML and its file name. Fields of the wrong type are damage to this message. */
function rebuild_eml(
  message_json: Record<string, unknown>,
  attachments: DecryptedAttachment[],
): { content: Buffer; filename: string } {
  const received = message_json['receivedDateTime'] as string | undefined;
  const subject = message_json['subject'] as string | undefined;
  try {
    return {
      content: build_eml(message_json, attachments),
      filename: build_eml_filename(received, subject),
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new UnreadableContentError(`stored message does not convert to EML: ${reason}`, {
      cause: err,
    });
  }
}

async function decrypt_entry_attachments(
  ctx: TenantContext,
  entry: ManifestEntry,
  skip_integrity: boolean,
  result: EntryResult,
): Promise<DecryptedAttachment[]> {
  if (!entry.attachments || entry.attachments.length === 0) return [];

  const decrypted: DecryptedAttachment[] = [];

  for (const att of entry.attachments) {
    const state = attachment_content_state(att);
    if (state === 'missing') {
      record_attachment_failure(result, entry.object_id, att, 'content not captured by the backup');
      continue;
    }

    try {
      const content =
        state === 'empty'
          ? Buffer.alloc(0)
          : await decrypt_and_verify_attachment(ctx, entry.object_id, att, skip_integrity, result);
      decrypted.push({
        name: att.name,
        content_type: att.content_type,
        content,
        is_inline: att.is_inline,
        ...(att.content_id ? { content_id: att.content_id } : {}),
      });
    } catch (err) {
      // The message is written without a damaged attachment, but never without one that storage did
      // not hand over: that archive would pass an outage off as damage (issue #1209).
      if (!(err instanceof UnreadableContentError)) throw err;
      record_attachment_failure(result, entry.object_id, att, err.message);
    }
  }

  return decrypted;
}

async function decrypt_and_verify_attachment(
  ctx: TenantContext,
  message_id: string,
  att: AttachmentEntry,
  skip_integrity: boolean,
  result: EntryResult,
): Promise<Buffer> {
  const plaintext = await read_decrypted_content(ctx, att.storage_key);

  if (!skip_integrity && att.checksum) {
    if (!verify_checksum(plaintext, att.checksum)) {
      record_attachment_failure(result, message_id, att, 'checksum mismatch');
    } else {
      result.integrity_ok++;
    }
  }

  return plaintext;
}

/** Records an attachment that save could not write intact, so the run reports a partial result. */
function record_attachment_failure(
  result: EntryResult,
  message_id: string,
  att: AttachmentEntry,
  reason: string,
): void {
  result.integrity_fail++;
  // The closing report lists this reference, so the warning carries no name or ID (issue #1145).
  const reference = `message:${message_id} attachment:${att.attachment_id}`;
  result.integrity_failures.push(reference);
  logger.warn(`An attachment was not saved intact: ${reason}`);
  logger.debug(`Not saved intact: ${reference}`);
}

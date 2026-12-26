import type { Writable } from 'node:stream';
import { ConfigError } from '@wisecom/atlas-types';
import {
  create_file_archive,
  finalize_file_archive,
  type ArchiveTarget,
} from '@/services/shared/save-archive/file-save-zip-writer';

export interface SaveTargetOptions {
  readonly output?: Writable;
  readonly output_path?: string;
  readonly output_mode?: number;
}

/** The highest POSIX permission mode; set-user-ID, set-group-ID, and sticky bits are refused. */
const MAX_FILE_MODE = 0o777;

export interface ResolvedSaveTarget {
  readonly target: ArchiveTarget;
  /** The path the archive lands on, or an empty string when the caller supplied a stream. */
  readonly output_path: string;
}

/**
 * Resolves where a save writes: the caller's stream, an explicit path, or the generated default.
 *
 * Shared by every workload so one rule governs all of them. Passing both a stream and a path is
 * refused rather than resolved by precedence: whichever one lost would be somewhere an operator
 * expected the export to be, and a silently ignored `output_path` is how an export goes missing.
 * An `output_mode` is refused for a stream for the same reason: there is no file to apply it to.
 */
export function resolve_save_target(
  options: SaveTargetOptions,
  default_path: () => string,
): ResolvedSaveTarget {
  if (options.output && options.output_path !== undefined) {
    throw new ConfigError(
      'Specify either output (a stream) or outputPath (a file), not both. Atlas writes one archive.',
    );
  }
  refuse_invalid_output_mode(options);
  if (options.output) return { target: options.output, output_path: '' };
  const output_path = options.output_path ?? default_path();
  return { target: output_path, output_path };
}

/** Refuses a mode that is no permission mode, such as decimal `640` where octal `0o640` was meant. */
function refuse_invalid_output_mode(options: SaveTargetOptions): void {
  const { output, output_mode } = options;
  if (output_mode === undefined) return;
  if (output) {
    throw new ConfigError('outputMode applies to a file. Atlas cannot set a mode on a stream.');
  }
  if (!Number.isInteger(output_mode) || output_mode < 0 || output_mode > MAX_FILE_MODE) {
    throw new ConfigError(
      `Invalid outputMode ${output_mode}. Pass a POSIX permission mode from 0 to 0o777, such as 0o640.`,
    );
  }
}

/** Destroys a failed stream export while leaving path targets untouched. */
export function settle_failed_save_target(target: ArchiveTarget): void {
  if (typeof target !== 'string') target.destroy();
}

/**
 * Settles a caller's stream for a save that opened no archive, so the consumer is never left
 * waiting on a response that will not arrive.
 *
 * A completed export with nothing in it produces a valid empty archive: for an HTTP download the
 * alternative is a zero-byte body served as a zip, which is a corrupt file rather than an empty
 * one. An interrupted export destroys the stream instead, because its content is unknowable and a
 * consumer must be able to tell the difference. A path target is untouched: a file export that
 * found nothing has always left no file behind.
 */
export async function settle_empty_save_target(
  target: ArchiveTarget,
  interrupted: boolean,
): Promise<void> {
  if (typeof target === 'string') return;
  if (interrupted) {
    target.destroy();
    return;
  }
  const { archive, promise, publish } = create_file_archive(target);
  await finalize_file_archive(archive);
  await promise;
  await publish();
}

import { logger } from '@wisecom/atlas-core';

/** The parts of a save result that say where the archive went and whether it is whole. */
export interface SaveDestination {
  readonly output_path: string;
  readonly total_bytes: number;
  readonly interrupted: boolean;
  readonly errors: readonly string[];
}

/**
 * Says where a Contacts or Calendar archive landed and whether it is whole. An interrupted or
 * incomplete archive is named as such, with the index entry that records it, so nobody files a
 * partial export as a complete one.
 */
export function report_save_destination(result: SaveDestination, index_name: string): void {
  const size_mb = (result.total_bytes / (1024 * 1024)).toFixed(1);
  if (result.interrupted) {
    logger.warn(
      `Export interrupted. ${result.output_path} holds only what was saved before it; its ${index_name} says "complete": false.`,
    );
  } else if (result.errors.length > 0) {
    logger.warn(
      `Saved to ${result.output_path} (${size_mb} MB) without the items listed above; its ${index_name} lists them under "left_out".`,
    );
  } else {
    logger.success(`Saved to ${result.output_path} (${size_mb} MB)`);
  }
}

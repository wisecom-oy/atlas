import { statSync } from 'node:fs';
import { platform } from 'node:os';
import { logger } from '@/utils/logger';

/** Warns if a file holding secrets has group- or world-readable permissions (Unix only). */
export function warn_if_world_readable(file_path: string, label: string): void {
  if (platform() === 'win32') return;
  try {
    const stat = statSync(file_path);
    const other_bits = stat.mode & 0o077;
    if (other_bits !== 0) {
      const mode_str = `0${(stat.mode & 0o777).toString(8)}`;
      logger.warn(
        `${label} ${file_path} has overly permissive permissions (mode ${mode_str}). ` +
          `Recommended: chmod 600 ${file_path}`,
      );
    }
  } catch {
    /* stat failure is non-fatal: the file will fail at read anyway */
  }
}

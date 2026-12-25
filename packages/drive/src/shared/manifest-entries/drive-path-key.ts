/**
 * One key for every spelling of a path that OneDrive and SharePoint take for the same place in a
 * drive: they compare names without case, and in either Unicode form.
 */
export function drive_path_key(drive_id: string, path: string): string {
  return `${drive_id}:${path}`.normalize('NFC').toLowerCase();
}

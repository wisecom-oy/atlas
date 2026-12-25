/**
 * One key for every spelling of a path or name that OneDrive and SharePoint take for the same one:
 * they compare names without case, and in either Unicode form.
 *
 * A key can be longer than its path, because the lower case of some letters is. Compare keys only
 * with keys, and never use a position in one as a position in the path.
 */
export function path_key(path: string): string {
  return path.normalize('NFC').toLowerCase();
}

/** The `path_key` of a path within one drive. */
export function drive_path_key(drive_id: string, path: string): string {
  return path_key(`${drive_id}:${path}`);
}

/** The `path_key` of a whole path, typed or stored: with `/` for `\`, and rooted when it is not. */
export function rooted_path_key(path: string): string {
  const unified = path.replace(/\\/g, '/').trim();
  return path_key(unified.startsWith('/') ? unified : `/${unified}`);
}

// The restore writes themselves live once in `@wisecom/atlas-drive/restore/graph-drive-restore`.
// This module binds them to SharePoint's Graph path, `/sites/${site_id}/drives/${drive_id}`.
import type { DriveFileSystemInfo, LargeFileContent } from '@wisecom/atlas-types';
import type { Client } from '@microsoft/microsoft-graph-client';
import {
  graph_drive_create_folder,
  graph_drive_upload_large_file,
  graph_drive_upload_small_file,
} from '@wisecom/atlas-drive/restore/graph-drive-restore';

function drive_path(site_id: string, drive_id: string): string {
  return `/sites/${site_id}/drives/${drive_id}`;
}

/** Creates a folder under a SharePoint parent, or returns the existing one with that name. */
export async function graph_sharepoint_create_folder(
  client: Client,
  site_id: string,
  drive_id: string,
  parent_id: string,
  folder_name: string,
): Promise<string> {
  return graph_drive_create_folder(client, drive_path(site_id, drive_id), parent_id, folder_name);
}

/** Uploads a small file with a single PUT, then stamps its original timestamps best-effort. */
export async function graph_sharepoint_upload_small_file(
  client: Client,
  site_id: string,
  drive_id: string,
  parent_id: string,
  file_name: string,
  content: Buffer,
  conflict_behavior: string = 'rename',
  file_system_info?: DriveFileSystemInfo,
): Promise<string | undefined> {
  return graph_drive_upload_small_file(
    client,
    drive_path(site_id, drive_id),
    parent_id,
    file_name,
    content,
    conflict_behavior,
    file_system_info,
  );
}

/** Uploads a large file through an upload session with chunked PUTs. */
export async function graph_sharepoint_upload_large_file(
  client: Client,
  site_id: string,
  drive_id: string,
  parent_id: string,
  file_name: string,
  content: LargeFileContent,
  conflict_behavior: string = 'rename',
  file_system_info?: DriveFileSystemInfo,
): Promise<string | undefined> {
  return graph_drive_upload_large_file(
    client,
    drive_path(site_id, drive_id),
    parent_id,
    file_name,
    content,
    conflict_behavior,
    file_system_info,
  );
}

import type {
  DriveFileSystemInfo,
  DriveUploadOptions,
  LargeFileContent,
} from '@wisecom/atlas-types';
import { build_upload_file_system_info, with_graph_retry } from '@wisecom/atlas-m365-graph';
import { logger } from '@wisecom/atlas-core/utils/logger';
import type { GraphApiRequest } from '@/permissions/graph-api-client';
import { upload_content_to_session } from '@/restore/upload-session';

/** A Graph request that can also write content and metadata, as the SDK's request builder does. */
export interface GraphWriteRequest extends GraphApiRequest {
  option(key: string, value: unknown): GraphWriteRequest;
  header(key: string, value: string): GraphWriteRequest;
  put(body: unknown): Promise<unknown>;
  patch(body: unknown): Promise<unknown>;
}

/** A Graph client whose requests can write. The SDK `Client` satisfies it structurally. */
export interface GraphWriteClient {
  api(path: string): GraphWriteRequest;
}

/**
 * The Graph path of the drive a restore writes into: `/users/{owner}/drives/{drive}` for OneDrive,
 * `/sites/{site}/drives/{library}` for SharePoint. It is the only thing the two providers' restore
 * writes differ in.
 */
export type DriveGraphPath = string;

function parent_ref_of(parent_id: string): string {
  return parent_id === 'root' ? 'root' : `items/${parent_id}`;
}

async function find_child_folder_id_by_name(
  client: GraphWriteClient,
  drive_path: DriveGraphPath,
  parent_id: string,
  folder_name: string,
): Promise<string | undefined> {
  const escaped = folder_name.replace(/'/g, "''");
  const filter = encodeURIComponent(`name eq '${escaped}'`);
  const response = await with_graph_retry(
    () =>
      client
        .api(`${drive_path}/${parent_ref_of(parent_id)}/children?$filter=${filter}`)
        .get() as Promise<{ value?: Array<{ id?: string; folder?: Record<string, unknown> }> }>,
  );
  const match = response.value?.find((item) => item.folder !== undefined && item.id);
  return match?.id;
}

/**
 * Creates a folder under a drive parent and returns its item id. Uses conflictBehavior `fail` so
 * an existing folder is not replaced (which would delete its subtree); on name conflict, returns
 * the id of the existing folder with that name.
 */
export async function graph_drive_create_folder(
  client: GraphWriteClient,
  drive_path: DriveGraphPath,
  parent_id: string,
  folder_name: string,
): Promise<string> {
  try {
    const response = await with_graph_retry(
      () =>
        client.api(`${drive_path}/${parent_ref_of(parent_id)}/children`).post({
          name: folder_name,
          folder: {},
          '@microsoft.graph.conflictBehavior': 'fail',
        }) as Promise<{ id?: string }>,
    );
    if (!response.id) throw new Error('Graph create folder returned no id');
    return response.id;
  } catch (err) {
    if ((err as Record<string, unknown>).statusCode !== 409) throw err;
    const existing_id = await find_child_folder_id_by_name(
      client,
      drive_path,
      parent_id,
      folder_name,
    );
    if (!existing_id) {
      throw new Error(
        `Graph folder create conflict (409) but existing folder "${folder_name}" was not found`,
      );
    }
    return existing_id;
  }
}

/**
 * Uploads file contents with a single PUT (small files under 4 MiB), resolving the created item's
 * id.
 *
 * `PUT /content` carries bytes only, so original timestamps need a follow-up PATCH on the created
 * item. The PATCH is best-effort: a restored file with the wrong timestamps is still a restored
 * file, and failing the upload over metadata would trade content for provenance.
 */
export async function graph_drive_upload_small_file(
  client: GraphWriteClient,
  drive_path: DriveGraphPath,
  parent_id: string,
  file_name: string,
  content: Buffer,
  options: DriveUploadOptions = {},
): Promise<string | undefined> {
  const { conflict_behavior = 'rename', file_system_info } = options;
  const encoded_name = encodeURIComponent(file_name);
  // Encoded: an unescaped value could append a second conflictBehavior to the query.
  const conflict_qs = `@microsoft.graph.conflictBehavior=${encodeURIComponent(conflict_behavior)}`;
  // Only `replace` makes a repeated PUT land on the same item. Under `rename` a PUT that Graph
  // committed before answering 5xx or timing out comes back as "name (1).ext", and under `fail` as a
  // 409 for the file this call wrote, so those are sent once (issue #624).
  const uploaded = await with_graph_retry(
    (signal) =>
      client
        .api(`${drive_path}/${parent_ref_of(parent_id)}:/${encoded_name}:/content?${conflict_qs}`)
        .header('Content-Type', 'application/octet-stream')
        .option('signal', signal)
        .put(content) as Promise<{ id?: string } | undefined>,
    // Sent means finished: a PUT cut off mid-flight may still have written the file (#682).
    { idempotent: conflict_behavior === 'replace', complete_in_flight: true },
  );

  await stamp_file_system_info(client, drive_path, uploaded?.id, file_system_info);
  return uploaded?.id;
}

/** Applies captured timestamps to an uploaded item, logging rather than failing. */
async function stamp_file_system_info(
  client: GraphWriteClient,
  drive_path: DriveGraphPath,
  item_id: string | undefined,
  file_system_info: DriveFileSystemInfo | undefined,
): Promise<void> {
  const body = build_upload_file_system_info(file_system_info);
  if (!body || !item_id) return;

  try {
    await with_graph_retry(() =>
      client.api(`${drive_path}/items/${item_id}`).patch({ fileSystemInfo: body }),
    );
  } catch (err) {
    logger.warn(
      `Restored file kept restore-time timestamps: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * Uploads via createUploadSession and chunked PUTs. Each chunk PUT is retried up to three times on
 * a transient Graph status (429, 500, 502, 503, 504) with Retry-After delays; on terminal failure
 * the upload session is cancelled with DELETE.
 *
 * The session accepts item metadata up front, so unlike the small-file path the original
 * timestamps travel with the upload itself.
 */
export async function graph_drive_upload_large_file(
  client: GraphWriteClient,
  drive_path: DriveGraphPath,
  parent_id: string,
  file_name: string,
  content: LargeFileContent,
  options: DriveUploadOptions = {},
): Promise<string | undefined> {
  const { conflict_behavior = 'rename', file_system_info } = options;
  const file_system_body = build_upload_file_system_info(file_system_info);
  const encoded_name = encodeURIComponent(file_name);
  const session_response = await with_graph_retry(
    () =>
      client
        .api(`${drive_path}/${parent_ref_of(parent_id)}:/${encoded_name}:/createUploadSession`)
        .post({
          item: {
            '@microsoft.graph.conflictBehavior': conflict_behavior,
            ...(file_system_body ? { fileSystemInfo: file_system_body } : {}),
          },
        }) as Promise<{ uploadUrl?: string }>,
  );
  if (!session_response.uploadUrl) {
    throw new Error('Graph createUploadSession returned no uploadUrl');
  }
  return upload_content_to_session(session_response.uploadUrl, content, file_name);
}

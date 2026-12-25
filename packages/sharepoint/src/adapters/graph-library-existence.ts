import type { Client } from '@microsoft/microsoft-graph-client';
import { read_graph_error_code, with_graph_retry } from '@wisecom/atlas-m365-graph';

/**
 * Whether the drive exists. False only for `404 itemNotFound`, which is what Graph answers for the
 * id of a library its site no longer has. A 404 with another code can come from a proxy or an
 * incident, so it is thrown like every other failure.
 */
export async function graph_library_exists(client: Client, drive_id: string): Promise<boolean> {
  try {
    await with_graph_retry(() => client.api(`/drives/${drive_id}?$select=id`).get());
    return true;
  } catch (err) {
    if (is_item_not_found(err)) return false;
    throw err;
  }
}

/** Whether Graph answered that the addressed item does not exist. */
function is_item_not_found(err: unknown): boolean {
  const status = (err as { statusCode?: unknown } | null)?.statusCode;
  return status === 404 && read_graph_error_code(err) === 'itemNotFound';
}

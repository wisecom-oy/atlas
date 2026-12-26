import type { Client } from '@microsoft/microsoft-graph-client';
import { with_graph_retry } from '@/retry/graph-request-error-handler';

/**
 * Sends one GET whose answer shows that Graph serves the target, and drops the body. Backs the
 * connectors' `probe_availability`; a run sends it with a single attempt (issue #1161).
 */
export async function probe_graph_read(client: Client, url: string): Promise<void> {
  await with_graph_retry((signal) => client.api(url).option('signal', signal).get());
}

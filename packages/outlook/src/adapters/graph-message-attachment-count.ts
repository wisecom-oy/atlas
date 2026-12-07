import type { Client } from '@microsoft/microsoft-graph-client';
import { with_graph_retry, type CommitCheckTarget } from '@wisecom/atlas-m365-graph';

interface GraphAttachmentNamePage {
  value?: Array<{ name?: string }>;
  '@odata.nextLink'?: string;
}

/**
 * The commit check for one attachment uploaded onto a restored message: the message's attachments
 * that carry its name. The restore created the message and adds its attachments one at a time, so
 * a higher count after an ambiguous commit can only be this upload.
 */
export function message_attachment_commit_target(
  client: Client,
  owner_id: string,
  message_id: string,
  name: string,
): CommitCheckTarget {
  return {
    label: `attachment "${name}"`,
    count_items: () => count_message_attachments_named(client, owner_id, message_id, name),
  };
}

/** Counts a message's attachments whose name is exactly `name`, across every page. */
export async function count_message_attachments_named(
  client: Client,
  owner_id: string,
  message_id: string,
  name: string,
): Promise<number> {
  let count = 0;
  let url: string | undefined =
    `/users/${owner_id}/messages/${message_id}/attachments?$select=name`;
  while (url !== undefined) {
    const page_url: string = url;
    const page = (await with_graph_retry((signal) =>
      client.api(page_url).option('signal', signal).get(),
    )) as GraphAttachmentNamePage;
    count += (page.value ?? []).filter((attachment) => attachment.name === name).length;
    url = page['@odata.nextLink'];
  }
  return count;
}

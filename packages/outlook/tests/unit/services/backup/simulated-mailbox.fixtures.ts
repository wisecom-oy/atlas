import type {
  DeltaSyncResult,
  MailboxConnector,
  MailboxRef,
  MailFolder,
  MailMessage,
} from '@wisecom/atlas-types';

interface SimulatedMessage {
  folder_id: string;
  version: number;
}

interface FolderEvent {
  readonly sequence: number;
  readonly message_id: string;
  /** Whether the folder holds the message after this event. */
  readonly present: boolean;
}

const LINK_PREFIX = 'https://delta/';

/**
 * A mailbox that answers message deltas as Graph does: a full read lists what a folder holds, a
 * read from a link lists each message changed since then in its latest state, a message that left
 * the folder is reported as removed by that folder, a message that came and left since then is not
 * reported at all, and a link stays the same while nothing changes.
 */
export class SimulatedMailbox {
  private readonly _messages = new Map<string, SimulatedMessage>();
  private readonly _events = new Map<string, FolderEvent[]>();
  private readonly _expired = new Set<string>();
  private _sequence = 0;

  /** The folders in the order a backup walks them. */
  constructor(private readonly _folder_ids: readonly string[]) {}

  /** Adds a message, or changes the one that has this ID. */
  put(message_id: string, folder_id: string): void {
    const version = (this._messages.get(message_id)?.version ?? 0) + 1;
    this.leave_folder(message_id);
    this._messages.set(message_id, { folder_id, version });
    this.record(folder_id, message_id, true);
  }

  move(message_id: string, folder_id: string): void {
    this.put(message_id, folder_id);
  }

  delete(message_id: string): void {
    this.leave_folder(message_id);
    this._messages.delete(message_id);
  }

  /** Every message as `id@folder`, sorted. */
  contents(): string[] {
    return [...this._messages].map(([id, { folder_id }]) => `${id}@${folder_id}`).sort();
  }

  folders(): MailFolder[] {
    return this._folder_ids.map((folder_id) => ({
      folder_id,
      display_name: folder_id,
      folder_path: folder_id,
      total_item_count: this.ids_in(folder_id).length,
    }));
  }

  /** Makes the next read of the folder from a link start over, as Graph does for an expired one. */
  expire_link(folder_id: string): void {
    this._expired.add(folder_id);
  }

  /** One folder's delta round, with every message on a page of its own. */
  delta(folder_id: string, link: string | undefined): DeltaSyncResult {
    const reset = this._expired.delete(folder_id) && link !== undefined;
    const since = link === undefined || reset ? 0 : Number(link.slice(link.lastIndexOf('/') + 1));
    const events = this._events.get(folder_id) ?? [];
    const changed = new Set(
      events.filter((event) => event.sequence > since).map((event) => event.message_id),
    );
    const live = [...changed].filter((id) => this._messages.get(id)?.folder_id === folder_id);
    const held_before = new Set<string>();
    for (const event of events.filter((event) => event.sequence <= since)) {
      if (event.present) held_before.add(event.message_id);
      else held_before.delete(event.message_id);
    }
    const left = [...changed].filter((id) => held_before.has(id) && !live.includes(id));
    return {
      messages: live.map((id) => this.message(id, folder_id)),
      removed_ids: left,
      delta_link: `${LINK_PREFIX}${folder_id}/${events.at(-1)?.sequence ?? 0}`,
      delta_reset: reset,
    };
  }

  private message(message_id: string, folder_id: string): MailMessage {
    const raw_body = Buffer.from(`${message_id} v${this._messages.get(message_id)!.version}`);
    return {
      message_id,
      folder_id,
      subject: message_id,
      received_at: new Date(0),
      size_bytes: raw_body.length,
      raw_body,
      has_attachments: false,
    };
  }

  private ids_in(folder_id: string): string[] {
    return [...this._messages].filter(([, m]) => m.folder_id === folder_id).map(([id]) => id);
  }

  private leave_folder(message_id: string): void {
    const current = this._messages.get(message_id);
    if (current) this.record(current.folder_id, message_id, false);
  }

  private record(folder_id: string, message_id: string, present: boolean): void {
    const events = this._events.get(folder_id) ?? [];
    events.push({ sequence: ++this._sequence, message_id, present });
    this._events.set(folder_id, events);
  }
}

/** Runs before every request; it may throw to fail the request. */
export type RequestGate = (request: string) => void;

/** A connector over the simulated mailbox that passes every Graph request through `gate`. */
export function simulated_mailbox_connector(
  mailbox: SimulatedMailbox,
  gate: RequestGate,
): MailboxConnector {
  return {
    list_mailboxes: async () => [],
    mailbox_exists: async () => {
      gate('mailbox_exists');
      return true;
    },
    list_mail_folders: async () => {
      gate('list_mail_folders');
      return mailbox.folders();
    },
    fetch_delta: async (_mailbox: MailboxRef, folder_id, link, on_page) => {
      gate(`fetch_delta ${folder_id}`);
      const round = mailbox.delta(folder_id, link);
      let handed_over = 0;
      for (const message of round.messages) {
        const goes_on = await on_page?.(++handed_over, handed_over, [message]);
        if (goes_on === false) return { ...round, delta_link: '' };
        gate(`fetch_delta_page ${folder_id}`);
      }
      return round;
    },
    fetch_message: async () => {
      throw new Error('not used by a backup');
    },
    fetch_mime: async (_mailbox: MailboxRef, message_id) => {
      gate(`fetch_mime ${message_id}`);
      return Buffer.from(`Subject: ${message_id}\r\n\r\nbody\r\n`);
    },
    fetch_attachments: async () => [],
  };
}

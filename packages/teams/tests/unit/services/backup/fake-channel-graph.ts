import type {
  TeamsConnector,
  TeamsGraphResource,
  TeamsMessageDeltaPage,
  TeamsMessageListPage,
  TeamsRootChange,
} from '@wisecom/atlas-types';
import { DELETED_AT, message } from './thread-store-harness';

const CHANGED_AT = '2025-01-03T00:00:00Z';

/** Thrown by a request the test set up to fail, such as a killed process. */
export class KilledRun extends Error {}

/**
 * One channel as Graph serves it: a listing in posting order and a delta feed over a change log. A
 * delta link names a position in the log. Following it returns what changed since, and a change made
 * while its pages are read is reported by the link they end with.
 */
export class FakeChannelGraph {
  /** Every request, as `delta <url>`, `list <url>` or `get <id>`. */
  readonly requests: string[] = [];
  /** Links Graph answers with `410 Gone`. */
  readonly expired = new Set<string>();
  /** Roots too old for a delta read that starts without a link. */
  readonly beyond_delta_window = new Set<string>();
  /** Runs before each request is answered; throw or abort here to stop the run. */
  before_request: (request: string) => void = () => undefined;
  private readonly _messages = new Map<string, TeamsGraphResource>();
  private readonly _log: string[] = [];

  constructor(private readonly _page_size = 50) {}

  /** Posts a root, or edits it when it exists. */
  post(id: string, text = `text of ${id}`): void {
    const edited = this._messages.has(id) ? { lastModifiedDateTime: CHANGED_AT } : {};
    this._messages.set(
      id,
      message(id, { body: { contentType: 'html', content: text }, ...edited }),
    );
    this._log.push(id);
  }

  /** Removes a root: Graph keeps reporting it, without its content. */
  remove(id: string): void {
    this._messages.set(
      id,
      message(id, { deletedDateTime: DELETED_AT, body: { contentType: 'html', content: '' } }),
    );
    this._log.push(id);
  }

  /** The connector calls that read this channel's messages. */
  connector(): Partial<TeamsConnector> {
    return {
      fetch_message_delta_page: async (_channel, url) => this.delta_page(url),
      list_channel_messages_page: async (_channel, url) => this.list_page(url),
      get_channel_message: async (_channel, id) => {
        this.receive(`get ${id}`);
        const root = this._messages.get(id);
        return root === undefined || root.deletedDateTime !== undefined
          ? { status: 'not_found' }
          : { status: 'found', change: this.change(id) };
      },
    };
  }

  /** The requests sent since the last call, and forgets them. */
  take_requests(): string[] {
    return this.requests.splice(0);
  }

  private delta_page(url: string | undefined): TeamsMessageDeltaPage {
    this.receive(`delta ${url ?? 'start'}`, url);
    const [since = 0, offset = 0, until = this._log.length] =
      url?.replace('delta:', '').split(/[+@]/).map(Number) ?? [];
    const changed = [...new Set(this._log.slice(since, until))].filter(
      (id) => since > 0 || !this.beyond_delta_window.has(id),
    );
    const end = offset + this._page_size;
    const roots = changed.slice(offset, end).map((id) => this.change(id));
    return end < changed.length
      ? { roots, next_link: `delta:${since}+${end}@${until}`, delta_link: undefined }
      : { roots, next_link: undefined, delta_link: `delta:${until}` };
  }

  private list_page(url: string | undefined): TeamsMessageListPage {
    this.receive(`list ${url ?? 'start'}`, url);
    const live = [...this._messages.keys()].filter(
      (id) => this._messages.get(id)?.deletedDateTime === undefined,
    );
    const offset = Number(url?.replace('page:', '') ?? '0');
    const end = offset + this._page_size;
    return {
      roots: live.slice(offset, end).map((id) => this.change(id)),
      next_link: end < live.length ? `page:${end}` : undefined,
    };
  }

  private receive(request: string, url?: string): void {
    this.requests.push(request);
    this.before_request(request);
    if (url !== undefined && this.expired.has(url)) {
      throw Object.assign(new Error('the link expired'), { statusCode: 410 });
    }
  }

  private change(id: string): TeamsRootChange {
    const root = this._messages.get(id);
    if (root === undefined) throw new Error(`no message ${id}`);
    return { root, deleted: root.deletedDateTime !== undefined, replies: [] };
  }
}

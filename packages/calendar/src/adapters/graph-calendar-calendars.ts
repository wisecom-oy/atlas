import type { Client } from '@microsoft/microsoft-graph-client';
import { ListingIncompleteError, type GraphCalendar } from '@wisecom/atlas-types';
import {
  drop_repeated_listings,
  graph_status_of,
  read_confirming_not_found,
  read_owner_listing,
  rethrow_if_mailbox_refused,
} from '@wisecom/atlas-m365-graph';
import {
  CALENDARS_READ,
  CALENDARS_READ_WRITE,
  CREATE_ONCE,
  collect_listing,
  get_json,
  graph_call,
  mailbox_url,
  string_field,
} from '@/adapters/graph-calendar-requests';

interface CalendarPayload {
  readonly id: string;
  readonly name: string;
  readonly isDefaultCalendar?: boolean;
  readonly canEdit?: boolean;
}

/** The calendar fields every read asks for. */
const CALENDAR_SELECT = '$select=id,name,isDefaultCalendar,canEdit';

/** How a listing error names the calendar every mailbox has. */
const DEFAULT_CALENDAR = "the mailbox's default calendar";

function to_calendar(payload: CalendarPayload): GraphCalendar {
  return {
    id: payload.id,
    display_name: payload.name,
    is_default: payload.isDefaultCalendar === true,
    can_edit: payload.canEdit === true,
  };
}

/**
 * Lists the mailbox's calendars with the default calendar first. A 404 or other unclassified 4xx
 * is read again before it is believed, since the listing decides whether the run happens (#864).
 * A calendar Graph lists twice is returned once, at its first copy, so its events are read and
 * recorded once (#964). Every copy still counts toward the `@odata.count` check. A mailbox always
 * has a default calendar, so a listing without it is refused rather than taken as the whole
 * mailbox (#1075).
 *
 * @throws ListingIncompleteError when the pages hold fewer calendars than Graph counted, or leave
 *   out the mailbox's default calendar.
 * @throws NotFoundError when the listing and the mailbox's user both answered 404 on every read.
 * @throws GraphUnavailableError when a 404 or another 4xx persisted for a mailbox that exists.
 * @throws GraphAccessRefusedError when Exchange refuses this mailbox to an app that may read it.
 */
export async function list_calendars(client: Client, mailbox_id: string): Promise<GraphCalendar[]> {
  const calendars = await read_owner_listing(
    client,
    { owner_id: mailbox_id, listing: 'calendars' },
    () => read_anchored_listing(client, mailbox_id),
  ).catch(async (err: unknown) => {
    await rethrow_if_mailbox_refused(client, err, {
      mailbox_id,
      roles: [CALENDARS_READ, CALENDARS_READ_WRITE],
    });
    throw err;
  });
  return [...calendars.filter((c) => c.is_default), ...calendars.filter((c) => !c.is_default)];
}

/** One read of the calendar listing, checked to hold the mailbox's default calendar. */
async function read_anchored_listing(client: Client, mailbox_id: string): Promise<GraphCalendar[]> {
  const payloads = await collect_listing<CalendarPayload>(
    client,
    `${mailbox_url(mailbox_id)}/calendars?${CALENDAR_SELECT}`,
    CALENDARS_READ,
    'calendars',
  );
  const calendars = drop_repeated_listings(payloads, (payload) => payload.id).map(to_calendar);
  return anchor_default_calendar(client, mailbox_id, calendars);
}

/**
 * Returns the listing when Graph flagged one calendar as the default. Otherwise reads the default
 * calendar directly, the way Contacts anchors its default folder, and flags the listed calendar
 * with its id. The direct read is only sent when the flag is missing, so a normal run costs nothing.
 *
 * @throws ListingIncompleteError when the default calendar is not in the listing.
 */
async function anchor_default_calendar(
  client: Client,
  mailbox_id: string,
  calendars: readonly GraphCalendar[],
): Promise<GraphCalendar[]> {
  if (calendars.some((calendar) => calendar.is_default)) return [...calendars];
  const body = await get_json<unknown>(
    client,
    `${mailbox_url(mailbox_id)}/calendar?$select=id`,
    CALENDARS_READ,
  );
  const default_id = string_field(body, 'id');
  if (!calendars.some((calendar) => calendar.id === default_id)) {
    throw new ListingIncompleteError('calendars', calendars.length, undefined, DEFAULT_CALENDAR);
  }
  return calendars.map((calendar) =>
    calendar.id === default_id ? { ...calendar, is_default: true } : calendar,
  );
}

/**
 * Reads one calendar by id, for a calendar the previous snapshot holds that the listing left out.
 * A 404 or other unclassified 4xx is read again before it is believed (#864): a 404 taken on one
 * read would record every event of a calendar that still exists as removed (#1075).
 *
 * @returns the calendar, or undefined when Graph answered 404 on every read.
 * @throws GraphUnavailableError when another 4xx persisted through every read.
 */
export async function find_calendar(
  client: Client,
  mailbox_id: string,
  calendar_id: string,
): Promise<GraphCalendar | undefined> {
  const url = `${mailbox_url(mailbox_id)}/calendars/${encodeURIComponent(calendar_id)}?${CALENDAR_SELECT}`;
  try {
    const payload = await read_confirming_not_found(() =>
      get_json<CalendarPayload>(client, url, CALENDARS_READ),
    );
    return to_calendar({ ...payload, id: string_field(payload, 'id') });
  } catch (err) {
    if (graph_status_of(err) === 404) return undefined;
    throw err;
  }
}

/** Creates a calendar in the mailbox. */
export async function create_calendar(
  client: Client,
  mailbox_id: string,
  name: string,
): Promise<GraphCalendar> {
  const created: unknown = await graph_call(
    CALENDARS_READ_WRITE,
    (signal) =>
      client
        .api(`${mailbox_url(mailbox_id)}/calendars`)
        .option('signal', signal)
        .post({ name }),
    CREATE_ONCE,
  );
  return { id: string_field(created, 'id'), display_name: name, is_default: false, can_edit: true };
}

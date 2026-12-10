import type { DeltaPageLimit } from '@/ports/shared/delta-page-limit.port';
import type { MailboxRef } from '@/ports/shared/mailbox-ref.port';
import type {
  CalendarConnector,
  CalendarEventDelta,
  EventAttachmentUpload,
  GraphCalendar,
  GraphEventAttachment,
  GraphEventPayload,
} from '@/ports/calendar/connector.port';

/**
 * Failure injection. Each hook returns the error to throw for that call, or undefined to let it
 * succeed. Hooks see the same arguments the connector receives.
 */
export interface CalendarHooks {
  readonly delta?: (calendar_id: string, delta_link: string | undefined) => Error | undefined;
  readonly series_master?: (event_id: string, time_zone: string) => Error | undefined;
  readonly attachment_content?: (attachment_id: string) => Error | undefined;
  readonly create_calendar?: (name: string) => Error | undefined;
  readonly list_events?: (calendar_id: string) => Error | undefined;
  readonly create_event?: (payload: Readonly<Record<string, unknown>>) => Error | undefined;
  readonly update_event?: (
    event_id: string,
    patch: Readonly<Record<string, unknown>>,
  ) => Error | undefined;
  readonly delete_occurrence?: (occurrence_id: string) => Error | undefined;
  readonly delete_event?: (event_id: string) => Error | undefined;
  readonly upload_attachment?: (attachment: EventAttachmentUpload) => Error | undefined;
}

/** Mutable script for the fake connector: calendars, deltas, and the data each read returns. */
export interface CalendarScript {
  calendars: GraphCalendar[];
  /** Calendars that exist but the listing leaves out; `find_calendar` still returns them. */
  unlisted_calendars: GraphCalendar[];
  /** Delta responses keyed by calendar id. An unscripted calendar's delta call throws. */
  deltas: Record<string, CalendarEventDelta>;
  /** Series master payloads keyed by event id, as returned by `fetch_series_master`. */
  series_masters: Record<string, GraphEventPayload>;
  /** Attachment listings keyed by event id. */
  attachments: Record<string, GraphEventAttachment[]>;
  /** File bytes keyed by attachment id. */
  attachment_bytes: Record<string, Uint8Array>;
  /** Events already in a calendar, keyed by calendar id, as `list_calendar_events` returns them. */
  target_events: Record<string, GraphEventPayload[]>;
  /** Occurrences returned by `list_series_instances`, keyed by series master id. */
  instances: Record<string, GraphEventPayload[]>;
  hooks: CalendarHooks;
}

/** One recorded delta read: which calendar, and the link it was asked to resume from. */
export interface DeltaCall {
  readonly calendar_id: string;
  readonly delta_link: string | undefined;
  /** The page limit a status peek passes. Absent on a backup read, which reads every page. */
  readonly limit?: DeltaPageLimit;
}

/** Every write and read the restore and backup paths made, in call order. */
export interface CalendarCalls {
  readonly delta: DeltaCall[];
  /** The calendar ids `find_calendar` was asked for. */
  readonly found_calendars: string[];
  readonly series_master: { readonly event_id: string; readonly time_zone: string }[];
  readonly listed_events: string[];
  readonly created_calendars: string[];
  readonly created_events: {
    readonly event_id: string;
    readonly calendar_id: string;
    readonly payload: Readonly<Record<string, unknown>>;
  }[];
  readonly patches: {
    readonly event_id: string;
    readonly patch: Readonly<Record<string, unknown>>;
  }[];
  readonly instance_queries: { readonly series_id: string; readonly window: InstanceWindow }[];
  readonly deleted_occurrences: string[];
  readonly deleted_events: string[];
  readonly uploads: { readonly event_id: string; readonly attachment: EventAttachmentUpload }[];
  /**
   * The mailbox every connector call named, with the method, in call order (issue #1083). A
   * replacement method is recorded only if it delegates to the original method.
   */
  readonly mailboxes: CalendarMailboxCall[];
}

/** One connector call and the mailbox it was addressed to. */
export interface CalendarMailboxCall {
  readonly method: keyof CalendarConnector;
  readonly mailbox: MailboxRef;
}

export interface InstanceWindow {
  readonly start: string;
  readonly end: string;
  readonly time_zone: string;
}

export interface FakeCalendarConnector {
  readonly connector: CalendarConnector;
  readonly script: CalendarScript;
  readonly calls: CalendarCalls;
}

/** A calendar record. Default calendars are the target of the default-calendar mapping. */
export function calendar(
  id: string,
  display_name: string,
  flags: { is_default?: boolean; can_edit?: boolean } = {},
): GraphCalendar {
  return {
    id,
    display_name,
    is_default: flags.is_default ?? false,
    can_edit: flags.can_edit ?? true,
  };
}

/** Default mailbox: a writable default calendar and one writable shared-named calendar. */
export function default_calendars(): GraphCalendar[] {
  return [calendar('cal-default', 'Calendar', { is_default: true }), calendar('cal-work', 'Work')];
}

/** A single-instance event with example.com-free, deterministic fields; override any with `fields`. */
export function calendar_event(
  id: string,
  fields: Readonly<Record<string, unknown>> = {},
): GraphEventPayload {
  return {
    id,
    type: 'singleInstance',
    subject: `Event ${id}`,
    iCalUId: `uid-${id}`,
    start: { dateTime: '2030-01-01T09:00:00.0000000', timeZone: 'UTC' },
    end: { dateTime: '2030-01-01T10:00:00.0000000', timeZone: 'UTC' },
    isOrganizer: true,
    ...fields,
  };
}

/** A delta that reports the given upserts and removals, with a link to resume from. */
export function delta_of(
  delta_link: string,
  upserted: GraphEventPayload[] = [],
  removed_ids: string[] = [],
  reset = false,
): CalendarEventDelta {
  return { upserted, removed_ids, delta_link, reset };
}

function no_script(what: string): never {
  throw new Error(`${what} not scripted`);
}

/** The script, the call log and the id counter, shared by every method of one fake connector. */
interface FakeCalendarState {
  readonly script: CalendarScript;
  readonly calls: CalendarCalls;
  /** The number of calendars and events created so far, which names the next one. */
  next_id: number;
}

/** The connector methods the backup path calls. */
type BackupReadMethods = Pick<
  CalendarConnector,
  | 'list_calendars'
  | 'find_calendar'
  | 'fetch_event_delta'
  | 'fetch_series_master'
  | 'list_event_attachments'
  | 'fetch_attachment_content'
>;

/** The connector methods the restore path calls. */
type RestoreMethods = Pick<
  CalendarConnector,
  | 'list_calendar_events'
  | 'create_calendar'
  | 'create_event'
  | 'list_series_instances'
  | 'update_event'
  | 'delete_occurrence'
  | 'delete_event'
  | 'upload_event_attachment'
>;

/** Scriptable connector. Reads return what the script holds; writes are recorded and get fresh ids. */
export function fake_calendar_connector(): FakeCalendarConnector {
  const state: FakeCalendarState = {
    script: default_calendar_script(),
    calls: empty_calendar_calls(),
    next_id: 0,
  };
  const connector = recording_mailboxes(state.calls, {
    ...build_backup_read_methods(state),
    ...build_restore_methods(state),
  });
  return { connector, script: state.script, calls: state.calls };
}

/** A connector method as the recording wrapper sees it: the mailbox first, anything after. */
type MailboxMethod = (mailbox: MailboxRef, ...rest: unknown[]) => unknown;

/** Wraps every method so its call records the mailbox it named before it runs. */
function recording_mailboxes(calls: CalendarCalls, inner: CalendarConnector): CalendarConnector {
  const recorded: Record<string, MailboxMethod> = {};
  const methods = Object.entries(inner) as [keyof CalendarConnector, MailboxMethod][];
  for (const [method, fn] of methods) {
    recorded[method] = (mailbox, ...rest): unknown => {
      calls.mailboxes.push({ method, mailbox });
      return fn(mailbox, ...rest);
    };
  }
  // Safe: `recorded` holds a wrapper for every method `inner` has, each with the same signature.
  return recorded as unknown as CalendarConnector;
}

/** A script with the default calendars and nothing else scripted. */
function default_calendar_script(): CalendarScript {
  return {
    calendars: default_calendars(),
    unlisted_calendars: [],
    deltas: {},
    series_masters: {},
    attachments: {},
    attachment_bytes: {},
    target_events: {},
    instances: {},
    hooks: {},
  };
}

/** A call log with nothing recorded. */
function empty_calendar_calls(): CalendarCalls {
  return {
    delta: [],
    found_calendars: [],
    series_master: [],
    listed_events: [],
    created_calendars: [],
    created_events: [],
    patches: [],
    instance_queries: [],
    deleted_occurrences: [],
    deleted_events: [],
    uploads: [],
    mailboxes: [],
  };
}

/** Throws the error a failure hook returns for these arguments, if it returns one. */
function throw_hooked_error<A extends unknown[]>(
  fn: ((...args: A) => Error | undefined) | undefined,
  ...args: A
): void {
  const error = fn?.(...args);
  if (error !== undefined) throw error;
}

/** The reads the backup path makes: calendars, event deltas, series masters and attachments. */
function build_backup_read_methods({ script, calls }: FakeCalendarState): BackupReadMethods {
  const methods: BackupReadMethods = {
    list_calendars: async () => script.calendars,
    find_calendar: async (_mailbox, calendar_id) => {
      calls.found_calendars.push(calendar_id);
      return [...script.calendars, ...script.unlisted_calendars].find((c) => c.id === calendar_id);
    },
    fetch_event_delta: async (_mailbox, calendar_id, delta_link, limit) => {
      calls.delta.push({ calendar_id, delta_link, ...(limit === undefined ? {} : { limit }) });
      throw_hooked_error(script.hooks.delta, calendar_id, delta_link);
      return script.deltas[calendar_id] ?? no_script(`delta for ${calendar_id}`);
    },
    fetch_series_master: async (_mailbox, event_id, time_zone) => {
      calls.series_master.push({ event_id, time_zone });
      throw_hooked_error(script.hooks.series_master, event_id, time_zone);
      return script.series_masters[event_id] ?? no_script(`series master ${event_id}`);
    },
    list_event_attachments: async (_mailbox, event_id) => script.attachments[event_id] ?? [],
    fetch_attachment_content: async (_mailbox, _event_id, attachment_id) => {
      throw_hooked_error(script.hooks.attachment_content, attachment_id);
      return script.attachment_bytes[attachment_id] ?? no_script(`attachment ${attachment_id}`);
    },
  };
  return methods;
}

/** The target reads and the writes the restore path makes, each recorded in the call log. */
function build_restore_methods(state: FakeCalendarState): RestoreMethods {
  const { script, calls } = state;
  const methods: RestoreMethods = {
    list_calendar_events: async (_mailbox, calendar_id) => {
      calls.listed_events.push(calendar_id);
      throw_hooked_error(script.hooks.list_events, calendar_id);
      return script.target_events[calendar_id] ?? [];
    },
    create_calendar: async (_mailbox, name) => {
      throw_hooked_error(script.hooks.create_calendar, name);
      calls.created_calendars.push(name);
      const created = calendar(`cal-new-${++state.next_id}`, name);
      script.calendars = [...script.calendars, created];
      return created;
    },
    create_event: async (_mailbox, calendar_id, payload) => {
      throw_hooked_error(script.hooks.create_event, payload);
      const event_id = `evt-new-${++state.next_id}`;
      calls.created_events.push({ event_id, calendar_id, payload });
      return event_id;
    },
    list_series_instances: async (_mailbox, series_id, window) => {
      calls.instance_queries.push({ series_id, window });
      return script.instances[series_id] ?? [];
    },
    update_event: async (_mailbox, event_id, patch) => {
      throw_hooked_error(script.hooks.update_event, event_id, patch);
      calls.patches.push({ event_id, patch });
    },
    delete_occurrence: async (_mailbox, occurrence_id) => {
      throw_hooked_error(script.hooks.delete_occurrence, occurrence_id);
      calls.deleted_occurrences.push(occurrence_id);
    },
    delete_event: async (_mailbox, event_id) => {
      throw_hooked_error(script.hooks.delete_event, event_id);
      calls.deleted_events.push(event_id);
    },
    upload_event_attachment: async (_mailbox, event_id, attachment) => {
      throw_hooked_error(script.hooks.upload_attachment, attachment);
      calls.uploads.push({ event_id, attachment });
    },
  };
  return methods;
}

import { escape_text_value } from '@wisecom/atlas-core/services/shared/content-line';
import { format_ical_utc } from '@/services/save/ical-time';
import { html_to_text } from '@/services/save/html-to-text';
import { is_record } from '@/services/shared/json-record';

type JsonRecord = Readonly<Record<string, unknown>>;

const SENSITIVITY_CLASS: Readonly<Record<string, string>> = {
  normal: 'PUBLIC',
  personal: 'PRIVATE',
  private: 'PRIVATE',
  confidential: 'CONFIDENTIAL',
};

const IMPORTANCE_PRIORITY: Readonly<Record<string, number>> = { high: 1, normal: 5, low: 9 };

/** Graph `showAs` values, as Outlook's busy status property names them. */
const BUSY_STATUS: Readonly<Record<string, string>> = {
  free: 'FREE',
  tentative: 'TENTATIVE',
  busy: 'BUSY',
  oof: 'OOF',
  workingElsewhere: 'WORKINGELSEWHERE',
};

const RESPONSE_PARTSTAT: Readonly<Record<string, string>> = {
  accepted: 'ACCEPTED',
  organizer: 'ACCEPTED',
  declined: 'DECLINED',
  tentativelyAccepted: 'TENTATIVE',
  none: 'NEEDS-ACTION',
  notResponded: 'NEEDS-ACTION',
};

const ATTENDEE_ROLE: Readonly<Record<string, string>> = {
  required: 'ROLE=REQ-PARTICIPANT',
  optional: 'ROLE=OPT-PARTICIPANT',
  resource: 'CUTYPE=RESOURCE;ROLE=NON-PARTICIPANT',
};

function text_of(record: JsonRecord, field: string): string | undefined {
  const value = record[field];
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function text_line(name: string, value: string | undefined): string[] {
  return value === undefined ? [] : [`${name}:${escape_text_value(value)}`];
}

/** A UTC time property from a Graph ISO timestamp, or nothing when it does not parse. */
function utc_line(name: string, value: string | undefined): string[] {
  const epoch = value === undefined ? Number.NaN : Date.parse(value);
  return Number.isNaN(epoch) ? [] : [`${name}:${format_ical_utc(epoch)}`];
}

/** A parameter value, quoted; a double quote cannot appear in one, so it is dropped. */
function quoted_parameter(value: string): string {
  return `"${value.replace(/["\r\n]/g, '')}"`;
}

/** `;CN="Name":mailto:address` for a Graph recipient, or undefined without an address. */
function calendar_user(recipient: unknown): string | undefined {
  if (!is_record(recipient) || !is_record(recipient['emailAddress'])) return undefined;
  const address = text_of(recipient['emailAddress'], 'address');
  if (address === undefined) return undefined;
  const name = text_of(recipient['emailAddress'], 'name');
  const common_name = name === undefined ? '' : `;CN=${quoted_parameter(name)}`;
  return `${common_name}:mailto:${address.replace(/[\r\n]/g, '')}`;
}

function attendee_line(attendee: unknown): string[] {
  const user = calendar_user(attendee);
  if (user === undefined || !is_record(attendee)) return [];
  const role = ATTENDEE_ROLE[text_of(attendee, 'type') ?? 'required'] ?? ATTENDEE_ROLE['required'];
  const response = is_record(attendee['status'])
    ? text_of(attendee['status'], 'response')
    : undefined;
  const status = RESPONSE_PARTSTAT[response ?? 'none'] ?? 'NEEDS-ACTION';
  return [`ATTENDEE;${role};PARTSTAT=${status}${user}`];
}

/** The people on an event: the organizer and every attendee with an address. */
function people_lines(event: JsonRecord): string[] {
  const organizer = calendar_user(event['organizer']);
  const attendees = Array.isArray(event['attendees']) ? event['attendees'] : [];
  return [
    ...(organizer === undefined ? [] : [`ORGANIZER${organizer}`]),
    ...attendees.flatMap(attendee_line),
  ];
}

/** `DESCRIPTION` as plain text and, for Outlook, the HTML body as `X-ALT-DESC`. */
function description_lines(event: JsonRecord): string[] {
  const body = event['body'];
  if (!is_record(body)) return [];
  const content = text_of(body, 'content');
  if (content === undefined) return [];
  if (body['contentType'] !== 'html') return text_line('DESCRIPTION', content);
  return [
    ...text_line('DESCRIPTION', html_to_text(content) || undefined),
    `X-ALT-DESC;FMTTYPE=text/html:${escape_text_value(content)}`,
  ];
}

function location_line(event: JsonRecord): string[] {
  const location = event['location'];
  return is_record(location) ? text_line('LOCATION', text_of(location, 'displayName')) : [];
}

function classification_lines(event: JsonRecord): string[] {
  const categories = Array.isArray(event['categories'])
    ? event['categories'].filter(
        (value): value is string => typeof value === 'string' && value !== '',
      )
    : [];
  const class_name = SENSITIVITY_CLASS[text_of(event, 'sensitivity') ?? ''];
  const priority = IMPORTANCE_PRIORITY[text_of(event, 'importance') ?? ''];
  const show_as = text_of(event, 'showAs');
  const busy_status = Object.hasOwn(BUSY_STATUS, show_as ?? '')
    ? BUSY_STATUS[show_as ?? '']
    : undefined;
  return [
    ...(categories.length > 0 ? [`CATEGORIES:${categories.map(escape_text_value).join(',')}`] : []),
    ...(class_name === undefined ? [] : [`CLASS:${class_name}`]),
    ...(priority === undefined ? [] : [`PRIORITY:${priority}`]),
    ...(busy_status === undefined
      ? []
      : [`TRANSP:${busy_status === 'FREE' ? 'TRANSPARENT' : 'OPAQUE'}`]),
    ...(busy_status === undefined ? [] : [`X-MICROSOFT-CDO-BUSYSTATUS:${busy_status}`]),
    ...(event['isCancelled'] === true ? ['STATUS:CANCELLED'] : []),
  ];
}

function online_meeting_line(event: JsonRecord): string[] {
  const meeting = event['onlineMeeting'];
  const url = is_record(meeting) ? text_of(meeting, 'joinUrl') : undefined;
  return url === undefined || /[\r\n]/.test(url) ? [] : [`URL:${url}`];
}

function reminder_lines(event: JsonRecord): string[] {
  const minutes = event['reminderMinutesBeforeStart'];
  if (event['isReminderOn'] !== true || typeof minutes !== 'number' || minutes < 0) return [];
  return [
    'BEGIN:VALARM',
    'ACTION:DISPLAY',
    'DESCRIPTION:Reminder',
    `TRIGGER:-PT${Math.round(minutes)}M`,
    'END:VALARM',
  ];
}

/** Every VEVENT property that describes the event rather than when it happens. */
export function descriptive_properties(event: JsonRecord): string[] {
  return [
    ...text_line('SUMMARY', text_of(event, 'subject')),
    ...description_lines(event),
    ...location_line(event),
    ...people_lines(event),
    ...classification_lines(event),
    ...online_meeting_line(event),
    ...utc_line('CREATED', text_of(event, 'createdDateTime')),
    ...utc_line('LAST-MODIFIED', text_of(event, 'lastModifiedDateTime')),
    ...reminder_lines(event),
  ];
}

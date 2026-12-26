---
description: 'Back up Outlook calendars per mailbox incrementally, with recurring series and file attachments, and restore events without re-inviting attendees.'
---

# Calendar backup

Atlas backs up each mailbox's Outlook calendars: the default calendar and every other calendar the mailbox can write to, their events, recurring series with their exceptions, and file attachments on events. Calendars are a separate workload from mail and contacts, with their own commands, SDK API, and storage prefix.

## Quick start

```bash
# Back up one mailbox, incrementally
atlas calendar backup -m user@example.com

# See what the next backup would pick up, without running it
atlas calendar status -m user@example.com

# Snapshot history and events per calendar, from stored backups only
atlas stats -m user@example.com --service calendar

# List snapshots, then check one
atlas calendar list -m user@example.com
atlas calendar verify -m user@example.com -s cal-snap-1735689600000-a1b2c3

# List a snapshot's events with their IDs, then print one
atlas calendar list -m user@example.com -s cal-snap-1735689600000-a1b2c3 -S
atlas calendar read -m user@example.com -s cal-snap-1735689600000-a1b2c3 --event <event-id>

# Restore a snapshot into another mailbox
atlas calendar restore -m user@example.com -s cal-snap-1735689600000-a1b2c3 -T other@example.com

# Restore one deleted meeting instead of the whole snapshot
atlas calendar restore -m user@example.com -s cal-snap-1735689600000-a1b2c3 --event <event-id>

# Export a snapshot as iCalendar files, without Microsoft 365
atlas calendar save -m <object-id> -s cal-snap-1735689600000-a1b2c3 --output calendar.zip
```

`-m` accepts an email address or a Microsoft Entra ID object ID. `backup` prints the ID of each snapshot it creates.

## What is backed up

| Content                    | Stored as                                                                  |
| -------------------------- | -------------------------------------------------------------------------- |
| Single events              | The event as Microsoft Graph returns it, every property included           |
| Recurring series           | The series master with its exception occurrences and cancelled occurrences |
| File attachments on events | Separate encrypted objects, named by keyed HMAC-SHA256 like other content  |
| Calendar list              | Each calendar's ID, display name, and default flag                         |

Each snapshot is complete. It lists every calendar and every event that existed at that run, so restoring one snapshot never needs an older one. An unchanged event is stored once however many snapshots include it. Events Microsoft 365 reports as removed drop out of the next snapshot. The calendar listing is checked against the count Microsoft Graph reports for it, so a listing that ends early stops the run with exit `2` before anything is written, rather than dropping the unlisted calendars from the snapshot. A mailbox always has a default calendar, so a listing without it, including an empty one, stops the run the same way. A calendar the previous snapshot holds that the listing leaves out is read directly before its events are recorded as removed: only a `404` on every read confirms it deleted. A calendar that still exists is backed up as usual, with a warning. When the read fails for another reason, the calendar and its previous events stay in the snapshot, so a restore can still place them, and the run exits `2`, so a calendar Atlas cannot read never blocks the rest of the mailbox. See [Unit listings that end early](/operations/reliability#unit-listings).

Not backed up:

- **Read-only calendars.** The Birthdays calendar and read-only shared calendars are skipped and counted in `calendars_skipped`. Back them up from their owner if needed. The default calendar is always backed up, even if Microsoft Graph reports it as read-only. So is a calendar the previous snapshot holds that has since turned read-only, for example because its owner reduced a share to view access: Atlas keeps reading it, so its events leave the snapshot only when Microsoft 365 reports them as removed. If Microsoft Graph refuses to read such a calendar, its previous events stay in the snapshot, the rest of the mailbox is backed up, and the run exits `2`. Remove the calendar from the mailbox to clear the error.
- **Item and reference attachments, and attachments on a single occurrence.** See [Attachments](#attachments).
- **Calendar groups.** Calendars are matched by name on restore, so groups are not recorded or recreated.

### Recurring series

A series is stored whole: the master together with its exceptions and cancelled occurrences, so an exception is never stored without its master. Start and end times are read in the series' own recurrence time zone, so a series that crosses a daylight saving change restores at the right local time.

::: warning Beta endpoint
Series are read from the Microsoft Graph beta endpoint (`$expand=exceptionOccurrences`), which Microsoft may change without the notice a v1.0 API gets. A change there shows up as a backup error on series events, not as silent data loss.
:::

::: details Time zones Exchange rejects
Atlas asks for times in the series' zone with a `Prefer: outlook.timezone` header. Exchange rejects some zones, for example a custom zone an older client defined, with HTTP 400 and the error code `TimeZoneNotSupportedException`. Only that code makes Atlas read the series again in UTC. Any other error, including a 400 with a different code, fails the event with Microsoft Graph's message, so a malformed request is not hidden behind a UTC copy.
:::

### Attachments

Only file attachments are captured. Each file is stored as its own encrypted object, and the snapshot records its name, content type, inline flag, content ID, checksum, and size. The content ID is what a rich-text description uses to reference an inline image (`cid:`), so restore sends it back and embedded images keep rendering.

Atlas lists an event's attachments when Microsoft Graph reports `hasAttachments: true`, or when the HTML body contains a `cid:` reference. Graph reports `hasAttachments: false` for an event whose only attachments are inline, such as an image pasted into the body, so the body check is what finds them. The extra cost is one attachment listing for each event that has a `cid:` reference but no attachment flag.

These attachments are not captured:

| Not captured                                          | Counted in `attachments_skipped`           |
| ----------------------------------------------------- | ------------------------------------------ |
| Item attachments (an attached message or invite)      | One per attachment                         |
| Reference attachments (a link)                        | One per attachment                         |
| Attachments on a single exception of a series         | One per exception that carries attachments |
| A `cid:` image the attachment listing does not return | One per image                              |

::: warning Skipped attachments make the run unhealthy
Each gap is listed in `warnings`. A nonzero `attachments_skipped` makes the run `UNHEALTHY` and exits `2`. The event is still stored and its calendar's sync checkpoint still advances, because a rerun cannot capture these attachments either. They are reported again only when the event changes or with `--full`. They are not recoverable from the backup.
:::

A file attachment that fails to download or store is different: it fails its event, and the next run fetches the event and its attachments again. See [When an event cannot be backed up or restored](#when-an-event-cannot-be-backed-up-or-restored).

## Permissions and licensing

| Operation                  | Microsoft Graph application permission         |
| -------------------------- | ---------------------------------------------- |
| Backup, status             | `Calendars.Read`                               |
| Restore                    | `Calendars.ReadWrite`                          |
| List, verify, save, delete | None: these read and write backup storage only |

Passing a mailbox as an email address looks it up to an Entra object ID first, which needs `User.Read.All`. Passing the object ID skips that lookup. If you plan to restore, add both calendar permissions before the first calendar run. See [Entra ID setup](/azure-ad-setup).

The mailbox must hold an Exchange Online license. Microsoft Graph does not serve calendars for an unlicensed mailbox.

| Problem            | Error                                                    | Exit |
| ------------------ | -------------------------------------------------------- | ---- |
| Missing permission | `ATLAS_AUTH_DENIED`, naming the permission to add        | `4`  |
| Unlicensed mailbox | `MailboxNotLicensedError` (`ATLAS_MAILBOX_NOT_LICENSED`) | `4`  |

Both end a backup, restore, or status at once, because no further request can succeed.

A `404` or `400` on the calendar listing is read again, 3 reads in about 6 s, before the run ends on it. One that persists ends the run before anything is written: with `ATLAS_NOT_FOUND` (exit `7`) when the mailbox's user is gone from the directory too, and with `ATLAS_GRAPH_UNAVAILABLE` (exit `3`) otherwise. A `404` on one calendar after the listing fails only that calendar, exit `2`. See [The first read of a run](/operations/reliability#first-reads-of-a-run).

A missing permission is a `403` whose Microsoft Graph code is `accessDenied`, `ErrorAccessDenied`, or `Authorization_RequestDenied`. If the app holds the permission and Exchange refuses this one mailbox, the run exits `4` with `ATLAS_ACCESS_REFUSED` instead, see [One mailbox or OneDrive refused](/troubleshooting#mailbox-or-onedrive-refused). A `403` with any other code fails only the item it answered, and the run exits `2`. So does a missing-permission code on one item while the app can read the mailbox, or, in a restore, after another write was accepted. See [Which `403` responses stop a run](/operations/reliability#forbidden-responses).

## Commands

Every command accepts `-t, --tenant <id>` to override the tenant from config. The full option list is in the [CLI reference](/reference/cli#atlas-calendar).

### backup

| Flag                          | Description                                                                                                                                                        | Default        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                                                                                                                                            | Required       |
| `--full`                      | Ignore the saved sync checkpoints, read every calendar again, and write a snapshot even when nothing changed                                                       | `false`        |
| `--retention-days <n>`        | Lock this run's backup data for `n` days with Object Lock                                                                                                          | Off            |
| `--lock-mode <mode>`          | `governance` or `compliance`; requires `--retention-days`                                                                                                          | `governance`   |
| `--extend-retention`          | Also [extend the retention](/operations/immutability#extending-the-retention-of-reused-content) of stored objects the snapshot reuses; requires `--retention-days` | off            |
| `-t, --tenant <id>`           | Tenant identifier                                                                                                                                                  | Config default |

```bash
atlas calendar backup -m user@example.com
atlas calendar backup -m user@example.com --full
```

With `--retention-days`, the snapshot manifest records the policy as `object_lock`: the requested mode and days, and the applied mode and retain-until date, and the snapshot summary index repeats the applied mode and retain-until date. See [Immutability](/operations/immutability).

Atlas lists the mailbox's calendars, default calendar first. Each calendar keeps its own sync checkpoint (a Microsoft Graph `events/delta` link), stored encrypted at `calendar/_meta/{mailbox}/delta.json`, so the next run reads only what changed. A run that changes nothing writes no snapshot, and `summary.snapshot_created` is `false`.

Calendar traffic counts against the Outlook throttling pool, the same pool mail uses. See [Graph rate limits](/operations/graph-rate-limits).

### restore

Restores a snapshot into the source mailbox, or with `-T` into another mailbox in the same tenant. Add `--target-profile` to restore into a mailbox of another tenant. Restore only adds: it never overwrites or deletes an event it did not create.

| Flag                          | Description                                                                    | Default        |
| ----------------------------- | ------------------------------------------------------------------------------ | -------------- |
| `-m, --mailbox <email or id>` | Source mailbox                                                                 | Required       |
| `-s, --snapshot <id>`         | Snapshot to restore                                                            | Required       |
| `-T, --target <email or id>`  | Mailbox to restore into                                                        | Source mailbox |
| `--target-profile <name>`     | Tenant profile whose credentials perform a cross-tenant restore. Requires `-T` | None           |
| `--event <id>`                | Restore only this event, by its event ID in the snapshot. Repeatable           | Every event    |
| `-t, --tenant <id>`           | Tenant identifier                                                              | Config default |

```bash
atlas calendar restore -m user@example.com -s cal-snap-1735689600000-a1b2c3
atlas calendar restore -m user@example.com -s cal-snap-123 --target other@example.com
atlas calendar restore -m user@example.com -s cal-snap-123 --event <event-id> --event <event-id>
```

::: warning Restore writes to a live mailbox
Test with a scratch mailbox first, and check the target calendar's event count after the run.
:::

How restore places events:

- **Calendars.** A source calendar maps onto the writable target calendar with the same display name. One that does not exist in the target is created with the source display name. The default calendar maps to the target's default calendar. Names are compared without case, as Exchange does, so a target calendar `work` receives the events of a source calendar `Work`. Exchange keeps every calendar of a mailbox in one namespace, whatever calendar group shows it, and rejects a second calendar whose name matches an existing one or differs only in case, so a name always identifies one calendar.
- **Duplicates.** An event is skipped and counted in `events_skipped` when the target calendar already holds an event with the same iCalUId, or an event Atlas restored completely earlier from the same source event. Atlas tags each restored event with a single-value extended property to recognise the second case, and records the original iCalUId in a second extended property, because Microsoft Graph gives every created event a new iCalUId. Re-running a restore creates no copies, and two snapshot entries with the same iCalUId produce one event, in the same run and on every rerun.
- **Incomplete events.** An event with attachments or recurrence changes is created with a pending tag, and receives its complete tag only after every attachment upload and every exception or cancellation has succeeded. If one of those writes fails, the error is reported and the event keeps only the pending tag. The next restore deletes that incomplete event and creates it again in full, so a failed attachment is not lost to the skip rule. An attachment of 3 MiB or more whose final upload chunk ended without a clear answer is reported as `attachment "<name>": outcome unknown, the attachment may exist`, because it may be on the event. The rerun replaces the whole event, so it does not leave a second copy. See [Upload sessions](/operations/reliability#upload-sessions). This is the only event a restore ever deletes.
- **Recurrence.** The series master is created first. Each cancelled occurrence is then removed from the restored series, and each exception is replayed by patching the matching occurrence. Exchange refuses to move an occurrence onto or past the day of another one, so a refused move is tried again after the others, at most 5 times. A move that stays refused is reported once. Series keep their time zone, so their local times survive a daylight saving change.
- **Attendees are not re-invited.** Attendees and the organizer are removed from the created event, and a text summary of both is written at the top of the event body. Restoring an event sends no invitations, cancellations, or responses to anyone.
- **No new Teams meetings.** Online meeting flags are not sent, so restore never provisions a new Teams meeting. When the original body contains the meeting's join link, Exchange may still show the restored event as an online meeting that points at that original link. Create a new meeting if the old one has expired.

### Restore selected events

`--event` (SDK `eventIds`) restores the listed events of a snapshot and nothing else. Use it to bring back one deleted meeting without re-creating every other event the user deleted since the snapshot, some of which they may have deleted on purpose.

- **IDs.** An event ID is the `event_id` the snapshot records. `atlas calendar list -m <mailbox> -s <snapshot>` prints it for every event, with its start, calendar, and subject (pass `-S` to show subjects and calendar names), and `atlas calendar read` prints the event an ID names. The SDK returns it as `eventId` in the entries of `atlas.calendar.getSnapshot()`. IDs are matched exactly, case included, against the snapshot alone, before any request to Microsoft Graph.
- **Series.** A series master's ID restores the series with its exceptions and cancelled occurrences, as a full restore does. The snapshot stores them inside the master, so they have no ID of their own.
- **Calendars.** Only calendars that hold a selected event are mapped or created. A full restore creates every missing calendar of the snapshot, empty or not.
- **Same rules.** Selected events follow every rule below: add-only, the same duplicate checks, the incomplete-event retry, and no attendee invitations. `Events restored` and `Events skipped` count only the selected events.
- **Unmatched IDs.** An ID the snapshot does not hold is named on stderr and in `unmatchedEventIds`, while the matched events restore. The run exits `2`. When no ID matches, or the list is empty, the command stops with `ATLAS_NOT_FOUND` (exit `7`) before any request to Microsoft Graph.

### Why attendees are not re-invited

The backup keeps the complete attendee list: every attendee's address, role (required, optional, resource), and response, plus the organizer. Only the restored event leaves them out.

Microsoft Graph sends a meeting invitation to every attendee as soon as an event is created with attendees, and it has no flag to suppress that. A restore that wrote attendees back would email every attendee of every meeting in the snapshot: colleagues, external guests, and distribution lists, often for meetings that ended months ago. Meeting rooms and other resources would receive new booking requests. In a disaster recovery or a restore test, that is thousands of unwanted messages sent in your organisation's name. The organizer is left out for the same reason, and because Exchange assigns it to the mailbox that creates the event.

Restore writes a text summary at the top of the event body instead:

```text
Restored by Atlas. Attendees were not re-invited.
Organizer: Organizer Name <organizer@example.com>
Attendees: Attendee Name <attendee@example.com> (required, accepted); Room 1 <room1@example.com> (resource)
```

The organizer line appears only for meetings the mailbox did not organize. The event otherwise keeps its time, recurrence, location, body, categories, show-as status, reminder, and meeting options.

What changes for the user:

- A restored meeting appears as an appointment in Outlook, without the meeting icon, because it has no attendees.
- Responses are no longer tracked on the event. The summary records what each attendee had answered at backup time.
- To bring a meeting back to life, the user opens the restored event and invites the people listed in the summary. Outlook then sends the invitations, and the user chooses which meetings deserve them.

### list

Lists the snapshots stored for a mailbox, newest first. With `-s`, lists the events of one snapshot instead.

```bash
atlas calendar list -m user@example.com
atlas calendar list -m user@example.com -s cal-snap-123 -S
```

```text
<event-id>
  2026-12-10 08:00 UTC  Calendar  series  Weekly planning
<event-id>
  2026-12-11 all day    Holidays  single  Office closed
```

| Flag                          | Description                                                                      | Default        |
| ----------------------------- | -------------------------------------------------------------------------------- | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                                                          | Required       |
| `-s, --snapshot <id>`         | List this snapshot's events instead of the snapshots                             | None           |
| `--all`                       | With `-s`, show every event                                                      | First 50       |
| `-S, --subjects`              | With `-s`, show subjects and calendar names. Both are hidden for data protection | Hidden         |
| `-t, --tenant <id>`           | Tenant identifier                                                                | Config default |

Each event prints its ID whole on its own line, the ID `restore --event` and `read --event` take, and below it the start in UTC, whether it is a single event or a series, and with `-S` the calendar and subject. `-s` reads only that snapshot's manifest from storage. It makes no Microsoft Graph call beyond the mailbox lookup, which an object ID for `-m` skips.

#### Event entries

```ts
const [snapshot] = await atlas.calendar.listSnapshots('user@example.com');
for (const entry of snapshot.entries) {
  console.log(
    entry.subject,
    entry.startAt,
    entry.endAt,
    entry.isAllDay,
    entry.recurrence?.rangeType,
  );
}
```

Each snapshot entry records when its event takes place, so a host can draw a day, week, or agenda view without reading every event. These fields come from the same `events/delta` read as the event itself and cost no extra Microsoft Graph request.

| Field        | Value                                                                                                                                                                                                     |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startAt`    | Graph `start.dateTime` in UTC, with no offset or `Z`, for example `2026-12-10T08:00:00.0000000`. For a series master, the first occurrence                                                                |
| `endAt`      | Graph `end.dateTime`, in the same form and zone as `startAt`                                                                                                                                              |
| `isAllDay`   | Graph `isAllDay`                                                                                                                                                                                          |
| `recurrence` | Series masters only: `patternType`, `interval`, `rangeType` (`endDate`, `noEnd`, or `numbered`), `startDate`, `endDate` (only for `endDate`), `numberOfOccurrences` (only for `numbered`), and `timeZone` |

- **Zone.** `startAt` and `endAt` are UTC for single instances and series masters alike. The strings carry no zone designator, so append `Z` before parsing them as instants.
- **All-day events** are calendar dates, not instants: `startAt` is midnight of the first date and `endAt` midnight after the last, so the end date is exclusive. Read the date part and do not convert it to a local zone.
- **Relation to `readEvent`.** For a single instance, `readEvent(...).event.start` holds the same value with `timeZone: "UTC"`. A series master is stored in its own zone, so `event.start` holds the same instant in the zone `event.start.timeZone` names, or for an all-day series the same date.
- **Recurrence** says whether a series can have occurrences in a date window: none before `startDate`, and none after `endDate` for an `endDate` range. Its dates are in `timeZone`. It does not expand the series. The days of the week, exceptions, and cancelled occurrences are in the stored event.
- **Older entries.** Snapshots written by 7.4.0 or earlier have only `startAt`. An unchanged event carries its entry forward, so its entry gains the new fields when the event changes, or on the next `--full` backup.

### read

Prints one stored event: subject, calendar, start and end with their time zone, location, organizer, attendees, recurrence, the body as text, and the name, type, and size of each captured attachment.

```bash
atlas calendar read -m user@example.com -s cal-snap-123 --event <event-id>
atlas calendar read -m user@example.com -s cal-snap-123 --event <event-id> --json > event.json
```

| Flag                          | Description                                                  | Default        |
| ----------------------------- | ------------------------------------------------------------ | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                                      | Required       |
| `-s, --snapshot <id>`         | Snapshot holding the event                                   | Required       |
| `--event <id>`                | Event ID from `list -s`                                      | Required       |
| `--json`                      | Print the stored record, with the event as Graph returned it | `false`        |
| `-t, --tenant <id>`           | Tenant identifier                                            | Config default |

`read` decrypts only that event and checks it against its recorded SHA-256. It makes no Microsoft Graph call beyond the mailbox lookup and writes nothing; attachment files are in a `save` archive. An event the snapshot does not hold exits `7`, and a damaged one exits `9`.

### verify

Checks every object a snapshot references. A full check decrypts each object and compares it with its recorded SHA-256. `--fast` checks only that each object exists, without downloading or decrypting, which catches missing objects cheaply.

| Flag                          | Description           | Default        |
| ----------------------------- | --------------------- | -------------- |
| `-m, --mailbox <email or id>` | Mailbox               | Required       |
| `-s, --snapshot <id>`         | Snapshot to verify    | Required       |
| `--fast`                      | Existence-only checks | `false`        |
| `-t, --tenant <id>`           | Tenant identifier     | Config default |

```bash
atlas calendar verify -m user@example.com -s cal-snap-123
atlas calendar verify -m user@example.com -s cal-snap-123 --fast
```

A check lists each failed object with its reason: `missing`, `blob mismatch` (it fails authentication or its checksum), or `could not be read` (storage keeps refusing that one object). It exits `1` when a check fails and `2` when interrupted. A storage that is down or refuses everything stops the run with the storage error. See [`atlas outlook verify`](/reference/cli#atlas-outlook-verify).

### save

Writes one snapshot as a zip archive that opens without Atlas: an iCalendar (`.ics`) file per calendar, every event as Microsoft Graph returned it, and the captured file attachments. `save` reads storage only and makes no Microsoft Graph request, so it works while Microsoft 365 is unavailable, after the mailbox is gone, and with read-only storage credentials.

```bash
atlas calendar save -m <object-id> -s cal-snap-123 --output calendar.zip
```

| Flag                          | Description                                 | Default                                  |
| ----------------------------- | ------------------------------------------- | ---------------------------------------- |
| `-m, --mailbox <email or id>` | Mailbox                                     | Required                                 |
| `-s, --snapshot <id>`         | Snapshot to save                            | Required                                 |
| `--output <path>`             | Zip file to write                           | `calendar-<snapshot-id>-<timestamp>.zip` |
| `--output-mode <octal>`       | Permissions of the archive, such as `640`   | `600`, owner only                        |
| `-y, --yes`                   | Overwrite an existing output without asking | `false`                                  |
| `-t, --tenant <id>`           | Tenant identifier                           | Config default                           |

Pass the mailbox as its object ID to keep the run off Microsoft Graph entirely. An email address is looked up first, as for `list` and `verify`.

The archive layout:

```text
calendar.json                                  snapshot, calendars, every event with its files, and what is missing
calendars/<calendar>/calendar.ics              every event of the calendar, METHOD:PUBLISH
calendars/<calendar>/events/<event>.json       the event as Microsoft Graph returned it
calendars/<calendar>/attachments/<event>/<file> captured file attachments
```

Folder and file names are the display name or subject, letters and digits only, followed by 8 hex characters of the SHA-256 of the item ID. An attachment keeps its extension.

How the `.ics` expresses what the backup stored:

| Stored                  | In the `.ics`                                                                                       |
| ----------------------- | --------------------------------------------------------------------------------------------------- |
| Recurring series        | One `VEVENT` with an `RRULE` built from the Graph recurrence pattern and range (`COUNT` or `UNTIL`) |
| Cancelled occurrences   | `EXDATE` on the series                                                                              |
| Changed occurrences     | A `VEVENT` each, with the series `UID` and a `RECURRENCE-ID` naming the occurrence it replaces      |
| Series time zone        | `TZID` with the IANA name, and a `VTIMEZONE`. Windows zone names map through the Unicode CLDR table |
| Times stored in UTC     | UTC times. All-day events as dates                                                                  |
| Organizer and attendees | `ORGANIZER` and `ATTENDEE`, with role and response                                                  |
| HTML body               | `DESCRIPTION` as plain text, and the HTML as `X-ALT-DESC` for Outlook                               |
| Reminder                | A `VALARM`                                                                                          |

- **A series keeps its wall-clock time.** Each series is written in its own zone, so a 16:00 meeting stays at 16:00 after a daylight saving change. Each `VTIMEZONE` carries the rules in force in the year the snapshot was taken. Clients that know the IANA name, such as Google Calendar and Apple Calendar, apply their own rules instead.
- **What iCalendar cannot express is reported, not guessed.** A recurrence pattern with no `RRULE` form keeps only its first occurrence in the `.ics`, and a zone Atlas cannot resolve, such as an Exchange custom zone, is written as floating local time. Each case is a warning on stderr and is listed under `not_expressed_in_ics` in `calendar.json`. Warnings do not change the exit code, because the event's JSON in the archive holds it in full.
- **Damaged objects are named, not dropped.** An event or attachment that is missing, fails AES-GCM authentication, or does not match its recorded SHA-256 is listed on stderr and under `left_out` in `calendar.json`, and the run exits `2`. An event whose attachment is damaged is still written.
- **`complete` in `calendar.json`** is `true` only when nothing was left out and the run was not interrupted. Ctrl+C stops after the current event and still writes the archive, with `"interrupted": true` and the count of events not reached. It exits `2`.
- **Overwriting.** If `--output` names an existing file, Atlas asks before it reads storage. `-y` overwrites without asking, as for [`atlas teams save`](/teams-backup#save).

::: warning The archive is not encrypted
It holds every event in clear text, including the names and addresses of organizers and attendees, who are other people. Store and transfer it as you would the mailbox itself, and delete it when it has served its purpose. See [Exports leave the encryption boundary](/security#exports-leave-the-encryption-boundary).
:::

### status

Reports how many event changes the next backup would pick up, per calendar, without running it.

```bash
atlas calendar status -m user@example.com
```

Status reads each calendar's `events/delta` from its saved sync checkpoint, the same request the backup sends, and discards the checkpoint Microsoft Graph returns. It writes no snapshot, checkpoint, or lease, so the next backup still reads every change status counted. A scheduler can run it before each backup to skip mailboxes with nothing pending.

- **Delta items, not stored changes.** `Pending` counts what each calendar's delta reports: events created or changed, and events deleted. That is what the next backup reads, which can exceed what it stores. An event created and deleted since the last backup counts once and leaves the snapshot unchanged.
- **Bounded cost.** Status sends one request to list the calendars, then reads at most 5 delta pages per calendar, the cap `outlook status` uses. A calendar with more pending changes shows the count it reached followed by `+` (`pendingCapped` in the SDK) and is never reported up to date. Attachments are never downloaded.
- **No date window.** The delta covers the whole calendar, so an edit to an event years away counts the same as one this week.
- **Same calendars as the backup.** Read-only calendars such as Birthdays are not checked, unless the latest snapshot holds them. The default calendar always is.
- **`never backed up`.** A calendar with no usable checkpoint: the mailbox was never backed up, the calendar is new, or `delete -s` or `quarantine` removed the checkpoint. The next backup reads it in full.
- **An expired checkpoint.** When Microsoft Graph rejects the saved link, the calendar shows `checkpoint expired, full re-read pending` and is never reported up to date (`checkpointExpired` in the SDK). Status then reads the calendar from the start, as the backup would, so its events count as pending up to the page cap. The rejected request costs one extra call.

Exit codes follow [`atlas outlook status`](/reference/cli#atlas-outlook-status): `0` when every calendar was checked, `2` or `3` when one could not be, `4` for a missing permission or licence, `9` for a damaged manifest. See the [CLI reference](/reference/cli#atlas-calendar-status) for sample output.

### Statistics

Reports a mailbox's snapshot history and what its newest snapshot holds, per calendar.

```bash
atlas stats -m user@example.com --service calendar
atlas stats -m user@example.com --service calendar --json
```

- **The newest snapshot, not a sum.** Every snapshot is complete, so the events, the size, and the file attachments reported are those of the newest one. The monthly breakdown counts each month's snapshots and shows the events and size of the newest snapshot that month.
- **Storage only.** It reads the [snapshot summary index](/operations/storage-layout#snapshot-summary-index) and decrypts one manifest, the newest. It writes nothing and makes no Graph request beyond resolving an address given to `-m`.
- **Exit codes.** `0`, also for a mailbox never backed up, and `9` when the newest manifest or one without a summary row cannot be read. See the [CLI reference](/reference/cli#calendar-and-contacts-statistics) for sample output and the JSON fields.

### delete

| Flag                          | Description                                 | Default        |
| ----------------------------- | ------------------------------------------- | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                     | Required       |
| `-s, --snapshot <id>`         | Delete one snapshot instead of every backup | All data       |
| `-y, --yes`                   | Skip the confirmation prompt                | `false`        |
| `-t, --tenant <id>`           | Tenant identifier                           | Config default |

```bash
atlas calendar delete -m user@example.com
atlas calendar delete -m user@example.com -s cal-snap-123
```

Without `-s`, every calendar backup for the mailbox is removed, manifests before the event and attachment objects they list. With `-s`, Atlas removes that snapshot's manifest and the mailbox's sync checkpoints, and keeps the event and attachment objects other snapshots share. Each snapshot is complete, so deleting any one leaves the others whole. The next backup reads every calendar in full and captures again what the deleted snapshot held. `atlas delete --purge` removes calendar data together with the rest of the tenant bucket.

::: danger Irreversible
Deletion cannot be undone. Objects written under an Object Lock retention request (`--retention-days`, `--lock-mode`) stay until the retention period ends. See [Erasure](/security#erasure). The next backup then reads everything again and builds on none of the snapshots that stayed, see [After deleting an owner](/operations/delta-sync#after-an-owner-delete).
:::

### prune

Removes the mailbox's snapshots created before a cut-off, and the event and attachment objects no kept snapshot references. The newest snapshot is always kept.

```bash
atlas calendar prune -m user@example.com --before 365d --dry-run
atlas calendar prune -m user@example.com --before 365d -y
```

Each snapshot is complete, so every kept snapshot keeps restoring without the removed ones, and the next backup stays incremental. Objects under Object Lock retention are reported as retained and removed by a later run. See [Snapshot retention](/operations/retention) and the [CLI reference](/reference/cli#atlas-workload-prune).

### quarantine

Moves an unreadable snapshot manifest to `_quarantine/` so later runs stop reporting it.

```bash
atlas calendar quarantine --key calendar/manifests/<mailbox-id>/<snapshot-id>.json
```

| Flag                  | Description                                             |
| --------------------- | ------------------------------------------------------- |
| `--key <storage-key>` | Storage key a command reported as unreadable (required) |
| `-t, --tenant <id>`   | Tenant identifier                                       |

Only the quarantined snapshot is lost, because every other snapshot is complete. Quarantine also removes the mailbox's sync checkpoints, so the next backup reads the mailbox in full. See [Damaged manifests](/reference/cli#damaged-manifests-and-version-indexes).

## Reading the result

A backup prints `Snapshot <id> created` with `changed`, `stored`, and, when above zero, `removed` counts. It reports how many read-only calendars it skipped, then `Status: HEALTHY` or `Status: UNHEALTHY`. When no snapshot is written it prints one of:

| Output                                                                    | Meaning                                                           |
| ------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `No calendar changes detected. Snapshot skipped.`                         | Nothing changed since the last run. An earlier snapshot covers it |
| `No calendar events found. Nothing was backed up and no snapshot exists.` | The mailbox holds no events                                       |
| `No snapshot created: the run was interrupted or every change failed.`    | Check the errors above it                                         |

A restore prints `Events restored`, `Events skipped (already present)`, and `Calendars created`.

| Exit | Meaning                                                                                                                      |
| ---- | ---------------------------------------------------------------------------------------------------------------------------- |
| `0`  | Complete                                                                                                                     |
| `2`  | Partial: an event failed, an attachment was not captured, an `--event` ID is not in the snapshot, or the run was interrupted |
| `3`  | Microsoft Graph kept failing, or the calendar listing kept answering `4xx` for a mailbox that exists. Nothing was written    |
| `4`  | Missing permission or unlicensed mailbox                                                                                     |
| `7`  | The mailbox's user does not exist in the tenant                                                                              |
| `9`  | A damaged snapshot manifest was found. Run the printed `atlas calendar quarantine` command                                   |

See [Exit codes](/reference/cli#exit-codes) for the full list.

## When an event cannot be backed up or restored

| Situation                                                                                      | What Atlas does                                                                                                                                          | What you do                                                                 |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| An event or one of its file attachments fails                                                  | The event keeps its previous entry, its calendar keeps its old sync checkpoint, and the error is reported. Exits `2`                                     | Nothing. The next run fetches it again                                      |
| An item, reference, or exception attachment is found                                           | Stores the event, lists the gap in `warnings`, counts it in `attachments_skipped`. Exits `2`                                                             | Nothing can recover it                                                      |
| Microsoft Graph rejects a saved sync checkpoint                                                | Reads that calendar from the start and marks the run as a reset. Anything absent from the full read is treated as gone                                   | Nothing                                                                     |
| The run is interrupted (Ctrl+C, crash, process stop)                                           | Writes neither a snapshot nor new sync checkpoints. The next run repeats the same changes; nothing is half-recorded                                      | Run the backup again                                                        |
| A newer snapshot manifest cannot be read                                                       | Reads every calendar in full, writes a fresh snapshot, names the key, exits `9`                                                                          | Quarantine the key                                                          |
| A restore write fails for an event with attachments or recurrence                              | Reports the error. The event keeps its pending tag                                                                                                       | Rerun the restore. It recreates the event in full                           |
| A restore cannot list the events of a target calendar after retries, or the listing ends early | Reports each of that calendar's events as failed, naming the listing error, and does not list it again. Other calendars restore. Exits `2`               | Rerun the restore once Exchange answers                                     |
| Ctrl+C during a restore                                                                        | An event create, update, or delete already sent finishes and the event is counted. The run then stops and exits `2`. A second Ctrl+C exits `130` at once | Rerun the restore. Events already restored are skipped                      |
| Storage fails during a restore                                                                 | The restore stops before it creates the event it was reading, and logs how many it restored. Exits `3`, or `4` when storage refuses the read             | Rerun the restore once storage answers. Events already restored are skipped |
| Missing permission or unlicensed mailbox                                                       | Ends the backup or restore. Exits `4`                                                                                                                    | Fix consent or licensing                                                    |

## Limits

| Not captured                             | Effect                                                                                                                       |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Attendee and organizer lists on restore  | Restored events show them as text only. They are not live invitations                                                        |
| Teams meeting links as live meetings     | No new meeting is created. The original join link survives in the body; create a new meeting if it has expired               |
| Item and reference attachments           | Reported as warnings and counted in `attachments_skipped`; the run exits `2`. Not recoverable from the backup                |
| Attachments on single exceptions         | Attachments added to one occurrence of a series are not stored. Reported and counted the same way                            |
| Read-only calendars                      | Birthdays and read-only shares are skipped, unless the previous snapshot holds them. Back them up from their owner if needed |
| Calendar groups                          | Not recorded or recreated                                                                                                    |
| Item and reference attachments in `save` | Not in the archive, because the backup never captured them                                                                   |

Series depend on the Microsoft Graph beta endpoint; see [Recurring series](#recurring-series).

## SDK usage

The SDK exposes the same operations on `atlas.calendar`. Options and results use camelCase, and mailbox arguments accept an email address or an object ID.

```ts
import { createAtlasInstance } from '@wisecom/atlas-sdk';

const atlas = createAtlasInstance({
  tenantId: '<tenant-id>',
  clientId: '<client-id>',
  clientSecret: '<client-secret>',
  s3Endpoint: 'http://localhost:9000',
  s3AccessKey: '<access-key>',
  s3SecretKey: '<secret-key>',
  encryptionPassphrase: '<passphrase>',
});

const run = await atlas.calendar.backup('user@example.com');
if (run.summary.attachmentsSkipped > 0) {
  console.warn(run.summary.warnings);
}

if (run.snapshot) {
  const restored = await atlas.calendar.restore('user@example.com', {
    snapshotId: run.snapshot.snapshotId,
    targetMailboxId: 'other@example.com',
  });
  console.log(`Restored ${restored.eventsRestored}, skipped ${restored.eventsSkipped}`);

  const saved = await atlas.calendar.save('user@example.com', {
    snapshotId: run.snapshot.snapshotId,
    outputPath: 'calendar.zip',
  });
  if (saved.warnings.length > 0) console.warn(saved.warnings);
}
```

| Result             | Fields                                                                                                                                                                                                    |
| ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup().summary` | `calendarsScanned`, `calendarsSkipped`, `eventsChanged`, `eventsRemoved`, `objectsStored`, `snapshotCreated`, `noSnapshotReason`, `warnings`, `attachmentsSkipped`, `errors`, `healthy`, `unreadableKeys` |
| `restore()`        | `snapshotId`, `eventsRestored`, `eventsSkipped`, `calendarsCreated`, `errors`, `interrupted`, `unmatchedEventIds`                                                                                         |
| `save()`           | `snapshotId`, `calendarsSaved`, `eventsSaved`, `attachmentsSaved`, `warnings`, `errors`, `outputPath`, `totalBytes`, `interrupted`                                                                        |

`healthy` is `false` when any event failed or `attachmentsSkipped` is above zero. `snapshotCreated` is `false` for a run that changed nothing. `getSnapshot` returns one snapshot with its entries, reading only that manifest, as `atlas calendar list -s` does, and `readEvent` returns one stored event with every property Graph returned, and `readEventAttachment` one captured file, reading storage only. See [Reading stored items](/reference/sdk#reading-stored-items). `checkStatus` returns the [status result](/reference/sdk#status-results) with one row per calendar under `calendars`. `getStats` returns the statistics `atlas stats -m --service calendar` prints. Other methods: `verify`, `listSnapshots`, `listSnapshotSummaries`, `deleteMailboxData`, `deleteSnapshot`, and `quarantine`. See the [SDK reference](/reference/sdk#calendar).

## See also

- [CLI reference: `atlas calendar`](/reference/cli#atlas-calendar)
- [SDK reference: Calendar](/reference/sdk#calendar)
- [Storage layout: Calendar](/operations/storage-layout#calendar)
- [Contacts backup](/contacts-backup)
- [Security model](/security)

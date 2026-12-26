---
description: How Atlas backs up only what changed since the last run, when it reads everything again, and what each case costs.
---

# Incremental backup (delta sync)

The first backup of a mailbox, drive, or site reads everything. Every later backup reads only the messages and files that were created, changed, or deleted since the previous run. A nightly run therefore costs a small share of the Microsoft 365 requests, bandwidth, and time of the first one.

```bash
atlas outlook backup -m user@example.com -s "$TENANT"          # incremental, from the saved sync checkpoints
atlas outlook backup -m user@example.com -s "$TENANT" --full   # ignore the checkpoints and read everything
```

## How incremental backup works

At the end of each run, Atlas saves a sync checkpoint (a Microsoft Graph [delta link](https://learn.microsoft.com/en-us/graph/delta-query-messages)) for every mail folder, drive, library, or calendar it finished. The next run sends the checkpoint back, and Microsoft 365 returns only the changes after it.

A checkpoint is a Microsoft Graph URL that carries an opaque sync token:

```
https://graph.microsoft.com/v1.0/users/.../messages/delta?$deltatoken=aGR2b...
```

Checkpoints are kept in the owner's delta cursor object, for example `_meta/outlook-cursors/{owner_id}.json` for a mailbox. Outlook also stores them in each snapshot manifest. See [Storage layout](/operations/storage-layout) for every workload's path.

::: warning Checkpoints are sensitive
A checkpoint holds tenant-scoped sync state. Anyone who obtains one could learn which items in the mailbox changed. Atlas stores checkpoints only inside cursors and manifests encrypted with the tenant data key, never in plaintext. Do not copy them into logs or tickets.
:::

::: details First run and later runs (Outlook)
1. **First run.** For each folder, Atlas requests `/users/{id}/mailFolders/{id}/messages/delta`, including the message body. Microsoft Graph pages through every message. The final `@odata.deltaLink` is saved in the mailbox's cursor, `_meta/outlook-cursors/{owner_id}.json`, and in the snapshot manifest when the run writes one.
2. **Later runs.** Atlas sends the saved link, and Microsoft Graph returns only the changes since the last sync.
:::

## When Atlas reads everything again {#when-atlas-performs-a-full-enumeration}

Atlas falls back to a full backup of a folder, drive, or library whenever its checkpoint can no longer be trusted. You never need to detect these cases yourself.

| Situation | What Atlas does |
| --- | --- |
| You pass `--full` | Ignores every saved checkpoint and writes a new snapshot, also when nothing changed. Use it for a periodic audit, or when you suspect a checkpoint is damaged |
| The owner was deleted, but some snapshots are still there | Object Lock kept them, or the deletion was interrupted. Atlas builds on none of them and reads everything. See [After deleting an owner](#after-an-owner-delete) |
| The checkpoint expired or was rejected | Microsoft Graph returns `syncStateNotFound`, `resyncRequired`, or `syncStateInvalid`. Atlas reads the folder in full and logs a warning |
| The previous run stored nothing (stale-delta safeguard) | A saved Outlook checkpoint returns no items, but the previous manifest has no entries, so the earlier run was interrupted before it stored anything. Atlas discards the checkpoint and reads the folder in full |
| The snapshot the checkpoint belongs to is gone | The snapshot was deleted or quarantined, or the whole backup of the owner was removed. Resuming would skip every change it held, so Atlas reads every folder, drive, or library in full |
| An older snapshot that newer ones were built on is gone | A lifecycle rule, a delete outside Atlas, or `quarantine` removed it. Atlas warns and reads everything in full, and the new snapshot needs no older one. See [An older snapshot is missing](/troubleshooting#an-older-snapshot-is-missing) |
| First OneDrive or SharePoint backup by a release that tracks folders | The checkpoint was saved without a [folder index](#renamed-and-moved-folders). Atlas lists each drive or library in full once and downloads only what changed |
| First backup of a mailbox whose snapshots use mutable message IDs | Mixing ID formats breaks correlation, so this one run is full and records `id_format: immutable` in its manifest. It happens once per mailbox. See [Immutable message IDs](#immutable-message-ids) |

Checkpoints expire after a period of inactivity, which breaks the incremental chain. When Outlook rejects a checkpoint after some of its pages were already stored, the full read skips those messages and keeps the removals they carried.

A full read is scoped to the folder, drive, or library that triggered it. Checkpoints are kept per drive, so a site with several libraries, or a user with several drives, keeps working checkpoints for the rest. Files in the drive read in full are recorded again as `created`. Files elsewhere keep their history, and an edit there is still reported as `updated`.

### Deleted libraries (SharePoint) {#deleted-libraries}

Microsoft Graph reports no deletions for a library that is gone. A SharePoint backup therefore compares the site's library list with the libraries it has backed up, and records a deletion for each file of a library that no longer exists. Older snapshots keep the files, and [a restore can bring them back](/sharepoint-backup#restoring-a-deleted-library).

A library missing from the list is not enough, because Microsoft Graph leaves some existing libraries out. Atlas reads each missing library by its own ID:

| Answer                                    | What the backup does                                                      |
| ----------------------------------------- | ------------------------------------------------------------------------- |
| `404 itemNotFound`                        | Records its files as deleted                                              |
| The library exists                        | Records nothing and logs a warning, because its changes are not backed up |
| Any other failure, such as `403` or `503` | Records nothing, reports an error, and exits `2`. The next run asks again |

When the list itself fails, the backup fails and records nothing. When a deleted library returns under the same ID, for example from the recycle bin, the next backup reads it in full and records its files again.

Atlas 7.6.1 and earlier did not record these deletions. The first backup after the upgrade also records them for libraries deleted before it. If you ran a `--full` backup between the deletion and the upgrade, run one more `--full` backup, because the earlier one dropped the library from the sync checkpoint.

### Deletions found by a full read (OneDrive and SharePoint) {#drive-full-read-deletions}

A full listing names the files that exist, not the ones removed since the last run. After a full read of a drive or library, Atlas compares the listing with the earlier snapshots and records a deletion for each file they list that the listing no longer returns. Without that entry, a point-in-time restore of the new snapshot would bring the deleted file back.

The comparison is only sound when the listing is complete. Microsoft Graph marks the end of a delta listing by putting `@odata.deltaLink` (the next checkpoint) on its last page, and every page before it carries `@odata.nextLink`. A page with neither link means the listing stopped early, and a file missing from it may still exist. Atlas then fails that drive or library:

- No entries and no deletions are recorded for it, so a snapshot never marks a live file as deleted.
- It keeps the checkpoint the run started from, and the next run reads the same changes again. A run started by `--full`, a changed `--folder`, or a deleted snapshot has no checkpoint to keep, so the next run reads that drive in full again.
- The other drives and libraries continue, and the command exits `2`.

The same rule covers an interrupted run: a drive whose listing or processing did not finish records no deletions.

### Files that return after a deletion (OneDrive and SharePoint) {#returned-files}

A deleted file can come back with the same ID, for example from the recycle bin. The next backup that sees it records it again as `created`, whether or not its eTag changed, so a restore of the newest snapshot includes it. A deletion that Microsoft 365 reports more than once is recorded once.

Atlas 7.6.1 and earlier could take a returned file with an unchanged eTag for an unchanged file, and left it recorded as deleted. This can still happen once for a deletion that one of those versions recorded. Run one `--full` backup if such a file is missing from the newest snapshot.

### Renamed and moved folders (OneDrive and SharePoint) {#renamed-and-moved-folders}

When a folder is renamed or moved, Microsoft Graph reports the folder and not the files below it. Atlas keeps the ID, name, and parent of every folder in the delta cursor, works out which backed-up files the change affects, and records each of them as `moved` in the next snapshot. The new entry points at the content already stored, so nothing is downloaded again.

- A folder renamed several times between two runs is recorded once, under its last name. A new folder that takes the old name is kept apart, because folders are matched by ID.
- A file edited in the same window is downloaded as usual and recorded at its new path. A deleted file stays deleted.
- `atlas onedrive list-versions` and `atlas sharepoint list-versions` list a moved file's new location as a row with unchanged content.
- When an earlier snapshot the run needs cannot be read, Atlas logs a warning, and the next run lists the drive in full and downloads the affected files again.
- In a OneDrive backup with `--folder`, a folder that enters or leaves the scope is handled as described in [One folder instead of the whole drive](/onedrive-backup#folder-scope).

A cursor saved by an earlier Atlas has no folder index, and its snapshots can already hold old paths. The first run after upgrading therefore lists each drive or library in full once and corrects those paths. Unchanged files are not downloaded again. The cost is the listing requests of a first backup, plus the permissions of shared items and the colours of folders, read 20 per request. If an earlier 7.x release writes the cursor in between, the next run by a newer one repeats the listing.

The index adds about 120 bytes per folder to the cursor.

::: details How a checkpoint is matched to its snapshot
**Outlook, Contacts, and Calendar** cursors record the snapshot that was newest when they were saved. When that snapshot is no longer the newest readable manifest, Atlas ignores the checkpoints and reads every folder in full.

**OneDrive and SharePoint** cursors record the snapshot they were saved with: the one the run wrote, or the newest one when the run changed nothing. A backup resumes the cursor only while that snapshot's manifest still exists. The check is one listing of the manifest prefix and does not read the manifests, because a drive has no pointer to its newest one. Once the manifest is gone, the run reads every drive or library in full, records a deletion for each file the remaining snapshots list that no longer exists, rebuilds the [version watermarks](#file-version-capture-onedrive-and-sharepoint) from the version index, and warns. An owner or site with no snapshot at all, such as an empty drive, records that, and its cursor is resumed until a manifest appears.

Cursors written before 7.0 record no snapshot. They are trusted while any manifest exists, until the next backup rewrites them.
:::

### What a full backup costs {#what-a-full-run-costs}

A full run, whether you asked for it with `--full` or Atlas fell back to one, costs what a first backup costs in Microsoft 365 requests and time. For Outlook, Microsoft Graph lists every message again at one delta page per 10 messages by default (`--page-size`), and Atlas fetches each message's MIME with one `/$value` request plus one reaction `$batch` per page. The content must be read before it can be hashed.

Storage barely grows. Each unique message or file is stored once, so content already in the bucket costs one `HEAD` request and no upload. A `--full` run that finishes without errors always writes a snapshot, unless the owner holds nothing to back up, and for Outlook that manifest lists every message of the selected folders, so it is as large as the first backup's.

For Outlook, a full read also shows which messages are gone. See [Deletions found by a full read (Outlook)](#outlook-full-read-deletions).

### After a snapshot delete

`delete -s` also deletes the owner's delta cursor. What the next backup reads depends on the workload:

| Workload | Next backup after `delete -s` |
| --- | --- |
| Calendar, Contacts | Reads every calendar or folder in full, whichever snapshot was deleted. Each manifest is complete, so deleting an older snapshot loses nothing |
| Outlook | Resumes from the checkpoints in the remaining newest snapshot, so it reads only the changes since that snapshot, including those the deleted one held. Only the newest snapshot can be deleted, so those checkpoints are always the right base |
| OneDrive, SharePoint | Reads every drive or library in full. Only the newest snapshot can be deleted, because newer ones are built on it. Every existing file gets an entry in the new snapshot, stored content is not uploaded again, and files the remaining snapshots list that are gone are recorded as deleted. See [`delete -s`](/reference/cli#drive-snapshot-delete) |

### After deleting an owner {#after-an-owner-delete}

`delete -m`, `delete --team`, and `delete` without `-s` on OneDrive and SharePoint remove the cursor with the rest of the owner's data, so the next backup is a full backup on every workload.

That also holds when the deletion left snapshots behind, because [Object Lock](/operations/immutability) kept them or because the command was interrupted. Such a snapshot still lists items, but the older snapshots and part of the content behind it are gone, so a backup that resumed from it would skip every item only the deleted snapshots recorded.

Atlas therefore writes an [erasure record](/operations/storage-layout#erasure-records) before it deletes the first object. The record names the snapshots that existed at that moment. A later backup treats them as if they did not exist: it resumes no checkpoint, carries over no entry, captures the version history of OneDrive and SharePoint files again, and writes a snapshot that restores every item the owner holds. The run after that is incremental again.

::: warning Owners deleted with Atlas 7.6.1 or earlier
Those deletions wrote no erasure record. If one reported retained objects or was interrupted, and backups of the owner continued, run one `backup --full` for that owner.
:::

## Deleted and moved messages (Outlook)

```bash
atlas outlook backup -m user@example.com          # records messages deleted since the last run
atlas outlook restore -s <snapshot-id> -T user@example.com
```

An Outlook snapshot holds only the messages its run stored. `restore -s`, `save -s`, and `verify -s` therefore read the snapshot together with every older snapshot of the mailbox.

Microsoft 365 also reports messages deleted from, or moved out of, each folder. Atlas records them in the manifest as `removed_object_ids`, with the folder that reported each one in `removed_object_runs`. A removal hides the message in every older snapshot of the chain, as long as the newest copy is in that folder. A message deleted before a snapshot is therefore not restored, saved, or verified from it. A run whose only change is a deletion still writes a snapshot, because the removal exists nowhere else once the checkpoint moves past it.

A moved message keeps its ID, because Atlas uses [immutable message IDs](#immutable-message-ids). Microsoft 365 reports the move as a removal from the old folder and a new message in the new one. A manifest's own entries win over its own removals, so the message stays restorable at its new location.

The two halves of a move can land in different snapshots. When a run does not finish every folder, it stores the message in the new folder and [withholds the removal](#when-removals-are-recorded), and the next complete run records the removal alone. That removal names the old folder, so it does not hide the copy in the new one.

::: details Snapshots written by 7.6.1 and earlier
Those manifests name no folder for their removals. Atlas works it out from the folder checkpoints that each manifest holds: a removal belongs to a folder the message had left and that was read on in that run. A message that an interrupted run stored in its new folder is therefore listed, restored, saved, and verified again, with no new backup needed.

When the checkpoints do not prove which folder reported the removal, the message stays hidden, so a deleted message is not brought back. A `--folder` or `--exclude-junk` run in between can cause that. If a message you expect is missing, restore from an earlier snapshot.

The message counts in `atlas outlook list` and `stats` are stored, so they are corrected by the first backup, prune, or `delete -s` that rewrites them. That run reads each older manifest of the mailbox once.
:::

### Messages listed more than once

Microsoft 365 can report the same message more than once while Atlas reads a folder's changes, on one page or across pages. Atlas keeps the last report for each message ID, in the order Microsoft Graph sent them, and records each message once per run. An identical repeat costs no second MIME download, manifest entry, or stored count, so the run's figures match a read without repeats.

| Reports for one message in one read | Result |
| --- | --- |
| Listed twice or more, unchanged | Downloaded and stored once |
| Listed again after it changed, such as a new flag | Downloaded again when the first copy was on an earlier page. The entry holds the copy with the later `lastModifiedDateTime`, or the last one listed when the times are equal or missing |
| Removed, then listed again | Stored, and no removal recorded |
| Listed, then removed | No entry in the snapshot, and the removal recorded. A copy stored before the removal arrived is not referenced by the snapshot |

When Microsoft Graph rejects an expired checkpoint partway through, the same rules span both reads: a message stored before the rejection is not downloaded again by the full read.

Calendar and Contacts keep the last report for each event or contact ID, and OneDrive and SharePoint the last report for each file or folder ID, so a file renamed or restored while its drive is listed is recorded in its final state. A mail folder, calendar, contact folder, or Teams channel that Microsoft Graph lists twice is read once per run, so its items are not stored twice either. See [Unit listings that end early](/operations/reliability#unit-listings).

### When removals are recorded

Removals are only safe when the run saw both ends of a move. Atlas records them only when every selected folder finished:

| Run | Removals | Checkpoints |
| --- | --- | --- |
| Every selected folder finished, no `--folder`, no folder that can receive mail excluded | Recorded | Advance |
| Interrupted, or a folder failed | None | Every folder that reported a removal keeps its previous checkpoint, so the next complete run fetches and records the removals |
| The folder listing holds fewer folders than Microsoft Graph counted | None. The run stops before reading any folder and exits `2`, see [Unit listings that end early](/operations/reliability#unit-listings) | None move |
| A folder was deleted while the run listed folders | None. The folder is skipped with a warning and recorded as `deleted-during-listing`, including Recoverable Items subfolders, because mail may have moved into it | The vanished folder keeps its previous checkpoint and stored messages. The next run no longer lists it and records removals as usual |
| `--folder` or `--exclude-junk` | None, and the removals it saw are dropped | Advance anyway, because a mailbox always backed up this way would otherwise never move forward |

Excluding hidden system folders such as `Conversation Action Settings`, or the non-mail Recoverable Items subfolders, does not block removals, because mail cannot be moved into them. An unrecognised Recoverable Items subfolder does block them, because Atlas cannot tell what it holds.

A message moved into Junk Email during a run that records no removals therefore stays restorable from its last captured copy instead of disappearing from the chain. Messages fetched again after a withheld checkpoint deduplicate against the objects already stored.

::: warning Fix a folder that fails on every run
A folder that fails on every run holds back the checkpoints of every folder with pending removals until it succeeds. Removals stay unrecorded until then, so fix a persistent folder error rather than leaving it.
:::

### Deletions found by a full read (Outlook) {#outlook-full-read-deletions}

Microsoft 365 reports what exists in a full read, not what was deleted before it. Atlas compares the folders it read in full with the earlier snapshots. A message they hold in such a folder, and that the run listed in no folder, is recorded as removed. After a complete `--full` run, the newest snapshot holds exactly the messages in the mailbox. That includes messages of a folder that no longer exists, which an incremental run keeps.

The comparison follows the same rule as other removals, because a missing message may have moved to a folder the run did not read:

| Run | Result |
| --- | --- |
| Every selected folder finished, no `--folder`, no folder that can receive mail excluded | Compared, and missing messages recorded as removed |
| Any other run | Nothing recorded. The cursor keeps the names of the folders it read in full, and the next complete run compares them |
| `--full` without `--include-recoverable-items` | Messages stored from Recoverable Items are left alone |

The comparison reads the mailbox's older manifests one at a time. An incremental run with no such folder reads none of them.

### Deletions that are never recorded

These deleted messages still come back from the chain:

| Case | Why |
| --- | --- |
| A filtered or excluded run | `--folder` or `--exclude-junk`. Checkpoints advance, so the removals it saw are not reported again |
| A message stored by a run that did not finish its folder, and deleted before the next run | The folder's saved checkpoint is older than the message, so Microsoft 365 never reports it as removed |
| Snapshots written before Atlas recorded removals, and full reads by 7.6.1 or earlier | Nothing was recorded, so nothing is hidden |

One complete `--full` run removes all of them from the newest snapshot. Older snapshots stay as they were.

## Commit order for OneDrive and SharePoint

A OneDrive or SharePoint run writes three objects, always in this order:

1. The snapshot manifest, if the run produced entries.
2. The run's version index.
3. The cursor with the new checkpoints.

A run with no entries skips step 1. Outlook follows the same rule: the manifest first, then the cursor. An Outlook run that captured nothing and found no deletions writes only the cursor.

This order makes a failed run safe to rerun. The checkpoint never moves past content that no snapshot references, which would let the next run report success while that content stayed unreachable. The worst case is repeated work: a crash after the manifest but before the cursor makes the next run read the same interval again and write a second snapshot. Content already stored deduplicates, so it costs only Microsoft 365 reads.

A run covering several drives or libraries commits all their checkpoints together, after the manifest. A finished drive never has its progress saved ahead of the snapshot that references it.

## File version capture (OneDrive and SharePoint)

OneDrive and SharePoint backups keep earlier versions of each file as well as the current copy. Atlas lists a file's versions with `GET /drives/{drive-id}/items/{item-id}/versions` and stores each version it has not captured yet. The current version is skipped, because the snapshot entry already holds it. A run lists the versions of a file it processes in these cases:

- The file's content was not already stored.
- An earlier version capture of the file did not finish.
- No run has read the file's versions at its current eTag, which changes with every edit. The content can be stored without this record when a process was killed between the two, because a killed run saves no cursor.

Atlas records the eTag in the cursor once every version was read, also for a file that has no earlier versions. A repeated `--full` run therefore sends no version request for files that did not change.

Atlas keeps a watermark per file in the cursor, so it knows which versions it already holds without downloading them. Versions are processed oldest first, and the watermark stops at the first version the run could not capture:

| Outcome for a version | Watermark | Next run |
| --- | --- | --- |
| Stored, or already stored as a deduplicated object | Advances past it | Skips it |
| `404` or `410`, and the version has left the file's version list | Advances past it | Skips it. The library's version policy removed it and it can never be retrieved |
| `404` or `410`, and the version is still listed | Stops before it, until the answer repeats on 3 runs in a row spanning at least 24 hours | Retries it and every newer version, whether or not the file changed |
| Any other error, such as `403` or `500` | Stops before it | Retries it and every newer version, whether or not the file changed |

A failed version is a run error, so the run exits `2` until the version is captured or confirmed gone.

A file with a failed version, or whose capture was cut short after its content was stored, is kept in the cursor's `pending_versions_by_file_id` map with its drive ID and the `404` streak of each still-listed version. Content that is already stored does not mean the change was fully processed, so a pending file has its versions listed again even when the content deduplicates.

Delta never reports an unchanged file again. After each drive or library's delta pass, Atlas therefore reads every pending file that delta and the failed-item retries did not present, with `GET /drives/{drive-id}/items/{item-id}`, and captures the versions it still owes. A run with no pending file sends no extra request. A file outside the `--folder` scope of a OneDrive run stays pending.

A file leaves the map when a capture finishes with no failed version, or when delta reports it deleted. A read by ID that answers `404` keeps the file pending and the run partial, and drops it only once the answer repeats on 3 runs in a row spanning at least 24 hours, as for the failed-items list. A record written before Atlas stored the drive ID is looked up in each drive or library the run scans until one of them returns the file.

Nothing is dropped silently. A version with a missing or unparseable `lastModifiedDateTime` is never treated as captured: Atlas fetches it again when the file changes, and deduplication prevents a second stored copy.

Steady-state backups read only the cursor, which they read anyway, and do not read the version index.

::: details Watermark format
```json
{
  "owner_id": "2f1c9a04-7b3d-4e11-9c2a-6d5e8f0a1b2c",
  "delta_link_by_drive": { "b!x9Kp...": "https://graph.microsoft.com/v1.0/..." },
  "version_watermark_by_file_id": {
    "01ABCDEF...": {
      "last_modified_at": "2026-08-24T09:12:44Z",
      "version_ids": ["7.0", "8.0"]
    }
  }
}
```

- `last_modified_at` skips every version older than the timestamp.
- `version_ids` skips only the versions already captured at exactly that timestamp.

Microsoft Graph reports `lastModifiedDateTime` to the second, so two versions can share a timestamp. A timestamp alone could skip a version created later in the same second, so Atlas also keeps the IDs captured at the newest timestamp and drops older IDs. Version IDs are compared for equality only. Atlas never parses or sorts them, because Microsoft Graph does not guarantee their format or order.

A watermark stores one timestamp and the IDs at that timestamp, not the full history.
:::

### `--full`, and cursors without watermarks {#upgrades-and-full}

`--full` does not reset watermarks. It reads every file again, but the version history Atlas already holds stays valid. To fetch the version history again on purpose, delete the version index and the cursor for that owner or site.

A cursor written by 7.6.1 or earlier does not record the eTag each file's versions were read at. After an upgrade, each file costs one version listing the first time a run processes it with its content already stored:

| Run after the upgrade | Extra requests |
| --- | --- |
| Incremental | At most one per file reported as renamed, moved, or changed. Other files are not asked about |
| `--full`, or any other [full read](#when-atlas-performs-a-full-enumeration) | One per file, on the first such run only. For 100,000 files, 100,000 requests |

Versions the watermark covers are not downloaded again. That first full read also captures the history of files whose content was stored by a run that was killed before it read their versions. Those files otherwise wait until they change, so run one `--full` backup if a OneDrive or SharePoint backup on 7.6.1 or earlier was killed.

A cursor written before watermarks existed has no watermark map. The first run that reads it rebuilds the map from the version index, logs `Seeding version dedup watermarks`, and writes exact state to the cursor. A cursor with timestamp-only values upgrades each file when that file next changes, and versions that share the timestamp are captured once more during the conversion.

## Immutable message IDs

Atlas sends `Prefer: IdType="ImmutableId"` on every Outlook request: delta pages, message reads, and attachment fetches. With immutable IDs a message moved between folders keeps its identity, so only its changed folder metadata is stored again.

The default Outlook ID changes when a message moves. A move into an archive folder would then look like a deletion and a new message: Atlas would download content it already holds, and older snapshot entries would point at IDs Microsoft 365 no longer resolves. Microsoft requires the header on every request that handles an ID, because mixing the two formats breaks correlation.

Immutable IDs are stable within one mailbox, not across mailboxes. They also change when an item moves into an In-Place Archive or is exported and imported again. See [Obtain immutable identifiers for Outlook resources](https://learn.microsoft.com/en-us/graph/outlook-immutable-id).

## Original MIME retrieval

For each new or changed message, Atlas stores the original **RFC 5322 MIME** bytes as the message's encrypted object:

```
GET /users/{id}/messages/{id}/$value
```

The original bytes keep what the JSON form of a message does not expose: the `Received:` chain, `Authentication-Results` (DKIM, SPF, and ARC), `In-Reply-To` and `References` threading, and S/MIME payloads. See [Backup fidelity](/security#backup-fidelity).

MIME is the only format for new snapshots. There is no `--fidelity` option.

### Request cost

| Message | Requests beyond the delta page |
| --- | --- |
| No attachments | One `/$value` request |
| With attachments | One `/$value` request. Attachments are inside the MIME and cost nothing extra |

Incremental runs fetch MIME only for new and changed messages. The first backup of a large mailbox is the expensive case, and the [retry policy](/operations/reliability#microsoft-graph-requests) absorbs the throttling it causes.

### Requests in flight

Exchange allows an app four concurrent requests per mailbox, and a backup keeps up to four in flight:

| Request | In flight at once |
| --- | --- |
| `/$value` reads of the page being stored | Up to four on a folder's last page, up to three while the folder has more pages |
| The page's `$batch` for [reactions and the pin](#reactions-flag-and-pin) | One, beside the `/$value` reads |
| The delta read of the next page | One, while the current page is stored |

Reading a page ahead does not move the checkpoint. Pages are stored one at a time, in the order Microsoft Graph returned them, and a folder's delta link is saved only after every message of its last page is stored. A run that stops earlier reads the folder again from its previous checkpoint, and the messages it had stored deduplicate.

A `429` on any of these requests pauses all of them: nothing is sent to the mailbox until the `Retry-After` has passed. See [Throttle handling](/operations/graph-rate-limits#throttle-handling).

Folders of a mailbox are still read one after another. Each message being stored is held in memory as its MIME and as its ciphertext, so a mailbox backup holds up to four messages at once. Allow for that when several mailboxes run in parallel on a small host.

### When a message cannot be stored as MIME

| Situation | What Atlas does |
| --- | --- |
| Exchange refuses the conversion for good with `500 ErrorMimeContentConversionFailed`, or answers `500 ErrorCorruptData` for a damaged message | Sends the request once, without retries. Stores the JSON form, records the error code as `mime_unavailable` in the snapshot entry, reports it as an error of its folder, and exits `2`. This failure alone does not hold the folder's checkpoint back, so the next run does not ask for the MIME again unless the message changes or another failure in the folder withholds the checkpoint |
| The MIME request still fails after [retries](/operations/reliability#microsoft-graph-requests), for example a `503` | Stores the JSON form so the message is kept, reports it as an error of its folder, keeps the folder's previous checkpoint, and exits `2`. The next run fetches the folder's changes again, captures the MIME, and its entry replaces the JSON one |
| The MIME request answers `400`, `401`, or `404` | Handled as the failed request above. These answers are not retried, and none of them proves that Microsoft 365 has no MIME for the message, so the next run asks again |
| The message was deleted after its delta page was read, so the MIME request answers `404` | Handled as the failed request above, for one run only. The next run's changes report the message as removed rather than listing it, so its MIME is not requested again and the folder's checkpoint moves on |
| The MIME request answers `403` with a missing-permission code (`accessDenied`, `ErrorAccessDenied`, or `Authorization_RequestDenied`), and the app cannot read the mailbox | Fails the folder with an error naming the Microsoft Graph permissions to grant. The folder keeps its previous checkpoint. A missing permission would fail every message, so it is never stored as JSON one message at a time |
| The MIME request answers `403` with any other code, or none, or with a missing-permission code while the app can read the mailbox | Handled as the failed request above, with the code Graph sent in the error. See [Which `403` responses stop a run](/operations/reliability#forbidden-responses) |
| The MIME request answers `200` with an empty body on all 3 attempts | Handled as the failed request above. Zero bytes are never stored as MIME, so the empty answer cannot replace the message's content in the snapshot |
| A JSON entry's attachments could not be fetched or stored | Handled the same way: the next run fetches the message and its attachments again |

Entries with `payload_format: "mime"` hold original bytes. Entries without the field hold legacy JSON. A snapshot can mix both, and `save`, `read`, `restore`, and `verify` handle both. A message that fails on every run holds its folder's checkpoint back until it succeeds, and the changes fetched again each time deduplicate against the stored objects. `ErrorMimeContentConversionFailed` is the exception: Exchange returns it with a `500` status, yet the same item fails the same way days later, so retrying it only re-read the folder on every run. Old meeting responses with attachments are a known cause.

### Reactions, flag, and pin

Atlas captures each message's follow-up flag, Outlook reactions (like, heart, celebrate, and so on), and pin, and stores them in the message's snapshot entry:

| Property | Snapshot entry field | Stored when |
| --- | --- | --- |
| Follow-up flag status, with start, due, and completed dates | `flag` | The message is flagged. A MIME entry needs it because MIME carries at most an `X-Message-Flag` header |
| Reactions | `reaction_properties` | The message has reactions |
| Pin | `pin_properties` | The pin property `0x0F01` is present, which it is not on a message that was never pinned |

Adding a reaction or a flag updates the message's `lastModifiedDateTime`, so the next incremental run picks it up as a changed message.

The flag arrives with the delta page. Reactions and the pin need one extra read per message:

- A throttled or failed read is retried for that message alone.
- A read that still fails backs the message up without its reactions and pin. The run summary prints a warning per folder with the count. The checkpoint moves on, so those properties are read again only when the message next changes. The flag is not affected.
- A permission or licensing failure stops the mailbox, as it does for MIME.
- If the configured mailbox connector cannot read these properties at all, Atlas logs that once and captures none.

::: details How reactions and the pin are read
Reactions and the pin live in MAPI properties, not in the MIME and not in the delta payload. Outlook pins a message by setting its renew times, `SystemTime 0x0F02` and `SystemTime 0x0F01`, to a far-future date. Microsoft Graph rejects the `$expand` that would read them on the delta query with `400 BadRequest`, so Atlas reads them for each delta page in one `$batch` of up to 20 requests:

```
GET /users/{id}/messages/{id}?$select=id&$expand=singleValueExtendedProperties($filter=...)
```

The requests in a batch are chained with `dependsOn`, so Exchange runs them one at a time and the batch takes one of the four concurrent requests a mailbox allows. It runs beside the page's `/$value` reads, not after them. Every message still counts once against the per-mailbox budget, because Microsoft Graph evaluates each request in a batch on its own. The batch saves round trips: at the default page size of 10, a first backup of N messages makes N `/$value` requests plus N/10 batch round trips. At `--page-size 100` it is N/20.

Every message in a page is read, including messages without reactions and messages whose content deduplicates, because reactions and the pin belong to the snapshot entry rather than to the stored object.
:::

## Retry and error handling

Atlas retries `429 Too Many Requests` (honouring `Retry-After`) and `500`, `502`, `503`, `504` on its own, up to 12 times. `501` and every other `4xx` are not retried, because the same request returns the same error. [Retries and fail-safes](/operations/reliability#microsoft-graph-requests) lists every parameter. For incremental backup, these outcomes matter:

| Response | Effect on the checkpoint |
| --- | --- |
| `syncStateNotFound`, `resyncRequired`, `syncStateInvalid` | The checkpoint is no longer valid. Atlas reads the folder in full |
| Retries exhausted on a folder | Atlas marks the folder as failed and continues with the remaining folders. The failed folder keeps its previous checkpoint |
| A drive or library's last delta page carries neither `@odata.nextLink` nor `@odata.deltaLink` | The listing stopped early. Atlas fails that drive or library, which keeps its previous checkpoint and records no deletions. See [Deletions found by a full read](#drive-full-read-deletions) |
| An Outlook folder's last delta page carries neither `@odata.nextLink` nor `@odata.deltaLink` | The read stopped early, so messages on the pages never requested are missing. Atlas fails that folder, which keeps its previous checkpoint, and the run records no removals and exits `2`. The next run reads the folder again |
| A listing of calendars, contact folders, or mail folders holds fewer items than its `@odata.count` | The listing stopped early. The run stops before reading any unit and exits `2`, so every checkpoint stays where it was. See [Unit listings that end early](/operations/reliability#unit-listings) |

## Stopping a run {#interruption}

| Action | Effect on checkpoints |
| --- | --- |
| First Ctrl+C | Completed folders and their checkpoints are saved to a partial manifest, and the command exits `2`. The dashboard marks interrupted folders. The next run resumes from those checkpoints, and an interrupted folder is read again from its previous one |
| Second Ctrl+C | Exits at once with `130`. No manifest is written, so no checkpoint moves. Objects already uploaded stay in storage and deduplicate on the next run. The [lease](/reference/sdk#concurrent-operations) is not released, so a backup of the same mailbox started within 10 minutes exits `12` |

A partial manifest from the first Ctrl+C is a valid snapshot. Microsoft Graph has no cancel, so a request it already accepted still completes on its side, and Atlas drops the result. [Ctrl+C and signals](/operations/reliability#ctrl-c-and-signals) covers the other commands.

## See also

- [Retries and fail-safes](/operations/reliability): commit order, leases, and partial runs across every workload
- [Graph rate limits](/operations/graph-rate-limits): the request budgets incremental backup draws on
- [Storage layout](/operations/storage-layout): where manifests, cursors, and version indexes are stored
- [Immutability](/operations/immutability): retention for stored versions

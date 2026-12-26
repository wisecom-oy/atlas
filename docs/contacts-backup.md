---
description: 'Back up personal Outlook contacts per mailbox incrementally, with folders and photos, and restore them without overwriting or duplicating existing contacts.'
---

# Contacts backup

Atlas backs up each user's personal Outlook contacts: every contact folder including nested folders, every contact property Microsoft 365 returns, and contact photos. Contacts are a separate workload from mail, with their own commands, SDK API, and storage prefix.

## Quick start

```bash
# Back up one mailbox, incrementally
atlas contacts backup -m user@example.com

# See what the next backup would pick up, without running it
atlas contacts status -m user@example.com

# Snapshot history and contacts per folder, from stored backups only
atlas stats -m user@example.com --service contacts

# List snapshots, then check one
atlas contacts list -m user@example.com
atlas contacts verify -m user@example.com -s ct-snap-1735689600000-a1b2c3

# List a snapshot's contacts with their IDs, then print one
atlas contacts list -m user@example.com -s ct-snap-1735689600000-a1b2c3 -N
atlas contacts read -m user@example.com -s ct-snap-1735689600000-a1b2c3 --contact <contact-id>

# Restore a snapshot into another mailbox
atlas contacts restore -m user@example.com -s ct-snap-1735689600000-a1b2c3 -T other@example.com

# Restore one contact instead of the whole snapshot
atlas contacts restore -m user@example.com -s ct-snap-1735689600000-a1b2c3 --contact <contact-id>

# Export a snapshot as vCards, without Microsoft 365
atlas contacts save -m <object-id> -s ct-snap-1735689600000-a1b2c3 --output contacts.zip
```

`-m` accepts an email address or a Microsoft Entra ID object ID. `backup` prints the ID of each snapshot it creates.

## What is backed up

| Item            | Coverage                                                                      |
| --------------- | ----------------------------------------------------------------------------- |
| Contact folders | The default Contacts folder and every folder beneath it, by display-name path |
| Contacts        | Every property Microsoft Graph returns, stored as JSON                        |
| Contact photos  | Stored as separate objects. Identical photos are stored once per mailbox      |

Exchange stores a contact photo as an attachment, so a backup downloads photos only for contacts that carry one. A single listing per changed folder, filtered on the server by the store-computed `PidTagHasAttachments` property, finds those contacts. A folder whose contacts have no photos costs one request rather than one per contact.

A contact can carry an attachment that is not a photo, and Microsoft Graph answers its photo request with `404`. Graph also answers `404` during incidents and never has it retried, so one such answer is not taken to mean "no photo". The contact is stored, keeps the photo its previous snapshot held, and its photo is requested again on each later run, even when the contact has not changed. Once the `404` has repeated on 3 runs in a row spanning at least 24 hours, the contact is recorded without a photo and its photo is not requested again until the contact changes. A change to the contact starts the count again. Each unconfirmed `404` is logged as a warning. It is not an error and never holds back the folder's sync checkpoint.

Each snapshot is complete on its own: it lists every folder and contact that existed at that run, so a restore or verify reads one snapshot and never needs an older one. A contact, or a photo, is stored once however many snapshots include it. Each level of the folder listing is checked against the count Microsoft Graph reports for it, so a listing that ends early stops the run with exit `2` before anything is written, rather than dropping the unlisted folders from the snapshot. A folder the previous snapshot holds that the listing leaves out is read directly before its contacts are recorded as removed: only a `404` on every read confirms it deleted. A folder that still exists is backed up as usual, with a warning. When the read fails for another reason, the folder and its previous contacts stay in the snapshot and the run exits `2`. See [Unit listings that end early](/operations/reliability#unit-listings).

Every contact and photo is encrypted under the tenant data key before upload and named by a keyed HMAC-SHA256, the same naming mail and drive objects use, so object names reveal nothing about the content. See [What object names reveal](/security#what-object-names-reveal).

Not backed up:

- **Contact groups** (Outlook contact lists). The Microsoft Graph contacts API does not expose them.
- **Photo-only changes, until the contact changes.** Microsoft Graph may not report a new photo on an otherwise unchanged contact, so the new photo can wait until the contact itself changes.

## Permissions and licensing

| Operation                  | Microsoft Graph application permission         |
| -------------------------- | ---------------------------------------------- |
| Backup, status             | `Contacts.Read`                                |
| Restore                    | `Contacts.ReadWrite`                           |
| List, verify, save, delete | None: these read and write backup storage only |

Passing a mailbox as an email address looks it up to an Entra object ID first, which needs `User.Read.All`. Passing the object ID skips that lookup. Mail-only app registrations have neither contacts permission, so add them before the first contacts run. See [Azure AD setup](/azure-ad-setup).

The mailbox must hold an Exchange Online license. Microsoft Graph does not serve contacts for an unlicensed mailbox.

| Problem            | Error                                                    | Exit |
| ------------------ | -------------------------------------------------------- | ---- |
| Missing permission | `ATLAS_AUTH_DENIED`, naming the permission to add        | `4`  |
| Unlicensed mailbox | `MailboxNotLicensedError` (`ATLAS_MAILBOX_NOT_LICENSED`) | `4`  |

Both end a backup, restore, or status at once, because no further request can succeed.

A `404` or `400` on the folder listing is read again, 3 reads in about 6 s, before the run ends on it. One that persists ends the run before anything is written: with `ATLAS_NOT_FOUND` (exit `7`) when the mailbox's user is gone from the directory too, and with `ATLAS_GRAPH_UNAVAILABLE` (exit `3`) otherwise. See [The first read of a run](/operations/reliability#first-reads-of-a-run).

A missing permission is a `403` whose Microsoft Graph code is `accessDenied`, `ErrorAccessDenied`, or `Authorization_RequestDenied`. If the app holds the permission and Exchange refuses this one mailbox, the run exits `4` with `ATLAS_ACCESS_REFUSED` instead, see [One mailbox or OneDrive refused](/troubleshooting#mailbox-or-onedrive-refused). A `403` with any other code fails only the item it answered, and the run exits `2`. So does a missing-permission code on one item while the app can read the mailbox, or, in a restore, after another write was accepted. See [Which `403` responses stop a run](/operations/reliability#forbidden-responses).

## Commands

Every command accepts `-t, --tenant <id>` to override the tenant from config. The full option list is in the [CLI reference](/reference/cli#atlas-contacts).

### backup

| Flag                          | Description                                                                                                                                                        | Default        |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                                                                                                                                            | Required       |
| `--full`                      | Ignore the saved sync checkpoints, read every contact again, and write a snapshot even when nothing changed                                                        | `false`        |
| `--retention-days <n>`        | Lock this run's backup data for `n` days with Object Lock                                                                                                          | Off            |
| `--lock-mode <mode>`          | `governance` or `compliance`; requires `--retention-days`                                                                                                          | `governance`   |
| `--extend-retention`          | Also [extend the retention](/operations/immutability#extending-the-retention-of-reused-content) of stored objects the snapshot reuses; requires `--retention-days` | off            |
| `-t, --tenant <id>`           | Tenant identifier                                                                                                                                                  | Config default |

```bash
atlas contacts backup -m user@example.com
atlas contacts backup -m user@example.com --full
```

With `--retention-days`, the snapshot manifest records the policy as `object_lock`: the requested mode and days, and the applied mode and retain-until date, and the snapshot summary index repeats the applied mode and retain-until date. See [Immutability](/operations/immutability).

Atlas reads the default Contacts folder (`/contactFolders/contacts`) and walks its `childFolders`. Each folder keeps its own sync checkpoint (a Microsoft Graph delta link), stored encrypted at `contacts/_meta/{mailbox}/delta.json`, so later runs read only the contacts that changed. Requests carry `Prefer: IdType="ImmutableId"`, so contact IDs stay stable when a contact moves between folders. A run with no changes creates no snapshot.

Contacts traffic counts against the Outlook throttling pool. Atlas stores four contacts of a folder at a time, matching the Exchange limit of four concurrent requests per mailbox. See [Graph rate limits](/operations/graph-rate-limits).

### restore

Restores a snapshot into the source mailbox, or with `-T` into another mailbox. Restore only adds: it never overwrites or deletes a contact.

| Flag                          | Description                                                                    | Default        |
| ----------------------------- | ------------------------------------------------------------------------------ | -------------- |
| `-m, --mailbox <email or id>` | Source mailbox                                                                 | Required       |
| `-s, --snapshot <id>`         | Snapshot to restore                                                            | Required       |
| `-T, --target <email or id>`  | Mailbox to restore into                                                        | Source mailbox |
| `--target-profile <name>`     | Tenant profile whose credentials perform a cross-tenant restore. Requires `-T` | None           |
| `--contact <id>`              | Restore only this contact, by its contact ID in the snapshot. Repeatable       | Every contact  |
| `-t, --tenant <id>`           | Tenant identifier                                                              | Config default |

```bash
atlas contacts restore -m user@example.com -s ct-snap-1735689600000-a1b2c3
atlas contacts restore -m user@example.com -s ct-snap-123 --target other@example.com
atlas contacts restore -m user@example.com -s ct-snap-123 --contact <contact-id> --contact <contact-id>
```

How restore places contacts:

- **Folders.** A source folder maps onto the target folder at the same display-name path. A missing folder is created, parent first. Names are compared without case, as Exchange does, so a target folder `team` receives the contacts of a source folder `Team`. Exchange rejects sibling folders whose names differ only in case, so a path always names one folder.
- **Source tag.** Each restored contact carries a single-value extended property, `AtlasSourceContactId`, holding the ID of the contact it was restored from. A contact with a photo also carries `AtlasContactPhotoState`: `pending` from the moment it is created, `written` once its photo is on it.
- **Photos finished on a rerun.** When a photo upload fails, or the run stops before it, the next restore of the contact uploads the photo to the contact that is already there. It writes only the photo and its state, so changes made to the contact meanwhile stay, and a photo added meanwhile is kept. Contacts restored by 7.6.1 or earlier carry no photo state, so Atlas cannot tell one that lost its photo from a complete one, and skips both.
- **Duplicates.** An entry is skipped and counted in `contacts_skipped` when the target folder already holds the original contact under the ID the backup recorded, or a contact tagged with that ID by this or an earlier restore. Two different people who share a display name are both restored. Restoring a snapshot twice creates nothing the second time, including contacts with no name or email.
- **Contacts Atlas did not create.** A contact with no tag that is not in the snapshot, such as the same person entered by hand or imported by another tool, matches an entry with the same display name, email addresses, phone numbers, and company (trimmed, lowercased, sorted). A contact with none of these fields never matches by content.

Anyone who can read the target mailbox can see the source tag, including the target mailbox owner in a restore with `-T`. Removing or changing it only makes the next restore create that contact again. See [Security](/security).

Every object is checked against its recorded SHA-256 before it is written to the mailbox.

### Restore selected contacts

`--contact` (SDK `contactIds`) restores the listed contacts of a snapshot and nothing else, so bringing back one overwritten contact does not re-create every other contact deleted since the snapshot.

- **IDs.** A contact ID is the `contact_id` the snapshot records. `atlas contacts list -m <mailbox> -s <snapshot>` prints it for every contact, with its folder and name (pass `-N` to show names and folder paths), and `atlas contacts read` prints the contact an ID names. The SDK returns it as `contactId` in the entries of `atlas.contacts.getSnapshot()`. IDs are matched exactly, case included, against the snapshot alone, before any request to Microsoft Graph.
- **Folders.** Only folders that hold a selected contact are mapped or created, with the folders above them, because a missing folder is created inside its parent. A full restore creates every missing folder of the snapshot.
- **Same rules.** Selected contacts follow every rule above: add-only and the same duplicate checks. An original contact the snapshot holds is still matched by ID only, whether or not it was selected. `Contacts restored` and `Contacts skipped` count only the selected contacts.
- **Unmatched IDs.** An ID the snapshot does not hold is named on stderr and in `unmatchedContactIds`, while the matched contacts restore. The run exits `2`. When no ID matches, or the list is empty, the command stops with `ATLAS_NOT_FOUND` (exit `7`) before any request to Microsoft Graph.

### list

Lists the snapshots stored for a mailbox, newest first. With `-s`, lists the contacts of one snapshot instead.

```bash
atlas contacts list -m user@example.com
atlas contacts list -m user@example.com -s ct-snap-123 -N
```

```text
<contact-id>
  Team / Sales  Example Contact  photo
<contact-id>
  Contacts      Other Contact
```

| Flag                          | Description                                                                 | Default        |
| ----------------------------- | --------------------------------------------------------------------------- | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                                                     | Required       |
| `-s, --snapshot <id>`         | List this snapshot's contacts instead of the snapshots                      | None           |
| `--all`                       | With `-s`, show every contact                                               | First 50       |
| `-N, --names`                 | With `-s`, show names and folder paths. Both are hidden for data protection | Hidden         |
| `-t, --tenant <id>`           | Tenant identifier                                                           | Config default |

Each contact prints its ID whole on its own line, the ID `restore --contact` and `read --contact` take, and below it whether a photo is stored, and with `-N` its folder path (`Contacts` for the default folder) and name. `-s` reads only that snapshot's manifest from storage. It makes no Microsoft Graph call beyond the mailbox lookup, which an object ID for `-m` skips.

### read

Prints one stored contact: name, folder, company, job title, email addresses, phone numbers, birthday, whether a photo is stored, and personal notes.

```bash
atlas contacts read -m user@example.com -s ct-snap-123 --contact <contact-id>
atlas contacts read -m user@example.com -s ct-snap-123 --contact <contact-id> --json > contact.json
```

| Flag                          | Description                                                    | Default        |
| ----------------------------- | -------------------------------------------------------------- | -------------- |
| `-m, --mailbox <email or id>` | Mailbox                                                        | Required       |
| `-s, --snapshot <id>`         | Snapshot holding the contact                                   | Required       |
| `--contact <id>`              | Contact ID from `list -s`                                      | Required       |
| `--json`                      | Print the stored record, with the contact as Graph returned it | `false`        |
| `-t, --tenant <id>`           | Tenant identifier                                              | Config default |

`read` decrypts only that contact and checks it against its recorded SHA-256. It makes no Microsoft Graph call beyond the mailbox lookup and writes nothing; the photo is in a `save` archive. A contact the snapshot does not hold exits `7`, and a damaged one exits `9`.

### verify

Checks every object a snapshot references. A full check decrypts each object and compares it with its recorded SHA-256. `--fast` checks only that each object exists, without downloading or decrypting, which catches missing objects cheaply.

| Flag                          | Description           | Default        |
| ----------------------------- | --------------------- | -------------- |
| `-m, --mailbox <email or id>` | Mailbox               | Required       |
| `-s, --snapshot <id>`         | Snapshot to verify    | Required       |
| `--fast`                      | Existence-only checks | `false`        |
| `-t, --tenant <id>`           | Tenant identifier     | Config default |

```bash
atlas contacts verify -m user@example.com -s ct-snap-123
atlas contacts verify -m user@example.com -s ct-snap-123 --fast
```

A check lists each failed object with its reason: `missing`, `blob mismatch` (it fails authentication or its checksum), or `could not be read` (storage keeps refusing that one object). It exits `1` when a check fails and `2` when interrupted. A storage that is down or refuses everything stops the run with the storage error. See [`atlas outlook verify`](/reference/cli#atlas-outlook-verify).

### save

Writes one snapshot as a zip archive that opens without Atlas: a vCard per contact with its photo, and the contact as Microsoft Graph returned it. `save` reads storage only and makes no Microsoft Graph request, so it works while Microsoft 365 is unavailable, after the mailbox is gone, and with read-only storage credentials.

```bash
atlas contacts save -m <object-id> -s ct-snap-123 --output contacts.zip
```

| Flag                          | Description                                 | Default                                  |
| ----------------------------- | ------------------------------------------- | ---------------------------------------- |
| `-m, --mailbox <email or id>` | Mailbox                                     | Required                                 |
| `-s, --snapshot <id>`         | Snapshot to save                            | Required                                 |
| `--output <path>`             | Zip file to write                           | `contacts-<snapshot-id>-<timestamp>.zip` |
| `--output-mode <octal>`       | Permissions of the archive, such as `640`   | `600`, owner only                        |
| `-y, --yes`                   | Overwrite an existing output without asking | `false`                                  |
| `-t, --tenant <id>`           | Tenant identifier                           | Config default                           |

Pass the mailbox as its object ID to keep the run off Microsoft Graph entirely. An email address is looked up first, as for `list` and `verify`.

The archive layout:

```text
contacts.json                       snapshot, folders, every contact with its files, and what is missing
folders/<folder>/<contact>.vcf      vCard 3.0, photo embedded
folders/<folder>/<contact>.json     the contact as Microsoft Graph returned it
folders/<folder>/<contact>.jpg      the photo, when the contact has one
```

Folder and file names are the display name, letters and digits only, followed by 8 hex characters of the SHA-256 of the item ID, so two contacts with one name never share a file.

- **vCard 3.0** is the version Outlook, Apple Contacts, Google Contacts, and Android import. A single file opens with a double click. For a tool that imports one file, such as Google Contacts, join a folder first: `cat folders/<folder>/*.vcf > all.vcf`. Properties vCard has no place for, such as children and Yomi names, are in the JSON only.
- **Damaged objects are named, not dropped.** A contact or photo that is missing, fails AES-GCM authentication, or does not match its recorded SHA-256 is listed on stderr and under `left_out` in `contacts.json`, and the run exits `2`. A contact whose photo is damaged is still written, without the photo.
- **`complete` in `contacts.json`** is `true` only when nothing was left out and the run was not interrupted. Ctrl+C stops after the current contact and still writes the archive, with `"interrupted": true` and the count of contacts not reached. It exits `2`.
- **Overwriting.** If `--output` names an existing file, Atlas asks before it reads storage. `-y` overwrites without asking, as for [`atlas teams save`](/teams-backup#save).

::: warning The archive is not encrypted
It holds every contact of the snapshot in clear text. Store and transfer it as you would the mailbox itself, and delete it when it has served its purpose. See [Exports leave the encryption boundary](/security#exports-leave-the-encryption-boundary).
:::

### status

Reports how many contact changes the next backup would pick up, per folder, without running it.

```bash
atlas contacts status -m user@example.com
```

Status reads each folder's `contacts/delta` from its saved sync checkpoint, the same request the backup sends, and discards the checkpoint Microsoft Graph returns. It writes no snapshot, checkpoint, or lease, so the next backup still reads every change status counted. A scheduler can run it before each backup to skip mailboxes with nothing pending.

- **Delta items, not stored changes.** `Pending` counts what each folder's delta reports: contacts created or changed, and contacts deleted. That is what the next backup reads, which can exceed what it stores. A contact created and deleted since the last backup counts once and leaves the snapshot unchanged.
- **Bounded cost.** Status lists the folders, then reads at most 5 delta pages per folder, the cap `outlook status` uses. A folder with more pending changes shows the count it reached followed by `+` (`pendingCapped` in the SDK) and is never reported up to date. Photos are not read.
- **`never backed up`.** A folder with no usable checkpoint: the mailbox was never backed up, the folder is new, or `delete -s` or `quarantine` removed the checkpoint. The next backup reads it in full.
- **An expired checkpoint.** When Microsoft Graph rejects the saved link, the folder shows `checkpoint expired, full re-read pending` and is never reported up to date (`checkpointExpired` in the SDK). Status then reads the folder from the start, as the backup would, so its contacts count as pending up to the page cap. The rejected request costs one extra call.

Exit codes follow [`atlas outlook status`](/reference/cli#atlas-outlook-status): `0` when every folder was checked, `2` or `3` when one could not be, `4` for a missing permission or licence, `9` for a damaged manifest. See the [CLI reference](/reference/cli#atlas-contacts-status) for sample output.

### Statistics

Reports a mailbox's snapshot history and what its newest snapshot holds, per folder.

```bash
atlas stats -m user@example.com --service contacts
atlas stats -m user@example.com --service contacts --json
```

- **The newest snapshot, not a sum.** Every snapshot is complete, so the contacts, the size, and the photos reported are those of the newest one. The monthly breakdown counts each month's snapshots and shows the contacts and size of the newest snapshot that month.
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
atlas contacts delete -m user@example.com
atlas contacts delete -m user@example.com -s ct-snap-123
```

Without `-s`, every contacts backup for the mailbox is removed, manifests before the contact and photo objects they list. With `-s`, Atlas removes that snapshot's manifest and the mailbox's sync checkpoints, and keeps the contact and photo objects other snapshots share. Each snapshot is complete, so deleting any one leaves the others whole. The next backup reads every folder in full and captures again what the deleted snapshot held. `atlas delete --purge` removes contacts together with the rest of the tenant bucket.

::: danger Irreversible
Deletion cannot be undone. Objects under Object Lock retention stay until the retention period ends. See [Erasure](/security#erasure). The next backup then reads everything again and builds on none of the snapshots that stayed, see [After deleting an owner](/operations/delta-sync#after-an-owner-delete).
:::

### prune

Removes the mailbox's snapshots created before a cut-off, and the contact and photo objects no kept snapshot references. The newest snapshot is always kept.

```bash
atlas contacts prune -m user@example.com --before 365d --dry-run
atlas contacts prune -m user@example.com --before 365d -y
```

Each snapshot is complete, so every kept snapshot keeps restoring without the removed ones, and the next backup stays incremental. Objects under Object Lock retention are reported as retained and removed by a later run. See [Snapshot retention](/operations/retention) and the [CLI reference](/reference/cli#atlas-workload-prune).

### quarantine

Moves an unreadable snapshot manifest to `_quarantine/` so later runs stop reporting it.

```bash
atlas contacts quarantine --key contacts/manifests/<mailbox-id>/<snapshot-id>.json
```

| Flag                  | Description                                             |
| --------------------- | ------------------------------------------------------- |
| `--key <storage-key>` | Storage key a command reported as unreadable (required) |
| `-t, --tenant <id>`   | Tenant identifier                                       |

Only the quarantined snapshot is lost, because every other snapshot is complete. Quarantine also removes the mailbox's sync checkpoints, so the next backup reads the mailbox in full. See [Damaged manifests](/reference/cli#damaged-manifests-and-version-indexes).

## Reading the result

A backup prints `Snapshot <id> created` with `changed`, `stored`, and, when above zero, `removed` counts, then `Status: HEALTHY` or `Status: UNHEALTHY`. When no snapshot is written it prints one of:

| Output                                                                 | Meaning                                                           |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `No contact changes detected. Snapshot skipped.`                       | Nothing changed since the last run. An earlier snapshot covers it |
| `No contacts found. Nothing was backed up and no snapshot exists.`     | The mailbox holds no contacts                                     |
| `No snapshot created: the run was interrupted or every change failed.` | Check the errors above it                                         |

A restore prints `Contacts restored`, `Contacts skipped (already present)`, and `Folders created`.

| Exit | Meaning                                                                                                                 |
| ---- | ----------------------------------------------------------------------------------------------------------------------- |
| `0`  | Complete                                                                                                                |
| `2`  | Partial: a contact failed, a `--contact` ID is not in the snapshot, or the run was interrupted                          |
| `3`  | Microsoft Graph kept failing, or the folder listing kept answering `4xx` for a mailbox that exists. Nothing was written |
| `4`  | Missing permission or unlicensed mailbox                                                                                |
| `7`  | The mailbox's user does not exist in the tenant                                                                         |
| `9`  | A damaged snapshot manifest was found. Run the printed `atlas contacts quarantine` command                              |

See [Exit codes](/reference/cli#exit-codes) for the full list.

## When a contact cannot be backed up or restored

| Situation                                                                                      | What Atlas does                                                                                                                                                                             | What you do                                                                                                    |
| ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| A contact fails to store                                                                       | Keeps its entry from the previous snapshot, names it in the errors, stores the rest of the folder. Exits `2`                                                                                | Nothing. The next run fetches it again                                                                         |
| A contact's photo request answers `404`                                                        | Stores the contact with its previous photo, logs a warning, requests the photo again next run. Records no photo once the `404` repeats on 3 runs spanning 24 hours. The checkpoint moves on | Nothing                                                                                                        |
| Microsoft Graph rejects a saved sync checkpoint                                                | Reads that folder from the start                                                                                                                                                            | Nothing                                                                                                        |
| The run is interrupted (Ctrl+C, crash)                                                         | Saves no snapshot and no sync checkpoint. Objects already uploaded stay in storage, under Object Lock if requested, and the next run reuses them                                            | Run the backup again                                                                                           |
| A newer snapshot manifest cannot be read                                                       | Reads every folder in full, writes a fresh snapshot, names the key, exits `9`                                                                                                               | Quarantine the key                                                                                             |
| A stored object fails its SHA-256 on restore                                                   | Reports an error naming the contact, continues. Exits `2`                                                                                                                                   | Run `verify` on the snapshot                                                                                   |
| A photo upload fails on restore                                                                | Counts the contact as restored, reports the photo failure separately, and keeps the photo pending on the contact. Every restore reports a photo that is still missing                       | Rerun the restore. It uploads the photo to the same contact                                                    |
| A restore cannot list the contacts of a target folder after retries, or the listing ends early | Reports each of that folder's contacts as failed, naming the listing error, and does not list it again. Other folders restore. Exits `2`                                                    | Rerun the restore once Exchange answers                                                                        |
| Ctrl+C during a restore                                                                        | A contact, folder, or photo write already sent finishes and the contact is counted. The run then stops and exits `2`. A second Ctrl+C exits `130` at once                                   | Rerun the restore. Contacts already restored are skipped                                                       |
| Storage fails during a restore                                                                 | The restore stops before it creates the contact it was reading, and logs how many it restored. Exits `3`, or `4` when storage refuses the read                                              | Rerun the restore once storage answers. Contacts already restored are skipped, and a pending photo is finished |
| Missing permission or unlicensed mailbox                                                       | Ends the backup or restore. Exits `4`                                                                                                                                                       | Fix consent or licensing                                                                                       |

The failed contact's folder keeps its old sync checkpoint, or none if Microsoft Graph rejected the old one, which is why the next run delivers that contact again.

## Limits

- Contact groups are not backed up.
- A photo-only change can wait until the contact changes.
- Restore never overwrites or deletes a contact, so it cannot roll a contact back to an earlier version in place.
- Throttling follows the Outlook pool, four concurrent requests per mailbox.
- `save` writes vCard 3.0. Contact groups are not in the archive, because they are not in the backup.

## SDK usage

The SDK exposes the same operations on `atlas.contacts`. Options and results use camelCase, and mailbox arguments accept an email address or an object ID.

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

const run = await atlas.contacts.backup('user@example.com');
if (!run.summary.healthy) {
  console.error(run.summary.errors);
}

if (run.snapshot) {
  const restored = await atlas.contacts.restore('user@example.com', {
    snapshotId: run.snapshot.snapshotId,
    targetMailboxId: 'other@example.com',
  });
  console.log(`Restored ${restored.contactsRestored}, skipped ${restored.contactsSkipped}`);

  const saved = await atlas.contacts.save('user@example.com', {
    snapshotId: run.snapshot.snapshotId,
    outputPath: 'contacts.zip',
  });
  if (saved.errors.length > 0) console.error(saved.errors);
}
```

| Result             | Fields                                                                                                                                                |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `backup().summary` | `foldersScanned`, `contactsChanged`, `contactsRemoved`, `objectsStored`, `snapshotCreated`, `noSnapshotReason`, `errors`, `healthy`, `unreadableKeys` |
| `restore()`        | `snapshotId`, `contactsRestored`, `contactsSkipped`, `foldersCreated`, `errors`, `interrupted`, `unmatchedContactIds`                                 |
| `save()`           | `snapshotId`, `foldersSaved`, `contactsSaved`, `photosSaved`, `errors`, `outputPath`, `totalBytes`, `interrupted`                                     |

`getSnapshot` returns one snapshot with its entries, reading only that manifest. `readContact` and `readContactPhoto` return one stored contact or its photo from a snapshot, reading storage only. `atlas contacts list -s` and `atlas contacts read` make the same reads from a shell. See [Reading stored items](/reference/sdk#reading-stored-items). `checkStatus` returns the [status result](/reference/sdk#status-results) with one row per folder under `folders`. `getStats` returns the statistics `atlas stats -m --service contacts` prints. Other methods: `verify`, `listSnapshots`, `listSnapshotSummaries`, `deleteMailboxData`, `deleteSnapshot`, and `quarantine`. See the [SDK reference](/reference/sdk).

## See also

- [CLI reference: `atlas contacts`](/reference/cli#atlas-contacts)
- [SDK reference](/reference/sdk)
- [Storage layout](/operations/storage-layout)
- [Calendar backup](/calendar-backup)
- [Security model](/security)

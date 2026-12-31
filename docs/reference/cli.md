---
description: 'Flag-by-flag reference for the Atlas CLI (@wisecom/atlas-cli): every command, option, and exit code, for shell scripts and cron jobs.'
---

# CLI commands

The Atlas CLI (`@wisecom/atlas-cli`) runs backup, restore, verification, and storage operations from a shell. It suits cron jobs, operator workflows, and simple deployments. Credentials come from `.env`, environment variables, or the encrypted store that `atlas config` and `atlas tenants` write (see [Configuration](/configuration)).

For Node.js applications such as custom schedulers and multi-tenant services, use the [Programmatic SDK](/reference/sdk). It takes explicit config at construction time, with no `.env` dependency, and exposes the same operations as typed methods. For the order in which to run `verify`, `restore`, `save`, and `delete` during an incident, see [Recovery workflows](/reference/cli-recovery).

## Installation

```bash
npm install -g @wisecom/atlas-cli
atlas --version
```

A postinstall hook puts the `atlas` command on your PATH. It never fails the install.

| Situation                                           | What happens                                                                                          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Local install                                       | The hook links `atlas` into `/usr/local/bin` or `~/.local/bin`                                        |
| Global install                                      | The hook replaces an older Atlas command, so `atlas --version` reports the version you just installed |
| `atlas` is already a shell alias or another command | The hook skips with a warning and leaves it alone. Use `npx atlas`                                    |
| `ATLAS_SKIP_POSTINSTALL=1` is set                   | The hook does nothing. Link manually with `npm run link-cli --prefix node_modules/@wisecom/atlas-cli` |
| pnpm                                                | Dependency lifecycle scripts are blocked by default. Run `pnpm approve-builds`                        |
| Bun                                                 | Dependency lifecycle scripts are blocked by default. Run `bun pm -g trust @wisecom/atlas-cli`         |
| Windows                                             | Global installs use npm's `.cmd` shims                                                                |

An explicit `link-cli` run, including `pnpm run link-cli` in a source checkout, takes the `atlas` command over from any other Atlas install. Reinstall the other package to point it back.

## Output width

```bash
COLUMNS=200 atlas sharepoint list-sites > sites.txt
```

On a terminal, output is laid out for the terminal width, and a table that does not fit cuts its longest cells with a trailing `~`.

When output is piped or redirected, as in a cron job or a CI run, there is no terminal width. Atlas then keeps each table row on one line, however long, and wraps other text at 80 columns. Set `COLUMNS` to lay out everything for another width: a wide value keeps long messages on one line, and a narrow one cuts table cells to fit. Some name and subject columns have a fixed limit and are cut there at any width.

## Exit codes

Scripts should branch on the exit code, not on the message text:

```bash
status=0
atlas outlook backup --mailbox "$mailbox" || status=$?
case "$status" in
  0) echo "Complete" ;;
  2) echo "Incomplete run: inspect the reported items" >&2 ;;
  3) echo "Transient failure: schedule a later attempt" >&2 ;;
  4|5|6|7|8|9|11|13) echo "Operator action required; do not retry unchanged" >&2 ;;
  12) echo "Another operation holds this mailbox, owner, site or team: retry later" >&2 ;;
  *) echo "Command failed; inspect stderr" >&2 ;;
esac
exit "$status"
```

| Code | Meaning                                                                                                                                                                                                                                                                                                                                                                                     | What to do                                                                              |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `0`  | Success, help, or a command with no failure reported                                                                                                                                                                                                                                                                                                                                        | Continue                                                                                |
| `1`  | Unclassified failure, invalid usage, or `ATLAS_WRITE_REFUSED`                                                                                                                                                                                                                                                                                                                               | Read stderr. Do not assume it is transient                                              |
| `2`  | Partial run: items failed or were skipped, a soft interrupt, or `ATLAS_LISTING_INCOMPLETE`                                                                                                                                                                                                                                                                                                  | Inspect the partial result before relying on it                                         |
| `3`  | `ATLAS_THROTTLED`, `ATLAS_GRAPH_UNAVAILABLE`, or `ATLAS_STORAGE_UNAVAILABLE` after the retry budget, or a run's [first read](/operations/reliability#first-reads-of-a-run) that kept answering `4xx` for an owner that exists. A backup stops on the first call that spends its budget, so a backup in which every folder failed because Microsoft Graph was unavailable exits `3`, not `2` | Schedule a later attempt                                                                |
| `4`  | `ATLAS_AUTH_DENIED`, `ATLAS_MAILBOX_NOT_LICENSED`, or `ATLAS_ACCESS_REFUSED`                                                                                                                                                                                                                                                                                                                | Fix credentials, permissions, admin consent, or licensing                               |
| `5`  | `ATLAS_WRONG_PASSPHRASE`: the data key would not unwrap                                                                                                                                                                                                                                                                                                                                     | Supply the original tenant passphrase                                                   |
| `6`  | `ATLAS_CONFIG_INVALID`                                                                                                                                                                                                                                                                                                                                                                      | Correct the configuration or its storage access                                         |
| `7`  | `ATLAS_NOT_FOUND`, or a selector that matched nothing. A mailbox or drive owner only after its `404` repeated on 3 reads. Also a bucket that holds backups but lost its [data key](/troubleshooting#missing-data-key)                                                                                                                                                                       | Check the resource, identifiers, and selectors. Recover a lost key before anything else |
| `8`  | `ATLAS_OBJECT_LOCK_RETAINED`                                                                                                                                                                                                                                                                                                                                                                | Respect the retention or legal hold                                                     |
| `9`  | `ATLAS_CONTENT_UNREADABLE`, `ATLAS_FORMAT_UNSUPPORTED`, or a damaged manifest                                                                                                                                                                                                                                                                                                               | Do not retry unchanged. See the notes below                                             |
| `10` | Unassigned                                                                                                                                                                                                                                                                                                                                                                                  | Not returned                                                                            |
| `11` | `ATLAS_SNAPSHOT_NOT_NEWEST`                                                                                                                                                                                                                                                                                                                                                                 | Delete the newer snapshots first, or the whole backup                                   |
| `12` | `ATLAS_OWNER_BUSY`: another operation holds the owner or tenant                                                                                                                                                                                                                                                                                                                             | Retry once the other operation ends                                                     |
| `13` | `ATLAS_STORAGE_FULL`: the storage backend reported insufficient capacity or an exceeded quota                                                                                                                                                                                                                                                                                               | Free space or raise the quota before retrying                                           |

What each code covers:

**Storage capacity.** Exit `13` is for explicit S3 capacity refusals, including a `403 QuotaExceeded`. Atlas does not retry these requests. A backup covering multiple owners stops starting new owners and reports those it did not attempt. See [Storage full or over quota](/troubleshooting#storage-full-or-over-quota) for backend-specific recovery.

- **`1`** also covers a command-reported failure without a typed exception: a failed verification, `storage-check` reporting an unready bucket, and `config validate` reporting a failed probe. It also covers a command that stopped before it finished, with nothing left that could complete it. Atlas prints `Atlas stopped before the command finished` and exits `1` rather than `0`, because work not yet committed was not saved. Rerun it and report the message, since it is an Atlas defect. A Microsoft Graph request whose TLS certificate did not verify also exits `1` on its first attempt, since retrying meets the same certificate; see [TLS certificate did not verify](/troubleshooting#tls-certificate-did-not-verify). `ATLAS_WRITE_REFUSED` means Atlas refused to store a manifest, index, or cursor it built; see [Refused and unconfirmed metadata writes](/troubleshooting#refused-and-unconfirmed-metadata-writes).
- **`2`** covers item errors, skipped files, integrity failures, a soft interrupt (first Ctrl+C), a `--folder`, `--file-filter`, `--event`, or `--contact` value that matched nothing while others matched, an `onedrive backup --folder` path that matches no folder, a restore or save that went on without a missing snapshot (`--allow-incomplete`), a backup that could not extend the retention of every reused object (`--extend-retention`), a `keys rewrap` that left a tenant under the old passphrase, and a `keys purge-old-wrappers` that left an old wrapper. `ATLAS_LISTING_INCOMPLETE` means a listing of calendars, contact folders, mail folders, or teams held fewer items than Microsoft Graph counted, or a calendar listing left out the mailbox's default calendar; the backup stopped before it read or wrote anything, see [Unit listings that end early](/operations/reliability#unit-listings). Per-item failures already reported as partial stay `2`, and their messages are not reclassified.
- **`3`** means Microsoft Graph kept answering `408`, `429`, `500`, `502`, `503`, `504`, `509`, a `200` whose JSON body did not parse, or a network error through the retry budget, or the command met an unwrapped transient status or recognized network error. A backup stops at the first call that spends its budget while Microsoft Graph answers nothing else for the same owner either, after writing the snapshot of what it finished, even when that call was reading a folder, drive, or channel. When Microsoft Graph does answer, [only the item failed](/operations/reliability#one-failing-item) and the backup exits `2`. A restore or save does not stop: the item whose call spent its budget fails with this error on its error line, and the command exits `2`. A `2` from a restore or save can therefore also be a Microsoft 365 incident. For `ATLAS_GRAPH_UNAVAILABLE`, check Microsoft 365 service health first. A Graph token request that Microsoft Entra ID leaves unanswered, or answers with `408`, `429`, a `5xx`, or `temporarily_unavailable`, is retried the same way and also ends in `ATLAS_GRAPH_UNAVAILABLE`. After a `429` or `5xx`, token attempts are at least 60 s apart. A timeout does not prove a write was never committed, so inspect partial work before repeating a restore. `ATLAS_STORAGE_UNAVAILABLE` means the S3 endpoint never answered: the connection was refused or did not open within `ATLAS_S3_CONNECTION_TIMEOUT_MS`, or a request's socket stayed silent past `ATLAS_S3_IDLE_TIMEOUT_MS`, on each of `ATLAS_S3_MAX_ATTEMPTS` attempts. An answer that stalls or breaks off in its body counts too. See [S3 timeouts and retries](/self-hosting/storage#s3-timeouts-and-retries).
- **`4`** also covers an unwrapped HTTP `401` or `403`. Atlas repeats a Graph `401` once with a newly issued token first, so only a `401` that survives a new token exits `4`. A Graph token request that Microsoft Entra ID refuses also exits `4` with `ATLAS_AUTH_DENIED`: a wrong or expired client secret or certificate, an unknown client ID, or a tenant that does not exist. Entra's answer, including its AADSTS code, is printed as the cause. See [AADSTS error codes](/troubleshooting#aadsts-error-codes). `ATLAS_ACCESS_REFUSED` means Graph refused one site, drive, or mailbox and Atlas did not attribute it to a missing grant, as with a SharePoint Embedded container, a mailbox an Exchange application access policy leaves out, or a locked or archived site. Retrying returns the same answer: leave a container out of the run, and check the per-site grant of an ordinary site. See [SharePoint: site refused while the root site is readable](/troubleshooting#sharepoint-site-refused-while-the-root-site-is-readable), [One mailbox or OneDrive refused](/troubleshooting#mailbox-or-onedrive-refused), and [Site or OneDrive locked or archived](/troubleshooting#site-or-onedrive-locked).
- **`5`**: never pad the passphrase or delete the wrapped key. If the passphrase is correct, investigate possible corruption.
- **`6`** includes failure to load the CLI configuration, and a partial `ATLAS_*` Graph override that changes the selected profile's tenant or client ID. It also covers a storage backend that does not enforce conditional writes: every command that writes refuses such a bucket before its first lease, key, or backup write, unless `ATLAS_SINGLE_WRITER` is set. See [Conditional writes not enforced](/troubleshooting#conditional-writes-not-enforced). An `ATLAS_SINGLE_WRITER` value other than `1`, `true`, `0`, or `false` also exits `6`.
- **`7`** includes an unwrapped HTTP `404`, and a `--folder`, `--file-filter`, `--message`, `--event`, or `--contact` selection that matched nothing. `onedrive backup --folder` is the exception: it exits `2`, because the run also records what was deleted.
- **`8`** means storage refused to remove an object because of retention or a legal hold. The `quarantine` commands return it when the original cannot be removed, and a Teams `backup` returns it when the backend refuses to delete a finished channel checkpoint. A `delete` that meets retained objects reports them as retained and exits `1`.
- **`9`** means the stored bytes cannot be parsed back, or were written by a newer Atlas format. Repeating the command will not help. For a newer format, upgrade Atlas. For a named manifest or version index, see [Damaged manifests and version indexes](#damaged-manifests-and-version-indexes). Otherwise extract the raw content with `save`.
- **`10`** is reserved and not returned.
- **`11`**: `outlook delete -s`, `onedrive delete -s`, or `sharepoint delete -s` named a snapshot that newer snapshots of the same mailbox, owner, or site are built on. Delete the newer snapshots first, newest first, or delete the whole backup of that mailbox, owner, or site by leaving out `-s`.
- **`12`**: another backup, restore, deletion, or quarantine holds the lease on the same mailbox, drive owner, site, or team, a purge or key re-wrap holds the tenant, or this run lost its lease before it could commit. Nothing was committed. If the other process was killed, its lease expires 10 minutes after its last renewal, and the message names that time. See [Another operation holds the owner](/troubleshooting#another-operation-holds-the-owner).

How failures are classified:

- An explicit Atlas category takes precedence over transport details. Unwrapped HTTP `401`, `403`, `404`, and `429` responses also receive their Atlas category.
- `StorageError` (`ATLAS_STORAGE_FAILURE`) exits by its cause: `4` for a `401` or `403`, `7` for a `404`, `3` for a network error or a transient status, and `1` otherwise.
- Network detection reads structured Node error codes and the AWS SDK's `TimeoutError` name, including a nested `cause`, never message text. A Microsoft Graph request that got no response keeps its Node or undici code on that chain, so the final message names it. An error that only says "socket hang up" is unclassified unless it carries a recognized code.
- A process killed by a signal may appear as `128 + signal` in the shell, such as `130` after a second Ctrl+C. That is separate from these categories.

A confirmation prompt that ends without an answer exits `1` and changes nothing. That covers stdin at EOF, as under cron or systemd with stdin on `/dev/null`, and Ctrl+C or Ctrl+D pressed at the prompt. Answering `n` is a decision, not a failure, and exits `0`. Scheduled jobs pass `-y` to skip the prompt.

[Retries and fail-safes](/operations/reliability#exit-codes-and-whether-to-retry) explains which codes a rerun can fix and what Atlas retried before giving up.

### Backup, restore, and save results

These rules apply to Outlook, Contacts, Calendar, OneDrive, and SharePoint. Teams adds its own, listed under [`atlas teams backup`](#atlas-teams-backup) and [`atlas teams save`](#atlas-teams-save).

| Result                                               | Exit  | Notes                                                                                     |
| ---------------------------------------------------- | ----- | ----------------------------------------------------------------------------------------- |
| Complete, no errors                                  | `0`   |                                                                                           |
| Per-folder or per-file errors                        | `2`   | Failed items are listed on stderr                                                         |
| Run prints `Status: UNHEALTHY`                       | `2`   | Unless the only finding is a damaged manifest or index, see below                         |
| Only finding is a damaged snapshot manifest or index | `9`   | OneDrive, SharePoint, Teams, Calendar, and Contacts print `Status: UNHEALTHY` and name it |
| A restore or save skipped a file                     | `2`   | An archive or restore missing some files is not a success                                 |
| Integrity failure                                    | `2`   | Content did not match its manifest checksum                                               |
| Storage failed during a save                         | `3`   | No archive is written. Exit `4` when storage refused the read, see below                  |
| Storage failed during a restore                      | `3`   | The items restored before it stay. Exit `4` when storage refused the read, see below      |
| First Ctrl+C                                         | `2`   | Soft interrupt, see [Stopping a run](#stopping-a-run)                                     |
| Second Ctrl+C                                        | `130` | Immediate exit, no final report                                                           |

- **Exit `2` does not prove a snapshot was saved.** An interrupted Contacts or Calendar backup saves none, and a Contacts or Calendar run whose only changes failed has nothing new to save. Check the run output, `atlas contacts list`, or `atlas calendar list` for the snapshot.
- **Unhealthy runs without new errors.** A Calendar run with no event errors that left attachments out (item and reference attachments, or attachments on a single exception of a series) prints `Status: UNHEALTHY`; see [Attachments](/calendar-backup#attachments). So does a OneDrive, SharePoint, or Teams run with no new errors while a file is still in the list of failed files, waiting for a retry or permanently skipped after 5 attempts. Those files are listed as warnings, and the run is not complete until the list is empty.
- **Skipped files.** `restore`, `restore-version`, and `save` count a file they cannot read, decrypt, verify, or write as skipped, and any skipped file exits `2`. That includes failures unrelated to the backup, such as a folder Graph would not create or an upload it refused, so a cron job that only checks for `0` sees the difference.
- **A storage failure ends a save.** When storage stops answering, `save` stops at the first read it cannot complete, exits `3` with `ATLAS_STORAGE_UNAVAILABLE`, and writes no archive. An S3 `5xx` that outlasts the retries also exits `3`, and a `401` or `403` exits `4`. A file already at the output path is kept. Run the command again once storage answers.
- **A storage failure ends a OneDrive or SharePoint restore.** `restore` and `restore-version` stop at the first read storage cannot complete, with the same exit codes as `save`, and log `restore stopped after <n> file(s) restored`. Those files stay in the target. The file being read is not created, and its upload session is deleted. The run lease cannot be released while storage is down, so a rerun within 10 minutes can exit `12` until it expires. A rerun restores every file again: into a new `/Restore-<timestamp>` folder by default, so delete the first one if you do not need it, or as suffixed copies with `--in-place --conflict rename`. A rerun of `restore-version` without `--in-place` reports each copy the first run wrote as an error, because it never overwrites one, and writes the rest.
- **A storage failure ends an Outlook, Calendar, or Contacts restore.** The restore stops at the first read storage cannot complete, with the same exit codes, and logs `restore stopped after <n> message(s) restored`, or `event(s)` or `contact(s)`. Those items stay in the target. Atlas reads the attachments or the photo of an item before it creates the item, so the item it was reading is not created, and an outage never leaves one without them. The lease can block a rerun for up to 10 minutes here too. A Calendar or Contacts rerun skips what is already restored and continues. An Outlook rerun creates every message again, see [When storage fails during an Outlook restore](#outlook-restore-storage-failure).
- **A damaged stored object fails only its own file.** When a OneDrive or SharePoint `restore` or `restore-version` reads an object that is missing, fails AES-GCM authentication, or decrypts to content that does not match its SHA-256 checksum, it names the file and the reason, writes nothing for that file, restores the rest, and exits `2`. `save` and `verify` report the same files. A wrong passphrase is reported differently: the data key does not unwrap, so the run stops with exit `5` before it reads the snapshot or writes anything. See [Authentication failure on an object](/troubleshooting#authentication-failure-on-an-object).
- **Integrity failure.** A message whose decrypted bytes do not match its manifest checksum is still written, but it can no longer be confirmed as the backed-up content. The ciphertext decrypted correctly, so the manifest or the object was replaced. Run [`atlas outlook verify`](#atlas-outlook-verify) to find the scope before trusting the archive.

#### Stopping a run

The first Ctrl+C is a soft interrupt. It covers every backup, every restore including `restore-version`, `atlas outlook save`, `atlas contacts save`, and `atlas calendar save`. A backup's soft stop begins when it starts to look up the mailbox, drive owner, site, or the teams of `--all`, so a Ctrl+C during that lookup also exits `2`, before the run takes a lease. A restore or save starts its soft stop after the owner lookup and any confirmation prompt. A Ctrl+C during that lookup ends the command at once with `130`, and one at a prompt exits `1`. Neither writes anything.

- The Graph request in flight and any retry backoff or throttle wait end at once, including a `Retry-After` wait of up to an hour, and the command exits `2`.
- Restore writes already sent to Microsoft 365 finish, so what the restore reports matches what was written. An interrupted restore prints what it restored before the stop, and the message or file in flight is not counted as failed.
- The folder, drive, or library in progress keeps its previous sync checkpoint (a Microsoft Graph delta link), so the next run reads it again. Microsoft 365 has no cancel, so a request it already accepted still completes on its side and Atlas drops the result.

A second Ctrl+C exits at once with status `130`, with no cleanup and no final report. Writes that completed before it stay in the mailbox or drive, the write in flight may or may not have landed, and an unfinished `save` archive may be unusable. See [Retries and fail-safes](/operations/reliability) for `SIGTERM` and systemd.

### Run leases

Atlas runs one operation at a time per mailbox, drive owner, site, or team. It does this with a lease, stored in the tenant bucket (see [Owner leases](/operations/storage-layout#owner-leases)), that each command takes before it writes:

| Lease        | Taken by                                                                     | Covers                                  |
| ------------ | ---------------------------------------------------------------------------- | --------------------------------------- |
| Owner lease  | Every backup, restore, deletion, and quarantine                              | One mailbox, drive owner, site, or team |
| Tenant lease | `atlas delete --purge`, `atlas keys rewrap`, `atlas keys purge-old-wrappers` | The whole tenant, one tenant at a time  |

- The two kinds exclude each other. A tenant command is refused while any owner lease in that tenant is live, and an owner command exits `12` while a tenant command holds the tenant.
- A purge that exits `12` names the busy owner in its message and wrote nothing.
- The `keys` commands cover several tenants, so they do not exit `12`. A busy tenant is reported as `busy, skipped`, the other tenants are still processed, and the run exits `2`. Treat that `2` as incomplete, not as nothing written: other tenants may already be re-wrapped or purged. Rerun the same command after the busy operation ends; it skips what is already done. Run these commands when no scheduled backup of the tenant is due.
- A restore takes the owner lease of the mailbox, drive owner, or site it reads, in the bucket it reads from, also when `--target-profile` sends the writes to another tenant. A restore whose storage credentials cannot write the lease (HTTP `403`) still runs, without a lease, and logs `concurrent-run protection is off for this restore`. A backup, deletion, or second restore of that owner is then not refused. A live lease held by another operation still refuses the restore, because reading a lease needs no write access.
- The lease is not encrypted, so a deletion needs no passphrase for it.

Lease lifetime and renewal are listed in [Retries and fail-safes](/operations/reliability).

#### Single-writer mode

```bash
ATLAS_SINGLE_WRITER=1 atlas outlook backup -m user@example.com
```

`ATLAS_SINGLE_WRITER=1` (or `true`) replaces the leases with an exclusion inside the process, for a storage backend that cannot enforce conditional writes on a versioned bucket. Within the process the table above still holds and a conflict still exits `12`. No lease object is written, and no conditional header is sent: Atlas checks create-only and compare-and-swap writes itself. Each run prints `ATLAS_SINGLE_WRITER is set` on stderr.

::: warning You keep other processes off the tenant
Atlas no longer sees a second process. Run one Atlas process at a time per tenant, for example one scheduler job per tenant with no overlap, and set the variable on every process that writes the tenant or on none. See [Backends without conditional writes](/self-hosting/storage#backends-without-conditional-writes) for what is no longer guaranteed.
:::

### Fatal error diagnostics

```text
[x] Consent required
[x]   Atlas code: ATLAS_AUTH_DENIED
[x]   Cause: Permission denied
[x]   HTTP status: 403
[x]   Transport code: ErrorAccessDenied
```

The CLI prints the Atlas code separately from the Graph code, HTTP status, response body, or AWS error name. Fatal diagnostics, including `DEBUG` stacks, go to stderr so redirected stdout stays clean.

::: warning Redact before sharing
Diagnostics can contain tenant identifiers and sensitive content. Redact them before sharing logs.
:::

## Global options

```bash
atlas --profile contoso outlook backup -m john.doe@example.com
atlas outlook backup -m john.doe@example.com --profile fabrikam
```

| Option             | Environment     | Description                                                                                                                                         |
| ------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--profile <name>` | `ATLAS_PROFILE` | Tenant profile whose Graph credentials the run uses. Defaults to the active profile. See [Selecting a profile](/configuration#selecting-a-profile). |
| `-V, --version`    |                 | Print the installed version                                                                                                                         |
| `-h, --help`       |                 | Print help for the program or any command                                                                                                           |

Place `--profile` before or after the subcommand. Shared settings (S3 and the encryption passphrase) are the same for every profile, so `--profile` changes only the Microsoft Graph identity. Restore commands also accept `--target-profile <name>` to write into a second tenant; see [Cross-tenant restore](/reference/cli-recovery#cross-tenant-restore).

## Short flags

A short flag means one thing across the CLI.

| Flag | Meaning                                       | Notes                                                                            |
| ---- | --------------------------------------------- | -------------------------------------------------------------------------------- |
| `-s` | `--snapshot`                                  | Every command that acts on a snapshot. `stats` does not accept it.               |
| `-o` | `--owner`                                     | A drive owner. `--output` has no short flag on any command.                      |
| `-f` | `--folder` on Outlook, `--file` on the drives | One value each. Repeat `-f` to name several Outlook folders.                     |
| `-t` | `--tenant`                                    | Every command.                                                                   |
| `-m` | `--mailbox`                                   | Every command that acts on a mailbox. Takes an email address or Entra object ID. |

`--site` and `--team` have no short flag, so nothing can shadow `-s` or `-t`. A retired spelling is rejected rather than reinterpreted, and the error names its replacement:

| Retired spelling                    | Pass instead |
| ----------------------------------- | ------------ |
| `-s <site>` on `atlas stats`        | `--site`     |
| `-O <path>` on any `save`           | `--output`   |
| `-o <path>` on `atlas outlook save` | `--output`   |

```console
$ atlas stats -s https://contoso.sharepoint.com/sites/Engineering
error: option '-s <value>' argument 'https://...' is invalid. -s no longer means --site in v5.0.0. Pass --site instead.
```

## Identifiers

| Target               | Accepted forms                                                                                                                                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Mailbox, drive owner | Email address or Entra object ID                                                                                                                                                                                                                    |
| Site (`--site`)      | Browser URL (`https://contoso.sharepoint.com/sites/Engineering`), Graph short form (`contoso.sharepoint.com:/sites/Engineering`), or site ID with or without its hostname (`contoso.sharepoint.com,<siteGuid>,<webGuid>` or `<siteGuid>,<webGuid>`) |

- An email address is looked up through Microsoft Graph before any object path is built. Object IDs are used as given, with no lookup. Backups are keyed by object ID, so the address is display metadata only.
- `backup`, `restore`, `restore-version`, `status`, and `delete` wait for Graph's answer, so an address reassigned to a new user resolves to that user. When Graph answers `404`, Atlas reads the address twice more, 2 s and 4 s later, then uses the entry in the identity registry (the record of every user Atlas has backed up) and logs a warning. A Graph outage that spends the lookup's retry budget, about 24 minutes, ends the command with exit `3` before it takes the owner's lease.
- Commands that only read backups (`list`, `list-snapshots`, `list-versions`, `list-permissions`, `read`, `verify`, `save`, and `atlas stats -m` or `-o`) wait at most 15 s for Graph when the identity registry already holds the address. If Graph has not answered by then, or fails, they use the registry entry and log a warning that names the reason, so backups stay reachable while Graph is unavailable. An address the registry does not hold is looked up with the full retry budget, and a `404` still reports the user as not found.
- Owner and site IDs are case-insensitive. They are lowercased before they become object paths, so one identifier always addresses one tree.
- Object paths use `<siteGuid>,<webGuid>`, so a SharePoint domain rename does not start a second backup history. See [SharePoint storage layout](../sharepoint-backup.md#storage-layout).
- Commands that read existing backups (`list-snapshots`, `list-versions`, `save`, `verify`, `status`, `delete`, the source site of `restore`, and `atlas stats --site`) drop the hostname from a site ID with string handling alone. They make no Graph call, so backups of a site deleted from SharePoint stay reachable and disaster recovery works while Graph is unavailable.
- `backup` and `restore --target-site` always look the site up through Graph, because they work on the live site.
- An empty restore target (`-T ""`, `--target-owner ""`, `--target-site ""`) restores to the source owner or site, and the command warns that it does. With `--target-profile` it counts as missing and the command exits `1`. A whitespace-only target always exits `1`.

## atlas outlook

Back up, restore, export, verify, and manage Outlook mailboxes. Storage and tenant-wide commands live at the root.

Mailboxes are identified by Entra object ID. `-m` accepts an email address or an object ID, and a value containing `@` is looked up through `GET /users/{email}` first, as described under [Identifiers](#identifiers). Backups written by v5 were keyed by address; see [Migrating to v6](/migration/v6).

`restore`, `list`, and `save` select what to act on with `-s, --snapshot` (one snapshot) or `-m, --mailbox` (every snapshot for a mailbox):

- `list` and `save` given both use `-s`, warn that `-m` was ignored, and continue. A snapshot ID is the narrower request, and Atlas never widens it silently.
- `restore` given both refuses the pair and exits `1`, because guessing would decide which mailbox receives the mail. Choose the destination with `-T, --target`, which works in both modes and selects where mail lands, never what gets restored:

```bash
atlas outlook restore -s <snapshot-id> -T other@example.com
```

### atlas outlook backup

Back up one mailbox to object storage, with a per-folder progress dashboard.

```bash
atlas outlook backup -m user@example.com                               # incremental backup
atlas outlook backup -m user@example.com --full                        # ignore saved sync checkpoints
atlas outlook backup -m user@example.com -f Inbox -f "Sent Items"      # specific folders only
atlas outlook backup -m user@example.com -P 50                         # larger page size
atlas outlook backup -m user@example.com --retention-days 30 --lock-mode governance
atlas outlook backup -m user@example.com --retention-days 365 --lock-mode compliance
atlas outlook backup -t <tenant-id> -m user@example.com                # explicit tenant
```

| Option                        | Description                                                                                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `-m, --mailbox <id>`          | Mailbox email address or Entra object ID to back up (required)                                                                                  |
| `-f, --folder <name>`         | Limit to one folder by name or path. Repeat for several.                                                                                        |
| `--full`                      | Ignore saved delta links and run a full backup, which also [records messages that are gone](/operations/delta-sync#outlook-full-read-deletions) |
| `-P, --page-size <n>`         | Graph API page size per delta request (1 to 100, default 10)                                                                                    |
| `--retention-days <n>`        | Apply Object Lock retention for `n` days                                                                                                        |
| `--lock-mode <mode>`          | Object Lock mode, `governance` or `compliance`. Requires `--retention-days`.                                                                    |
| `--extend-retention`          | Also extend the retention of stored objects the snapshot reuses, to the same date. Requires `--retention-days`.                                 |
| `-t, --tenant <id>`           | Override the tenant ID from config                                                                                                              |
| `--exclude-junk`              | Skip the Junk Email folder and its subfolders                                                                                                   |
| `--include-recoverable-items` | Also back up hard-deleted and hold-retained mail (see below)                                                                                    |

The run ends with this line:

```text
Snapshot <id> -- <n> objects (<size> captured by this run)
```

`<n>` counts the messages in the snapshot's chain, the same set `verify`, `restore -s`, and `save -s` read, so it rises when mail arrives and falls when the run records deletions. `<size>` is only what this run captured. A run that captured nothing reports the existing newest snapshot and its count.

- **Failed folders.** A folder whose sync failed keeps its previous sync checkpoint, and the run prints it as `folder error: <path>: <message> (Atlas code: <code>)` and exits `2`. A folder that failed because Microsoft Graph was unavailable is the exception: the first call that spends its retry budget stops the whole run, which prints that error with its `Atlas code` line and exits `3`, see [When retries run out](/operations/reliability#when-retries-run-out-on-a-throttle).
- **One mailbox per run.** To back up several, list them with `atlas outlook mailboxes` and loop from your scheduler. Atlas does not fan out across mailboxes itself.
- **Mailbox existence check.** Before it reads anything, the run asks Microsoft Graph for the mailbox's user. A `404` is read again, 3 reads in about 6 s, before the run ends with `ATLAS_NOT_FOUND` (exit `7`), because Graph answers `404` for a user whose directory replica lags. `restore` and `status` run the same check. See [The first read of a run](/operations/reliability#first-reads-of-a-run).
- **Object Lock.** `--lock-mode` alone is rejected, so a run meant to be immutable cannot exit `0` with unprotected data. Retention without a mode defaults to `governance`. Atlas turns `--retention-days` into a UTC `retain_until`, checks that the bucket supports versioning and Object Lock in the requested mode, and stops before writing if it does not, instead of writing unprotected data. See [Immutability and Object Lock](/operations/immutability).
- **Reused content.** An object an earlier run stored keeps its own, earlier date. `--extend-retention` extends it, and rounds the date up to the next 30-day step so that daily runs do not repeat the work. If an object cannot be extended, the run reports an error and exits with code `2`. See [Extending the retention of reused content](/operations/immutability#extending-the-retention-of-reused-content).

#### Which folders are backed up

Every mail folder in the mailbox is backed up at any depth, including folders Outlook treats as special:

| Folder                                                      | Backed up | Note                                                                                                                                   |
| ----------------------------------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Inbox, Sent Items, Deleted Items, Archive, and user folders | Yes       | Including nested subfolders                                                                                                            |
| **Drafts** and **Outbox**                                   | Yes       | Unsent work exists nowhere else                                                                                                        |
| **Junk Email**                                              | Yes       | Opt out with `--exclude-junk`. Junk is evidence in a phishing or business email case.                                                  |
| Hidden folders (`isHidden`)                                 | Yes       | Listed explicitly, since Graph omits them by default                                                                                   |
| Hidden Exchange system folders                              | No        | A short deny list of client-state folders, such as `Conversation Action Settings`, matched only when Exchange also reports them hidden |
| In-Place Archive mailbox                                    | No        | Graph cannot read it. See [In-Place Archive is out of scope](../security.md#in-place-archive-is-out-of-scope).                         |
| **Recoverable Items**                                       | Opt-in    | `--include-recoverable-items`. See below.                                                                                              |

Anything skipped is reported at the end of the run and recorded in the snapshot manifest with its reason:

```text
[!] 1 folder(s) not backed up:
      Junk Email (skipped by --exclude-junk)
```

- A folder deleted while the backup lists folders is skipped, with everything beneath it, and reported as `deleted while the folder list was read, not captured`. The run continues and records no removals. Folders that reported removals keep their previous delta links, so the next run picks them up. A `--folder` run records no removals anyway and advances its links as usual. See [Delta sync](/operations/delta-sync#deleted-and-moved-messages-outlook).
- A `404` on the mailbox's top-level folder listing still fails the run, because it means the mailbox is gone.

#### Recoverable Items

```bash
atlas outlook backup -m user@example.com --include-recoverable-items
```

Mail that arrives and is hard-deleted between two backups never appears in an incremental backup. Its only copy in the tenant is the Recoverable Items subtree, and once Exchange's retention window expires it is gone from the tenant and from every snapshot. This flag reads that subtree.

| Subfolder          | Backed up | Contains                                                                    |
| ------------------ | --------- | --------------------------------------------------------------------------- |
| `Deletions`        | Yes       | Items removed from Deleted Items, recoverable by the user for 14 to 30 days |
| `Purges`           | Yes       | Hard-deleted items retained only by litigation hold or single item recovery |
| `DiscoveryHolds`   | Yes       | Hard-deleted items retained by an In-Place Hold or retention policy         |
| `SubstrateHolds`   | Yes       | Original copies of held Teams messages and modified held items              |
| `Versions`         | No        | Pre-modification copies whose item shape is not a message                   |
| `Calendar Logging` | No        | Calendar change audit trail                                                 |
| `Audits`           | No        | Mailbox audit log entries                                                   |

- The flag is off by default. On a mailbox under litigation hold the dumpster can be as large as the mailbox, so that cost should be a deliberate choice. With the flag off, the subtree is not even located and request volume is unchanged.
- Subfolders Atlas does not recognize are reported rather than guessed at, so a new Exchange subfolder shows up as a visible gap.

::: warning Restoring purged mail is opt-in twice
Entries captured this way are marked in the manifest, and `restore` and `save` exclude them by default, so an ordinary restore does not resurrect deleted mail or mail that exists only because a hold kept it. Pass `--include-recoverable-items` to the restore or save command as well, including when naming one message with `--message`. Without it, Atlas logs how many of the selected messages it skipped; a selection that holds no Recoverable Items entry logs nothing.

Graph cannot write into Recoverable Items. Recovered items land in the normal restore folder under `Recoverable Items/<subfolder>` (for example `Restore-<timestamp>/Recoverable Items/Deletions`), and `save` uses the same path inside the archive. Select one subfolder with `--folder "Recoverable Items/Deletions"`. See [Recoverable Items and legal hold](../security.md#recoverable-items-and-legal-hold) for the compliance implications.
:::

#### Page size and folder selection {#page-size-nested-folders-and-immutability}

- **Page size.** `--page-size` sets the `Prefer: odata.maxpagesize` hint for each delta request, and the server can return fewer items when messages are large. Smaller pages save progress more often during an interrupt. Larger pages use fewer round trips. The default of 10 suits most mailboxes.
- **Request cost.** Each new or changed message costs one `/$value` request for its MIME, plus one `$batch` round trip per page for reactions and the pin: N/10 round trips for N messages at the default page size, N/20 at `--page-size 100`. Each message in a batch still counts once against the mailbox's 10,000-request window. See [Reactions, flag, and pin](/operations/delta-sync#reactions-flag-and-pin).
- **Requests in flight.** A backup keeps up to four requests to a mailbox in flight, the limit Exchange sets per mailbox: the `/$value` reads of a page, its `$batch`, and the read of the next page. A page smaller than four messages lowers that, so `--page-size` below 4 slows a full backup. See [Requests in flight](/operations/delta-sync#requests-in-flight).
- **Nested folders.** Atlas walks the whole folder hierarchy, not only the top-level folders that `GET /users/{id}/mailFolders` returns. Folders are identified by root-relative path, such as `Inbox/Projects/2026`, and `status`, backup progress, and `save` show that path. Recursion stops at 300 levels, matching Exchange's own limit, and deeper folders are skipped with a warning. Excluded system folders are pruned with their subtrees.
- **Matching `--folder`.** A value matches a full path (`Inbox/Projects`) or a folder name at any depth (`Projects`), case-insensitively, and always includes everything beneath it: `--folder Inbox` covers `Inbox`, `Inbox/Projects`, and `Inbox/Projects/2026`. Use the full path when one name exists under several parents. `restore` and `save` match `--folder` the same way.
- **Well-known names.** A value can also be `inbox`, `drafts`, `sentitems`, `deleteditems`, `junkemail`, `archive`, `outbox`, or `conversationhistory`. Display names follow the mailbox language, so `--folder sentitems` selects Sent Items in a mailbox of any language, while `--folder "Sent Items"` matches only an English display name.
- **No match is an error.** When no `--folder` value matches, `backup`, `restore`, and `save` stop with `ATLAS_NOT_FOUND` (exit `7`) and list the folders that exist, so a mistyped or localized name in a scheduled job does not store an empty snapshot and exit `0`. `backup` checks selectors while holding the mailbox lease and before writing a snapshot. `restore` and `save` check after they read the snapshot, before they create a restore folder or an archive. When some values match, `backup` backs up those folders, reports each unmatched value as a folder error, and exits `2`.

#### Attachments without a stored object

A message stored through the JSON fallback keeps each attachment as its own encrypted object. An attachment with no bytes has no object, and `backup`, `verify`, `restore`, and `save` read it by one rule:

| Manifest entry                                                | Meaning                                                                                                                | `backup`                                                    | `verify`               | `restore`                                                          | `save`                        |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------ | ----------------------------- |
| No storage key, size `0`                                      | Empty attachment, such as a zero-byte file or a reference attachment with no link                                      | Stored                                                      | Passes                 | Restored with no bytes                                             | Written as an empty MIME part |
| No storage key, and `content_missing` set or a size above `0` | Content not captured, such as an attachment type Atlas does not recognize, or a large attachment skipped before v2.1.0 | Error `attachment "<name>" content not backed up`, exit `2` | Unverifiable, exit `1` | Skipped with a warning that the backup did not capture its content | Integrity failure, exit `2`   |

A run that records missing content still saves the folder's sync checkpoint, as it does for MIME that Exchange refused for good: a later run cannot capture more. An entry written before `content_missing` existed is read by its size. Backups before this rule recorded an attachment type Atlas did not recognize with size `0`, so such an older entry reads as empty and restores as a zero-byte file, because the manifest holds nothing that tells it apart from a genuine empty attachment.

### atlas outlook verify

Check that every object a snapshot needs can be read back and matches its checksum.

```bash
atlas outlook verify -m user@example.com -s <snapshot-id>
atlas outlook verify -m user@example.com -s <snapshot-id> -t <tenant-id>
atlas outlook verify -m user@example.com -s <snapshot-id> --fast
```

| Option                        | Description                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `-m, --mailbox <email-or-id>` | Mailbox that owns the snapshot (required). Verification stops if the snapshot belongs to another mailbox. |
| `-s, --snapshot <id>`         | Snapshot identifier to verify (required)                                                                  |
| `-t, --tenant <id>`           | Override the tenant ID from config                                                                        |
| `--fast`                      | Existence checks only (a `HeadObject` per referenced object). No download, decryption, or hashing.        |

- **What is checked.** Verification reads the snapshot's merged manifest chain, the same view `restore` uses: the target manifest and every older manifest for the mailbox, deduplicated newest first. Every referenced object, including message bodies and attachments, is downloaded, decrypted, re-hashed with SHA-256, and compared with the manifest checksum. AES-256-GCM authentication rejects tampered ciphertext during decryption.
- **Missing snapshots.** When an older snapshot this one was built on is gone, verification is refused with exit `9` and names it. See [Missing snapshots](#missing-snapshots).
- **Older damage propagates.** A corrupt or missing object from an older run fails verification of every later snapshot that still references it.
- **Ownership first.** Before any object is read, Atlas checks that the snapshot belongs to `-m`. An object ID is compared directly. An address is compared as typed, which matches snapshots v5 wrote under the address, and is otherwise looked up through Graph. A snapshot owned by another mailbox, or a missing snapshot, exits `7` and verifies nothing.
- **Unverifiable entries.** An entry whose content was never stored, such as a large attachment skipped by a backup before v2.1.0, is reported as **unverifiable** and fails the run, because a restore cannot reproduce it. An empty attachment passes. See [Attachments without a stored object](#attachments-without-a-stored-object).
- **`--fast`** confirms that every referenced object exists. It catches the most common damage, such as lifecycle deletion, an incomplete copy to a replica, or manual cleanup, at near-zero bandwidth. Schedule full verification as well, since only it checks ciphertext integrity through the GCM tag.
- **What counts as a failed object.** Every other object is still checked, and each failure is listed with its reason:

  | Shown as             | Meaning                                                                                                                                                                                              |
  | -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `missing:`           | The bucket reports the object as absent (`NoSuchKey` or `NotFound`)                                                                                                                                  |
  | `blob mismatch:`     | The ciphertext fails its GCM tag, or the content does not match its checksum                                                                                                                         |
  | `could not be read:` | Storage kept answering an error for this object, such as a `403` or `500`, while it answered other reads. The stored copy may be intact. The storage error is logged. Fix its cause and verify again |

- **Storage that is down ends the run.** After an object that could not be read, Atlas reads the tenant's own metadata again. If that fails too, or 5 objects in a row cannot be read, the run stops with the storage error's own category and lists no failed objects: a `403` exits `4`, and a `5xx` or network error exits `3`. An expired credential or an outage says nothing about the backup.
- A failed verification exits `1`.

### atlas outlook restore

Restore mail from a backup into a Microsoft 365 mailbox.

**Snapshot mode** restores one snapshot:

```bash
atlas outlook restore -s <snapshot-id>
atlas outlook restore -s <snapshot-id> -f Inbox
atlas outlook restore -s <snapshot-id> --message 42
atlas outlook restore -s <snapshot-id> -T target@example.com
atlas outlook restore -s <snapshot-id> --destination "Recovered/2026-03 incident"
```

**Mailbox mode** combines every snapshot for a mailbox, deduplicates them, and restores the result. The newest version of each message wins:

```bash
atlas outlook restore -m user@example.com
atlas outlook restore -m user@example.com -f Inbox
atlas outlook restore -m user@example.com --start-date 2026-01-01
atlas outlook restore -m user@example.com --start-date 2026-01-01 --end-date 2026-06-30
atlas outlook restore -m user@example.com -T other@example.com
atlas outlook restore -m user@example.com -T other@example.com -f Inbox
```

| Option                        | Description                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `-s, --snapshot <id>`         | Restore from a specific snapshot                                                                          |
| `-m, --mailbox <email-or-id>` | Restore from all snapshots for this mailbox                                                               |
| `-T, --target <email>`        | Target mailbox for a cross-mailbox restore (defaults to the source)                                       |
| `-f, --folder <name>`         | Restore only messages from this folder or its subfolders                                                  |
| `--message <ref>`             | Restore one message by `#` from `atlas outlook list -s`. Requires `-s`                                    |
| `--destination <path>`        | Folder to restore under, created if missing (default: `Restore-<timestamp>`)                              |
| `--start-date <YYYY-MM-DD>`   | Include snapshots created on or after this date                                                           |
| `--end-date <YYYY-MM-DD>`     | Include snapshots created on or before this date                                                          |
| `-t, --tenant <id>`           | Override the tenant ID from config                                                                        |
| `--target-profile <name>`     | Tenant profile for the writes. Requires `-T`                                                              |
| `--include-recoverable-items` | Also include hard-deleted and hold-retained mail (excluded by default)                                    |
| `--allow-incomplete`          | Go on without older snapshots that are missing, and exit `2`. See [Missing snapshots](#missing-snapshots) |

The restore takes the mailbox's [owner lease](#run-leases), so it exits `12` while a backup, deletion, quarantine, or another restore of that mailbox runs.

#### Selecting what to restore

- Exactly one of `--snapshot` or `--mailbox` is required. Passing both exits `1` (see [atlas outlook](#atlas-outlook)). `-T` works in either mode.
- `--message` works in snapshot mode only. With `--mailbox` it exits `1` before any storage read or Graph call, because a `#` index counts one snapshot's messages and mailbox mode merges many. An empty or whitespace-only `--message` exits `1` in either mode rather than selecting every message.
- A `--message` reference that names no message exits `7` (`ATLAS_NOT_FOUND`) and names the reference. Atlas checks it after reading the snapshot chain and before it takes the lease, creates a folder, or writes a message, so a mistyped index leaves no empty folder behind.
- Snapshot mode reads the snapshot's whole chain: the target plus every older snapshot of the same mailbox, with the newest version of each message winning. Later snapshots and other mailboxes are excluded. This is the set `atlas outlook verify -s` checks, so a snapshot that verifies restores the same messages. A `--message` index counts the target snapshot's own messages, as `atlas outlook list -s` prints them. A full message ID matches anywhere in the chain.
- `-f` matches on the `folder_id` recorded in the manifest. Older snapshots without that field recover it from their Graph JSON entries. A MIME entry in such a snapshot has no folder to recover, because RFC 822 does not record one, so `-f` skips it and reports the count on stderr. Restore or save without `-f` to include those entries.
- A message deleted from the mailbox before a snapshot is not restored from it. Removals are recorded only by a run that finished every folder without `--folder` or `--exclude-junk`, so a message deleted around a filtered, excluded, or interrupted run, or in a snapshot that predates removal tracking, still comes back. See [Deleted and moved messages](/operations/delta-sync#deleted-and-moved-messages-outlook).

#### Where restored mail lands

- By default each restore writes into a new `Restore-{timestamp}` folder at the top of the mailbox and recreates nested folders beneath it: `Inbox/Projects/2026` restores to `Restore-.../Inbox/Projects/2026`. Cross-mailbox restores keep the source folder names.
- `--destination` replaces the generated root with a folder path relative to the top of the mailbox, with `/` between levels. `Inbox/Projects/2026` then restores to `<destination>/Inbox/Projects/2026`, and the summary names the destination.
- Folder names are matched as Exchange compares them, so case is ignored. Each level of the destination, and each source folder beneath it, is reused when it exists and created when it does not. Hidden folders are never reused.
- A destination inside a well-known folder such as Inbox, Sent Items, or Deleted Items is refused with exit `1` before anything is created, so restored mail never mixes into live mail with no single folder to delete. Well-known folders are recognised by ID, so localized names are covered.
- An empty path, `/`, or a path with an empty level such as `Recovered//2026` is refused with exit `1` before any Graph call. Outlook has no in-place restore, so `/` cannot mean the original folders.
- A folder create that ends with a `503`, a `504`, or a dropped connection is looked up and, when the folder is missing, sent once more. A folder that still cannot be created fails with one error line naming how many messages were not restored, and the restore continues with the next folder.
- A folder whose name contains `/` cannot be addressed. Restore it under the default root.

::: warning A restore does not deduplicate
Restore does not compare against what the target folder already holds. Restoring the same snapshot twice into one destination creates every message twice. The default root avoids this, because each run gets a new folder.
:::

#### Folder names and the source mailbox

Folder names come from the folders each snapshot recorded, newest snapshot first. A folder deleted, moved, or renamed since the backup restores under its original path, and `-f` selects it by that path or by its well-known name such as `inbox`.

Snapshots taken with Atlas 5.2.3 or later record every folder they capture, so restoring or saving them never lists the source mailbox. They work for a user who has left the organisation, lost the Exchange licence, or lives in another tenant (`--target-profile`). Graph is called only for the target mailbox.

The source mailbox is listed only when the manifests fall short:

- **A message's folder is recorded in no snapshot**, as in snapshots written before Atlas 5.2.3. If Graph then answers that the source mailbox does not exist or is unlicensed, the run exits `7` (`ATLAS_NOT_FOUND`) before it writes a message, and the error says how many folders the manifests do not name. A whole-snapshot or mailbox restore stops before it creates any folder; a `--message` restore has already created its restore root. Any other listing failure, such as throttling, ends the run as it is. A folder still unnamed after the listing restores into `Unknown`.
- **`-f` matches no recorded folder.** The live listing is then checked too, for a folder role the backup could not tag. When that listing fails, `-f` exits `7` and lists the recorded folders.

A folder deleted while the restore lists the source mailbox's folders is skipped with a warning, and the restore continues.

#### What a restored message looks like

- Restored messages keep their original received and sent timestamps, appear as received mail rather than drafts, and include all backed-up attachments. Attachments of 3 MiB or more use Graph upload sessions, whose final chunk creates the attachment and is sent once, see [Upload sessions](/operations/reliability#upload-sessions).
- Inline images are uploaded as inline attachments with their content ID, and the body links to them with `cid:`, as in the original message. An image whose upload fails leaves a gap in the body and is reported like any other failed attachment.
- A message or attachment Microsoft Graph refuses as too large (`413`) fails with an error that names the size of the refused request.
- Messages archived as RFC 5322 MIME are parsed at restore time and recreated through Graph's JSON message-create path, because Graph's MIME import always marks the created message as a draft. The restored copy does not carry the original `Received:` chain. For the original bytes, use [`atlas outlook save`](#atlas-outlook-save).
- A meeting response restores as a meeting response with its meeting time and location, where the message states them unambiguously. A meeting request or cancellation restores as an ordinary message, because Microsoft Graph refuses to create those. See [Meeting messages](/security#meeting-messages).
- A message that receives fewer attachments than its snapshot holds is listed as a warning, for example `<message-id>: 1 of 2 attachments restored`. A failed upload is an error and exits `2`. An attachment whose create ended without a clear answer is reported as `outcome unknown, the attachment may exist`: check the message before restoring it again. An attachment of 3 MiB or more is reported this way only when about 30 s of reading the message did not find it; one that is found counts as restored. See [Upload sessions](/operations/reliability#upload-sessions). An attachment whose content the backup did not capture is skipped with a warning only, and an empty attachment is restored with no bytes. See [Attachments without a stored object](#attachments-without-a-stored-object).

#### When a create may have committed

```text
  message error: <object-id>: outcome unknown, the item may exist: the create request ended with HTTP 504 -- GatewayTimeout after Microsoft 365 may have committed it. Check the target before restoring it again
[!] Outcome unknown: 1 message(s) may exist in the target although the restore reported an error. Check the target before restoring them again: https://docs.atlas.wisecom.fi/troubleshooting#restore-writes-are-sent-once
Run incomplete: 1 message error(s) -- exit 2
```

A message create, or an attachment upload, is sent once. One that ended with a `500`, `502`, `504`, a `503` without `Retry-After`, a timeout, or a dropped connection may have landed, so its line is marked `outcome unknown` and the `Outcome unknown:` line counts it. A message Graph refused (`400`, `403`, `404`, `409`, `413`) carries no marker and is not counted. The exit code is `2` either way. Check the marked messages in the restore folder before restoring them again: an Outlook restore does not skip messages already in the target, so restoring the whole snapshot again duplicates every message that landed. See [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once).

#### Stopping an Outlook restore

Ctrl+C stops the restore at once, including a message create or attachment upload parked in a Graph retry or throttle wait. The run prints how many messages it restored and exits `2`. The folder they went into is named when the restore starts.

- A create already sent to Graph finishes, and so does the final chunk of an attachment upload session, so a created message is counted. An earlier chunk of an attachment upload is cut off, which creates nothing. A message stopped before its create was sent is not reported as failed.
- A message created before the stop whose attachments were not all uploaded is reported once as `<message-id>: N attachment(s) not uploaded: the run was interrupted`. Delete it, or restore again into a fresh folder. An attachment whose final upload chunk was in flight runs to its 60 s deadline, and is named on its own if it did not complete cleanly.
- A second Ctrl+C exits at once with status `130`.

#### When Microsoft Graph refuses the restore

A revoked credential or an unlicensed mailbox applies to every message, so the restore stops at the first one with exit `4` and the error's Atlas code (`ATLAS_AUTH_DENIED` or `ATLAS_MAILBOX_NOT_LICENSED`). No further folder, message, or attachment is sent. The summary line still counts the messages restored before it, and they stay in the restore folder. A failure of one message, such as a `400`, fails only that message and the run exits `2`.

A `403` with `ErrorAccessDenied` stops the restore the same way while the mailbox has accepted no write, because the grant is then probably missing. After the restore created its folder or a message, the same `403` fails only the message or attachment it answered. See [Which `403` responses stop a run](/operations/reliability#forbidden-responses).

#### When storage fails during an Outlook restore {#outlook-restore-storage-failure}

```text
[!] Outlook restore stopped after 2 message(s) restored: the backup storage could not be read.
```

The restore ends with exit `3` when storage stops answering, or `4` when it refuses the read. Atlas reads all attachments of a message before it creates the message, so an outage never leaves one in the restore folder without its attachments. A message or attachment that is missing from storage or damaged still fails alone, and the run exits `2`.

An Outlook restore does not skip messages already in the target. To rerun without duplicates, delete the restore folder of the first run and restore again. With `--destination`, delete the messages the first run created there, or choose another folder.

### atlas outlook list

Browse backed-up mail at three levels: mailboxes, snapshots, and messages.

```bash
atlas outlook list                              # all mailboxes with summary stats
atlas outlook list -m user@example.com          # all snapshots for a mailbox
atlas outlook list -s <snapshot-id>             # messages inside a snapshot (first 50)
atlas outlook list -s <snapshot-id> --all       # all messages
atlas outlook list -s <snapshot-id> -S          # reveal email subjects
```

| Option                        | Description                                             |
| ----------------------------- | ------------------------------------------------------- |
| `-m, --mailbox <email-or-id>` | Show snapshots for this mailbox                         |
| `-s, --snapshot <id>`         | Show messages inside this snapshot                      |
| `--all`                       | Show all messages (the default caps at 50)              |
| `-S, --subjects`              | Reveal subjects (hidden by default for data protection) |
| `-t, --tenant <id>`           | Override the tenant ID from config                      |

- **`Type` column.** The mailbox overview shows the purpose (`user`, `shared`, `room`, and so on) from the newest manifest that recorded one, or `--` when none was recorded.
- **`Objects` column.** Counts the messages in a snapshot's chain, the set `verify`, `restore -s`, and `save -s` read, so it drops when a backup records deletions. The overview shows it for the latest snapshot; `list -m` shows it for each snapshot, counting that snapshot and every older one. `restore` and `save` leave Recoverable Items messages out unless you pass `--include-recoverable-items`, and report how many they skipped.
- **Speed.** `list -m` and the overview read each mailbox's [snapshot summary index](/operations/storage-layout#snapshot-summary-index) instead of decrypting every manifest. No manifest is decrypted unless a snapshot has no row yet.
- **`list -s`** shows only the messages recorded by that backup run, not the whole chain that `restore -s` and `save -s` read. Its `#` index is what `--message` resolves against.

### atlas outlook read

Decrypt and display one backed-up message.

```bash
atlas outlook read -s <snapshot-id> --message 34
atlas outlook read -s <snapshot-id> --message 34 --raw
atlas outlook read -s <snapshot-id> --message 34 --raw > message.eml
```

| Option                | Description                                                                |
| --------------------- | -------------------------------------------------------------------------- |
| `-s, --snapshot <id>` | Snapshot that contains the message (required)                              |
| `--message <ref>`     | Message `#` from `atlas outlook list`, or full Graph message ID (required) |
| `--raw`               | Output the stored object verbatim instead of the formatted view            |
| `-t, --tenant <id>`   | Override the tenant ID from config                                         |

- **Lookup.** Like `restore -s`, `read` looks in the snapshot's whole chain. A `#` index counts the snapshot's own messages and decrypts only that manifest. A full message ID also finds a message stored by an older snapshot of the same mailbox. A message the chain records as deleted is not found, and a reference that names no message exits `7` (`ATLAS_NOT_FOUND`).
- **`--raw` on MIME.** Current snapshots store RFC 5322 MIME, which `--raw` writes to stdout as the decrypted bytes, with no banner, colour, or added newline. Redirected output is a valid `.eml` file with its original `Received:` chain, `Authentication-Results`, and any S/MIME payload intact. Use it to hand a message to an investigator or to check a DKIM signature.
- **`--raw` on legacy JSON.** An entry stored as Graph JSON prints as JSON with two-space indentation. The manifest entry's `payload_format` field tells the formats apart: `"mime"` means original bytes, and a missing field means legacy JSON.
- **Formatted view.** The same for both formats: subject, from, to, cc, date, a separator, and the decoded `text/plain` body, falling back to the HTML part converted to text. Attachment name, MIME type, and size are listed below the body, including attachments embedded in archived MIME.

### atlas outlook save

Export backed-up mail as standard `.eml` files (RFC 5322) in a zip archive, without touching the mailbox.

**Snapshot mode:**

```bash
atlas outlook save -s <snapshot-id>
atlas outlook save -s <snapshot-id> -f Inbox
atlas outlook save -s <snapshot-id> --message 42
atlas outlook save -s <snapshot-id> --output ~/Downloads/backup.zip
atlas outlook save -s <snapshot-id> --skip-verify
```

**Mailbox mode:**

```bash
atlas outlook save -m user@example.com
atlas outlook save -m user@example.com -f Inbox
atlas outlook save -m user@example.com --start-date 2026-01-01
atlas outlook save -m user@example.com --start-date 2026-01-01 --end-date 2026-06-30
```

| Option                        | Description                                                                                               |
| ----------------------------- | --------------------------------------------------------------------------------------------------------- |
| `-s, --snapshot <id>`         | Save from a specific snapshot                                                                             |
| `-m, --mailbox <email-or-id>` | Save from all snapshots for this mailbox                                                                  |
| `-f, --folder <name>`         | Save only messages from this folder or its subfolders                                                     |
| `--message <ref>`             | Save one message by `#` from `atlas outlook list -s`. Requires `-s`                                       |
| `--start-date <YYYY-MM-DD>`   | Include snapshots created on or after this date                                                           |
| `--end-date <YYYY-MM-DD>`     | Include snapshots created on or before this date                                                          |
| `--output <path>`             | Output file path (default: `Restore-<timestamp>.zip`)                                                     |
| `--output-mode <octal>`       | Permissions of the archive, such as `640` (default: `600`, owner only)                                    |
| `--skip-verify`               | Skip SHA-256 integrity checks (faster on low-power systems)                                               |
| `-y, --yes`                   | Overwrite an existing output file without asking                                                          |
| `-t, --tenant <id>`           | Override the tenant ID from config                                                                        |
| `--include-recoverable-items` | Also include hard-deleted and hold-retained mail (excluded by default)                                    |
| `--allow-incomplete`          | Go on without older snapshots that are missing, and exit `2`. See [Missing snapshots](#missing-snapshots) |

The archive mirrors the Outlook folder hierarchy:

```text
Restore-2026-03-10T14-30-00.zip
  Inbox/
    2026-03-10_143022_Meeting-with-client.eml
    2026-03-10_090115_Weekly-report.eml
  Sent Items/
    2026-03-09_161200_Re-Project-update.eml
  Archive/
    2026-01-15_080000_Old-thread.eml
```

- **Fidelity.** MIME messages are written **byte for byte** from the stored object, so the exported file is the message Exchange received. Legacy JSON entries are rebuilt into `.eml` at export time. Attachments are embedded as MIME parts in both cases. A mailbox backed up before v4 and kept incremental holds both formats, and `save` writes an `.eml` for each.
- **Verification.** Every message and attachment is SHA-256 verified after decryption unless `--skip-verify` is set. A message that is missing from storage or damaged is left out and listed. A legacy attachment that is missing or damaged, or whose content the backup did not capture, is left out of its `.eml` and listed as an integrity failure naming the message and attachment (`message:<message-id> attachment:<attachment-id>`). The run exits `2`. An empty attachment is written as an empty MIME part. See [Attachments without a stored object](#attachments-without-a-stored-object).
- **Scope flags.** With both `-s` and `-m`, the named snapshot is exported and `-m` is ignored with a warning. `--message` needs `-s`; with `-m` alone it exits `1` before any storage read or Graph call. An empty or whitespace-only `--message` exits `1`. A reference that names no message exits `7` before the archive is opened, so no zip file is written, and a stream destination is destroyed rather than left open.
- **Folder and file names.** Archive folders are named the way [`restore`](#atlas-outlook-restore) names folders: from what the snapshots recorded first, then from the live mailbox. A snapshot taken with Atlas 5.2.3 or later saves without the source mailbox, so a departed user's backup can still be exported. File names use `YYYY-MM-DD_HHmmss_Sanitized-subject.eml`, with the time taken from `receivedDateTime`, so they sort chronologically. Duplicate names within a folder get numeric suffixes (`_1`, `_2`).
- **Existing output.** If the output file exists, Atlas asks `Overwrite? [Y/n]`. `-y` overwrites without asking. With stdin at EOF the prompt gets no answer, so `save` exits `1` and leaves the file untouched. A scheduled export to a fixed path needs `-y`.
- **Ctrl+C** stops the export and exits `2`. The archive holds the messages written before the stop. A stop during the Graph folder listing, before any message is written, leaves no archive. A second Ctrl+C exits at once with status `130`.

::: warning Exported files on Windows are marked as internet-sourced
On Windows, Atlas stamps the archive with Mark-of-the-Web: a `Zone.Identifier` stream carrying `ZoneId=3`. Atlas does not vet tenant content, so the export keeps the protection the file would have had from a browser or mail attachment, and Office opens recovered documents in Protected View with macros blocked. Windows Explorer and WinRAR copy the mark to every extracted file. Once you have decided the content is trustworthy, clear it:

```powershell
Get-ChildItem -Recurse .\Restore-2026-03-10 | Unblock-File
```

macOS and Linux write nothing, since they have no equivalent. If the target filesystem cannot store alternate data streams, such as FAT32 or exFAT media or an SMB share on a non-NTFS server, the export still succeeds and logs a warning.
:::

### atlas outlook delete

Delete one mailbox's backed-up mail, or its newest snapshot, behind a confirmation prompt.

```bash
atlas outlook delete -m user@example.com        # all data and manifests for a mailbox
atlas outlook delete -s <snapshot-id>           # newest snapshot manifest (data retained)
atlas outlook delete -m user@example.com -y     # skip the confirmation prompt
```

| Option                        | Description                                                           |
| ----------------------------- | --------------------------------------------------------------------- |
| `-m, --mailbox <email-or-id>` | Delete all data, attachments, and manifests for a mailbox             |
| `-s, --snapshot <id>`         | Delete the mailbox's newest snapshot manifest (data objects retained) |
| `-y, --yes`                   | Skip the confirmation prompt                                          |
| `-t, --tenant <id>`           | Override the tenant ID from config                                    |

This covers mail only. For a tenant-wide purge, use [`atlas delete`](#atlas-delete). `atlas outlook delete --purge` no longer exists.

- **Order.** `--mailbox` deletes the snapshot pointers first, then manifests, then data objects. An interrupted delete leaves orphan objects, which are harmless, rather than manifests that point at missing data. Repeat the command to remove them. `--snapshot` removes only the manifest, because other snapshots may reference the same objects. Deletes run in batches, see [Bulk deletes](/self-hosting/storage#bulk-deletes).
- **Lease.** Every workload's `delete` and `quarantine` takes the [owner lease](#run-leases), so it exits `12` while a backup of the same owner runs, and a backup exits `12` while the deletion runs.
- **`--mailbox`** also removes the mailbox's delta cursor (`_meta/outlook-cursors/`) and the Atlas 6 replication status records of the deleted snapshots. Records under `_meta/replication/` that belong to a OneDrive snapshot of the same user stay; [Legacy Atlas 6 objects](/operations/replication#legacy-atlas-6-objects) shows how to remove them. The next backup is a full backup, also when Object Lock kept some snapshots or the command was interrupted, see [After deleting an owner](/operations/delta-sync#after-an-owner-delete).
- **Leftover snapshot pointers.** A `--mailbox` delete that an earlier release did not finish can leave pointers under `_meta/outlook-manifests/snapshots/` after their manifests are gone. Repeating the delete removes those it can still tie to the mailbox. A pointer's key names only the snapshot and its content is encrypted, so Atlas leaves the others in place and logs a warning with their number and up to 10 keys. They can belong to any mailbox of the tenant. Each holds only the encrypted key of a manifest that no longer exists, so you can remove it with your S3 client, all versions included.
- **`--snapshot` accepts only the newest snapshot.** Each snapshot stores only its own run's changes and every newer one is built on the chain before it, so deleting an older one would drop the messages it recorded from every later snapshot and bring back the ones it recorded as deleted. Atlas refuses that with `SnapshotNotNewestError` (`ATLAS_SNAPSHOT_NOT_NEWEST`, exit `11`) and deletes nothing. Delete the newer snapshots first, newest first, or the whole mailbox with `--mailbox`.
- **A damaged manifest blocks `--snapshot`.** If a manifest of the mailbox cannot be read, the order cannot be checked: the delete exits `9` and names it. Move it aside with [`atlas outlook quarantine`](#atlas-outlook-quarantine) and retry.
- **After `--snapshot`.** The delta cursor, which points past the deleted run, and the snapshot's row in the [summary index](/operations/storage-layout#snapshot-summary-index) are removed too. The next backup resumes from the sync checkpoints in the remaining newest snapshot and captures again every change the deleted snapshot held. A cursor left behind anyway, for example by an interrupted delete, is resumed only while the snapshot it was saved with is still the newest readable one; otherwise every folder is read in full.
- **Erasure.** Every delete removes the object together with all of its noncurrent versions, so a deletion that reports success has erased the data. A plain delete in a versioned bucket would only write a delete marker.
- **Object Lock.** Objects under retention are reported as retained, separately from failures, and the command exits `1`. "Retained" means the backend cited Object Lock as the reason; those objects become deletable when retention expires. Other failures, such as an IAM denial or an unreachable endpoint, are reported as failures because they will not clear on their own. See [Erasure](/security#erasure).

### atlas outlook status

Check whether a mailbox backup is current, without running a backup.

```bash
atlas outlook status -m user@example.com
atlas outlook status -m user@example.com -t <tenant-id>
```

| Option                        | Description                        |
| ----------------------------- | ---------------------------------- |
| `-m, --mailbox <email-or-id>` | Mailbox to check (required)        |
| `-t, --tenant <id>`           | Override the tenant ID from config |

```text
╭────────────────╮
│  Atlas Status  │
╰────────────────╯
Tenant:  <tenant-id>
Mailbox: user@example.com
[*] Last backup: 2026-03-18 14:30 (snap-abc123)

Folder      Status           Pending
----------  ---------------  -------
Inbox       up-to-date             0
Sent Items  3 change(s)            3
Projects    250+ change(s)      250+
Archive     never backed up        -

[*] Overall: 253+ pending change(s), 1 folder(s) never backed up across 4 folder(s)
```

- The command replays the saved delta links from the latest manifest against Graph to count pending changes.
- The pending count is exact up to 5 delta pages of 50 messages per folder. Delta pages carry message bodies, so counting further would download what the next backup downloads anyway. A folder with more changes shows the count it reached followed by `+`, and the SDK sets `pendingCapped`. A folder whose first 5 pages hold no change shows `not fully checked` and `0+`, and is not reported as up to date.
- When Microsoft Graph rejects a stored link as expired (`syncStateNotFound`, `syncStateInvalid`, or `resyncRequired`), the folder shows `checkpoint expired, full re-read pending` and never counts as up to date, and the SDK sets `checkpointExpired`. The next backup reads the folder in full, so `Pending` counts every message in it, up to the same page cap. Messages deleted since the last backup can be missing from that count.
- A Graph permission or authentication failure (`401`, `403`, or an unlicensed mailbox) stops the command with exit `4` and `ATLAS_AUTH_DENIED` or `ATLAS_MAILBOX_NOT_LICENSED`, as for `backup`. Any other failure, such as a throttle that outlasted the retries, marks that folder `peek failed` with the error class and message, and the mailbox is reported as not up to date.
- A folder marked `peek failed` makes the command exit non-zero, so a monitoring job that runs `status` does not read an unchecked mailbox as healthy. The exit is `3` when every failed folder ended in `ThrottledError` or `GraphUnavailableError` after the retry budget, which means Microsoft Graph was throttling or unavailable and a later run can succeed. Any other failure exits `2`. A damaged snapshot manifest keeps its exit `9`. When every folder was checked, the exit is `0` whether or not changes are pending.

### atlas outlook mailboxes

List the tenant's mailboxes live from Microsoft Graph, not from the backup catalog.

```bash
atlas outlook mailboxes
atlas outlook mailboxes --licensed-only
atlas outlook mailboxes -t <tenant-id>
```

| Option              | Description                                                                            |
| ------------------- | -------------------------------------------------------------------------------------- |
| `--licensed-only`   | Show only mailboxes with an active Exchange Online license (excludes shared mailboxes) |
| `-t, --tenant <id>` | Override the tenant ID from config                                                     |

- The output shows each mailbox's Entra object ID (the value to pass to `-m`), email address, display name, Exchange Online license status, account status, mailbox type, and creation date.
- Mailbox size requires the `Reports.Read.All` Graph permission. Without it, the Size column is omitted without an error.
- The `Type` column shows `mailboxSettings.userPurpose` (`user`, `shared`, `room`, `equipment`, and so on). To keep discovery fast, Atlas resolves it only for unlicensed mailboxes, and `--` means it was not resolved. `--licensed-only` excludes shared mailboxes, which are usually unlicensed.

::: warning An In-Place Archive is not backed up
The `Archive` column comes from the same `Reports.Read.All` report and shows whether a mailbox has an **In-Place Archive** (Online Archive). Graph cannot read archive mailboxes, so that content is outside backup scope, and the command prints a warning naming each affected mailbox. `--` means **unknown**, not "no archive": the permission is missing or the report left out the column. This is not the `Archive` folder used by Outlook's Archive button, which lives in the primary mailbox and is backed up normally. See [In-Place Archive is out of scope](../security.md#in-place-archive-is-out-of-scope).
:::

### atlas outlook quarantine

Move an unreadable Outlook manifest aside, so `list`, `status`, and `backup` stop reporting it and `restore`, `save`, `verify`, and `read` work again for the mailbox.

```bash
atlas outlook quarantine --key manifests/<owner-id>/<snapshot-id>.json
```

| Option                | Description                                              |
| --------------------- | -------------------------------------------------------- |
| `--key <storage-key>` | Manifest key a command reported as unreadable (required) |
| `-t, --tenant <id>`   | Override the tenant ID from config                       |

See [Damaged manifests and version indexes](#damaged-manifests-and-version-indexes).

## atlas delete

Delete everything Atlas stored for a tenant, across every workload.

```bash
atlas delete --purge        # delete everything in the tenant bucket
atlas delete --purge -y     # skip the typed confirmation
```

| Option              | Description                                                                                                                  |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `--purge`           | Delete all data, manifests, and encryption keys. Irreversible.                                                               |
| `-y, --yes`         | Skip the typed confirmation, for scheduled and scripted runs                                                                 |
| `-t, --tenant <id>` | Override the tenant ID from config. The confirmation checks against this ID, and the purge targets that tenant's own bucket. |

::: danger A purge is irreversible
The purge sweeps the whole bucket rather than a fixed list of prefixes: Outlook, Contacts, Calendar, OneDrive, SharePoint, Teams, the identity registry, and any tree a later release adds. The encrypted data key at `_meta/dek.enc` is deleted last, and only once nothing else survives, so no ciphertext is left that can be neither restored nor confirmed erased. All data for the tenant becomes permanently inaccessible.
:::

- `atlas delete` without `--purge` exits non-zero and deletes nothing. For scoped deletes, use `atlas outlook delete`, `atlas contacts delete`, `atlas calendar delete`, `atlas onedrive delete`, `atlas sharepoint delete`, or `atlas teams delete`.
- Interactively, the purge asks you to type the tenant ID and aborts on any other input. Input that ends before a line is typed fails with exit `1`. Typing the ID catches a purge aimed at the wrong tenant; scoped deletes keep a single-keypress `y/n` prompt, so that `-y` is not needed everywhere.

  ```text
  [!] This will delete ALL data for tenant <tenant-id> across Outlook, Contacts, Calendar, OneDrive and SharePoint (data, manifests, encryption keys)
  Type the tenant ID to confirm:
  ```

- The purge is refused under `ATLAS_S3_BUCKET` set for another tenant.
- The purge takes the [tenant lease](#run-leases) after the confirmation and before its first write. It exits `12` when any owner of the tenant has a live lease, or when a backup, restore, deletion, or quarantine starts while it runs. A refusal writes nothing and removes its own lease. The confirmation comes first, so a purge that is going to be refused still asks for the tenant ID.
- Objects under Object Lock retention stay until retention ends and are reported as retained. See [Erasure](/security#erasure).
- The purge streams the version listing and deletes up to 1,000 versions per `DeleteObjects` request, 4 requests at a time, so it holds about 6,000 version entries whatever the bucket size. Owner deletes work the same way. A backend without `DeleteObjects` falls back to one delete per version. See [Bulk deletes](/self-hosting/storage#bulk-deletes).

## Missing snapshots

An Outlook, OneDrive, or SharePoint snapshot holds one run's changes and records which snapshot it was built on. When the manifest of an older snapshot is gone, for example because a lifecycle rule expired it, `restore`, `save`, and `verify` refuse every snapshot built on it. They name the missing snapshot and exit `9`. So does `outlook read` with a full message ID. An `outlook restore -m` or `save -m` checks the snapshots in its date range.

```bash
atlas onedrive restore -o user@example.com -s <snapshot-id> --allow-incomplete
```

- **`--allow-incomplete`** restores or saves what the remaining snapshots hold. It names each missing snapshot, says that the result is incomplete, and exits `2`. Items only the missing snapshot recorded are left out. Items it recorded as deleted or changed come back in an older state. A damaged manifest is still refused.
- **The next backup closes the gap.** It reads everything in full, warns why, and writes a snapshot that needs no older one. A run limited with `--folder`, or one that leaves out Junk Email or Recoverable Items that earlier runs captured, cannot do that. It warns, and the snapshot it writes is still refused.
- **Older snapshots cannot be checked.** Atlas 7.6.1 and earlier did not record what a snapshot was built on. Those snapshots restore as before with the same exit codes, and `verify` prints one line saying that they were not checked for missing ones. A `backup --full` writes a snapshot that can be checked.

See [A missing older snapshot](/troubleshooting#an-older-snapshot-is-missing) for causes and recovery.

## Damaged manifests and version indexes

Move one damaged snapshot manifest, Teams snapshot index, or OneDrive or SharePoint version index out of the way, so later runs stop reporting it.

```bash
atlas onedrive status -o user@example.com          # names the damaged key, exits 9
atlas onedrive quarantine --key onedrive/manifests/<owner-id>/od-snap-1735689600000-a1b2c3.json
atlas onedrive backup -o user@example.com --full   # re-establish a complete newest snapshot
```

| Command                       | Accepts                                                    |
| ----------------------------- | ---------------------------------------------------------- |
| `atlas outlook quarantine`    | `manifests/{owner_id}/{snapshot_id}.json`                  |
| `atlas onedrive quarantine`   | `onedrive/manifests/...` and `onedrive/index/...` keys     |
| `atlas sharepoint quarantine` | `sharepoint/manifests/...` and `sharepoint/index/...` keys |
| `atlas contacts quarantine`   | `contacts/manifests/{owner_id}/{snapshot_id}.json`         |
| `atlas calendar quarantine`   | `calendar/manifests/{owner_id}/{snapshot_id}.json`         |
| `atlas teams quarantine`      | `teams/manifests/{team_id}/{snapshot_id}.json`             |

| Option                | Description                                             |
| --------------------- | ------------------------------------------------------- |
| `--key <storage-key>` | Storage key a command reported as unreadable (required) |
| `-t, --tenant <id>`   | Override the tenant ID from config                      |

A manifest or version index is damaged when it exists but fails AES-256-GCM authentication, is not JSON, lacks the fields every such object carries, or names another owner or snapshot than its key. `status`, the listings, and every backup that reads it skip it, finish, print each key with the matching `quarantine` command, and exit `9`. Restores refuse only where skipping would change the answer. [Troubleshooting](../troubleshooting.md#damaged-manifests-and-version-indexes) has the per-command table and the recovery steps.

::: tip Schedule `verify` to find damage at rest
For Outlook, OneDrive, SharePoint, Contacts, and Calendar, `status`, `list -m`, `list-snapshots`, and `stats` answer from the owner's [snapshot summary index](/operations/storage-layout#snapshot-summary-index). Outlook `list` and the logical bytes of `stats storage` read the same index. They decrypt only manifests the index has no row for, plus the newest one for `status` and the Calendar and Contacts `stats`, so an older manifest damaged after its row was written is not named by them. `verify` decrypts every manifest in the chain it checks.
:::

**What quarantine refuses:**

| Situation                                                                                                                               | Result                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| Nothing is stored at the key                                                                                                            | Exit `7`                                                                                |
| The object reads cleanly                                                                                                                | Exit `7`, with `reads cleanly` in the message, so a typo never hides a healthy snapshot |
| The key is outside the workload's manifest or version index layout, has an empty, `.`, or `..` segment, or spells the owner another way | Exit `1`, before the tenant is opened                                                   |
| An object written by a newer Atlas format                                                                                               | Refused; it is intact. Upgrade Atlas                                                    |

**What the move does:**

- It copies the bytes unchanged to `_quarantine/{key}`, reads the copy back, and removes the original only when the two match. If an earlier quarantined copy of the same key exists, the new copy gets a millisecond suffix instead of overwriting it.
- The ciphertext stays bound to its original key, so the copy does not decrypt where it sits. To try it again, copy it back to the original key.
- Object Lock is respected. In a versioned bucket, removing the original writes a delete marker and the retained version stays, recoverable by version ID until retention ends. A backend that refuses the removal exits `8` (`ATLAS_OBJECT_LOCK_RETAINED`): the quarantined copy exists, the original stays in place, and commands keep naming it until retention allows the removal.

**What you lose, and what to run next:**

| Quarantined object                   | Effect                                                                                                                                                                         | Follow-up                                                                                                                          |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Outlook manifest                     | Later snapshots are built on it, so restoring them is refused with exit `9`. Later snapshots written by 7.6.1 or earlier restore without that run's changes. The command warns | The next backup reads in full by itself when the later snapshots record what they were built on. Otherwise run one `backup --full` |
| OneDrive or SharePoint manifest      | Same as Outlook                                                                                                                                                                | Same as Outlook. If the newest was quarantined, the next backup always reads in full by itself and warns                           |
| Contacts or Calendar manifest        | Only that snapshot is lost; each snapshot is complete on its own. The mailbox's delta cursor is removed too                                                                    | None. The next backup reads every folder or calendar in full                                                                       |
| Teams snapshot index                 | The next backup compares against the newest readable index. A channel whose cursor pointed at the quarantined index's shard is read in full                                    | None. Channels unchanged since the older index resume                                                                              |
| OneDrive or SharePoint version index | That run's versions leave `list-versions`, and `restore-version --before` can then pick an older version of those files. The command warns                                     | Check `list-versions` before a rollback                                                                                            |

A drive delta cursor written before Atlas 7.0 records no snapshot. Until a 7.0 or later backup has run for that owner or site, run `backup --full` after any quarantine. A damaged Teams channel cursor is not quarantined: `status` names it in a warning, and the next backup reads that channel in full and rewrites the cursor.

## atlas contacts

Back up, restore, list, read, verify, export, check, and delete personal Outlook contacts per mailbox. Contacts are stored under the `contacts/` prefix of the tenant bucket (see [Contacts backup](/contacts-backup)).

```bash
atlas contacts backup -m user@example.com
atlas contacts backup -m user@example.com --full
atlas contacts restore -m user@example.com -s ct-snap-1735689600000-a1b2c3
atlas contacts restore -m user@example.com -s ct-snap-123 --target other@example.com
atlas contacts restore -m user@example.com -s ct-snap-123 --contact <contact-id>
atlas contacts list -m user@example.com
atlas contacts list -m user@example.com -s ct-snap-123
atlas contacts list -m user@example.com -s ct-snap-123 --all -N
atlas contacts read -m user@example.com -s ct-snap-123 --contact <contact-id>
atlas contacts read -m user@example.com -s ct-snap-123 --contact <contact-id> --json
atlas contacts verify -m user@example.com -s ct-snap-123
atlas contacts verify -m user@example.com -s ct-snap-123 --fast
atlas contacts save -m <object-id> -s ct-snap-123 --output contacts.zip
atlas contacts status -m user@example.com
atlas contacts delete -m user@example.com
atlas contacts delete -m user@example.com -s ct-snap-123
atlas contacts prune -m user@example.com --before 365d -y
atlas contacts quarantine --key contacts/manifests/<mailbox-id>/<snapshot-id>.json
```

| Option                                                             | Commands                                                        | Description                                                                                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `-m, --mailbox <email or id>`                                      | all except quarantine                                           | Mailbox by email or Entra object ID (required)                                                                                       |
| `-s, --snapshot <id>`                                              | restore, read, verify, save (required); list, delete (optional) | Snapshot identifier. On `list` it lists that snapshot's entries, on `delete` it removes one snapshot instead of every backup         |
| `-T, --target <email or id>`                                       | restore                                                         | Target mailbox, defaults to the source mailbox                                                                                       |
| `--contact <id>`                                                   | restore; read (required)                                        | Contact ID from `list -s`. On `restore`, restore only this contact. Repeatable on `restore`                                          |
| `-N, --names`                                                      | list                                                            | With `-s`, reveal contact names and folder paths (hidden by default for data protection)                                             |
| `--all`                                                            | list                                                            | With `-s`, show every contact (the default caps at 50)                                                                               |
| `--json`                                                           | read                                                            | Print the stored record as JSON instead of the formatted view                                                                        |
| `--full`                                                           | backup                                                          | Ignore saved sync checkpoints, read every contact, and write a snapshot even when nothing changed                                    |
| `--retention-days <n>`, `--lock-mode <mode>`, `--extend-retention` | backup                                                          | Object Lock, as for `atlas outlook backup`. `--lock-mode` and `--extend-retention` require `--retention-days`                        |
| `--fast`                                                           | verify                                                          | Existence-only checks, no download or decrypt                                                                                        |
| `--output <path>`                                                  | save                                                            | Zip file to write. Default `<workload>-<snapshot-id>-<timestamp>.zip` in the current directory                                       |
| `--output-mode <octal>`                                            | save                                                            | Permissions of the archive, such as `640`. Default `600`, owner only. See [exports](/security#exports-leave-the-encryption-boundary) |
| `-y, --yes`                                                        | delete, prune, save                                             | Skip the confirmation prompt, or on `save` overwrite an existing output file without asking                                          |
| `--before <date-or-age>`, `--dry-run`                              | prune                                                           | See [atlas &lt;workload&gt; prune](#atlas-workload-prune)                                                                            |
| `-t, --tenant <id>`                                                | all                                                             | Tenant identifier (defaults to config)                                                                                               |
| `--target-profile <name>`                                          | restore                                                         | Tenant profile for the writes. Requires `-T`                                                                                         |
| `--key <storage-key>`                                              | quarantine (required)                                           | Storage key a command reported as unreadable. See [Damaged manifests](#damaged-manifests-and-version-indexes)                        |

- **Complete snapshots.** Each snapshot manifest is complete, so `restore` and `verify` read one manifest and no chain.
- **Restore never overwrites or deletes.** It tags each contact it creates with its source contact id, and skips an entry the target folder already holds as the original contact or as a tagged copy, counting it in `contacts_skipped`. Same-name contacts are restored separately, and a rerun creates nothing. Folders map by display-name path, compared without case. See [Contacts backup](/contacts-backup#restore).
- **`list -s`** reads that one snapshot's manifest and prints each contact's ID on its own line, with its folder, name, and whether a photo is stored on the line below. The ID is printed whole whatever the terminal width, and it is the ID `restore --contact` and `read --contact` take. Folder paths and names are user-chosen labels, so both are hidden unless you pass `-N`; hidden, the line shows `HIDDEN` and the photo marker. Without `-s`, `list` shows the mailbox's snapshots as before.
- **`read`** decrypts one contact and prints its name, folder, company, email addresses, phone numbers, birthday, whether a photo is stored, and personal notes. `--json` prints the stored record instead: `snapshot_id`, `contact_id`, `folder_id`, `folder_path`, `display_name`, `has_photo`, and `contact` as Microsoft Graph returned it. Log lines go to stderr under `--json`, so stdout holds only the JSON. `read` does not write the photo; use `save`, or `readContactPhoto` in the [SDK](/reference/sdk#reading-stored-items).
- **`list -s` and `read` read storage only.** They take no owner lease and make no Microsoft Graph call beyond the mailbox lookup when `-m` is an address, which goes through Graph as for `list` and `verify` (see [Identifiers](#identifiers)). With `-m` as an object ID they make none at all. A snapshot the mailbox does not have, including one of another mailbox, or a contact the snapshot does not hold, exits `7` (`ATLAS_NOT_FOUND`). A damaged manifest or contact exits `9` and names its key.
- **`--contact`** restores the listed contacts and creates only the folders that hold one, with their parents. An ID the snapshot does not hold is named and exits `2` while the others restore. When none matches, the command stops with `ATLAS_NOT_FOUND` (exit `7`) before any Graph request. See [Restore selected contacts](/contacts-backup#restore-selected-contacts).
- **A target folder that cannot be listed** after retries fails each of its contacts with the listing error and is not listed again in the run. Other folders restore, exit `2`.
- **Ctrl+C** lets a contact, folder, or photo write already sent finish, counts it, then stops with exit `2`. A second Ctrl+C exits `130` at once.
- **`verify`** exits `1` when a check fails and `2` when interrupted. It lists each failed object with its reason, and a storage that is down stops the run, as for [`atlas outlook verify`](#atlas-outlook-verify).
- **`save`** writes one snapshot as a zip of vCard 3.0 files, one per contact with its photo embedded, plus each contact's stored JSON and photo file. It reads storage only and makes no Graph calls; pass `-m` as an object ID to skip the mailbox lookup too. A contact or photo that cannot be read is listed and named under `left_out` in the archive's `contacts.json`, and the run exits `2`. Ctrl+C stops after the current contact, still writes the archive with `"complete": false`, and exits `2`. See [Contacts backup](/contacts-backup#save) for the layout.
- **`delete -s`** removes the snapshot's manifest and the mailbox's delta cursor. The other snapshots stay whole, and the next backup reads every folder in full, so it captures again every change the deleted snapshot held. `delete -m` removes the cursor with the rest of the mailbox's data. A cursor left behind is resumed only while the snapshot it was saved with is still the newest readable one.

### atlas contacts status

Check whether a mailbox's contacts backup is current, without running a backup.

```bash
atlas contacts status -m user@example.com
atlas contacts status -m user@example.com -t <tenant-id>
```

| Option                        | Description                        |
| ----------------------------- | ---------------------------------- |
| `-m, --mailbox <email-or-id>` | Mailbox to check (required)        |
| `-t, --tenant <id>`           | Override the tenant ID from config |

```text
╭───────────────────────────╮
│  Atlas · Contacts Status  │
╰───────────────────────────╯
Tenant:  <tenant-id>
Mailbox: user@example.com
[*] Last backup: 2026-03-18 14:30 (ct-snap-1773844200000-a1b2c3)

Folder            Status       Pending
----------------  -----------  -------
Contacts          up-to-date   0
Suppliers/Europe  4 change(s)  4

[*] Overall: 4 pending change(s) across 2 folder(s)
```

- The command reads each contact folder's delta from the link the next backup resumes, with the same Microsoft Graph call the backup makes, and drops the link Graph returns. It writes no cursor, snapshot, or lease, so the next backup still picks up every change it counted.
- `Pending` counts the items the folder's delta reports: contacts created or changed plus contacts deleted. That measures what the next backup reads, not what it stores. A contact created and then deleted since the last backup counts once and leaves the snapshot unchanged. A folder with no saved link, because the mailbox was never backed up, the folder is new, or the saved cursor no longer matches the newest readable snapshot, shows `never backed up` and is read in full by the next backup.
- The read stops after 5 delta pages per folder, the cap [`atlas outlook status`](#atlas-outlook-status) uses, so a large backlog costs a few requests rather than a full download. A folder with more changes shows the count it reached followed by `+`, and the SDK sets `pendingCapped`. A folder whose first 5 pages hold no change shows `not fully checked` and `0+`, and is not reported as up to date.
- When Microsoft Graph rejects a stored link as expired (`syncStateNotFound`, `syncStateInvalid`, or `resyncRequired`), the folder shows `checkpoint expired, full re-read pending` and never counts as up to date, and the SDK sets `checkpointExpired`. The next backup re-reads the folder in full, so `Pending` counts every contact in it, up to the same page cap.
- Failures and exit codes are those of [`atlas outlook status`](#atlas-outlook-status): `4` when Graph refuses the peek (`401`, `403`, or an unlicensed mailbox), `3` when every folder marked `peek failed` was throttled or found Graph unavailable after the retry budget, `2` for any other failed folder, `9` for a damaged snapshot manifest, and `0` when every folder was checked, changes pending or not.

## atlas calendar

Back up, restore, list, read, verify, export, check, and delete Outlook calendars per mailbox. Calendars are stored under the `calendar/` prefix of the tenant bucket (see [Calendar backup](/calendar-backup)).

```bash
atlas calendar backup -m user@example.com
atlas calendar backup -m user@example.com --full
atlas calendar restore -m user@example.com -s cal-snap-1735689600000-a1b2c3
atlas calendar restore -m user@example.com -s cal-snap-123 --target other@example.com
atlas calendar restore -m user@example.com -s cal-snap-123 --event <event-id>
atlas calendar list -m user@example.com
atlas calendar list -m user@example.com -s cal-snap-123
atlas calendar list -m user@example.com -s cal-snap-123 --all -S
atlas calendar read -m user@example.com -s cal-snap-123 --event <event-id>
atlas calendar read -m user@example.com -s cal-snap-123 --event <event-id> --json
atlas calendar verify -m user@example.com -s cal-snap-123
atlas calendar verify -m user@example.com -s cal-snap-123 --fast
atlas calendar save -m <object-id> -s cal-snap-123 --output calendar.zip
atlas calendar status -m user@example.com
atlas calendar delete -m user@example.com
atlas calendar delete -m user@example.com -s cal-snap-123
atlas calendar prune -m user@example.com --before 365d -y
atlas calendar quarantine --key calendar/manifests/<mailbox-id>/<snapshot-id>.json
```

| Option                                                             | Commands                                                        | Description                                                                                                                          |
| ------------------------------------------------------------------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `-m, --mailbox <email or id>`                                      | all except quarantine                                           | Mailbox by email or Entra object ID (required)                                                                                       |
| `-s, --snapshot <id>`                                              | restore, read, verify, save (required); list, delete (optional) | Snapshot identifier. On `list` it lists that snapshot's entries, on `delete` it removes one snapshot instead of every backup         |
| `-T, --target <email or id>`                                       | restore                                                         | Target mailbox, defaults to the source mailbox                                                                                       |
| `--event <id>`                                                     | restore; read (required)                                        | Event ID from `list -s`. On `restore`, restore only this event. Repeatable on `restore`                                              |
| `-S, --subjects`                                                   | list                                                            | With `-s`, reveal event subjects and calendar names (hidden by default for data protection)                                          |
| `--all`                                                            | list                                                            | With `-s`, show every event (the default caps at 50)                                                                                 |
| `--json`                                                           | read                                                            | Print the stored record as JSON instead of the formatted view                                                                        |
| `--full`                                                           | backup                                                          | Ignore saved sync checkpoints, read every calendar, and write a snapshot even when nothing changed                                   |
| `--retention-days <n>`, `--lock-mode <mode>`, `--extend-retention` | backup                                                          | Object Lock, as for `atlas outlook backup`. `--lock-mode` and `--extend-retention` require `--retention-days`                        |
| `--fast`                                                           | verify                                                          | Existence-only checks, no download or decrypt                                                                                        |
| `--output <path>`                                                  | save                                                            | Zip file to write. Default `<workload>-<snapshot-id>-<timestamp>.zip` in the current directory                                       |
| `--output-mode <octal>`                                            | save                                                            | Permissions of the archive, such as `640`. Default `600`, owner only. See [exports](/security#exports-leave-the-encryption-boundary) |
| `-y, --yes`                                                        | delete, prune, save                                             | Skip the confirmation prompt, or on `save` overwrite an existing output file without asking                                          |
| `--before <date-or-age>`, `--dry-run`                              | prune                                                           | See [atlas &lt;workload&gt; prune](#atlas-workload-prune)                                                                            |
| `-t, --tenant <id>`                                                | all                                                             | Tenant identifier (defaults to config)                                                                                               |
| `--target-profile <name>`                                          | restore                                                         | Tenant profile for the writes. Requires `-T`                                                                                         |
| `--key <storage-key>`                                              | quarantine (required)                                           | Storage key a command reported as unreadable. See [Damaged manifests](#damaged-manifests-and-version-indexes)                        |

- **Complete snapshots.** Each snapshot manifest is complete, so `restore` and `verify` read one manifest and no chain.
- **Restore never overwrites or deletes an event it did not create.** An event already in the target is skipped and counted in `events_skipped`. An event an earlier restore left incomplete (a failed attachment upload or recurrence change) is deleted and recreated in full.
- **No invitations.** Restored events carry no attendees, so no invitations are sent; the attendee list is written into the event body instead. See [why attendees are not re-invited](/calendar-backup#why-attendees-are-not-re-invited).
- **`list -s`** reads that one snapshot's manifest and prints each event's ID on its own line, with its start, calendar, type (`single` or `series`), and subject on the line below. The ID is printed whole whatever the terminal width, and it is the ID `restore --event` and `read --event` take. The start is the UTC time the manifest records, a date for an all-day event, and `-` for an entry that records none. Calendar names and subjects are user-chosen labels, so both are hidden unless you pass `-S`; hidden, the line shows the start, the type, and `HIDDEN`. Without `-s`, `list` shows the mailbox's snapshots as before.
- **`read`** decrypts one event and prints its subject, calendar, type, start and end with their time zone, location, organizer, attendees, recurrence, body as text, and the name, type, and size of each captured attachment. `--json` prints the stored record instead: `snapshot_id`, `event_id`, `calendar_id`, `calendar_name`, `event_type`, `event` as Microsoft Graph returned it, and `attachments`. Log lines go to stderr under `--json`, so stdout holds only the JSON. `read` does not write attachment files; use `save`, or `readEventAttachment` in the [SDK](/reference/sdk#reading-stored-items).
- **`list -s` and `read` read storage only.** They take no owner lease and make no Microsoft Graph call beyond the mailbox lookup when `-m` is an address, which goes through Graph as for `list` and `verify` (see [Identifiers](#identifiers)). With `-m` as an object ID they make none at all. A snapshot the mailbox does not have, including one of another mailbox, or an event the snapshot does not hold, exits `7` (`ATLAS_NOT_FOUND`). A damaged manifest or event exits `9` and names its key.
- **`--event`** restores the listed events and creates only the calendars that hold one. A series master's ID brings its exceptions and cancelled occurrences. An ID the snapshot does not hold is named and exits `2` while the others restore. When none matches, the command stops with `ATLAS_NOT_FOUND` (exit `7`) before any Graph request. See [Restore selected events](/calendar-backup#restore-selected-events).
- **A target calendar that cannot be listed** after retries fails each of its events with the listing error and is not listed again in the run. Other calendars restore, exit `2`.
- **Ctrl+C** lets an event or calendar write already sent finish, counts it, then stops with exit `2`. A second Ctrl+C exits `130` at once.
- **`verify`** exits `1` when a check fails and `2` when interrupted. It lists each failed object with its reason, and a storage that is down stops the run, as for [`atlas outlook verify`](#atlas-outlook-verify).
- **`save`** writes one snapshot as a zip with one iCalendar file per calendar, each event's stored JSON, and captured file attachments. Recurring series carry `RRULE`, `EXDATE`, and a `RECURRENCE-ID` event per changed occurrence. It reads storage only and makes no Graph calls; pass `-m` as an object ID to skip the mailbox lookup too. What the `.ics` cannot express is printed as a warning and does not change the exit code. An event or attachment that cannot be read is listed and named under `left_out` in `calendar.json`, and the run exits `2`. Ctrl+C stops after the current event, still writes the archive with `"complete": false`, and exits `2`. See [Calendar backup](/calendar-backup#save) for the layout.
- **`delete -s`** removes the snapshot's manifest and the mailbox's delta cursor. The other snapshots stay whole, and the next backup reads every calendar in full, so it captures again every change the deleted snapshot held. `delete -m` removes the cursor with the rest of the mailbox's data. A cursor left behind is resumed only while the snapshot it was saved with is still the newest readable one.

### atlas calendar status

Check whether a mailbox's calendar backup is current, without running a backup.

```bash
atlas calendar status -m user@example.com
atlas calendar status -m user@example.com -t <tenant-id>
```

| Option                        | Description                        |
| ----------------------------- | ---------------------------------- |
| `-m, --mailbox <email-or-id>` | Mailbox to check (required)        |
| `-t, --tenant <id>`           | Override the tenant ID from config |

```text
╭───────────────────────────╮
│  Atlas · Calendar Status  │
╰───────────────────────────╯
Tenant:  <tenant-id>
Mailbox: user@example.com
[*] Last backup: 2026-03-18 14:30 (cal-snap-1773844200000-a1b2c3)

Calendar           Status           Pending
-----------------  ---------------  -------
Calendar           3 change(s)      3
Project deadlines  up-to-date       0
Team travel        never backed up  -

[*] Overall: 3 pending change(s), 1 calendar(s) never backed up across 3 calendar(s)
```

- The command reads each calendar's event delta from the link the next backup resumes, with the same Microsoft Graph call the backup makes, and drops the link Graph returns. It writes no cursor, snapshot, or lease, so the next backup still picks up every change it counted.
- The delta is per calendar and has no date window, so events far in the past or future count the same as this week's. Read-only calendars such as Birthdays are left out, as the backup leaves them out, unless the latest snapshot holds them. The default calendar is always checked.
- `Pending` counts the items the calendar's delta reports: events created or changed plus events deleted. That measures what the next backup reads, not what it stores. An event created and then deleted since the last backup counts once and leaves the snapshot unchanged. A calendar with no saved link, because the mailbox was never backed up, the calendar is new, or the saved cursor no longer matches the newest readable snapshot, shows `never backed up` and is read in full by the next backup.
- The read stops after 5 delta pages per calendar, the cap [`atlas outlook status`](#atlas-outlook-status) uses, so a large backlog costs a few requests rather than a full download. A calendar with more changes shows the count it reached followed by `+`, and the SDK sets `pendingCapped`. A calendar whose first 5 pages hold no change shows `not fully checked` and `0+`, and is not reported as up to date.
- When Microsoft Graph rejects a stored link as expired (`syncStateNotFound`, `syncStateInvalid`, or `resyncRequired`), the calendar shows `checkpoint expired, full re-read pending` and never counts as up to date, and the SDK sets `checkpointExpired`. The next backup re-reads the calendar in full, so `Pending` counts every event in it, up to the same page cap.
- Failures and exit codes are those of [`atlas outlook status`](#atlas-outlook-status): `4` when Graph refuses the peek (`401`, `403`, or an unlicensed mailbox), `3` when every calendar marked `peek failed` was throttled or found Graph unavailable after the retry budget, `2` for any other failed calendar, `9` for a damaged snapshot manifest, and `0` when every calendar was checked, changes pending or not.

## atlas onedrive

Back up, restore, export, and verify OneDrive files per user. Files and manifests are stored under the `onedrive/` prefix of the tenant bucket (see [OneDrive backup](/onedrive-backup)).

```bash
atlas onedrive backup -o user@example.com
atlas onedrive list-snapshots -o user@example.com
atlas onedrive restore -o user@example.com -s od-snap-1735689600000-a1b2c3
```

| Subcommand         | Description                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `backup`           | Incremental backup. Use `--full` to ignore saved sync checkpoints.                                                                       |
| `restore`          | Restore files from a snapshot to the owner's or another user's OneDrive                                                                  |
| `save`             | Decrypt files from a snapshot into a local zip archive                                                                                   |
| `list-snapshots`   | List snapshot IDs and timestamps for the owner                                                                                           |
| `list-versions`    | List indexed versions of one file (`-f`, a file ID or path)                                                                              |
| `list-permissions` | List who had access to which file or folder, and folder colours, at a snapshot                                                           |
| `restore-version`  | Push stored file versions back into the drive, one file or a whole rollback                                                              |
| `verify`           | Decrypt manifests and files for a snapshot, and check SHA-256 and index rows                                                             |
| `status`           | Report pending changes per drive, without backing up                                                                                     |
| `delete`           | Delete the owner's OneDrive backups, or one snapshot                                                                                     |
| `quarantine`       | Move an unreadable manifest or version index aside (see [Damaged manifests and version indexes](#damaged-manifests-and-version-indexes)) |

How drive snapshots work, for OneDrive and SharePoint alike:

- **Each snapshot holds one run's changes.** `restore`, `save`, and `verify` read the snapshot's **manifest chain**: the target manifest plus every older manifest for the same owner, merged newest first and deduplicated by drive item. Restoring the newest snapshot returns the whole drive as it stood at that time.
- **Deletions stick.** A file whose newest entry is a deletion (a tombstone) stays deleted, so a restore never brings back a file the user removed.
- **Full backups record deletions.** `--full`, a changed `--folder`, an expired sync checkpoint, and a sync checkpoint saved before sharing was captured all replace the incremental backup with a full listing of the drive, which shows only what currently exists. The last one keeps file tracking, so unchanged files are not downloaded again (see [First backup after upgrading](/onedrive-backup#first-backup-after-upgrading)). When the listing finishes, Atlas writes a tombstone for each stored file it did not return, within the re-read drive and the `--folder` scope when one is set. An interrupted run writes no tombstones, because a partial listing proves nothing about absence. SharePoint applies the same rule per document library.

::: tip Permissions
Backup and read operations need the application permissions `Files.Read.All` and `User.Read.All`. Restore also needs `Files.ReadWrite.All`.
:::

### atlas onedrive backup

Back up the files that changed in one user's OneDrive.

```bash
atlas onedrive backup -o user@example.com
atlas onedrive backup -o user@example.com --full
atlas onedrive backup -o user@example.com --folder /Projects
atlas onedrive backup -o user@example.com --retention-days 30 --lock-mode governance
```

| Option                 | Description                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| `-o, --owner <id>`     | User email or Entra object ID (required)                                                                        |
| `--full`               | Force a full backup, ignoring saved delta links                                                                 |
| `--folder <path>`      | Back up only this folder and its subfolders (see below)                                                         |
| `--retention-days <n>` | Lock the backup data this run writes for `n` days (see below)                                                   |
| `--lock-mode <mode>`   | Object Lock mode, `governance` or `compliance` (default `governance`). Requires `--retention-days`.             |
| `--extend-retention`   | Also extend the retention of stored objects the snapshot reuses, to the same date. Requires `--retention-days`. |
| `-t, --tenant <id>`    | Override the tenant ID from config                                                                              |

- **Progress.** A live dashboard shows one row per drive: fetching changes, then per-item progress with rate and ETA, then `[ok]` with stored, deduplicated, and version counts. An incremental run with no changes shows `[==] up to date`. Non-interactive runs (cron and CI) print one plain log line per finished drive.
- **`--folder`** filters what Atlas stores, not what Graph lists. The run still reads the whole drive's changes, but downloads, hashes, and writes only items inside the folder. A saved sync checkpoint records how far the whole **drive** was read, so changing `--folder` between runs, or switching between scoped and unscoped backups, forces a full re-read; repeated runs with the same value stay incremental. A scoped snapshot contains only that folder, so it does not replace a whole-drive backup unless the scope covers everything you need.
- **Folders crossing the `--folder` border.** A folder moved or renamed into the scope is backed up with all its files, which costs one full listing of the drive. An item moved out is recorded as deleted. When no folder has the given path, the run still finishes, lists an error, and exits `2`. See [One folder instead of the whole drive](/onedrive-backup#folder-scope).
- **Ctrl+C** stops the run at once, wherever it is, including a file transfer, a Graph call, and any retry or throttle wait. The run exits `2` without advancing the delta cursor. The interrupted file is not recorded as a failed item, so it keeps its retry budget. A second Ctrl+C exits at once with status `130`.

::: details Object Lock for OneDrive and SharePoint

- Retention is stamped on the backup data the run writes: files, file versions, manifests, and version indexes. The retain-until date is computed once, when the run starts. The bucket's own Object Lock configuration is never changed, so two runs with different `--retention-days` each lock exactly what they wrote.
- The staging multipart upload for a large file is written without a lock. Its bytes are copied to a locked object and the staging copy is deleted. A bucket default retention still locks it.
- Versions before 6.1.0 set a bucket default retention instead. A default left by them stays in force until you remove it; see [Removing a bucket default retention](/self-hosting/storage#removing-a-bucket-default-retention). An explicit per-object date always takes precedence.
- The bucket must be created with Object Lock (see `atlas storage-check`). Otherwise the backup fails before it contacts Microsoft Graph: `ObjectLockVersioningDisabledError` when versioning is off, `ObjectLockUnsupportedError` when Object Lock is not enabled, or `ObjectLockModeRejectedError` when the backend refuses the mode.
- The delta cursor and the snapshot summary index are replaced by every run, so they are written without a lock and their old versions expire under the noncurrent-version rule. See [What Object Lock covers](/operations/immutability#what-object-lock-covers).
- From 7.3.0 each snapshot manifest records the policy as `object_lock`, with the requested mode and days and the applied mode and retain-until date, and the snapshot summary index repeats the applied half. With `--include-subsites`, every site's snapshot records it. A manifest written before 7.3.0 has no `object_lock`, which means the policy was not recorded, not that the run was unlocked.

See [Erasure](/security#erasure) and [Immutability and Object Lock](/operations/immutability).
:::

### atlas onedrive restore

Restore files from a OneDrive snapshot to the owner's or another user's OneDrive.

```bash
atlas onedrive restore -o user@example.com -s od-snap-1735689600000-a1b2c3
atlas onedrive restore -o user@example.com -s od-snap-123 --destination /DR-drill
atlas onedrive restore -o user@example.com -s od-snap-123 --in-place
atlas onedrive restore -o user@example.com -s od-snap-123 --target-owner other@example.com
atlas onedrive restore -o user@example.com -s od-snap-123 --conflict replace
atlas onedrive restore -o user@example.com -s od-snap-123 --in-place --restore-permissions
atlas onedrive restore -o user@example.com -s od-snap-123 --file-filter "/Documents/report.docx" --name report-restored.docx
```

| Option                     | Description                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `-o, --owner <id>`         | User email or Entra object ID (required)                                                                  |
| `-s, --snapshot <id>`      | Snapshot to restore from (required)                                                                       |
| `--target-owner <id>`      | Restore to another user's OneDrive (defaults to the owner)                                                |
| `--destination <path>`     | Folder to restore under, created if missing (default: `/Restore-<timestamp>`)                             |
| `--in-place`               | Restore to the original paths instead of a restore root                                                   |
| `--name <filename>`        | Rename the restored file. Rejected unless exactly one file matches.                                       |
| `--file-filter <paths...>` | Restore only specific files, by ID or path                                                                |
| `--allow-incomplete`       | Go on without older snapshots that are missing, and exit `2`. See [Missing snapshots](#missing-snapshots) |
| `-c, --conflict <mode>`    | File conflict policy: `replace`, `rename`, or `fail` (default: `rename`)                                  |
| `--restore-permissions`    | Reapply captured grants and recreate sharing links (default: off)                                         |
| `-t, --tenant <id>`        | Override the tenant ID from config                                                                        |
| `--target-profile <name>`  | Tenant profile for the writes. Requires `--target-owner`.                                                 |

- **Where files land.** A restore nests under `/Restore-<timestamp>` at the target drive root and recreates the original folders beneath it. `--in-place` writes back over the original paths. It is never the default, because repeated in-place restores with `--conflict rename` create suffixed duplicates among live content. See [Where restored files land](/onedrive-backup#where-restored-files-land).
- **Several drives.** Each manifest entry records the drive its file came from. A restore to the original owner returns each file to its drive, and a file whose drive no longer exists is reported and skipped, never written to a different drive. `--target-owner` has no drive mapping, because Atlas records drive IDs and not drive names, so it is refused when the snapshot spans more than one drive. Restore those to the original owner, or one drive at a time with `--file-filter`.
- **Sharing.** Without `--restore-permissions` no permission is applied, and the summary shows how many were left out. With it, direct grants are reapplied with no invitation email and links are recreated with the same type and scope. A permission that cannot be restored, such as a grant to a user deleted since the backup, is listed with its reason and does not change the exit code. See [Restoring sharing](/onedrive-backup#restoring-sharing).
- **Folder colours.** Never written, because Microsoft Graph refuses the write. The summary shows `Folder colours not restored` with a count, which does not change the exit code. See [Folder colours](/onedrive-backup#folder-colours).
- **`--file-filter` paths** are the rooted paths shown in a listing. A file at the root is `/Report.docx`, not `//Report.docx`. Version commands accept the same path forms.
- **Unmatched `--file-filter`.** On `restore` and `save`, for OneDrive and SharePoint: when no value matches, the command stops with `ATLAS_NOT_FOUND` (exit `7`) after reading the snapshot and before any Graph listing or write, so no file or archive is written. When some values match, it restores or saves those, names each unmatched value, and exits `2`, whether or not a file also failed. A value selects every file whose ID or full path it names.
- **Uploads that may have committed.** A file uploaded in one request under `--conflict rename` or `fail`, or the final chunk of a larger upload, is sent once. One that ended with a `5xx` other than a throttle, a timeout, or a dropped connection is listed as `outcome unknown, the file may exist`, and an `Outcome unknown: <n> file(s) may exist in the target` line counts these files with a link to [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once). A refused upload, such as a `400` or `409`, is not counted. The exit code stays `2`. Check the counted files in the destination before restoring them again, because a rerun under `rename` next to a file that landed creates a second copy.
- **Ctrl+C.** An upload already sent is never cut off, because Microsoft 365 may already have committed it; that file counts as restored if it was accepted. A large file's final chunk runs to its deadline of about 82 s, and one that did not complete cleanly is listed as `outcome unknown, the file may exist`. A large file stopped before its final chunk is not created. The run prints the files restored so far and exits `2`, and a file stopped before it was written is not reported as failed. A second Ctrl+C exits at once with status `130`, so the file in flight may or may not exist: check the destination before retrying, especially with `--in-place`. This applies to `atlas sharepoint restore` and to `restore-version` on both drives. Upload sizes, chunk retries, and session cleanup are under [Upload sessions](/operations/reliability#upload-sessions).
- **A refusal for the whole drive.** An `AuthError`, or a `403 accessDenied` on a folder create or upload, stops `restore` with exit `4` and `ATLAS_AUTH_DENIED`, naming `Files.ReadWrite.All` (OneDrive) or `Sites.ReadWrite.All` (SharePoint). No further file is sent, and the files restored before it are logged with their count. Any other `403` fails only its file. This applies to `atlas sharepoint restore` too.

::: details Upload limits behind the interrupt rules
A file up to 4 MiB is one upload request. A larger file goes through an upload session, and its final chunk is the request that creates it. When Ctrl+C stops a larger file before that chunk, Atlas deletes the upload session, giving the delete 10 s. A session Atlas cannot delete expires on Graph's side without creating a file.
:::

### atlas onedrive save

Save decrypted files from a snapshot to a local zip archive that keeps the folder structure.

```bash
atlas onedrive save -o user@example.com -s od-snap-1735689600000-a1b2c3
atlas onedrive save -o user@example.com -s od-snap-123 --output ~/Downloads/backup.zip
atlas onedrive save -o user@example.com -s od-snap-123 --file-filter "/Documents/report.docx"
atlas onedrive save -o user@example.com -s od-snap-123 --skip-verify
```

| Option                     | Description                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `-o, --owner <id>`         | User email or Entra object ID (required)                                                                  |
| `-s, --snapshot <id>`      | OneDrive snapshot ID (required)                                                                           |
| `--file-filter <paths...>` | Save only specific files, by ID or path                                                                   |
| `--allow-incomplete`       | Go on without older snapshots that are missing, and exit `2`. See [Missing snapshots](#missing-snapshots) |
| `--output <path>`          | Output zip file path (default: auto-generated)                                                            |
| `--output-mode <octal>`    | Permissions of the archive, such as `640` (default: `600`, owner only)                                    |
| `-y, --yes`                | Overwrite an existing output without asking                                                               |
| `--skip-verify`            | Skip SHA-256 integrity checks                                                                             |
| `-t, --tenant <id>`        | Override the tenant ID from config                                                                        |

```text
onedrive-od-snap-123-2026-05-24T14-30-00.zip
  Documents/
    report.docx
    budget.xlsx
  Photos/
    vacation.jpg
```

- Each file is SHA-256 verified after decryption unless `--skip-verify` is set.
- A file that is missing from storage or damaged is skipped and listed, and the run exits `2`. A storage failure ends the save instead, with exit `3` when storage stops answering. See [Backup, restore, and save results](#backup-restore-and-save-results).
- Atlas writes the archive to a temporary file beside the output path and moves it into place only when complete. A failed save leaves no partial archive, and an existing file at the output path is untouched until a successful run replaces it.
- If `--output` names an existing file, Atlas asks `Overwrite? [Y/n]` before it contacts Graph or reads storage. Answering `n` exits `0` and leaves the file as it was. With stdin at EOF the question gets no answer, so the command exits `1`. `-y` overwrites without asking, for scheduled jobs.
- Files larger than 4 MiB are decrypted as a stream straight into the archive entry, so memory does not grow with file size. Each such file is read from storage twice: once to verify it, once to write it. See [Nothing is released before it authenticates](../security.md#nothing-is-released-before-it-authenticates).

### atlas onedrive list-snapshots

List the owner's snapshot IDs and timestamps.

```bash
atlas onedrive list-snapshots -o user@example.com
```

| Option              | Description                              |
| ------------------- | ---------------------------------------- |
| `-o, --owner <id>`  | User email or Entra object ID (required) |
| `-t, --tenant <id>` | Override the tenant ID from config       |

### atlas onedrive list-versions

List the stored versions of one file.

```bash
atlas onedrive list-versions -o user@example.com -f "Documents/report.docx"
```

| Option              | Description                              |
| ------------------- | ---------------------------------------- |
| `-o, --owner <id>`  | User email or Entra object ID (required) |
| `-f, --file <ref>`  | Graph file ID or drive path (required)   |
| `-t, --tenant <id>` | Override the tenant ID from config       |

### atlas onedrive list-permissions

List who had access to which file or folder at a snapshot.

```bash
atlas onedrive list-permissions -o user@example.com
atlas onedrive list-permissions -o user@example.com -s od-snap-123
```

| Option                | Description                              |
| --------------------- | ---------------------------------------- |
| `-o, --owner <id>`    | User email or Entra object ID (required) |
| `-s, --snapshot <id>` | Snapshot to list (default: the newest)   |
| `-t, --tenant <id>`   | Override the tenant ID from config       |

- Prints one row per captured permission: the item's path, its kind, the roles, and the grantee or the link's type and scope with any expiry.
- Only an item's own permissions are captured, so an item that only inherits access from its folder is not listed.
- It reads the backup alone and makes no Graph call.
- A snapshot taken before sharing was captured records no permissions, so it lists nothing.
- A second table lists each coloured folder with its colour as stored: `palette 6`, plus `tag` and `emoji` when those columns are set. It is left out when no folder is coloured, which includes every snapshot taken before folder colours were captured.

### atlas onedrive restore-version

Push stored file versions back into the drive: roll one file back past a bad edit, or a whole folder back past a mass encrypt-and-sync event.

```bash
atlas onedrive restore-version -o user@example.com -f "Documents/report.docx" --version 3.0
atlas onedrive restore-version -o user@example.com --before 2026-03-10T00:00:00Z
atlas onedrive restore-version -o user@example.com --before 2026-03-10T00:00:00Z --path /Projects --in-place
```

| Option              | Description                                                               |
| ------------------- | ------------------------------------------------------------------------- |
| `-o, --owner <id>`  | User email or Entra object ID (required)                                  |
| `-f, --file <ref>`  | Graph file ID or drive path. Required with `--version`.                   |
| `--version <id>`    | Exact stored version, as shown in the `Version` column of `list-versions` |
| `--before <iso>`    | Restore each file's newest version at or before this instant              |
| `--path <prefix>`   | Limit a `--before` rollback to this folder and below, ignoring case       |
| `--in-place`        | Upload over the original file instead of writing a copy beside it         |
| `-t, --tenant <id>` | Override the tenant ID from config                                        |

::: warning Nothing is overwritten unless you ask
By default the restore writes a sibling such as `report (restored 2026-03-01T08-15-00Z).docx` and leaves the live file untouched, so you can inspect the rollback before adopting it. `--in-place` uploads over the original path. Even then the earlier content is kept, because Microsoft 365 records the upload as a new version and keeps the replaced one in the file's version history.
:::

- Use either `--file` with `--version`, or `--before`. `--version` alone is rejected, because a version ID is unique only within one file. `--path` cannot be combined with `--file`.
- `--path` ignores case, as `--file` does, because OneDrive and SharePoint treat `/Docs` and `/docs` as one folder. A folder renamed only in case is therefore one folder to a rollback, whichever spelling you pass. Whole folder names are compared, so `/Docs` does not select `/Docs Archive`.
- When several files have had the same path, for example one deleted and one created again, `--in-place` writes only the file that was there at the cutoff. The others count as skipped, each with an error that names its file ID. See [When two files have had the same path](/onedrive-backup#when-two-files-have-had-the-same-path).
- Restored files keep the modification time the version had, so a rolled-back document does not look as though it was authored during the incident.
- A file with no version at or before the cutoff is **reported, not skipped silently**, and counts toward the skipped total. Treat that list as outstanding work: those files have no pre-incident copy in the backup.
- Exit codes follow snapshot `restore`: `0` when every file was rolled back, `2` when a file failed or was skipped or Ctrl+C stopped the rollback, `5` when the passphrase does not unwrap the data key, and `3` or `4` when storage fails while a version is read. A damaged stored version fails only its own file.
- Atlas uploads the bytes it stored and verified, rather than calling Graph's `restoreVersion`. That call works only on versions Microsoft 365 still holds, so it fails after a retention policy trims history, a file is deleted, or a library is removed, and its result cannot be checked against the manifest checksum.
- `restore-version` does not accept `--target-profile`; it writes into the source tenant.

### atlas onedrive verify

Decrypt a snapshot's manifests and files, and check SHA-256 checksums and index rows.

```bash
atlas onedrive verify -o user@example.com -s od-snap-1735689600000-a1b2c3
atlas onedrive verify -o user@example.com -s od-snap-1735689600000-a1b2c3 --fast
```

| Option                | Description                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `-o, --owner <id>`    | User email or Entra object ID (required)                                                                             |
| `-s, --snapshot <id>` | OneDrive snapshot ID (required)                                                                                      |
| `--fast`              | Check that each file object exists instead of downloading and decrypting it. Manifests and index rows are still read |
| `-t, --tenant <id>`   | Override the tenant ID from config                                                                                   |

Failed objects and storage errors are classified as in [`atlas outlook verify`](#atlas-outlook-verify).

### atlas onedrive status

Report pending file changes and failed files per drive, without backing up.

```bash
atlas onedrive status -o user@example.com
```

| Option              | Description                              |
| ------------------- | ---------------------------------------- |
| `-o, --owner <id>`  | User email or Entra object ID (required) |
| `-t, --tenant <id>` | Override the tenant ID from config       |

The command replays the saved delta links from the delta cursor and writes nothing. The columns are described under [Status columns](#drive-status-columns).

### atlas onedrive delete

Delete the owner's OneDrive backups, or the newest snapshot, behind the same confirmation prompt as the Outlook delete.

```bash
atlas onedrive delete -o user@example.com -s od-snap-123
atlas onedrive delete -o user@example.com -y
```

| Option                | Description                                                           |
| --------------------- | --------------------------------------------------------------------- |
| `-o, --owner <id>`    | User email or Entra object ID (required)                              |
| `-s, --snapshot <id>` | Delete the owner's newest snapshot instead of every backup, see below |
| `-y, --yes`           | Skip the confirmation prompt                                          |
| `-t, --tenant <id>`   | Override the tenant ID from config                                    |

- Without `-s`, the command removes the owner's `manifests`, `data`, `index`, `_meta`, and `staging` prefixes. Staging is included so an interrupted large-file upload leaves no content behind in the bucket.
- With `-s`, the owner's newest snapshot manifest, the delta cursor, and the snapshot's row in the [summary index](/operations/storage-layout#snapshot-summary-index) are removed. The files stay, because other snapshots may reference them.

#### Deleting one drive snapshot {#drive-snapshot-delete}

`-s` behaves the same for OneDrive and SharePoint:

- **Only the newest snapshot is accepted.** Every newer snapshot is built on the chain before it, so deleting an older one would drop the files it recorded from every later snapshot and bring back the ones it recorded as deleted. Atlas refuses that with `SnapshotNotNewestError` (`ATLAS_SNAPSHOT_NOT_NEWEST`, exit `11`) and deletes nothing. Delete the newer ones first, newest first, or delete the whole backup by leaving out `-s`.
- **A damaged manifest blocks the delete.** A manifest's creation time is inside its ciphertext, so the order cannot be checked while one of the owner's or site's manifests is unreadable. The delete exits `9` and names it; move it aside with [`quarantine`](#damaged-manifests-and-version-indexes) and retry. Checking the order decrypts the manifests, so `delete -s` needs the encryption passphrase and the tenant's data key.
- **The next backup reads every drive or library in full.** It lists every file that exists, stores an entry for each, and records a deletion for each file the remaining snapshots list that is gone. Unchanged content is not uploaded again, because each unique file is stored once. A cursor left behind anyway, for example by an interrupted delete, is resumed only while the snapshot it was saved with still exists; otherwise the backup reads in full and says so in a warning.
- **The run's version index stays.** `index/{owner}/runs/{snapshot}.json` holds the historical file versions captured during that run. The full run that follows does not fetch versions of a file whose content is already stored, so deleting the index would lose them. `list-versions` and `restore-version` keep offering them.

A snapshot deleted with a release before 7.0 left its cursor behind, and those cursors record no snapshot. If you deleted the newest snapshot of an owner or site that way and other snapshots remain, run one `backup --full` for it.

## atlas sharepoint

Back up, restore, export, and verify SharePoint document library files per site. Files and manifests live under the `sharepoint/` prefix of the tenant bucket. The site can be given as a URL or a Graph site ID (see [Identifiers](#identifiers)).

Snapshots work as for OneDrive: `restore`, `save`, and `verify` read the full manifest chain for the site, with the same tombstone and merge rules described under [`atlas onedrive`](#atlas-onedrive).

```bash
atlas sharepoint backup --site https://contoso.sharepoint.com/sites/Engineering
atlas sharepoint list-snapshots --site https://contoso.sharepoint.com/sites/Engineering
atlas sharepoint restore --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-1735689600000-a1b2c3
atlas sharepoint quarantine --key sharepoint/manifests/<site-id>/sp-snap-1735689600000-a1b2c3.json
```

| Subcommand         | Description                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `backup`           | Incremental backup. Use `--full` to ignore saved sync checkpoints.                                                                       |
| `list-sites`       | List every site the tenant search returns, with its kind: `site`, or `container (not backed up)` for a SharePoint Embedded container     |
| `list-snapshots`   | List all SharePoint snapshots for a site                                                                                                 |
| `list-versions`    | List all backed-up versions of one file                                                                                                  |
| `list-permissions` | List who had access to which file or folder, and folder colours, at a snapshot                                                           |
| `restore-version`  | Push stored file versions back into the library, one file or a whole rollback                                                            |
| `restore`          | Restore files from a snapshot to the site's document libraries                                                                           |
| `save`             | Decrypt files from a snapshot into a local zip archive                                                                                   |
| `verify`           | Decrypt manifests and files for a snapshot, and check SHA-256 and index rows                                                             |
| `status`           | Report pending changes per document library, without backing up                                                                          |
| `delete`           | Delete the site's SharePoint backups, or one snapshot                                                                                    |
| `quarantine`       | Move an unreadable manifest or version index aside (see [Damaged manifests and version indexes](#damaged-manifests-and-version-indexes)) |

::: tip Permissions
Backup and verification need the application permissions `Sites.Read.All` and `Files.Read.All`. Restore also needs `Sites.ReadWrite.All`.
:::

### atlas sharepoint list-sites

List every site the tenant search returns, and whether Atlas can back it up.

```bash
COLUMNS=200 atlas sharepoint list-sites
```

| Option              | Description                        |
| ------------------- | ---------------------------------- |
| `-t, --tenant <id>` | Override the tenant ID from config |

### atlas sharepoint backup

Back up the files that changed in one site's document libraries.

```bash
atlas sharepoint backup --site https://contoso.sharepoint.com/sites/Engineering
atlas sharepoint backup --site https://contoso.sharepoint.com/sites/Engineering --full
atlas sharepoint backup --site https://contoso.sharepoint.com/sites/Engineering --include-subsites
```

| Option                 | Description                                                                                                     |
| ---------------------- | --------------------------------------------------------------------------------------------------------------- |
| `--site <url-or-id>`   | SharePoint site URL or Graph site ID (required)                                                                 |
| `--full`               | Force a full backup, ignoring saved delta links                                                                 |
| `--include-subsites`   | Also back up every subsite beneath the site, one snapshot per subsite                                           |
| `--retention-days <n>` | Lock the backup data this run writes for `n` days (same semantics as OneDrive)                                  |
| `--lock-mode <mode>`   | Object Lock mode, `governance` or `compliance` (default `governance`). Requires `--retention-days`.             |
| `--extend-retention`   | Also extend the retention of stored objects the snapshot reuses, to the same date. Requires `--retention-days`. |
| `-t, --tenant <id>`    | Override the tenant ID from config                                                                              |

Subsites are separate sites. By default a backup covers only the named site and warns once for each subsite it does not cover, so a classic site collection never looks fully protected while subsites sit outside the backup.

- **`--include-subsites`** backs up the whole tree. Atlas walks it explicitly, because Graph's `GET /sites/{site-id}/sites` returns only direct subsites. Traversal stops at 20 levels. Each subsite gets its own snapshot under its own `site_id` prefix (`sharepoint/manifests/{site_id}/...`), with the same structure as a root-site backup, so you restore a subsite by naming it.
- **Subsite listing failures.** Graph returns only the subsites the application can read. With `--include-subsites`, a subsite whose listing fails (for example `403`) is an error naming its parent site, and the run prints `Status: UNHEALTHY` and exits `2`, so an access gap never narrows the scope silently. Without the flag, the same failure stays a warning, because no subsite is in scope.
- **Fatal failures during the listing.** A rejected token (`401`) ends the run with exit `4`. A `429` or a Graph outage that outlasts the retry budget ends it with exit `3` before any library is listed, so one outage costs one retry budget. Ctrl+C during the listing ends it as an interrupt with exit `2`.

### atlas sharepoint list-snapshots

List all SharePoint snapshots for a site.

```bash
atlas sharepoint list-snapshots --site https://contoso.sharepoint.com/sites/Engineering
```

| Option               | Description                                     |
| -------------------- | ----------------------------------------------- |
| `--site <url-or-id>` | SharePoint site URL or Graph site ID (required) |
| `-t, --tenant <id>`  | Override the tenant ID from config              |

### atlas sharepoint list-versions

List all backed-up versions of one file.

```bash
atlas sharepoint list-versions --site https://contoso.sharepoint.com/sites/Engineering -f /Documents/report.docx
```

| Option               | Description                                     |
| -------------------- | ----------------------------------------------- |
| `--site <url-or-id>` | SharePoint site URL or Graph site ID (required) |
| `-f, --file <ref>`   | File ID or path (required)                      |
| `-t, --tenant <id>`  | Override the tenant ID from config              |

### atlas sharepoint list-permissions

List who had access to which file or folder at a snapshot.

```bash
atlas sharepoint list-permissions --site https://contoso.sharepoint.com/sites/Engineering
```

| Option                | Description                                     |
| --------------------- | ----------------------------------------------- |
| `--site <url-or-id>`  | SharePoint site URL or Graph site ID (required) |
| `-s, --snapshot <id>` | Snapshot to list (default: the newest)          |
| `-t, --tenant <id>`   | Override the tenant ID from config              |

Output matches [`atlas onedrive list-permissions`](#atlas-onedrive-list-permissions), including the table of coloured folders. Site and library permissions are not captured.

### atlas sharepoint restore-version

Push stored file versions back into the library they were captured from, one file or a whole rollback.

```bash
atlas sharepoint restore-version --site https://contoso.sharepoint.com/sites/Engineering -f /Documents/report.docx --version 3.0
atlas sharepoint restore-version --site https://contoso.sharepoint.com/sites/Engineering --before 2026-03-10T00:00:00Z
```

| Option               | Description                                                         |
| -------------------- | ------------------------------------------------------------------- |
| `--site <url-or-id>` | SharePoint site URL or Graph site ID (required)                     |
| `-f, --file <ref>`   | File ID or path. Required with `--version`.                         |
| `--version <id>`     | Exact stored version, as shown by `list-versions`                   |
| `--before <iso>`     | Restore each file's newest version at or before this instant        |
| `--path <prefix>`    | Limit a `--before` rollback to this folder and below, ignoring case |
| `--in-place`         | Upload over the original file instead of writing a copy beside it   |
| `-t, --tenant <id>`  | Override the tenant ID from config                                  |

Behaviour matches [`atlas onedrive restore-version`](#atlas-onedrive-restore-version), including copy-by-default placement, flag rules, `--path` matching, exit codes, [one write per path](/onedrive-backup#when-two-files-have-had-the-same-path), and the upload of stored bytes instead of Graph's `restoreVersion`.

- The versions of a library that was deleted go to the site's library that carries its last recorded name. When there is none, or more than one, they are skipped, one error names the library, and the command exits `2`.
- With `--in-place`, a version from a deleted library never overwrites a file that the current library already has at that path, unless `--file` names the deleted library's file by its ID. See [Versions of a deleted library](../sharepoint-backup.md#versions-of-a-deleted-library).

### atlas sharepoint restore

Restore files from a snapshot to the site's document libraries, or to another site.

```bash
atlas sharepoint restore --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-1735689600000-a1b2c3
atlas sharepoint restore --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123 --destination /DR-drill
atlas sharepoint restore --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123 --target-site https://contoso.sharepoint.com/sites/Recovery
```

| Option                      | Description                                                                                               |
| --------------------------- | --------------------------------------------------------------------------------------------------------- |
| `--site <url-or-id>`        | SharePoint site URL or Graph site ID (required)                                                           |
| `-s, --snapshot <id>`       | SharePoint snapshot ID (required)                                                                         |
| `--target-site <url-or-id>` | Restore to a different site (defaults to the original)                                                    |
| `--destination <path>`      | Folder to restore under, created if missing (default: `/Restore-<timestamp>`)                             |
| `--in-place`                | Restore to the original paths instead of a restore root                                                   |
| `--name <filename>`         | Rename the restored file. Rejected unless exactly one file matches.                                       |
| `--file-filter <paths...>`  | Restore only specific files, by ID or path                                                                |
| `--allow-incomplete`        | Go on without older snapshots that are missing, and exit `2`. See [Missing snapshots](#missing-snapshots) |
| `-c, --conflict <mode>`     | File conflict policy: `replace`, `rename`, or `fail` (default: `rename`)                                  |
| `--restore-permissions`     | Reapply captured grants and recreate sharing links (default: off)                                         |
| `-t, --tenant <id>`         | Override the tenant ID from config                                                                        |
| `--target-profile <name>`   | Tenant profile for the writes. Requires `--target-site`.                                                  |

- Restored files nest under `Restore-<timestamp>` in each destination library, with the original structure beneath it. `--in-place` writes over the original paths. See [Where restored files land](../sharepoint-backup.md#where-restored-files-land).
- With `--target-site`, each file goes to the target library with the same name as its source library. A restore from a single library goes to the target's only library. Any ambiguous case is refused: the file is skipped, the candidate libraries are listed, and the command exits non-zero. Atlas never writes into the source library instead. See [Where a cross-site restore lands](../sharepoint-backup.md#where-a-cross-site-restore-lands).
- Without `--target-site`, the files of a library that was deleted go to the site's library that carries its name now. When there is none, they are skipped, the error names the library, and the command exits non-zero. See [Restoring a deleted library](../sharepoint-backup.md#restoring-a-deleted-library).
- `--restore-permissions` behaves as for [`atlas onedrive restore`](#atlas-onedrive-restore). With `--target-site`, reapplied permissions share the copy in the target site with the original audience.
- `--file-filter` matching, Ctrl+C, and the `Folder colours not restored` count behave as for [`atlas onedrive restore`](#atlas-onedrive-restore).

### atlas sharepoint save

Save decrypted files from a SharePoint snapshot to a local zip archive that keeps the library folder structure.

```bash
atlas sharepoint save --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123
atlas sharepoint save --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123 --output ~/Downloads/backup.zip
atlas sharepoint save --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123 --file-filter "/Documents/report.docx"
atlas sharepoint save --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123 --skip-verify
```

| Option                     | Description                                                                                               |
| -------------------------- | --------------------------------------------------------------------------------------------------------- |
| `--site <url-or-id>`       | SharePoint site URL or Graph site ID (required)                                                           |
| `-s, --snapshot <id>`      | SharePoint snapshot ID (required)                                                                         |
| `--file-filter <paths...>` | Save only specific files, by ID or path                                                                   |
| `--allow-incomplete`       | Go on without older snapshots that are missing, and exit `2`. See [Missing snapshots](#missing-snapshots) |
| `--output <path>`          | Output zip file path (default: auto-generated)                                                            |
| `--output-mode <octal>`    | Permissions of the archive, such as `640` (default: `600`, owner only)                                    |
| `-y, --yes`                | Overwrite an existing output without asking                                                               |
| `--skip-verify`            | Skip SHA-256 integrity checks                                                                             |
| `-t, --tenant <id>`        | Override the tenant ID from config                                                                        |

- Each file is SHA-256 verified after decryption unless `--skip-verify` is set.
- A file that is missing from storage or damaged is skipped and listed, and the run exits `2`. A storage failure ends the save instead, writes no archive, and exits `3` when storage stops answering. See [Backup, restore, and save results](#backup-restore-and-save-results).
- If `--output` names an existing file, Atlas asks `Overwrite? [Y/n]` before it contacts Graph or reads storage. Answering `n` exits `0` and leaves the file as it was. With stdin at EOF the question gets no answer, so the command exits `1` and the file is untouched. `-y` overwrites without asking, for scheduled jobs.

### atlas sharepoint verify

Decrypt a snapshot's manifests and files, and check SHA-256 checksums and index rows.

```bash
atlas sharepoint verify --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-1735689600000-a1b2c3
atlas sharepoint verify --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-1735689600000-a1b2c3 --fast
```

| Option                | Description                                                                                                          |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `--site <url-or-id>`  | SharePoint site URL or Graph site ID (required)                                                                      |
| `-s, --snapshot <id>` | SharePoint snapshot ID (required)                                                                                    |
| `--fast`              | Check that each file object exists instead of downloading and decrypting it. Manifests and index rows are still read |
| `-t, --tenant <id>`   | Override the tenant ID from config                                                                                   |

Failed objects and storage errors are classified as in [`atlas outlook verify`](#atlas-outlook-verify).

### atlas sharepoint status

Report pending file changes and failed files per document library, without backing up.

```bash
atlas sharepoint status --site https://contoso.sharepoint.com/sites/Engineering
```

| Option               | Description                                     |
| -------------------- | ----------------------------------------------- |
| `--site <url-or-id>` | SharePoint site URL or Graph site ID (required) |
| `-t, --tenant <id>`  | Override the tenant ID from config              |

#### Status columns {#drive-status-columns}

OneDrive and SharePoint status report the same columns:

| Column    | Meaning                                                                                                                                                                              |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Pending` | Files the next backup would store or mark deleted. Folders and the drive root are not counted, because backup skips them. The count is exact, unless the drive awaits a full re-read |
| `Failed`  | Files of this drive in the list of failed files, waiting for a retry or permanently skipped after 5 attempts                                                                         |

- A drive is up to date only when both columns are `0` and its saved delta link still works. A file in the failed list is missing from the backup even when nothing new is pending, because Microsoft 365 never re-presents an unchanged item. A failed entry for a drive that no longer exists still counts toward the overall verdict.
- When Microsoft Graph rejects a stored link as expired (`syncStateNotFound`, `syncStateInvalid`, or `resyncRequired`), the drive shows `checkpoint expired, full re-read pending` and never counts as up to date, and the SDK sets `checkpointExpired` and `fullReadPending`. The next backup reads the drive in full, so `Pending` counts every file in it. Files deleted since the last backup are missing from that count, and the next backup records them.
- A link saved by an older Atlas version that requested fewer fields has not expired, but it cannot be resumed either. The drive shows `full re-read pending`, the SDK sets only `fullReadPending`, and `Pending` counts the same way until the next backup saves a new link.
- When the delta cursor has outlived the snapshot it was saved with, the next backup reads in full instead of resuming it, so status does not replay it either. Every drive is then reported as not backed up and not up to date.
- A Graph `401` or a missing-grant `403` stops the command with exit `4` (`ATLAS_AUTH_DENIED`). A SharePoint site Graph refuses while the root site is readable, a OneDrive owner Graph refuses while the app holds the permission, and a locked or archived site or OneDrive stop it with exit `4` and `ATLAS_ACCESS_REFUSED`. Any other failure, including a drive refused that way, marks the drive `peek failed` with the error class and message, and the owner or site is reported as not up to date.
- A drive or library marked `peek failed` makes the command exit non-zero. The exit is `3` when every failure was `ThrottledError` or `GraphUnavailableError` after the retry budget, so a scheduler can retry later. Any other failure, such as `GraphAccessRefusedError` on one drive, exits `2`. A damaged snapshot manifest keeps its exit `9`. When every drive was checked, the exit is `0`, even with pending changes or failed files.

### atlas sharepoint delete

Delete the site's SharePoint backups, or the newest snapshot, behind a confirmation prompt.

```bash
atlas sharepoint delete --site https://contoso.sharepoint.com/sites/Engineering -s sp-snap-123
atlas sharepoint delete --site https://contoso.sharepoint.com/sites/Engineering -y
```

| Option                | Description                                               |
| --------------------- | --------------------------------------------------------- |
| `--site <url-or-id>`  | SharePoint site URL or Graph site ID (required)           |
| `-s, --snapshot <id>` | Delete the site's newest snapshot instead of every backup |
| `-y, --yes`           | Skip the confirmation prompt                              |
| `-t, --tenant <id>`   | Override the tenant ID from config                        |

Without `-s`, the command removes the site's `manifests`, `data`, `index`, `_meta`, and `staging` prefixes. With `-s`, the site's newest snapshot manifest, the delta cursor, and the snapshot's row in the [summary index](/operations/storage-layout#snapshot-summary-index) are removed, and the shared files stay. Any other snapshot is refused with exit `11`, and the next backup reads every library in full. See [Deleting one drive snapshot](#drive-snapshot-delete).

## atlas &lt;workload&gt; prune {#atlas-workload-prune}

Remove one mailbox's, drive owner's, site's, or team's snapshots older than a cut-off, and the content only they referenced, and keep every newer snapshot restorable. Available for `outlook`, `onedrive`, `sharepoint`, `contacts`, `calendar`, and `teams`.

```bash
atlas outlook prune -m user@example.com --before 90d --dry-run
atlas outlook prune -m user@example.com --before 90d -y
atlas onedrive prune -o user@example.com --before 2026-08-01 -y
atlas sharepoint prune --site https://contoso.sharepoint.com/sites/Engineering --before 12w -y
atlas contacts prune -m user@example.com --before 365d -y
atlas teams prune --team <team-id> --before 52w --dry-run
```

| Option                                                | Description                                                                                                                                                                                                                                   |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-m, --mailbox`, `-o, --owner`, `--site`, or `--team` | The mailbox, drive owner, site, or team, as for the workload's other commands (required)                                                                                                                                                      |
| `--before <date-or-age>`                              | Cut-off: an ISO 8601 date or date-time, or an age such as `90d`, `12w`, or `36h` (required)                                                                                                                                                   |
| `--dry-run`                                           | Report the snapshots, object versions, and bytes a run would remove, and change nothing. Object Lock is predicted from each snapshot's recorded retention, see [Snapshot retention](/operations/retention#how-a-dry-run-predicts-object-lock) |
| `-y, --yes`                                           | Skip the confirmation prompt                                                                                                                                                                                                                  |
| `-t, --tenant <id>`                                   | Override the tenant ID from config                                                                                                                                                                                                            |

- **Cut-off.** Snapshots created strictly before `--before` are removed. One created at exactly that instant is kept, and the newest snapshot is always kept. A date without a time is midnight UTC.
- **Baseline.** For Outlook, OneDrive, and SharePoint, the oldest kept snapshot absorbs everything the removed snapshots contributed to it, under its own snapshot ID, before anything is deleted. Contacts, Calendar, and Teams snapshots are each complete, so nothing is absorbed. Then the older manifests or indexes and the content no remaining snapshot references are deleted. See [Snapshot retention](/operations/retention).
- **Lease.** The prune takes the [owner lease](#run-leases), so it exits `12` while another operation holds the owner.
- **Damaged manifests.** A manifest of the owner that cannot be read stops the prune with exit `9` before anything is written. A quarantined object, a version index that cannot be read, or a Teams channel shard or read checkpoint that cannot be read, leaves content unswept, which the command reports.
- **Exit codes.** The command exits `1` when an object was retained by Object Lock, a delete failed, or unreferenced content was not swept. Running it again later finishes the job. A dry run exits `0`.
- **Interruption.** Every step leaves a bucket in which every kept snapshot restores, and running the same command again ends in the same state as an uninterrupted run.

## atlas teams

Back up Microsoft Teams channel messages, replies, membership, and tabs per team, and export a snapshot as a zip archive. Restore is not yet available. Files and manifests live under the `teams/` prefix of the tenant bucket, and a team is named by its Graph team ID. See [Teams backup](../teams-backup.md).

```bash
atlas teams list-teams
atlas teams backup --all
atlas teams status
atlas teams quarantine --key teams/manifests/<team-id>/<snapshot-id>.json
```

| Subcommand       | Description                                                                                               |
| ---------------- | --------------------------------------------------------------------------------------------------------- |
| `list-teams`     | List the teams the application can read                                                                   |
| `backup`         | Incremental backup of one, several, or all teams. Exits `2` when any team is unhealthy                    |
| `list-snapshots` | List Teams snapshots for one team                                                                         |
| `verify`         | Check the snapshot's index, channel shards, and every object it references                                |
| `save`           | Export one snapshot, or one channel of it, as a zip archive                                               |
| `read`           | Print one page of a channel's stored threads, or list a snapshot's channel IDs                            |
| `status`         | Show the newest snapshot for each team: creation time and ID                                              |
| `delete`         | Delete one team's Teams backups, or one snapshot                                                          |
| `quarantine`     | Move an unreadable snapshot index aside (see [Damaged manifests](#damaged-manifests-and-version-indexes)) |

::: tip Permissions
Teams backup uses eight Application permissions. `Files.Read.All` reads each channel's files folder location. `ChannelMessage.Read.All` is a protected API that may need Microsoft approval. See [Azure AD setup](../azure-ad-setup.md#teams-application-permissions).
:::

### atlas teams list-teams

List the teams the application can read, with the ID to pass to `--team`.

```bash
atlas teams list-teams
```

| Option              | Description                        |
| ------------------- | ---------------------------------- |
| `-t, --tenant <id>` | Override the tenant ID from config |

### atlas teams backup

Back up channel messages for one, several, or all teams.

```bash
atlas teams backup --team <team-id>
atlas teams backup --team <team-id> --team <other-team-id>
atlas teams backup --all
atlas teams backup --team <team-id> --channel <channel-id>
atlas teams backup --all --concurrency 8
```

| Option                 | Description                                                                                                                                                                   |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--team <id>`          | Team to back up. Repeat for several teams                                                                                                                                     |
| `--all`                | Back up every team the application can read                                                                                                                                   |
| `--channel <id>`       | Back up only this channel. Requires exactly one `--team`, not allowed with `--all`. Others carry forward                                                                      |
| `--full`               | Force a full read: ignores saved delta links and cached files folders, rebuilds a channel whose previous shard is unreadable, and writes a snapshot even when nothing changed |
| `--concurrency <n>`    | Channels backed up at once within a team, 1 to 16 (default 4). Requests stay paced, see [Pacing](../teams-backup.md#pacing)                                                   |
| `--retention-days <n>` | Lock the backup data this run writes for `n` days (same semantics as OneDrive)                                                                                                |
| `--lock-mode <mode>`   | Object Lock mode, `governance` or `compliance` (default `governance`). Requires `--retention-days`                                                                            |
| `--extend-retention`   | Also extend the retention of stored objects the snapshot reuses, to the same date. Requires `--retention-days`.                                                               |
| `-t, --tenant <id>`    | Override the tenant ID from config                                                                                                                                            |

- **`-t` must be the tenant GUID** for Teams. A domain exits `6` (`ATLAS_CONFIG_INVALID`) before any Graph call.
- **Exit `2` when any team is unhealthy:** a channel error, a failed root still listed, an interrupted run, or a team whose listed channels were all owned by another tenant. See [Failed channels](../teams-backup.md#failed-channels).
- **A permanently skipped root** keeps its team unhealthy until a forced read (`atlas teams backup --team <team-id> --full`) clears its entry.
- **A channel whose previous shard is missing or damaged** fails with exit `2` until a `--full` run rebuilds it from Microsoft 365. See [Unreadable channel shards](../teams-backup.md#unreadable-channel-shards).
- **An unreadable index newer than the latest readable one** is damaged storage, not a failed channel. The run finishes against the older index, names the key with the `atlas teams quarantine` command, and exits `9`, unless a failure in the same run already chose `2`.
- **Ctrl+C** stops the run and exits `2`. The interrupted root is not recorded as a failed attempt, and messages already stored are kept. The interrupted channel keeps its previous delta link and its checkpoint, so the next run resumes its read. A partly read channel is marked incomplete in the snapshot until a run finishes it. A second Ctrl+C exits at once with status `130`, before the run writes its index.

### atlas teams list-snapshots

List the Teams snapshots of one team.

```bash
atlas teams list-snapshots --team <team-id>
```

| Option              | Description                        |
| ------------------- | ---------------------------------- |
| `--team <id>`       | Team ID (required)                 |
| `-t, --tenant <id>` | Override the tenant ID from config |

- Snapshot indexes Atlas cannot read are skipped and named with their keys and the `atlas teams quarantine` command, and the command exits `9`.
- Indexes written by a newer Atlas format are named in a warning that says to upgrade Atlas, and the command exits `9` (`ATLAS_FORMAT_UNSUPPORTED`). They are intact, so no quarantine command is printed. See [Unreadable snapshots](../teams-backup.md#unreadable-snapshots).

### atlas teams verify

Check a snapshot's index, channel shards, and every object it references.

```bash
atlas teams verify --team <team-id> -s <snapshot-id>
atlas teams verify --team <team-id> -s <snapshot-id> --fast
```

| Option                | Description                                                                                                            |
| --------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `--team <id>`         | Team ID (required)                                                                                                     |
| `-s, --snapshot <id>` | Snapshot to verify (required)                                                                                          |
| `--fast`              | Check that each referenced object exists instead of downloading and decrypting it. The index and shards are still read |
| `-t, --tenant <id>`   | Override the tenant ID from config                                                                                     |

Exits `1` when any object is missing, fails its check, or is a shard written by a newer format. An object storage keeps refusing is listed as `could not be read`, and a storage that is down stops the run, as for [`atlas outlook verify`](#atlas-outlook-verify).

### atlas teams save

Write one snapshot, or one channel of it, as a zip archive that opens in a browser.

```bash
atlas teams save --team <team-id> -s <snapshot-id> --output <path>
atlas teams save --team <team-id> -s <snapshot-id> --channel <channel-id> --output <path>
```

| Option                  | Description                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------- |
| `--team <id>`           | Team ID (required)                                                                        |
| `-s, --snapshot <id>`   | Snapshot to save (required)                                                               |
| `--channel <id>`        | Save only this channel. The archive then lists only that channel                          |
| `--output <path>`       | Zip file to write. Default `teams-<snapshot-id>-<timestamp>.zip` in the current directory |
| `--output-mode <octal>` | Permissions of the archive, such as `640` (default: `600`, owner only)                    |
| `-y, --yes`             | Overwrite an existing output file without asking                                          |
| `-t, --tenant <id>`     | Override the tenant ID from config                                                        |

- The command reads storage only and makes no Graph calls. See [Teams backup](../teams-backup.md#save) for the archive layout.
- It exits `1` when a channel, message, or hosted file is missing from storage or damaged. The archive then holds everything else. It exits `2` when hosted content the backup never captured is missing from the archive, when the archive holds a channel the snapshot marks incomplete, or when Ctrl+C stopped the export. The summary lists each missing item and incomplete channel.
- A storage outage ends the export with exit `3` and `ATLAS_STORAGE_UNAVAILABLE`, and no archive is written. An existing file at `--output` is kept.
- An incomplete channel is one the backup failed on or captured only partly, so its messages can be missing or stale. Its `messages.json` carries `incomplete: true`, and `team.json` lists it in `incomplete_channel_ids`. See [Teams backup](../teams-backup.md#save).
- If `--output` names an existing file, Atlas asks `Overwrite? [Y/n]` before it reads storage. Answering `n` exits `0` and leaves the file as it was. With stdin at EOF the question gets no answer, so the command exits `1` and the file is untouched. `-y` overwrites without asking, for scheduled jobs.

### atlas teams read

Print one channel of a snapshot, a page of threads at a time, without exporting it. Without `--channel`, list the snapshot's channels with the IDs `--channel` takes.

```bash
atlas teams read --team <team-id> -s <snapshot-id>
atlas teams read --team <team-id> -s <snapshot-id> -N
atlas teams read --team <team-id> -s <snapshot-id> --channel <channel-id>
atlas teams read --team <team-id> -s <snapshot-id> --channel <channel-id> --limit 20
atlas teams read --team <team-id> -s <snapshot-id> --channel <channel-id> --cursor <cursor>
atlas teams read --team <team-id> -s <snapshot-id> --channel <channel-id> --json
```

| Option                | Description                                                                       |
| --------------------- | --------------------------------------------------------------------------------- |
| `--team <id>`         | Team ID (required)                                                                |
| `-s, --snapshot <id>` | Snapshot to read (required)                                                       |
| `--channel <id>`      | Channel to read. Omit it to list the snapshot's channels                          |
| `--limit <n>`         | Threads per page, 1 to 200. Default `50`                                          |
| `--cursor <cursor>`   | Continue after the page that printed it                                           |
| `-N, --names`         | Without `--channel`, reveal channel names (hidden by default for data protection) |
| `--json`              | Print the page record, or the channel list, as JSON instead of the formatted view |
| `-t, --tenant <id>`   | Override the tenant ID from config                                                |

- **Channel list.** Without `--channel`, the command prints each channel's ID whole on its own line, and below it the thread count and markers for a channel Teams reported deleted or the backup captured incompletely. It lists the team's index keys, then downloads and decrypts only that snapshot's index, however many snapshots the team has. Channel names are user-chosen labels, so they show as `HIDDEN` unless you pass `-N`. `--json` prints `team_id`, `snapshot_id`, and each channel's `channel_id`, `deleted_at`, `incomplete`, `thread_count`, `message_count`, and `size_bytes`, plus `display_name` only with `-N`. A snapshot the team does not have exits `7`, whatever state the team's other indexes are in.
- **Channel IDs from a Teams link.** A link copied from the Teams client carries the channel ID URL-encoded (`19%3a...`). `--channel` decodes it, and refuses a value with a `%` that is not valid URL encoding with exit `6`.
- **Output.** Each thread prints its root message, then its replies indented, oldest first: post time, sender, subject, body as text, and how many hosted contents (inline images and files) are stored or were never captured. A deleted message shows when Teams reported it deleted and its last kept version, or `(message deleted)` when none was kept. Threads are the ones `save` writes to `messages.json`.
- **Paging.** Threads come in a stable order by root message ID, which is the post time. While more threads follow, the command ends with the full `atlas teams read` line for the next page, `--cursor` included, along with `-t` and the global `--profile` when you gave them. A cursor belongs to one snapshot and channel; passing it elsewhere, or a `--limit` outside 1 to 200, exits `6` (`ATLAS_CONFIG_INVALID`) before storage is read.
- **`--json`** prints `snapshot_id`, `channel_id`, `threads`, and `next_cursor` while more threads follow. Each message keeps the keys Microsoft Graph returned. Log lines go to stderr, so a script can read `next_cursor` from stdout and loop.
- **Storage only.** The command makes no Microsoft Graph call and takes no team lease. It does not write hosted contents; use `save`, or `readHostedContent` in the [SDK](/reference/sdk#reading-stored-items).
- **Errors.** A snapshot or channel that does not exist exits `7` (`ATLAS_NOT_FOUND`). A damaged index of the requested snapshot exits `9` and names its key with the `atlas teams quarantine` command; damage in another index of the team does not affect the command. A damaged message is named and the rest of the page still prints, then the command exits `9`. A damaged channel shard exits `9` and names its key.

### atlas teams status

Show the newest readable snapshot of every team.

```bash
atlas teams status
```

| Option              | Description                        |
| ------------------- | ---------------------------------- |
| `-t, --tenant <id>` | Override the tenant ID from config |

- Each row shows the team's newest readable snapshot, its channel count, `Failed roots`, and `Pending rechecks`. See [Failed channels](../teams-backup.md#failed-channels) for what those counts mean.
- A damaged snapshot index of any team is named with the `atlas teams quarantine` command, and the command exits `9`. An index or cursor written by a newer Atlas format is named with a warning to upgrade, and the command also exits `9`.
- A damaged channel cursor is a warning only, because the next backup rewrites it.

### atlas teams delete

Delete one team's Teams backups, or one snapshot, behind a confirmation prompt.

```bash
atlas teams delete --team <team-id> -s <snapshot-id>
atlas teams delete --team <team-id> -y
```

| Option                | Description                                       |
| --------------------- | ------------------------------------------------- |
| `--team <id>`         | Team ID (required)                                |
| `-s, --snapshot <id>` | Delete only this snapshot instead of every backup |
| `-y, --yes`           | Skip the confirmation prompt                      |
| `-t, --tenant <id>`   | Override the tenant ID from config                |

- Without `-s`, the command removes all backed-up data for the team, in the order cursors, indexes, channel shards, then message objects, and then the quarantined copies of its indexes under `_quarantine/`.
- With `-s`, only that snapshot's index is deleted. Its shards and message objects stay, because later snapshots can reference them. To remove old snapshots together with the shards and messages only they referenced, use [`atlas teams prune`](#atlas-workload-prune).
- To set aside an index that `list-snapshots` cannot read, use `atlas teams quarantine`, which keeps its bytes for inspection instead of destroying them.

## atlas storage-check

Check whether the bucket can hold immutable backups and keep concurrent runs apart, without running a backup.

```bash
atlas storage-check
atlas storage-check --lock-mode governance --retention-days 30
atlas storage-check --lock-mode compliance --retention-days 365
atlas storage-check --apply-lifecycle
```

| Option                 | Description                                                                 |
| ---------------------- | --------------------------------------------------------------------------- |
| `--lock-mode <mode>`   | Planned Object Lock mode (`governance` or `compliance`)                     |
| `--retention-days <n>` | Planned retention period in days                                            |
| `--apply-lifecycle`    | Add the Atlas lifecycle rules the bucket lacks, keeping every existing rule |
| `-t, --tenant <id>`    | Override the tenant ID from config                                          |

The command reports versioning, Object Lock status, the bucket class, conditional-write support, and the writer-exclusion mode. It checks the effective bucket, including a [bucket override](/configuration#bucket-override), and exits `1` when the bucket is not ready, so it can gate scheduled jobs.

| Bucket class              | Meaning                           |
| ------------------------- | --------------------------------- |
| `lock-capable`            | Can take retention policies       |
| `versioned-only (legacy)` | Predates v2.1.0 auto-provisioning |
| `unversioned (legacy)`    | Predates v2.1.0 auto-provisioning |
| `missing`                 | The bucket does not exist         |

A `missing` bucket is `not-ready` and exits `1`. The first backup creates the tenant's `atlas-<tenant-id>` bucket. Atlas never creates a bucket named with a [bucket override](/configuration#bucket-override), so create that one yourself with Object Lock enabled.

Legacy buckets need the [migration runbook](/self-hosting/storage#migrating-a-legacy-bucket) before immutability can be used.

The `Conditional writes` row reports a probe of the three writes that keep concurrent runs apart: a create-only write (`If-None-Match: *`) onto an existing object and a compare-and-swap (`If-Match`) with a stale ETag must both be refused with `412`, and a compare-and-swap with the current ETag must be accepted. The owner lease, the data key bootstrap, create-only manifests, and the identity registry depend on them.

| Value          | Meaning                                                                                                                                                                                                                                                                                     | Exit code                                  |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `supported`    | All three rules held                                                                                                                                                                                                                                                                        | Unchanged                                  |
| `NOT ENFORCED` | The backend broke at least one rule, and the row names which. Every command that writes refuses this bucket with exit `6`. Upgrade or replace the backend, or see [Single-writer mode](#single-writer-mode). Under `ATLAS_SINGLE_WRITER` the row adds `not sent in this mode` and is yellow | `1`, unchanged under `ATLAS_SINGLE_WRITER` |
| `not probed`   | The probe could not run: the bucket does not exist yet, the credentials are read-only, or a request failed. The row gives the reason                                                                                                                                                        | Unchanged                                  |

Backup, restore, delete, quarantine, and the `keys` commands run the same probe once per bucket and process before their first conditional write, and refuse a bucket that fails it. See [Atlas refuses a backend that does not enforce them](/self-hosting/storage#atlas-refuses-a-backend-that-does-not-enforce-them). Under `ATLAS_SINGLE_WRITER` they never run it.

The `Writer exclusion` row names what keeps two writers off one owner:

| Value                                                               | Meaning                                                                                                                                                              |
| ------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner leases in the bucket`                                        | The default. Leases taken with conditional writes                                                                                                                    |
| `single writer (ATLAS_SINGLE_WRITER): one Atlas process per tenant` | [Single-writer mode](#single-writer-mode). Shown in yellow. When the backend enforces conditional writes, the row adds that the default owner lease would work there |

- **The probe is the only write.** It puts one plaintext object of a few bytes under `_meta/storage-check/` and deletes it, with its versions, before the command returns. It needs `s3:PutObject` and `s3:DeleteObject` on that prefix. On a bucket with a default retention the probe's versions stay until that retention ends.
- **Bucket default retention.** On a lock-capable bucket the command also reports the bucket's default retention. Atlas does not set one, because it would lock every object written without its own retention: backups without `--retention-days`, and the staging uploads Atlas deletes after copying them. A default found here was left by a version before 6.1.0 or set by hand. It is shown in yellow and does not change the exit code. See [Removing a bucket default retention](/self-hosting/storage#removing-a-bucket-default-retention).
- **Lifecycle rules.** The command names each missing action in the enabled Atlas rules, including the one-day `atlas-state-versions-*` rules for leases, cursors, pointers, and summaries. `Prefix` means a state rule is stored with a filter other than its own prefix. Each group says whether `--apply-lifecycle` fixes it; a base rule that is present but disabled, edited, or trimmed by the backend is kept as it is. The read requires `s3:GetLifecycleConfiguration`. Missing rules and an unverified readback are advisory. A backend with known unsupported lifecycle writes reports `unsupported` and `not-ready`, with exit `1`.
- **`--apply-lifecycle`** is the only option that changes the bucket configuration. It reads the lifecycle configuration, adds each Atlas rule whose ID is missing, resets each `atlas-state-versions-*` rule that is disabled, has no expiry, or has another prefix, writes the result back with every other rule unchanged, and reads it back. A disabled or edited base rule is kept. The `Lifecycle update` row lists the rules it added and reset, or `nothing to change`. If the read, the write, or the read-back check fails, the row shows `FAILED` with the reason, the previous rules stay in place, and the command exits `1`. It requires `s3:PutLifecycleConfiguration` as well. See [Applying the rules to an existing bucket](/self-hosting/storage#applying-the-rules-to-an-existing-bucket).

## atlas stats

Show backup statistics from the stored manifests: tenant-wide for Outlook, OneDrive, and SharePoint, and per mailbox for Outlook, Calendar, and Contacts. Each report has snapshot counts, item counts (messages, files, events, or contacts), logical size, and a monthly breakdown.

```bash
atlas stats                            # Outlook, OneDrive, and SharePoint
atlas stats --service outlook          # Outlook bucket-level overview only
atlas stats -m user@example.com        # Outlook mailbox-level breakdown
atlas stats -m user@example.com --service calendar   # Calendar statistics for one mailbox
atlas stats -m user@example.com --service contacts   # Contacts statistics for one mailbox
atlas stats -o user@example.com        # OneDrive statistics for one owner
atlas stats --site https://contoso.sharepoint.com/sites/Engineering   # one site
atlas stats --top 5                    # limit owner and site tables to 5 rows
atlas stats --json                     # raw JSON output
```

| Option                        | Description                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `-m, --mailbox <email-or-id>` | Statistics for one mailbox: Outlook, or Calendar or Contacts with `--service`                                              |
| `-o, --owner <email\|id>`     | OneDrive statistics for one owner (implies `--service onedrive`)                                                           |
| `--site <url\|id>`            | SharePoint statistics for one site (implies `--service sharepoint`)                                                        |
| `--service <name>`            | `outlook`, `onedrive`, `sharepoint`, `calendar`, `contacts`, or `all` (default `all`). `calendar` and `contacts` need `-m` |
| `--top <n>`                   | Maximum owner or site rows in the OneDrive and SharePoint tables (default 20)                                              |
| `--json`                      | Output raw JSON instead of formatted tables                                                                                |
| `-t, --tenant <id>`           | Override the tenant ID from config                                                                                         |

- Use only one of `--mailbox`, `--owner`, or `--site` at a time. Each scopes the output to its service, and `--mailbox` means Outlook unless `--service` names `calendar` or `contacts`. `--owner` accepts an email or a raw object ID. `--site` accepts a site URL or a composite site ID.
- `all` covers Outlook, OneDrive, and SharePoint. Calendar and Contacts statistics are per mailbox only, so `--service calendar` or `--service contacts` without `-m` is refused before anything is read. For the bytes Calendar and Contacts occupy across the tenant, use [`atlas stats storage`](#atlas-stats-storage).
- The statistics come from the encrypted snapshot manifests in the bucket. The only Graph call happens when `-m`, `-o`, or `--site` is given as an address or URL; pass an object ID or site ID to make none.
- The OneDrive and SharePoint sections list per-owner and per-site rollups (snapshots, files, size, last backup time), largest first.
- With several services, `--json` returns an object keyed by service name. With one service, it returns that service's stats object. Log lines from identity lookup go to stderr, so stdout carries only the JSON.

### Calendar and Contacts statistics

```text
╭─────────────────────────────────────────────────╮
│  Atlas · Calendar Statistics                    │
│  Mailbox: 00000000-0000-0000-0000-00000000abcd  │
╰─────────────────────────────────────────────────╯
Overview
Snapshots:        2
First backup:     2026-04-01T00:00:00.000Z
Latest backup:    2026-05-02T00:00:00.000Z
Latest snapshot:  cal-snap-1777680000000-1a2b3c
Events:           3
Total size:       350 B
Attachments:      1
Attachment size:  50 B
Aggregation time: 300 us

Calendars (latest snapshot)
Calendar  Events  Size   Att  Att size
--------  ------  -----  ---  --------
Calendar  3       350 B  1    50 B
Work      0       0 B    0    0 B

Monthly Breakdown
Events and size of each month's newest snapshot
Month    Snapshots  Events  Size
-------  ---------  ------  -----
2026-04  1          2       250 B
2026-05  1          3       350 B
```

A Calendar or Contacts snapshot holds everything the mailbox had at that run, so the totals describe the newest snapshot rather than a sum over the history. Summing would count an unchanged event once per backup. Outlook manifests hold one run's changes each, which is why Outlook `stats` sums every snapshot instead.

| JSON field                                                  | Calendar                                                                                                                    | Contacts                                                                                                                                                                                                         |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `owner_id`, `snapshot_count`, `aggregation_us`              | As in Outlook mailbox stats                                                                                                 | As in Outlook mailbox stats                                                                                                                                                                                      |
| `first_backup_at`, `latest_backup_at`, `latest_snapshot_id` | Oldest and newest snapshot. Absent when never backed up                                                                     | The same                                                                                                                                                                                                         |
| Item count                                                  | `total_events`                                                                                                              | `total_contacts`                                                                                                                                                                                                 |
| `total_size_bytes`                                          | Event bytes plus attachment bytes                                                                                           | Contact bytes plus photo bytes                                                                                                                                                                                   |
| Extras                                                      | `attachment_count`, `attachment_size_bytes` (captured file attachments)                                                     | `photo_count`, `photo_size_bytes`                                                                                                                                                                                |
| Breakdown                                                   | `calendars`: `calendar_id`, `calendar_name`, `event_count`, `total_size_bytes`, `attachment_count`, `attachment_size_bytes` | `folders`: `folder_id`, `folder_name` (the path below the default folder, or the default folder's display name, which Outlook localises), `contact_count`, `total_size_bytes`, `photo_count`, `photo_size_bytes` |
| `monthly_breakdown`                                         | `month`, `snapshot_count`, and the `event_count` and `size_bytes` of the month's newest snapshot                            | `month`, `snapshot_count`, `contact_count`, `size_bytes`                                                                                                                                                         |

- **Cost.** The command lists the mailbox's manifest keys, reads its [snapshot summary index](/operations/storage-layout#snapshot-summary-index), and decrypts one manifest: the newest. A manifest the index has no row for is decrypted by the listing too, so when that is the newest one it is decrypted twice. It never contacts Microsoft Graph except to resolve an address given to `-m`.
- **Read-only.** It opens storage read-only and writes nothing, so read-only bucket credentials are enough.
- **Never backed up.** A mailbox with no snapshot reports `Snapshots: 0` and `never backed up`, and exits `0`.
- **Exit codes.** `0` on success. `9` when a manifest it needs cannot be decrypted or parsed: the newest one, or one the index has no row for. The key is printed with the matching `quarantine` command. `7` when the newest manifest is deleted while the command reads it; run it again. `1` for a refused option combination. A failed address lookup exits as other commands do.

### atlas stats storage

Measure the bytes the tenant bucket physically holds, by listing it.

```bash
atlas stats storage                                   # the tenant bucket, per workload
atlas stats storage --by owner --top 10               # the ten largest owners and sites
ATLAS_S3_ENDPOINT=https://replica.example.com atlas stats storage   # a replica
ATLAS_S3_BUCKET=contoso-replica atlas stats storage                  # a copy under another name
atlas stats storage --max-requests 1000 --json        # stop after 1,000 requests, print a token
atlas stats storage --continue <token> --json         # resume from that token
```

| Option               | Description                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------- |
| `--by <breakdown>`   | `workload` (default) or `owner`, which adds one row per mailbox, OneDrive owner, or site |
| `--max-requests <n>` | Stop after this many S3 requests and print a continuation token                          |
| `--continue <token>` | Resume a measurement from its continuation token                                         |
| `--top <n>`          | Maximum owner rows with `--by owner` (default 20)                                        |
| `--json`             | Output raw JSON instead of formatted tables                                              |
| `-t, --tenant <id>`  | Override the tenant ID from config                                                       |

`atlas stats` reports logical sizes from the manifests. `atlas stats storage` reports what the bucket stores and a provider bills: current and noncurrent versions, delete markers, staging objects, and incomplete multipart uploads, per workload and optionally per owner. See [Storage usage](/operations/storage-usage) for what each figure means and what a run costs in list requests.

- The JSON output includes `totals`, `by_workload`, `stored_bytes`, `list_requests`, and `complete`. It includes `by_owner` with `--by owner`, and `logical_bytes_referenced` on a complete run with readable manifests.
- If the credentials cannot list versions, multipart uploads, or their parts, the report says so in `versions_visible` and `incomplete_uploads_visible`. The affected columns show `n/a`, and the stored totals become a lower bound.
- A run that fails on an S3 error prints a continuation token to stderr, so the next run resumes where it stopped. The token is bound to the S3 endpoint, region, and bucket name, and is refused on another.
- The command is read-only. It creates no bucket and no key material. To measure a replica, point `ATLAS_S3_ENDPOINT` and the keys at it, and set `ATLAS_S3_BUCKET` when its name differs.
- `-t`, `--top`, and `--json` are shared with `atlas stats` and can appear before or after `storage`.

## atlas list-users

List the users recorded in the identity registry, which backups populate.

```bash
atlas list-users
atlas list-users -t <tenant-id>
```

| Option              | Description                        |
| ------------------- | ---------------------------------- |
| `-t, --tenant <id>` | Override the tenant ID from config |

The output has two tables, active users and recycled users, each listing Email, Object ID, Display Name, and Since. When the registry is empty, the command prints:

```text
No users registered yet. Run a backup to populate the registry.
```

## atlas keys

Manage the data keys of every tenant profile. The encryption passphrase is shared by every profile, so both subcommands cover every profile's tenant by default.

```bash
atlas keys rewrap                         # every profile: re-wrap under the configured passphrase, current KDF parameters
atlas keys rewrap --new-passphrase        # every profile: prompt for a new passphrase, twice, with no echo
atlas keys rewrap --new-passphrase < new.txt                    # non-interactive rotation
atlas keys rewrap --old-passphrase        # finish a rotation after the configured passphrase already changed
atlas keys purge-old-wrappers --old-passphrase                  # delete the old wrappers once the rotation is done
```

| Subcommand                | Description                                                                                               |
| ------------------------- | --------------------------------------------------------------------------------------------------------- |
| `keys rewrap`             | Re-wrap `_meta/dek.enc` of every profile's tenant under a new passphrase, current KDF parameters, or both |
| `keys purge-old-wrappers` | Delete the noncurrent versions of `_meta/dek.enc` that a re-wrap left behind                              |

Passphrases are prompted for, never accepted as flag values, which keeps them out of shell history and the process table. The new passphrase is asked twice and the old one once. When input is piped, one flag reads stdin whole. With both `--old-passphrase` and `--new-passphrase`, stdin must hold exactly two lines: the old passphrase, then the new one.

Both subcommands take each tenant's [tenant lease](#run-leases). A tenant with a live owner lease is reported as `busy, skipped`, and owner commands of a tenant exit `12` while it is being processed.

### keys rewrap

Re-wrap each tenant's data key under a new passphrase or the current KDF parameters, without re-encrypting any data.

```bash
atlas keys rewrap --new-passphrase
atlas keys rewrap -t <tenant-id> --new-passphrase --allow-partial
```

| Option              | Description                                                                                                       |
| ------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `--new-passphrase`  | Prompt for a new passphrase. Omit it to re-wrap under the configured one                                          |
| `--old-passphrase`  | Prompt for the passphrase the keys are still wrapped under. Use it when the configured passphrase already changed |
| `-t, --tenant <id>` | Re-wrap one tenant only. With `--new-passphrase` it also needs `--allow-partial`                                  |
| `--allow-partial`   | Allow `--tenant` to change the passphrase of one tenant while other profiles stay under the old one               |

The data key does not change. Nothing in the bucket is re-encrypted, every snapshot stays readable, and each tenant costs one object write. The key derived from the passphrase (the KEK) is derived again from the new passphrase and a fresh salt, under the current KDF parameters. Running the command with no flags brings tenants set up with weaker scrypt parameters up to date.

::: danger This rotates the wrapper, not the data key
Re-wrapping answers a **leaked passphrase**. It does not answer a compromised bucket. If the data key or the plaintext has already been captured, a new passphrase does not help, because the attacker no longer needs the passphrase. A replica does not help either, since it holds ciphertext under the same key. A compromised data key requires a new bucket and a fresh backup. See [Rotating the data key](/security#rotating-the-data-key).
:::

::: warning The old passphrase stays valid until the replaced version is gone
Atlas buckets are versioned. A re-wrap writes a new current `_meta/dek.enc` and keeps the version it replaced, which still opens with the old passphrase. Run [`atlas keys purge-old-wrappers`](#keys-purge-old-wrappers) once the rotation is complete. See [Old wrapper versions](/security#old-wrapper-versions).
:::

**Which tenants are covered.** The tenant of every profile in the encrypted config store and in `atlas.config.json`, plus the tenant this run resolved. A tenant listed twice is re-wrapped once. Each tenant is opened in its own bucket, so a profile's [bucket override](/configuration#bucket-override) applies to that profile's tenant only. Under `ATLAS_S3_BUCKET`, every tenant but the run's is reported as `failed`, so the run is not complete and the passphrase is not retired. Tenants run one after another, so a busy tenant is reported and skipped rather than stopping the rest.

Each tenant gets one result:

| Result                        | Meaning                                                                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `re-wrapped`                  | The key opened with the old passphrase and now opens with the new one                                                                  |
| `already re-wrapped`          | The key already opens with the new passphrase. Nothing was written                                                                     |
| `no key yet`                  | The tenant has no bucket, or one with no key and no sign of a lost one. Its first backup creates a key under the configured passphrase |
| `neither passphrase opens it` | Nothing was written. Check the passphrase, or pass `--old-passphrase`                                                                  |
| `busy, skipped`               | Another operation holds the tenant or one of its owners. Nothing was written                                                           |
| `failed`                      | The re-wrap of that tenant stopped with the error printed below the table, or its key is missing                                       |

The run is complete when every tenant is `re-wrapped`, `already re-wrapped`, or `no key yet`. Only then is the old passphrase retired:

| Where the passphrase came from | What a complete run does                                                     |
| ------------------------------ | ---------------------------------------------------------------------------- |
| The encrypted config store     | Writes the new passphrase there and reads it back                            |
| `ATLAS_ENCRYPTION_PASSPHRASE`  | Writes nothing. Prints that the variable must be changed where it is defined |
| `atlas.config.json`            | Writes nothing. Prints the path of the file to change                        |

- **Any other result exits `2`**, writes no configuration, and names every tenant still under the old passphrase. Keep the old passphrase, fix what the table reports, and run the same command again. A rerun recognises tenants already under the new passphrase and skips them.
- **Missing key.** A bucket that holds backups, or an older version of `_meta/dek.enc`, but no current key has lost it. The tenant is reported as `failed`, the message names the missing key, and the other tenants are still re-wrapped. Keep the old passphrase, because a recovered key opens only with the passphrase it was wrapped under. [Put the key back](/troubleshooting#missing-data-key) and run the same command again. To look for older versions, a tenant without a key needs `s3:ListBucketVersions`, and is `failed` when storage refuses it.
- **Finishing after a manual change.** If the configured passphrase was changed by hand before every tenant finished, run `atlas keys rewrap --old-passphrase` to move the rest to the configured one.
- **One tenant only.** `--tenant` with `--new-passphrase` is refused unless `--allow-partial` is given, and the refusal names the profiles that would be left behind. After the configured passphrase changes, every command for those profiles fails with exit `5` until they are re-wrapped. A run with `--allow-partial` always exits `2` and never writes the configuration. `--tenant` without `--new-passphrase` refreshes the KDF parameters of that tenant only and needs no extra flag.
- **Safety checks.** Atlas first checks which passphrase opens each stored key, so a wrong passphrase fails before anything is written. After the write, it reads the key back and unwraps it with the new passphrase, and a tenant counts as re-wrapped only when the key that comes back matches the key that went in. See [Rewrapping the passphrase](/security#rewrapping-the-passphrase) for what happens when that check fails.

::: details How a refused write is reported
Atlas classifies a failed write by the response's HTTP status and S3 error code, never by its message text.

| Response                           | Reported as                                                                                                                                                                                                                                                |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP `412` or `PreconditionFailed` | Another run changed `_meta/dek.enc` during the re-wrap. The tenant fails without overwriting it                                                                                                                                                            |
| HTTP `403` or `AccessDenied`       | `_meta/dek.enc` is under Object Lock retention, so the write is refused until retention expires. The tenant is reported as `failed`, with a message that the stored key is unchanged, rather than a bare access denial that looks like a credentials fault |
| Anything else, such as a `500`     | The storage error it is                                                                                                                                                                                                                                    |
| :::                                |

### keys purge-old-wrappers

Delete the old versions of each tenant's wrapped data key once a rotation is complete.

```bash
atlas keys purge-old-wrappers --old-passphrase      # asks for the old passphrase, then for confirmation
atlas keys purge-old-wrappers -y --old-passphrase < old.txt   # scripted
```

| Option              | Description                                                                                   |
| ------------------- | --------------------------------------------------------------------------------------------- |
| `--old-passphrase`  | Prompt for the previous passphrase, so an old version can be proven to hold the same data key |
| `-t, --tenant <id>` | Purge one tenant only                                                                         |
| `-y, --yes`         | Skip the confirmation. Required when the old passphrase is piped on stdin                     |

The command lists the versions of `_meta/dek.enc` in each tenant bucket and deletes the noncurrent ones that hold the current data key. It never deletes the current version.

- A tenant is refused, with nothing deleted, unless the configured passphrase opens its current wrapper. That proves the re-wrap finished and the configuration was switched.
- Each noncurrent version is unwrapped with the configured passphrase and the one given with `--old-passphrase`. Only a version that unwraps to the same data key as the current one is deleted:

| Version result | Meaning                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------- |
| deleted        | It held the current data key and is gone                                                  |
| retained       | Object Lock or a bucket policy refused the delete. Governance retention is never bypassed |
| unverified     | No supplied passphrase opens it. Rerun with `--old-passphrase`                            |
| different key  | It holds another data key, which may still protect retained data. It is kept              |
| failed         | Reading or deleting it failed. The error is printed                                       |

- A storage backend whose version listing does not name exactly one current version gets nothing deleted, and the tenant is reported as `failed`.
- When `_meta/dek.enc` has no current version, for example behind a delete marker, its old versions are reported as `unverified` and kept, because there is no current key to compare them with. One of them may be the way to [recover the key](/troubleshooting#missing-data-key).
- A bucket that holds backups but no version of the key at all is reported as `failed`, not as `no key yet`.
- The command exits `0` only when no old wrapper is left in any covered bucket, and `2` otherwise.
- Deleting versions needs `s3:ListBucketVersions`, `s3:GetObjectVersion`, and `s3:DeleteObjectVersion`.

::: warning The old versions are the only way back
Run the purge only after the configured passphrase was switched and a backup or restore succeeded with it.
:::

## atlas config

Manage shared settings in an encrypted local store.

```bash
atlas config set s3.endpoint https://s3.example.com   # set and validate
atlas config set s3.access-key <access-key>
pbpaste | atlas config set s3.secret-key -            # "-" reads from stdin, keeping it out of shell history
atlas config get s3.secret-key                        # secrets are masked
atlas config list                                     # all shared keys, values, and sources
atlas config unset s3.access-key                      # remove from the store
atlas config validate                                 # HeadBucket on the effective bucket
```

| Subcommand                 | Description                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------ |
| `config set <key> <value>` | Validate and save a value to the encrypted store. `-` reads the value from stdin.          |
| `config get <key>`         | Print the effective value. Secrets are masked.                                             |
| `config list`              | Print every shared key with its value and source (`env`, `secure store`, or `config file`) |
| `config unset <key>`       | Remove a key from the encrypted store                                                      |
| `config validate`          | Print the effective bucket and send it `HeadBucket`. Exits non-zero on failure.            |

| Key                     | Description                                                            |
| ----------------------- | ---------------------------------------------------------------------- |
| `s3.endpoint`           | S3 endpoint URL. Must use `http` or `https`.                           |
| `s3.access-key`         | S3 access key                                                          |
| `s3.secret-key`         | S3 secret key. Masked.                                                 |
| `s3.region`             | S3 region. Lowercase letters, digits, and dashes. Default `us-east-1`. |
| `encryption.passphrase` | Tenant encryption passphrase. Masked. At least 14 UTF-8 bytes.         |

- **Storage.** Values are written to `~/.atlas/config.enc` (AES-256-GCM). The store key lives in the OS keyring (macOS Keychain or libsecret), so credentials are never stored in plaintext on disk. See [Configuration](../configuration.md) for precedence and [Security](../security.md) for the threat model.
- **Validation.** Each value is format-checked on save. When the S3 group is complete, its live probe runs automatically. `ATLAS_*` environment variables still override stored values, and the command warns when a saved value is shadowed by one.
- **Refused keys.** `tenant.id`, `client.id`, and `client.secret` are refused with a message that points to [`atlas tenants add`](#atlas-tenants). `bucket` and `s3.bucket` are refused too: a bucket belongs to one tenant, so it is set with `atlas tenants add --bucket` or `ATLAS_S3_BUCKET`. See [Bucket override](/configuration#bucket-override).
- **`config validate`** checks S3 only. It prints the selected profile's effective bucket, `atlas-<tenant-id>` or the override, and sends it `HeadBucket`, which bucket-scoped keys can call where `ListBuckets` is often denied. A missing derived bucket passes, because the first backup creates it. A missing overridden bucket fails, because Atlas never creates one. With no tenant ID configured, it falls back to `ListBuckets`. Use `atlas tenants validate` for Microsoft Graph.
- Each subcommand documents itself, for example `atlas config set --help`.

## atlas tenants

Manage named tenant profiles. A profile holds one Microsoft Entra app registration (tenant ID, client ID, and a client secret or certificate) in the encrypted store at `~/.atlas/config.enc`.

```bash
pbpaste | atlas tenants add contoso --tenant-id <tenant-id> --client-id <client-id> --client-secret -
atlas tenants add fabrikam --tenant-id <tenant-id> --client-id <client-id> --client-certificate-path atlas.pem
atlas tenants list
atlas tenants use contoso                 # active profile for later runs
atlas tenants validate                    # Graph token for the selected profile
atlas tenants validate --all              # every profile
pbpaste | atlas tenants add contoso-replica --tenant-id <tenant-id> --client-id <client-id> --client-secret - --bucket contoso-replica
atlas --profile fabrikam outlook backup -m john.doe@example.com
atlas tenants remove fabrikam -y
```

| Subcommand                | Description                                                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `tenants add <name>`      | Save a profile, then check its Graph credentials. A failed check keeps the profile and exits `1`                                           |
| `tenants list`            | List the stored profiles with a masked secret or the certificate's thumbprint and expiry date, and each profile's bucket when one is set. The selected profile is marked with `*`           |
| `tenants use <name>`      | Set the active profile for later runs when neither `--profile` nor `ATLAS_PROFILE` is set                                                  |
| `tenants remove <name>`   | Delete a profile from the store. Removing the active profile needs `-y`, and no profile is active afterward                                |
| `tenants validate [name]` | Check a profile's Graph credentials, then print its effective bucket and send it `HeadBucket`. Without a name, checks the selected profile |

| Option                    | Command  | Description                                                                                                                                              |
| ------------------------- | -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--tenant-id <id>`        | add      | Microsoft Entra tenant: a GUID, or a domain such as `contoso.onmicrosoft.com` (required)                                                                 |
| `--client-id <id>`        | add      | Application (client) ID of the app registration. Must be a GUID (required)                                                                               |
| `--client-secret <value>` | add      | Client secret. A single token with no whitespace. Pass `-` to read it from stdin. Required without a certificate                                                              |
| `--client-certificate-path <file>` | add | PEM file with a certificate and its RSA private key of at least 2048 bits, instead of a client secret. Both are saved in the encrypted store. See [Certificates](/azure-ad-setup#certificates) |
| `--client-certificate-password <value>` | add | Password of an encrypted private key. Used for the import and not stored. Pass `-` to read it from stdin |
| `--bucket <name>`         | add      | Bucket to use instead of `atlas-<tenant-id>`, such as a provider replica. Never created by Atlas. See [Bucket override](/configuration#bucket-override). |
| `--replace`               | add      | Overwrite an existing profile with the same name. A bucket the new command omits is removed.                                                             |
| `-y, --yes`               | remove   | Required to remove the active profile                                                                                                                    |
| `--all`                   | validate | Validate every profile instead of one                                                                                                                    |

- Select a profile per run with the global [`--profile`](#global-options) flag or `ATLAS_PROFILE`. See [Tenant profiles](/configuration#tenant-profiles).
- Profile names are lowercase letters, digits, and dashes, up to 32 characters.
- Prefer `--client-secret -`: a value passed on the command line can appear in shell history and the process list.
- `tenants validate` exits `1` if a check fails, and `6` before any check when a partial `ATLAS_*` Graph override changes the selected profile's tenant or client ID (see [Configuration](/configuration#tenant-profiles)).

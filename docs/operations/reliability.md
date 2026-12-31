---
description: What Atlas retries on its own, what happens when a run is stopped or crashes, which exit codes are safe to rerun, and what to check first.
---

# Retries and fail-safes

Atlas retries throttling, server errors, and dropped connections inside a run, saves nothing that points at data it has not stored, and reports anything it could not finish through the exit code. A scheduler needs nothing more than this:

```bash
status=0
atlas onedrive backup -o user@example.com || status=$?
case "$status" in
  0) ;;                                   # complete
  2) echo "Partial run: the next run retries the failed items" >&2 ;;
  3|12) echo "Transient: schedule another attempt later" >&2 ;;
  *) echo "Needs an operator: read stderr before rerunning" >&2 ;;
esac
exit "$status"
```

The [exit code table](#exit-codes-and-whether-to-retry) says which codes a rerun can fix.

## At a glance

| Failure | What Atlas does | Section |
| --- | --- | --- |
| Microsoft Graph `408`, `429`, `500`, `502`, `503`, `504`, `509`, network error, or a `200` whose JSON body is empty or cut short | Retries up to 12 times with backoff, honouring `Retry-After` | [Microsoft Graph requests](#microsoft-graph-requests) |
| Microsoft Graph `401` on an issued token | Requests a new token and repeats the call once. A second `401` exits `4` | [Microsoft Graph requests](#microsoft-graph-requests) |
| A `404` or other `4xx` on a run's first existence check or listing | Reads it twice more, 2 s and 4 s later, before it decides the owner is gone | [The first read of a run](#first-reads-of-a-run) |
| Microsoft Graph outage outlasts the retry budget during a backup | Stops the run after one budget, commits what finished, exits `3` | [When retries run out](#when-retries-run-out-on-a-throttle) |
| Microsoft Graph never answers for one item while it answers for the rest | Names the item, backs up everything else, tries the item again next run, exits `2` | [One item that never answers](#one-failing-item) |
| A large file transfer stalls or its URL expires | Retries the range, refreshes the URL, resumes at the failed range | [File transfers](#file-transfers-onedrive-and-sharepoint) |
| The file download hosts are down while Microsoft Graph is up | Gives each file 3 attempts within a bounded wait, lists it for the next run without using an attempt, and moves to the next file | [File transfers](#file-transfers-onedrive-and-sharepoint) |
| S3 request fails or the backend stops answering | Retries each request up to 3 times, cuts off a connect after 10 s and a silent socket after 5 min, then exits `3`. Writes that must not collide are conditional | [Storage](#storage) |
| You press Ctrl+C | Commits what finished, exits `2` | [Ctrl+C and signals](#ctrl-c-and-signals) |
| Process killed mid-run | Storage only references what was fully written. The next run resumes from the last saved cursor | [Crash safety and resume](#crash-safety-and-resume) |
| Two runs on one owner | The second one exits `12` and writes nothing | [Concurrency guards](#concurrency-guards) |
| Some items fail, others succeed | The run keeps going, records each failure, and exits `2` | [Partial runs](#partial-runs) |
| Stored data altered, or wrong passphrase | Decryption fails and nothing is restored from it | [Integrity](#integrity) |

## What Atlas retries on its own

### Microsoft Graph requests

Every Microsoft Graph call goes through one retry loop. The Graph SDK's own retry handler is disabled, so retries are never multiplied by a second layer.

| Parameter | Value |
| --- | --- |
| Retried HTTP statuses | `408`, `429`, `500`, `502`, `503`, `504`, `509` |
| Retried unreadable answers | A `2xx` whose JSON body is empty, or ends early on a clean close, so it does not parse |
| `401` | Repeated once per call, with a newly issued access token. A second `401` in the same call ends it |
| Failed Graph token request | Retried like a `5xx` when Microsoft Entra ID did not answer, or answered `408`, `429`, a `5xx`, or `temporarily_unavailable`. After a `429` or `5xx`, the next attempt waits at least 60 s |
| Retried transport errors | Node and undici codes such as `ECONNRESET`, `ETIMEDOUT`, `ENOTFOUND`, `EAI_AGAIN`, `UND_ERR_SOCKET`, and aborted or timed-out transfers |
| TLS certificate failures | Not retried. A certificate that fails verification (`UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `CERT_HAS_EXPIRED`, `SELF_SIGNED_CERT_IN_CHAIN`, and the other OpenSSL verification codes) fails the call on its first attempt, since every retry meets the same certificate |
| Maximum retries | 12, so at most 13 attempts per call |
| Backoff without `Retry-After` | `min(1 s × 2^attempt + random(0 to 1 s), 5 min)` |
| `Retry-After` | Honoured up to 1 hour, plus a release delay of up to a tenth of the wait, kept between 1 and 5 s. Both RFC 9110 forms are read: seconds or an HTTP date |
| `Retry-After` missing, unreadable, or in the past | Exponential backoff as above |
| `Retry-After` below 1 s | Raised to 1 s |
| `Retry-After` above 1 hour | The call fails at once with `ThrottledError` naming the value. The pool or mailbox still cools down for the hour, for the rest of the run |
| `429` or `509` without `Retry-After` | 30 s cooldown for the pool |
| Waiting budget per call | 24 minutes of backoff, `Retry-After`, and cooldown waits, including the cooldown an Outlook call waits out before it is sent. A wait already started runs in full |
| Per-attempt timeout | 60 s by default. 30 min for an Outlook MIME download (`/messages/{id}/$value`), an attachment download (`/attachments/{id}/$value`), and a Teams hosted-content download (`/hostedContents/{id}/$value`), so a large body on a slow link completes. A timed-out request is closed before the next attempt is sent, and a request still waiting for its access token is never sent |
| Idle timeout on a download | 60 s on an Outlook MIME or attachment download and a Teams hosted-content download. When neither the response headers nor any body bytes arrive for 60 s, the request is closed and the attempt is retried as a timed-out transfer |

`500` and `502` are retried because Microsoft Graph returns them for load and gateway faults that clear on their own. `408 Request Timeout` is retried like a `504`, as it already is for a token request. `509 Bandwidth Limit Exceeded` is SharePoint's throttle for a tenant or app over its bandwidth limit, so it is retried and pauses the pool like a `429`.

`501` and every other `4xx` are not retried by this loop: the same request returns the same answer. That includes `423 Locked`, which Microsoft 365 returns for a checked-out or exclusively opened file, and `507 Insufficient Storage`, a target out of quota. A lock is held by a person or an app, and quota is not freed by waiting, so either one fails its item or unit at once rather than spending a 24-minute budget. Before any item, the command exits `1`, because someone has to release the lock or free the space. A `401` is the exception. Graph can reject a token Microsoft Entra ID has only just issued, so Atlas discards the token Graph rejected and repeats the request once with a new one. A `401` that a new token does not clear means the credentials or the tenant are at fault, and it ends the call at once with exit `4` rather than after the 24-minute budget. A run's first read is another exception, see [The first read of a run](#first-reads-of-a-run). A `500` carrying `ErrorMimeContentConversionFailed` is not retried either, because Exchange returns it for an item it can never convert (see [When a message cannot be stored as MIME](/operations/delta-sync#when-a-message-cannot-be-stored-as-mime)). Atlas decides from the HTTP status and structured error codes only, never from message text, which carries request IDs and item IDs whose digits could pass for a status.

An Outlook MIME download (`GET /messages/{id}/$value`) that answers `200` with an empty body is requested again, up to 3 requests in all, 2 s and then 4 s apart. Zero bytes are never an RFC 5322 message, and storing them would pass every later check, since `verify` compares a checksum of zero bytes with zero bytes. If the body stays empty, the message is handled as a failed MIME capture (see [Partial runs](#partial-runs)). Attachments and files can be empty legitimately, so the check covers MIME only. A body shorter than its `Content-Length` fails in transport as `UND_ERR_SOCKET` and is retried as above.

A JSON read that answers `2xx` with a body that does not parse, empty or cut short on a clean close, is retried the same way. Microsoft Graph answered, but the answer is unusable and a repeated read normally gets it whole. A `4xx` with an unparseable body is judged by its status only, so a `404` with an empty body is still not retried.

A token request that Microsoft Entra ID answers with a `429` or `5xx` is held back for at least 60 s by MSAL, the Microsoft library that requests the token, or for as long as Entra's `Retry-After` asks. A repeat inside that window never reaches Entra ID, so Atlas waits at least 60 s between token attempts. An Entra ID outage is retried through the whole budget and ends in `ATLAS_GRAPH_UNAVAILABLE`, exit `3`. A refusal of the credentials (`invalid_client`, an unknown client ID or tenant, an expired secret) is never retried and exits `4`.

The 24-minute budget sits just above the full exponential schedule (1 + 2 + 4 + ... capped at 5 minutes comes to about 23.5 minutes), so backoff alone always gets all 12 retries. Time spent inside a request does not count, so a slow download keeps its retries. One call therefore waits at most about 24 minutes plus one wait of up to 1 hour and 5 s, and so does a whole backup run: see [When retries run out](#when-retries-run-out-on-a-throttle).

That bounds the waiting, not the wall-clock time of a call. The time inside its 13 attempts comes on top:

| Call | Attempts | Waits | Worst case |
| --- | ---: | ---: | ---: |
| Any Graph request with the 60 s timeout | 13 × 60 s = 13 min | 24 min + 1 h 0 min 5 s | about 1 h 37 min |
| Outlook MIME, attachment, or Teams hosted-content download whose body keeps trickling in | 13 × 30 min = 6 h 30 min | 24 min + 1 h 0 min 5 s | about 7 h 55 min |
| Outlook MIME, attachment, or Teams hosted-content download that stalls on every attempt | 13 × 60 s idle = 13 min | about 23.5 min of backoff | about 37 min |

The 7 h 55 min case needs every attempt to receive at least one byte a minute for its full 30 minutes, and Graph to answer the last wait with a 1-hour `Retry-After`. A download that stops sending loses its attempt after 60 s instead, so a stalled server costs the stall row. Each message and attachment has its own call. An empty MIME body starts a new call, up to 3 per message, as described above.

Downloads read their whole body inside the attempt, so the attempt timeout, the idle timeout, the retry on a body cut off mid-transfer, and Ctrl+C cover the body as well as the headers.

An Outlook call waits out its mailbox's cooldown before it takes a [pacing](#pacing) slot, and that wait counts against the same budget. Under a persistent 1-hour throttle the call is sent once the cooldown ends, and the next `429` ends it with `ThrottledError` instead of starting a second hour. A short cooldown, such as the 30 s after a `429` without `Retry-After`, leaves almost the whole budget for the retries after it. The wait before the send is itself capped at one cooldown wait (1 hour plus the release delay): if other requests keep raising the cooldown past that, the call fails with `ThrottledError` without sending anything.

### Long waits

```text
[!] Waiting 60 min, until 2026-11-26T14:05:12Z, for the cooldown on mailbox <object-id> after HTTP 429 ApplicationThrottled with Retry-After 3600 s
[!] Waiting 64 s, until 2026-11-26T13:06:16Z, for backoff before retry 7 of 12 after HTTP 503
```

A wait longer than 60 s prints one warning when it starts, so a run that is waiting can be told from one that hangs. The line names what is waited for, the HTTP status and Graph or network error code that caused it, and when the wait ends, in UTC. Shorter waits print nothing at the default level; with `DEBUG` set, every retry still prints its own debug line. The 60 s threshold is fixed. It sits above the waits a healthy run makes: the 30 s default cooldown, the 60 s hold after a failed token request, and the first six backoff delays.

| Wait | When the line prints |
| --- | --- |
| Cooldown for a mailbox, team, or pool | Once, when the cooldown is raised. Every request parked on it waits for the same end, so ten parked requests share one line. A later `429` prints again only if it moves the end by more than 60 s |
| `Retry-After` that raises no cooldown, such as a `503` | Once per call, before its retry |
| Backoff without `Retry-After` | Once per call and retry, from the seventh retry on (64 s, 128 s, 256 s, then 5 minutes) |
| Hold after a failed token request | Only when Microsoft Entra ID asked for more than 60 s |

A mailbox is named by its object ID only. When the command was given an address, the line says "the mailbox" instead. Under the SDK the line goes to the host's log sink as a `warn` record. With a host coordinator shared by several processes, only the process that received the `429` prints the cooldown line.

### Timed-out and abandoned attempts

```text
$ DEBUG=1 atlas outlook backup -m user@example.com
[.] Retry 1/12 in 62.5s -- Microsoft Entra ID did not issue a Graph token before the attempt timed out: last answer HTTP 429
```

Every request an attempt sends carries that attempt's abort signal, whichever workload sends it. When the attempt times out, the request is closed before the retry goes out, so a slow backend never holds a request and its retry open side by side. A read is also closed at once on Ctrl+C. A write is closed only by its timeout, so a write already on the wire finishes on Ctrl+C (see [Writes that are sent once](#writes-that-are-sent-once)). A `$batch` read sends no further POST once its attempt has ended.

Requests that need an access token at the same time share one token request, so a slow or throttling Entra ID sees one token request per credential, not one per waiting call. An attempt that times out or is cancelled while it waits stops waiting, and its Graph request is never sent, even when the token arrives later. Its timeout is reported as a failed token request naming Entra's last answer, as above, rather than as `ETIMEDOUT`, and is retried like one: after a `429` or `5xx` the next attempt waits at least 60 s, and a write that timed out there is repeated, because it was never sent. Once no request waits for the token request, Atlas aborts it, including any `Retry-After` wait that `@azure/identity`, the library that sends it, was sitting out between its own retries.

An abandoned attempt leaves no open socket, token request, or timer behind, so a command exits as soon as it has printed its result, after a soft stop too. An endpoint that accepts a connection and never answers cannot hold the process open.

### The first read of a run {#first-reads-of-a-run}

```text
[x] "<owner-id>" does not exist in the tenant: Microsoft Graph answered 404 for the user and for its calendars on every read. Verify the owner and try again.
[x]   Atlas code: ATLAS_NOT_FOUND
```

The first Microsoft Graph read of a run decides whether the run happens at all: the mailbox existence check of an Outlook backup, restore, or status (`GET /users/{id}`), the OneDrive drive listing (`GET /users/{id}/drives`, then `/drive` when it lists none), the calendar listing, and the contact folder listing. Microsoft Graph answers `404` for an owner that exists while a directory or mailbox replica lags, so one answer is not taken at its word.

| First read answers | What Atlas does |
| --- | --- |
| `404`, `400`, or another `4xx` not listed below | Reads again 2 s later, then 4 s after that: 3 reads in about 6 s. An answer that clears lets the run continue |
| `404` on all 3 reads of the Outlook existence check | `NotFoundError` (`ATLAS_NOT_FOUND`), exit `7` |
| `404` on all 3 reads of a listing | Reads the owner's directory record, `GET /users/{id}?$select=id`, under the same rule. A `404` there too is `NotFoundError`, exit `7`. Anything else is `GraphUnavailableError`, exit `3` |
| Another `4xx` on all 3 reads | `GraphUnavailableError` (`ATLAS_GRAPH_UNAVAILABLE`), exit `3`, naming the status and code |
| `404 ResourceNotFound` on a OneDrive drive lookup ("User's mysite not found.") | Accepted on the first read: no OneDrive is provisioned, exit `7` |
| `MailboxNotEnabledForRESTAPI` | Accepted on the first read: the mailbox is unlicensed, exit `4` |
| `403` | Classified by its code on the first read, see [Which `403` responses stop a run](#forbidden-responses) |
| `401` or `429` | Not repeated by this rule. The loop above retries a `429`, and repeats a `401` once with a new token. A `401` that survives the new token ends the run as an authentication failure, exit `4` |

An owner that is really gone costs at most 2 extra requests on the existence check and 5 on a listing, about 12 s in all, before exit `7`. The directory check needs `User.Read.All`. Without it, a listing that keeps answering `404` cannot be shown to belong to a missing owner and ends with exit `3`.

The lookup of an email address, which comes before all of these, follows the rule for a `404` only. `GET /users/{address}` and the `mail` filter Atlas tries after it are read 3 times in about 6 s before Atlas believes the address is unknown. Any other `4xx` on the lookup is judged on its first answer. See [Owner lookup](#owner-lookup) for what a believed `404` does.

The rule only delays a verdict within one run, and a run that ends here writes nothing. It differs from the rule for a file, version, or contact photo that answers `404`, which spreads its 3 reads over 24 hours because that verdict removes data from later snapshots. A `404` on a later calendar's, folder's, or drive's changes still fails only that unit, with exit `2`.

### Cooldowns shared across requests

A `429` or a `509` starts a cooldown for every request to the same budget, not only a wait for the one call. Outlook and Teams cooldowns cover one mailbox or team, because Microsoft Graph meters them that way. SharePoint and OneDrive share one tenant-wide cooldown. Overlapping cooldowns do not add up: the longest one wins. When a cooldown ends, waiting requests resume one by one over the release delay instead of in a single burst.

A cooldown keeps the CLI process running only while the command is still working. Once the command has finished or failed, it exits with its code straight away, even when a cooldown of up to an hour is still in force. Requests still waiting on that cooldown are dropped with the process, not sent early.

A host coordinator passed through the SDK fails open: if its shared store is unreachable, requests proceed on their own backoff and a warning is logged, so a coordinator outage never stops a backup. [Throttle handling](/operations/graph-rate-limits#throttle-handling) covers the budgets and the coordinator.

### Pacing

Atlas paces requests below Microsoft's published limits rather than waiting for the first `429`:

| Workload | Pacing |
| --- | --- |
| Outlook | Per mailbox: 9,600 requests per sliding 10-minute window (96% of Microsoft Graph's 10,000) and 4 concurrent requests |
| Teams | 80% of the Microsoft Graph Teams limits, per tenant, per team, and per channel |

Every request counts against the window, including each page of a delta read and each retry attempt. A request that finds its mailbox's window spent waits until earlier requests age out of it, up to 10 minutes, and the run then continues. That wait keeps the CLI process running only while the command is still working, like a cooldown does.

These waits pace requests and count against no retry budget. The first Ctrl+C, or the SDK `signal` option, ends them at once, like a cooldown wait, and the request is not sent.

Concurrency is fixed, not adaptive. A `429` does not lower it; the shared cooldown is what slows the instance down. `atlas teams backup --concurrency` sets how many channels run at once (default 4, maximum 16).

### When retries run out {#when-retries-run-out-on-a-throttle}

| What ran out | Error | Backup | Restore and save |
| --- | --- | --- | --- |
| A `429` or `509` (12 retries or the 24-minute budget), or a `Retry-After` above 1 hour | `ThrottledError` (`ATLAS_THROTTLED`) with the last `Retry-After` attached | The run stops, exit `3` | That item fails and the command continues, exit `2` |
| A `408`, `500`, `502`, `503`, `504`, a `200` whose JSON body did not parse, or a network error | `GraphUnavailableError` (`ATLAS_GRAPH_UNAVAILABLE`) | The run stops, exit `3` | That item fails and the command continues, exit `2` |
| A `4xx` on a run's [first read](#first-reads-of-a-run), for an owner that exists, on all 3 reads | `GraphUnavailableError` (`ATLAS_GRAPH_UNAVAILABLE`) | The run stops before it writes anything, exit `3` | The command stops before it writes anything, exit `3` |

When a call spends its whole budget, a backup sends one small request for the same mailbox, drive, site, or team. If Microsoft Graph answers that request, only [the item](#one-failing-item) failed. If it does not, or the call ended on a throttle, the backup treats the failure as an outage of the whole run. From that moment no Graph call of the run sends a request or starts a wait. Each fails at once with the same error, and requests already sent finish. The run then:

1. Writes the snapshot for every folder, drive, library, calendar, contact folder, or channel it finished before the outage.
2. Leaves each unit it did not finish at its previous sync checkpoint, so the next run reads those changes again. A Graph call the outage stopped is not recorded as a failed file or thread, so it spends none of their retry attempts.
3. Releases the owner lease and exits `3` with the error of the first exhausted call, printed with its `Atlas code` line. An SDK caller gets the result of the run up to the outage as the error's `partial_result`, see [Graph failures](/reference/sdk#graph-failures).

One outage therefore holds a backup for about one budget: 1,411 s of backoff for a `503` without `Retry-After` (1 + 2 + 4 + ... + 256 s, then three waits of 300 s), plus the requests in flight and the one small request, which gets a single attempt of at most 30 s.

The scope is one run, meaning one owner under one lease. A host that backs up many owners at once lets each one spend its own budget, because one mailbox's exhausted calls can come from its own Exchange server rather than from all of Microsoft 365, and the shared [cooldowns](#cooldowns-shared-across-requests) already spread a `429` across owners. Within a run the stop covers every pool: a run that cannot read one pool is incomplete and is rerun either way. A command that loops over owners stops at the first one that ends on an outage: `atlas teams backup --all` does not start the next team, and `atlas sharepoint backup --include-subsites` does not start the next subsite.

A call that is not retried to exhaustion stays the item's own failure and the run continues, as described in [Partial runs](#partial-runs).

A Calendar or Contacts restore lists what each target calendar or contact folder already holds once, before its first entry, to skip what an earlier restore created. When that listing spends its budget, every entry of that calendar or folder fails with the listing error, and the calendar or folder is not listed again in the run. The other calendars and folders still restore, and the command exits `2`. A failed listing is never read as an empty target, so it cannot cause duplicates. See [Microsoft Graph unavailable after retries](/troubleshooting#microsoft-graph-unavailable-after-retries) for the message and what to do.

### One item that never answers {#one-failing-item}

Some items fail on every read while everything around them works, for example a damaged message that Exchange answers with `503` each time. A backup then names the item in its errors, backs up the rest, and exits `2`:

| Item | What the next run does |
| --- | --- |
| Outlook message, calendar event, or contact | Keeps the previous checkpoint of its folder or calendar, so the next run reads the item again |
| OneDrive or SharePoint file | Tries the file again from the [list of failed files](/onedrive-backup#failed-files). No attempt is used |
| Version list of a OneDrive or SharePoint file | The file's current content is in the snapshot. The next run lists its versions again |
| Teams thread | Tries the thread again. No attempt is used |

Waiting for such items is limited. The first one costs a full retry budget. After it, each later failing call is checked after 4 retries, about 15 s, instead of 12. All waiting on failing items after the first may take 24 minutes in total. The next failure past that limit counts as an outage and stops the run, so failing items never hold a run for longer than about two budgets. The items it did not reach stay for the next run.

A `500 ErrorCorruptData` means that Exchange holds a damaged copy of the item. Atlas sends that request once, without retries.

### Owner lookup {#owner-lookup}

```text
[!] Microsoft Graph did not resolve user@example.com (Microsoft Graph did not answer within 15 s). Using the identity registry entry <object-id>.
```

A command given an email address looks it up in Microsoft Graph before its run starts. The identity registry, the tenant's record of every user Atlas has backed up, can stand in for Graph's answer. When it does, Atlas logs the warning above with the reason.

| Command | Graph answers `404` | Graph's retry budget runs out | Graph is slow |
| --- | --- | --- | --- |
| `backup`, `restore`, `restore-version`, `status`, `delete` | Registry entry, after the [3 reads](#first-reads-of-a-run) | Exit `3`, before the owner lease is taken | Waits for the answer |
| `list`, `list-snapshots`, `list-versions`, `list-permissions`, `verify`, `save`, `atlas stats` | Registry entry, after the 3 reads | Registry entry | Registry entry after 15 s |

Commands that work on live data wait for Graph so an address reassigned to a new user resolves to that user, not to the departed one the registry still holds. A spent budget there means Microsoft Graph is down, and the run's next Graph call would only spend a second budget on the same outage while it holds the lease. Commands that only read stored backups need nothing more from Graph, so they wait 15 s at most when the registry holds the address. An address the registry does not hold always goes to Graph with the full budget, and a `404` for it exits `7`. An object ID skips the lookup.

### Writes that are sent once

A restore request that creates something (a message, attachment, event, contact, folder, or a drive file under `--conflict rename` or `--conflict fail`) is retried only on a `429`, a `503` carrying `Retry-After`, or a single `401` with the code `InvalidAuthenticationToken`. Microsoft Graph sends those instead of processing the request: it checks the token before the request reaches Exchange or SharePoint. A `401` with any other code is not repeated.

A `408`, `500`, `502`, `504`, `509`, timeout, or dropped connection after a create may arrive after Microsoft 365 committed it, so repeating the request could leave a duplicate. So may a `2xx` whose body did not parse, which means the create succeeded. The item is reported as `outcome unknown, the item may exist`, counted in the run summary, and listed in the SDK result's `outcomeUnknown` for Outlook, OneDrive, and SharePoint, and the restore continues. A refusal such as a `400` is reported as a plain error. See [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once) for what to check before restoring it again.

A mail folder create is the exception, because Exchange refuses a second folder with the same name under one parent. After an unclear answer Atlas looks the folder up under its parent, uses it when it exists, and creates it once more when it does not, so a restore sends at most two creates for a folder. The lookup is a read with the full retry policy, so it also waits out a short outage.

Once a restore write is on the wire, Ctrl+C lets it finish, up to its timeout, instead of aborting it, and an item it created is counted as restored. An aborted write might exist in the target while Atlas reports it as not written. A write still waiting for its access token when Ctrl+C arrives has not been sent, so it is dropped and reported as not written. A write attempt that times out is closed at its timeout and never sent later. This holds for every workload's restore, including Calendar event updates and deletes and contact photos. Only the waits before a send (backoff, `Retry-After`, cooldowns) end on the first Ctrl+C.

The final chunk of an upload session is such a create, see [Upload sessions](#upload-sessions).

### File transfers (OneDrive and SharePoint)

File content comes from pre-authenticated download URLs rather than through the Graph client, so it has its own retries. Transfers share the `sharepoint_onedrive` cooldown: each waits for it before it starts, and a `429`, or a `503` with `Retry-After`, raises it.

| Parameter | Value |
| --- | --- |
| File-level attempts | 3, with backoff from 2 s capped at 30 s |
| Ranged download | Files over 4 MiB are read in 4 MiB ranges |
| Range timeout | `max(30 s, size in bytes / 256 ms)`, so 30 s for a 4 MiB range |
| Range retries | Up to 5 per range, backoff from 1 s plus up to 1 s of jitter, capped at 30 s. `Retry-After` honoured on `429` |
| Streaming threshold | 64 MiB and above: streamed to storage through a multipart upload |
| Upload part size | Smallest multiple of 8 MiB that fits the file in 10,000 parts, at most 32 MiB. A file or version above 312.5 GiB is refused before its download starts, see [object size limits](/self-hosting/storage#object-size-limits) |
| Expired URL (`401` or `403` from the CDN) | Looked up again. Files of 64 MiB and more resume at the failed range, until 3 refreshed URLs in a row deliver nothing. Smaller files retry once on the fresh URL, then fall back to `/content` |
| Graph `/content` fallback | Files under 64 MiB only. Used when no URL resolves, after an expired URL's one refresh, or after a host answer that is not transient, such as a `404` or a body of the wrong length. Never after a `429`, `5xx`, reset, or timeout from the download host |
| `/content` retries | The [Graph retry rules](#microsoft-graph-requests): up to 12 retries and 24 minutes of waiting, `Retry-After` honoured. The request times out after `max(30 s, size in bytes / 256 ms)` and the body after twice that. A timeout aborts the request and goes to the file-level attempts, not to Graph's retries |
| Truncation check | Each range's length and `Content-Range`, and the total size, must match what Microsoft Graph listed |

`/content` answers with a redirect to the same download hosts, so a failure of the host itself goes to the file-level attempts instead. Falling back would send each file into the same outage under Graph's 24-minute budget. While the hosts fail every request, a file below 64 MiB is given up within these bounds, then listed and the run moves to the next file:

| Host behaviour | File up to 4 MiB | File over 4 MiB, under 64 MiB |
| --- | --- | --- |
| Answers `5xx` at once | About 10 s: 3 requests and the file backoff | About 2 minutes: 3 attempts of 6 range requests with their backoff |
| Never answers | About 100 s: 3 request timeouts of 30 s | About 11 minutes: 3 attempts of 6 range timeouts of 30 s |

Each file given up this way is logged as `Skipping drive file ... after 3 attempt(s)` with the host's answer, and listed as `will retry (no attempt counted yet)`. A failure that already spent the Graph retry budget is not repeated at file level, and stops the run with exit `3` as described in [When retries run out](#when-retries-run-out-on-a-throttle).

A file that still fails is added to the drive's list of failed files, and the drive's sync checkpoint moves on. Each later run fetches the listed files again before processing new changes, up to 5 attempts per file. Failures outside the file do not use an attempt: throttling, a Microsoft Graph `5xx`, a reset or timed-out connection or `/content` request, or a download host that is down, once the retries above are spent, and an expired URL at any file size, even when the fresh URL and `/content` fail too. The same holds for the re-read of a listed file at the start of a run. A `404` on that re-read uses no attempt and keeps the file listed: Atlas drops it as deleted only when the change listing reports the deletion, or when the `404` repeats on 3 runs in a row spanning at least 24 hours. A body of the wrong length or range, and any other `4xx`, use one. [Failed files](/onedrive-backup#failed-files) lists each case and how to fetch a permanently skipped file again. A missing Microsoft Graph permission (`403 accessDenied`) stops the drive instead of costing one file per item. [Snapshot health](/onedrive-backup#snapshot-health) describes the list and the `403` cases.

A failure to write the file to storage is not the file's either, whatever its size: a full disk or quota, an S3 `5xx` after the [storage retries](#storage), or an endpoint that never answers. It fails the drive or library, which keeps its sync checkpoint, so the file is read again by the next run without entering the list. A file of 64 MiB or more is streamed from the download into the multipart upload, and a failure on the storage side of that stream is told apart from a download failure by its type and status, never by its message.

A file too large for S3's 10,000 parts per multipart upload, above 312.5 GiB, is recorded as permanent at once and not retried, because every run would refuse it the same way until the file changes. Microsoft 365 caps a file at 250 GB, so this needs a file larger than the service allows. A historical version of that size is counted as unavailable.

A `404` or `410` on the content of a file version is not taken at its word, because the run listed that version moments earlier and Microsoft Graph returns a `404` during incidents too. Atlas lists the file's versions again: a version that has left the list was purged by retention and is counted as unavailable, not as an error. A version still listed counts as a failed version until the answer repeats on 3 runs in a row spanning at least 24 hours, the rule a failed file's re-read follows. Only the numeric status decides this. [Version failures](/onedrive-backup#version-failures) describes what the run reports.

A file whose content was stored but whose versions were not captured, because the drive failed, the file failed, or Ctrl+C stopped the run in between, is recorded in the cursor. The next run that sees the file captures its versions even though the content is already stored.

During a restore, a file over 4 MiB is uploaded through an upload session in 10 MiB chunks, see [Upload sessions](#upload-sessions). The final chunk is the request that creates the file, so a checksum mismatch found while streaming abandons the session before anything is created.

### Upload sessions {#upload-sessions}

A OneDrive or SharePoint file over 4 MiB, and an Outlook or Calendar attachment of 3 MiB or more, is restored through a Microsoft Graph upload session: a series of chunk `PUT`s, each naming its byte range in `Content-Range`. Sending an intermediate chunk again rewrites the same bytes. The final chunk is the request that creates the file or attachment, so it follows the [sent once](#writes-that-are-sent-once) rule. An attachment's final chunk is also sent again after one more refusal, named in the table.

| Parameter | OneDrive and SharePoint files | Outlook and Calendar attachments |
| --- | --- | --- |
| Chunk size | 10 MiB | About 4 MiB (13 × 320 KiB) |
| Per-attempt deadline | `max(60 s, chunk bytes / 128)` ms, about 82 s for a 10 MiB chunk | The same formula, 60 s per chunk |
| Intermediate chunk | Up to 3 attempts after a `408`, `429`, `500`, `502`, `503`, `504`, `509`, a dropped connection, or the deadline. Waits `Retry-After` or 1 s | The [Graph retry policy](#microsoft-graph-requests): up to 13 attempts within the 24-minute budget |
| Final chunk | Sent again only after a `429`, or a `503` with `Retry-After`, within the 3 attempts | Sent again only after a `429`, or a `503` with `Retry-After`, within the Graph retry policy, and up to 2 times after a `412 ErrorIrresolvableConflict` |
| Any other `4xx` | Not sent again | Not sent again |

Exchange can change a new message by itself within about a second of its create, which was seen on messages with a formatted HTML body. A final chunk that is committing at that moment is refused with `412 ErrorIrresolvableConflict`. The refusal creates nothing, so Atlas sends the same chunk again at once.

The deadline covers sending the chunk and reading the answer. A chunk that passes it is aborted before it is sent again, so two copies of one range are never in flight. It assumes at least about 1 Mbit/s of upload bandwidth: on a slower link, a 10 MiB chunk times out on every attempt.

A final chunk that ends with a `408`, `500`, `502`, `504`, `509`, a `503` without `Retry-After`, a timeout, or a dropped connection may have been committed by Microsoft 365. So may any failure of a final chunk sent again after a throttle, such as a `416` because the session already holds the bytes. Atlas does not send it again and reports the item as an unknown outcome, distinct from a refusal:

```
Report.docx: outcome unknown, the file may exist: the final upload chunk (bytes 10485760-12582911/12582912) ended with HTTP 504 after Microsoft 365 may have committed it. Check the target before restoring it again
```

An Outlook or Calendar attachment is checked before it is reported this way. Atlas counts the attachments with that name on the restored message or event before it opens the session. After an ambiguous final chunk it reads them again at once and then 5, 10, and 15 s later, about 30 s in all. A higher count means Microsoft 365 committed the chunk, so the attachment counts as restored and the log records the ending it overcame. Atlas adds one attachment at a time to a message or event the restore created, so no other write can raise the count. When no read finds the attachment, or a read fails, it stays an unknown outcome, because Exchange can still finish a commit after the last read. Nothing is sent again either way, and Ctrl+C skips the reads. A OneDrive or SharePoint file is not checked.

Any other `4xx` on the first send of the final chunk, or any failure of an intermediate chunk, is reported as `Resumable upload failed at range ...`: nothing was created. Either way the restore continues and exits `2`. See [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once) for what to check.

A failed file upload is not resumed. Atlas deletes the session, giving the `DELETE` 10 s, and the next restore starts a new one. After an unknown outcome the delete can fail because the session already completed, and the warning names `a final chunk with an unknown outcome`. When every chunk was accepted but the session never reported a finished file, Atlas asks it which ranges it still expects before deleting it, and that query has the same 10 s. A failed attachment session is left to expire, since it creates nothing on its own.

Ctrl+C ends an intermediate chunk and any wait at once, so the file or attachment is not created. A final chunk already sent runs to its deadline: the first Ctrl+C returns control within about 82 s for a file and 60 s for an attachment. A final chunk that did not complete cleanly is still named in the result.

### Storage

Atlas uses the AWS SDK for JavaScript v3 with a retry strategy of its own: 3 attempts per request for timeouts, connection errors, throttling (`SlowDown`, `429`), and `500`, `502`, `503`, or `504`, with jittered exponential backoff. Unlike the SDK default, no retry budget is shared between requests, so early failures cannot use up the retries of later ones. A connection that does not open within 10 s, or a socket that stays silent for 5 minutes, ends the attempt, also in the middle of a download. A download that stalls or breaks off is read again from its start. A OneDrive or SharePoint file read as a stream is the [exception](/self-hosting/storage#retries): the command fails, and you run it again. A request the backend never answers fails as `ATLAS_STORAGE_UNAVAILABLE`, exit `3`. [S3 timeouts and retries](/self-hosting/storage#s3-timeouts-and-retries) lists the settings. [Storage request events](/reference/storage-request-events) reports the time each request spent in retries.

| Safeguard | Behaviour |
| --- | --- |
| `Content-MD5` | Sent on every `PutObject`, so the backend rejects a body damaged in transit |
| Create-only writes | Manifests, Teams indexes, version indexes, the data key, and new leases are written with `If-None-Match: *`. An identical object already there is treated as this run's own retried write. A different one fails the run with `ATLAS_STORAGE_FAILURE` and is never overwritten |
| Compare-and-swap | Lease renewal and takeover, the identity registry, and key re-wraps use `If-Match` on the ETag Atlas read |
| Read-back | Manifests, indexes, and delta cursors are read back after upload and compared byte for byte |
| Identity registry contention | Up to 8 attempts, waiting `50 ms × attempt + random(0 to 200 ms)` between them |

::: warning Conditional writes must be enforced
The leases, the data key bootstrap, and the identity registry are only safe on a backend that enforces these conditions. Every command that writes probes the bucket once per process and refuses one that does not, with exit `6`. `atlas storage-check` runs the same probe and reports the result in its `Conditional writes` row. See [Atlas refuses a backend that does not enforce them](/self-hosting/storage#atlas-refuses-a-backend-that-does-not-enforce-them).
:::

See [Create-only snapshot objects and the read-back](/self-hosting/storage#create-only-snapshot-objects-and-the-read-back) and [Metadata is checked before and after it is stored](/security#metadata-is-checked-before-and-after-it-is-stored).

#### Abandoned multipart uploads

Large files are streamed to a staging object through a multipart upload, then promoted. An upload abandoned by a crash keeps its parts, and the bucket keeps billing for them. Three mechanisms collect them:

1. Each OneDrive and SharePoint backup removes staging objects older than 24 hours, and aborts uploads that started more than 24 hours ago and have had no part written since. The second condition keeps a sweep from aborting a slow upload another run is still feeding.
2. Buckets Atlas creates get a lifecycle rule that aborts incomplete multipart uploads after 7 days and expires noncurrent versions after 30 days. The rule is best-effort: a backend that refuses it logs a warning.
3. Deleting an owner's backup aborts all of that owner's uploads at once.

Object Lock retention is set per object at write time, and a delete it refuses exits `8`. See [Immutability and Object Lock](/operations/immutability).

## What happens when a run stops

### Ctrl+C and signals

| Signal | Result |
| --- | --- |
| First Ctrl+C (`SIGINT`) | Soft stop. Microsoft Graph reads, download bodies being read, token requests, retries, and cooldown waits end at once, and their connections are closed, including an Outlook call still waiting for its mailbox's cooldown, request window, or concurrency slot; restore writes already sent finish. Completed work is committed, the lease is released, and the command exits `2` within moments of printing its result |
| Second Ctrl+C | Exits at once with `130`. Nothing more is committed and the lease is left to expire, so a run on the same owner within 10 minutes exits `12` |
| `SIGTERM` | Atlas installs no handler, so Node ends the process at once, as with a second Ctrl+C. The shell reports `143` |

The soft stop covers the long-running commands, such as backup, restore, `restore-version`, and save. A command without it ends at once on the first Ctrl+C. A backup's soft stop starts with its first step, the lookup of the mailbox, drive owner, site, or the teams of `--all`, so a Ctrl+C there exits `2` within moments, even while a token request or a retry wait is pending, and before any lease is taken. A restore or save starts its soft stop after the owner lookup and any confirmation prompt, so a Ctrl+C during the lookup exits `130` before anything is written. A cooldown raised during the run is dropped on Ctrl+C, so an hour-long `Retry-After` does not hold the process open. A call cut short while it waits is never sent: stopping does not turn into an early request to a throttled mailbox. The SDK `signal` option stops the same waits. [Stopping a run](/operations/delta-sync#interruption) describes what a soft-stopped backup saves.

::: tip Soft stop under systemd
`systemctl stop` sends `SIGTERM` by default. Set `KillSignal=SIGINT` in the service unit so a stopped backup commits what it finished and releases its lease, rather than leaving the next run to wait out the 10-minute lease.
:::

### Crash safety and resume

Every workload writes a run in the same order: content first, then the snapshot manifest or index, then the delta cursor. A run that stops anywhere leaves storage pointing only at content that exists.

| Workload | Commit order |
| --- | --- |
| Outlook | Content, manifest, cursor |
| OneDrive, SharePoint | Content, manifest, version index, cursor |
| Contacts, Calendar | Content, manifest, cursor. An interrupted run writes neither |
| Teams | Content, team index, channel cursors |

What an interrupted run leaves behind:

- **Content uploaded before the stop.** Each unique item is stored once, so the next run finds it already stored and skips the upload.
- **No cursor past the last manifest.** The next run starts from the previous cursor and reads the same changes again. A crash between manifest and cursor costs a second snapshot of the same interval and the Microsoft 365 reads, nothing else.
- **Staging objects and multipart parts** for large files, collected as described in [Abandoned multipart uploads](#abandoned-multipart-uploads).
- **The owner lease**, if the process was killed. It expires 10 minutes after its last renewal.

[Commit order for OneDrive and SharePoint](/operations/delta-sync#commit-order-for-onedrive-and-sharepoint) explains why the cursor must come last.

### Delta links

| Situation | What the next run does |
| --- | --- |
| An Outlook folder fails, or a message in it fails | The folder keeps its previous sync checkpoint (delta link), so the run reads those changes again |
| A drive or library fails | That drive keeps its previous checkpoint. Drives that finished advance |
| A drive or library's delta listing ends without `@odata.deltaLink` | The listing stopped early, so the drive fails, keeps its previous checkpoint, and records no deletions. See [Deletions found by a full read](/operations/delta-sync#drive-full-read-deletions) |
| The listing of calendars, contact folders, mail folders, or teams holds fewer items than Microsoft Graph counted | Nothing moves. The run stops before reading any unit and exits `2`. See [Unit listings that end early](#unit-listings) |
| An Outlook folder's delta read ends without `@odata.deltaLink` | The read stopped early, so the folder fails and keeps its previous checkpoint. The run records no removals. See [Retry and error handling](/operations/delta-sync#retry-and-error-handling) |
| A contact's photo request answers `404` | The contact folder's checkpoint moves on. The photo is requested again on each later run, and the contact keeps its previous photo, until the `404` repeats on 3 runs in a row spanning at least 24 hours. See [What is backed up](/contacts-backup#what-is-backed-up) |
| Microsoft Graph rejects the checkpoint (`syncStateNotFound`, `resyncRequired`, `syncStateInvalid`) | Reads the folder, drive, or calendar in full |
| Stale-delta safeguard (Outlook) | A saved checkpoint returns nothing while the previous manifest stored nothing: the checkpoint is discarded and the folder read in full |
| The cursor's snapshot was deleted or quarantined | The checkpoints would skip what that snapshot held, so they are ignored and the owner is read in full |
| A stored cursor is damaged | The run stops before writing. A damaged cursor is never treated as absent |

Atlas has no deletion threshold. A large deletion in Microsoft 365 is recorded as deletions in the next snapshot, and earlier snapshots keep every item. [Delta sync](/operations/delta-sync) covers each case.

## Partial runs

A failure that belongs to one item is recorded against that item and the run continues. The command then exits `2` and prints each failure.

| Scope of the failure | Recorded as |
| --- | --- |
| One Outlook message (MIME or attachments) | A message error. The folder keeps its entries but not its new checkpoint, unless Exchange refused the MIME for good or an attachment's content cannot be read, which keeps the checkpoint ([attachments without a stored object](/reference/cli#attachments-without-a-stored-object)) |
| One Outlook folder | A folder error. The other folders run |
| One OneDrive or SharePoint file | A failed file, retried by the next run up to 5 times |
| The sharing permissions of one OneDrive or SharePoint file or folder | A failed item. Content that changed is still stored, and the next run reads the permissions again |
| One drive or library (for example its delta query) | That drive's error. Other drives run |
| One Teams channel | A channel error. Other channels run. With `--all`, one team's failure does not stop the others |
| One calendar or contact folder | That folder's error |

An exhausted retry budget is never one of these. It stops the backup, see [When retries run out](#when-retries-run-out-on-a-throttle).

Some failures are not the item's fault. Atlas stops the larger unit instead of failing every remaining item the same way. A `403` counts as an `AuthError` here only when its code means a missing permission, see [Which `403` responses stop a run](#forbidden-responses):

| Failure | What stops |
| --- | --- |
| `AuthError` (`ATLAS_AUTH_DENIED`) or `MailboxNotLicensedError` in Calendar or Contacts | The command, with exit `4` |
| `AuthError` or `MailboxNotLicensedError` during an Outlook, OneDrive, or SharePoint restore | The command, with exit `4`. No further item is sent. Items restored before it stay in the target and are logged, with the count, before the error. The SDK call rejects with the error |
| A Calendar or Contacts restore cannot list a target calendar or contact folder, after retries | That calendar or folder: each of its entries is reported failed with the listing error, without another listing. Other calendars and folders run and the command exits `2` |
| `AuthError` in a Teams channel | Sibling channels are cancelled and the command exits `4`. With `--all`, the remaining teams are not started |
| `AuthError` or a missing permission inside a OneDrive drive or SharePoint library | That drive or library, recorded as its error. Other drives still run and the command exits `2` |
| Storage failure while writing a OneDrive or SharePoint file, such as a full disk, a quota, or an S3 `5xx` | That drive or library, recorded as its error with its sync checkpoint kept. Other drives still run and the command exits `2`, or with the storage error's code when the commit then fails too |
| `AuthError` while capturing an Outlook message | That folder, recorded as a folder error. The next folder runs |
| `AuthError` before any item is read, such as resolving the owner | The command, with exit `4` |
| Storage failure while a OneDrive or SharePoint restore reads a file | The command, at that file. The files restored before it stay in the target. See [Backup, restore, and save results](/reference/cli#backup-restore-and-save-results) |
| Storage failure while an Outlook, Calendar, or Contacts restore reads a message, event, contact, attachment, or photo | The command, before that item is created. The items restored before it stay in the target. See [Backup, restore, and save results](/reference/cli#backup-restore-and-save-results) |
| Wrong passphrase, unreadable cursor, storage failure while committing | The command, before anything is written past the last commit |
| A unit listing that ends short of Microsoft Graph's count | The command, before any unit is read, with exit `2`. See [Unit listings that end early](#unit-listings) |

### Which `403` responses stop a run {#forbidden-responses}

Microsoft Graph answers `403 Forbidden` for a missing permission and for other refusals, and only the error code tells them apart. For Outlook, Calendar, Contacts, and Teams, Atlas reads that code:

| Graph error code on the `403` | Reported as | Effect |
| --- | --- | --- |
| `accessDenied`, `ErrorAccessDenied`, `Authorization_RequestDenied` on the first call into a mailbox, while the app's token carries the permission | `GraphAccessRefusedError` (`ATLAS_ACCESS_REFUSED`), naming the mailbox | Ends the run for that mailbox, exit `4`. See [One mailbox or OneDrive refused](/troubleshooting#mailbox-or-onedrive-refused) |
| The same codes otherwise | `MissingGraphPermissionsError` (`ATLAS_AUTH_DENIED`), naming the code and the permissions to grant | Stops as an `AuthError` in the table above, exit `4` |
| `Forbidden` on a Teams call | The same | The same. Teams uses this code for a missing role permission and for a protected API Microsoft has not approved |
| Any other code, or no code | A failure of that request, naming the code Graph sent | Fails the item, channel, folder, or team that request belonged to. The rest of the run continues and the command exits `2` |

A missing-permission code on one item of a backup is checked before it stops the run. If the same app can read the item's mailbox, drive, site, or team at that moment, the permission is there and Microsoft Graph refused that item alone. The item is reported like any other failed item, and the run continues.

Restore applies the same idea to writes. Once Microsoft Graph has accepted one write to the target, such as a created folder, file, message, event, or contact, a later refusal with a missing-permission code fails only its own item. A SharePoint site that blocks `.aspx` uploads is one example. Until a write is accepted, a refused item is recorded and the next one is tried. The restore ends with `ATLAS_AUTH_DENIED`, exit `4`, after 20 refused items, at once when a folder, calendar, or contact folder is refused, or when no write was accepted by the end.

The codes are compared without regard to case. A `403` with no code, such as one from a proxy with no JSON body, does not name a missing permission and is treated as a failure of the request. A `403` that reaches the command before any item is read still exits `4`, whatever its code, since an unwrapped `403` maps to `ATLAS_AUTH_DENIED`; the message then names the code. OneDrive and SharePoint classify their own `403` responses, described in [Failed files](/onedrive-backup#failed-files). A OneDrive or SharePoint restore that ends on a missing permission names `Files.ReadWrite.All` or `Sites.ReadWrite.All`, and any other `403` fails that file.

### Unit listings that end early {#unit-listings}

Every backup first lists the units it will read: calendars, contact folders, mail folders, Teams channels, and with `atlas teams backup --all` the teams. Microsoft Graph pages a listing with `@odata.nextLink` and ends it with a page that has none. A page that lost its link looks the same as the last page, so a listing that ended early would otherwise be taken as the whole collection, and the units on the pages never read would drop out of the snapshot or be recorded as deleted. A restore has the same problem when it lists what the target already holds: an entry on a page never read would be created again as a duplicate. Atlas therefore checks each of these listings against a second signal:

| Listing | Check | When the check fails |
| --- | --- | --- |
| Calendars, contact folders, mail folders (every level of the tree), teams for `--all` | Requested with `$count=true`. The pages must hold at least as many items as the latest `@odata.count` Graph reported. A listing whose pages carry no count at all is logged as a warning and not checked | `ListingIncompleteError` (`ATLAS_LISTING_INCOMPLETE`), exit `2`. The run stops before it reads any unit, so no snapshot is written, no checkpoint moves, and nothing is recorded as removed |
| Calendars, beyond the count | The listing must hold the mailbox's default calendar, flagged by `isDefaultCalendar`. When no listed calendar carries the flag, Atlas reads `GET /users/{id}/calendar` and looks for its ID in the listing. A calendar the previous snapshot holds that the listing omits is read by ID | A listing without the default calendar, an empty one included, is `ListingIncompleteError`, exit `2`, with nothing written. An omitted calendar is recorded as deleted only after a `404` on all 3 reads. One Graph still returns is backed up as usual and reported as a warning. When that read fails with any other error, the calendar and its previous events are kept in the snapshot and the run is partial, exit `2`, until a read either finds the calendar or confirms it gone. An authentication or licence failure still ends the run |
| Contact folders, beyond the count | A folder the previous snapshot holds that the listing omits is read by ID with `GET /users/{id}/contactFolders/{id}`. A folder that still exists has its path rebuilt by reading its parents up to the default Contacts folder, which the listing always reads directly | An omitted folder is recorded as deleted only after a `404` on all 3 reads. One Graph still returns is backed up as usual and reported as a warning. When that read fails with any other error, the folder and its previous contacts are kept in the snapshot and the run is partial, exit `2`. An authentication or licence failure still ends the run |
| The target calendar or contact folder of a restore | Requested with `$count=true`. Microsoft Graph lists only events or contacts, but counts every item the folder holds, such as a message moved into it. A listing that falls short of the count is therefore checked against a second count of the events (`IPM.Appointment`) or contacts (`IPM.Contact`) alone | `ListingIncompleteError` for that calendar or folder: each of its entries is reported failed and nothing is created in it, exit `2`. The other calendars and folders restore |
| Channels of a team | Microsoft Graph refuses `$count` on this listing with `400`. A channel the previous snapshot holds as live that the listing omits is read by ID instead | Only a `404` marks the channel deleted. A channel Graph still returns keeps its previous entry, checkpoint, and threads unchanged, and is reported as a channel error, exit `2`. Any other error fails the team |

The count costs no extra request, except the second count of a restore target that holds other items, which costs one per calendar or folder. The default calendar read is sent only when no listed calendar carries the flag. The calendar, contact folder and channel checks cost one request for each calendar, folder or channel that disappears, plus one per parent level and one default-folder read for a contact folder that still exists. Each is paid once: a calendar or folder already dropped from the snapshot, or a channel already marked deleted, is not read again. More items than counted is accepted, since a unit created while the listing paged is still a real unit. A unit deleted while the listing paged can leave one fewer than counted, which fails that run; the next run lists again.

A unit listed more than once, on one page or across pages, is backed up once per run, from the first copy listed:

| Unit listed twice | Result |
| --- | --- |
| Mail folder or contact folder, including under two parents | Backed up once, at the place it was first listed. Its subfolders are listed once |
| Calendar | Read once. Each of its events has one manifest entry |
| Team, with `atlas teams backup --all` | Backed up once |
| Teams channel | Read by one worker, with one index entry. Its errors are reported once |

In the listings checked with `$count=true`, every copy still counts toward the `@odata.count` check, because Microsoft Graph counted it that way.

## Concurrency guards

Atlas runs one operation at a time per mailbox, drive owner, site, or team. It enforces this with a lease object in storage.

| Guard | Trigger | Result |
| --- | --- | --- |
| Owner lease | A backup, restore, delete, or quarantine starts while another holds the same mailbox, drive owner, site, or team | `ATLAS_OWNER_BUSY`, exit `12`, nothing written |
| Tenant lease | `atlas delete --purge` or a `keys` command runs while any owner lease is live, or the reverse | Exit `12`, or `busy, skipped` and exit `2` for `keys` |
| Lost lease | This run could not renew its lease, or another host took it over | Stops before its next commit, exit `12` |
| Snapshot not newest | `delete -s` names a snapshot newer ones are built on | `ATLAS_SNAPSHOT_NOT_NEWEST`, exit `11` |
| Refused metadata write | A manifest, index, or cursor Atlas built fails its own reader's checks or does not decrypt back | `ATLAS_WRITE_REFUSED`, exit `1`, nothing written |
| Newer format | A stored object was written by a newer Atlas | `ATLAS_FORMAT_UNSUPPORTED`, exit `9` |

| Lease parameter | Value |
| --- | --- |
| Lifetime | 10 minutes after the last renewal |
| Check | Every 60 s the holder reads its lease back, which leaves no version |
| Renewal | Every 5 minutes, by compare-and-swap on the lease's ETag. At most 14 versions per held hour in a versioned bucket |
| Commit margin | A commit is refused once 30 s or less of the lease remain |
| Acquire attempts | 3 |

A storage error during a check or renewal is logged and retried on the next check, a minute later. Only a lease that is gone, replaced, or expired counts as lost. A restore whose storage credentials cannot write the lease (`403`) runs without one and warns that concurrent-run protection is off. [Another operation holds the owner](/troubleshooting#another-operation-holds-the-owner) lists what to do for each case.

::: warning Keep host clocks in sync
Hosts that share a bucket must keep their clocks within a few minutes of each other. A host running ahead sees a live lease as expired and takes it over.
:::

## Integrity

| Check | What it catches |
| --- | --- |
| AES-256-GCM tag | Any change to a stored object. One flipped bit fails decryption |
| Associated data | The header and the object's directory are authenticated, so a ciphertext copied to another owner's path does not decrypt |
| SHA-256 checksum | Checked against the manifest before a restored item is written to Microsoft 365 |
| Wrapped data key | A wrong passphrase fails to unwrap the key before any content is read: `ATLAS_WRONG_PASSPHRASE`, exit `5` |
| `verify` | Downloads, decrypts, and checks the checksum of every object in a snapshot. Every workload's `verify` also offers `--fast`, which only checks that objects exist |

A restore skips an item whose object is missing or fails its tag, names it, restores the rest, and exits `2`. A content object is only read after the snapshot's manifests decrypted under the same key, so a single failing tag means damage to that object, not a wrong key. See [Integrity validation](/security#integrity-validation) for what the tag does and does not prove.

## Key and configuration safety

- `atlas keys rewrap` replaces `_meta/dek.enc` by compare-and-swap, reads the new wrapper back, and proves it opens the same data key. It writes the new passphrase to the configuration only when every tenant succeeded or never had a key; otherwise it exits `2` and leaves the configuration unchanged. The previous wrapper stays as a noncurrent version on a versioned bucket until `atlas keys purge-old-wrappers` removes it. See [Rewrapping the passphrase](/security#rewrapping-the-passphrase).
- The data key is created with a create-only write. Two runs bootstrapping one tenant agree on one key, and Atlas never generates a key over an existing one. The run that loses logs `another run created the data key first; using it` at info level. A warning that the stored key is not the one the run wrote means the backend accepted a second create-only write; check it with `atlas storage-check`.
- The encrypted config store (`~/.atlas/config.enc`) is written to a temporary file with mode `0600`, flushed to disk, and renamed into place, so a crash leaves the previous file intact. Updates take `~/.atlas/config.lock`, and a second update waits up to 10 s for it. A stale lock is removed only when its process no longer exists on the same host.

::: danger Keep a copy of the passphrase elsewhere
Atlas keeps no copy of the config store or its key. Keep a copy of the passphrase and the S3 credentials somewhere other than the backup host. Without the passphrase the backups cannot be read.
:::

## Restore safety

| Workload | Default |
| --- | --- |
| Outlook | Restores into a new `Restore-<timestamp>` folder, or the folder named by `--destination`. There is no in-place restore, and a well-known folder such as Inbox is refused as a destination |
| OneDrive, SharePoint | Restores under `/Restore-<timestamp>` with `--conflict rename`, so no existing file is overwritten. `--in-place` and `--conflict replace` must be asked for |
| Contacts, Calendar | Items are tagged with their source ID, and a rerun skips those already restored. Nothing is overwritten |
| Cross-tenant | `--target-profile` requires an explicit target, checked before any Microsoft Graph or storage call |

Atlas has no dry-run mode. To check a restore first, restore into the default `Restore-<timestamp>` location, or extract the content with `save`, which writes to a local file and never touches Microsoft 365.

## What to check first

When a scheduled run did not exit `0`:

1. Read the exit code against the [table below](#exit-codes-and-whether-to-retry). It tells you whether a rerun can fix it.
2. Read stderr. A classified failure prints an `Atlas code` line, such as `ATLAS_OWNER_BUSY`, which [Troubleshooting](/troubleshooting) indexes.
3. For exit `3`, check the [Microsoft 365 service health](https://admin.microsoft.com/#/servicehealth) page, and schedule the rerun for later rather than immediately.
4. For exit `2` after a restore, check the target for the items marked `outcome unknown` before restoring them again, because their create may have committed. The `Outcome unknown:` summary line counts them, and the SDK result lists them in `outcomeUnknown`.
5. For exit `12`, wait for the other operation, or for the lease to expire, before rerunning.

## Exit codes and whether to retry

| Exit | Meaning | Retry unchanged? |
| --- | --- | --- |
| `0` | Complete | |
| `1` | Unclassified failure, storage failure, or `ATLAS_WRITE_REFUSED` | Once, after reading stderr. A persistent `1` needs a person |
| `2` | Partial run, soft interrupt, or items skipped | Backup: yes, the next backup retries failed items. Items lost for good, such as a message Exchange cannot convert to MIME or a file permanently skipped after 5 attempts, are reported but not retried. Restore: first check the target for items whose create may have committed, see [Restore writes are sent once](/troubleshooting#restore-writes-are-sent-once) |
| `3` | Throttled, network failure, Microsoft Graph `5xx`, or an S3 endpoint that never answered, after retries. Also a run's first read that kept answering `4xx` for an owner that exists. A backup in which every folder, drive, or channel failed because Microsoft Graph was unavailable exits `3`, because the first exhausted call stops the run | Yes, later |
| `4` | Authentication, permission, or licence | No. Fix consent or licensing |
| `5` | Wrong passphrase | No. Supply the original passphrase |
| `6` | Invalid configuration | No |
| `7` | Not found. For a mailbox, drive owner, or its first listing, only after the `404` repeated on 3 reads, see [The first read of a run](#first-reads-of-a-run) | No |
| `8` | Object Lock retention or legal hold | No, not before the retention ends |
| `9` | Unreadable or newer-format stored content | No. Quarantine, `save`, or upgrade Atlas |
| `11` | Snapshot is not the newest | No. Delete newer snapshots first |
| `12` | Owner or tenant busy, or lease lost | Yes, after the other operation ends or within 10 minutes |
| `130` | Second Ctrl+C | Yes |

`StorageError` (`ATLAS_STORAGE_FAILURE`) covers many causes, so its cause decides the exit: `4` for a `401` or `403`, `7` for a `404`, `3` for a network error or a transient status, and `1` otherwise. The full contract, including how scripts should branch, is in [CLI exit codes](/reference/cli#exit-codes).

## See also

- [Graph rate limits](/operations/graph-rate-limits): budgets, limits, and the throttle coordinator
- [Delta sync](/operations/delta-sync): sync checkpoints, full backups, and commit order
- [Troubleshooting](/troubleshooting): fixes by error message
- [Security model](/security): encryption, key hierarchy, and integrity checks
- [Storage](/self-hosting/storage): conditional writes, leases, and Object Lock on the backend

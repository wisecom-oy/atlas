import type { Container } from 'inversify';
import type {
  BucketStats,
  CalendarMailboxStats,
  CalendarStatsUseCase,
  ContactsMailboxStats,
  ContactsStatsUseCase,
  DriveStats,
  MailboxStats,
  StatsUseCase,
} from '@wisecom/atlas-types';
import {
  CALENDAR_STATS_USE_CASE_TOKEN,
  CONTACTS_STATS_USE_CASE_TOKEN,
  STATS_USE_CASE_TOKEN,
} from '@wisecom/atlas-types';
import { resolve_stored_owner } from '@/commands/shared/owner-resolution';
import { resolve_site_id } from '@/commands/sharepoint/site-resolution';

/** A service `atlas stats` reports on. */
export type StatsServiceName = 'outlook' | 'onedrive' | 'sharepoint' | 'calendar' | 'contacts';

/** One service's stats, tagged with the service so the presenter needs no shape sniffing. */
export type CollectedStats =
  | { readonly service: 'outlook'; readonly stats: BucketStats | MailboxStats }
  | { readonly service: 'onedrive' | 'sharepoint'; readonly stats: DriveStats }
  | { readonly service: 'calendar'; readonly stats: CalendarMailboxStats }
  | { readonly service: 'contacts'; readonly stats: ContactsMailboxStats };

/** The scope flags and `--service` value that pick which stats to collect. */
export interface StatsScope {
  readonly mailbox?: string | undefined;
  readonly owner?: string | undefined;
  readonly site?: string | undefined;
  /** Commander has already rejected anything outside `STATS_SERVICES`. */
  readonly service?: string | undefined;
}

/** What `atlas stats` reports with no scope flag and no `--service`. */
const DEFAULT_SERVICES: readonly StatsServiceName[] = ['outlook', 'onedrive', 'sharepoint'];

/** Services whose stats exist only per mailbox, so they need `--mailbox`. */
const MAILBOX_ONLY_SERVICES: readonly string[] = ['calendar', 'contacts'];

/** Determines which services to query from the scope flags and `--service`. */
export function resolve_stats_services(scope: StatsScope): StatsServiceName[] {
  const scoped: StatsServiceName[] = [];
  if (scope.mailbox) scoped.push('outlook');
  if (scope.owner) scoped.push('onedrive');
  if (scope.site) scoped.push('sharepoint');
  if (scoped.length > 1) {
    throw new Error('Use only one of --mailbox, --owner, or --site at a time');
  }

  const requested = scope.service ?? 'all';
  const [scoped_service] = scoped;
  if (scoped_service !== undefined) {
    if (requested === 'all') return [scoped_service];
    // --mailbox scopes Outlook unless --service picks another mailbox workload.
    const mailbox_service =
      scoped_service === 'outlook' && MAILBOX_ONLY_SERVICES.includes(requested);
    if (requested === scoped_service || mailbox_service) return [requested as StatsServiceName];
    throw new Error(`--service ${requested} conflicts with the ${scoped_service} scope flag`);
  }
  if (MAILBOX_ONLY_SERVICES.includes(requested)) {
    throw new Error(`--service ${requested} needs --mailbox: its statistics are per mailbox`);
  }
  return requested === 'all' ? [...DEFAULT_SERVICES] : [requested as StatsServiceName];
}

/** Fetches stats for one service, resolving the mailbox, owner or site the scope flag names. */
export async function collect_service_stats(
  container: Container,
  tenant_id: string,
  service: StatsServiceName,
  scope: StatsScope,
): Promise<CollectedStats> {
  switch (service) {
    case 'outlook':
      return { service, stats: await collect_outlook_stats(container, tenant_id, scope) };
    case 'onedrive':
      return { service, stats: await collect_onedrive_stats(container, tenant_id, scope) };
    case 'sharepoint':
      return { service, stats: await collect_sharepoint_stats(container, tenant_id, scope) };
    case 'calendar': {
      const calendar = container.get<CalendarStatsUseCase>(CALENDAR_STATS_USE_CASE_TOKEN);
      const mailbox_id = await resolve_scoped_mailbox(container, tenant_id, scope);
      return { service, stats: await calendar.get_calendar_stats(tenant_id, mailbox_id) };
    }
    case 'contacts': {
      const contacts = container.get<ContactsStatsUseCase>(CONTACTS_STATS_USE_CASE_TOKEN);
      const mailbox_id = await resolve_scoped_mailbox(container, tenant_id, scope);
      return { service, stats: await contacts.get_contacts_stats(tenant_id, mailbox_id) };
    }
  }
}

/** Bucket-wide Outlook stats, or one mailbox's when `--mailbox` is given. */
async function collect_outlook_stats(
  container: Container,
  tenant_id: string,
  scope: StatsScope,
): Promise<BucketStats | MailboxStats> {
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);
  if (!scope.mailbox) return stats.get_bucket_stats(tenant_id);
  return stats.get_mailbox_stats(
    tenant_id,
    await resolve_scoped_mailbox(container, tenant_id, scope),
  );
}

/** Tenant-wide OneDrive stats, or one owner's when `--owner` is given. */
async function collect_onedrive_stats(
  container: Container,
  tenant_id: string,
  scope: StatsScope,
): Promise<DriveStats> {
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);
  if (!scope.owner) return stats.get_onedrive_stats(tenant_id);
  const owner = await resolve_stored_owner(container, tenant_id, scope.owner);
  return stats.get_onedrive_stats(tenant_id, owner.object_id);
}

/** Tenant-wide SharePoint stats, or one site's when `--site` is given. */
async function collect_sharepoint_stats(
  container: Container,
  tenant_id: string,
  scope: StatsScope,
): Promise<DriveStats> {
  const stats = container.get<StatsUseCase>(STATS_USE_CASE_TOKEN);
  if (!scope.site) return stats.get_sharepoint_stats(tenant_id);
  return stats.get_sharepoint_stats(
    tenant_id,
    await resolve_site_id(container, tenant_id, scope.site),
  );
}

/** The `--mailbox` object ID, looked up the way commands that read stored backups do. */
async function resolve_scoped_mailbox(
  container: Container,
  tenant_id: string,
  scope: StatsScope,
): Promise<string> {
  if (!scope.mailbox) throw new Error('--mailbox is required for per-mailbox statistics');
  return (await resolve_stored_owner(container, tenant_id, scope.mailbox)).object_id;
}

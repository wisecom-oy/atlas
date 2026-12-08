import type { Container } from 'inversify';
import { logger } from '@wisecom/atlas-core';
import type {
  TeamsCatalogUseCase,
  TeamsChannelPage,
  TeamsChannelPageOptions,
} from '@wisecom/atlas-types';
import { TEAMS_CATALOG_USE_CASE_TOKEN } from '@wisecom/atlas-types';
import { read_listing, report_unreadable_keys } from '@/command-unreadable-objects';
import { print_json, run_with_json_logging } from '@/commands/shared/json-output';
import { resolve_tenant_id } from '@/commands/sharepoint/command.handlers';
import type { TeamsTenantOptions } from '@/commands/teams/command.handlers';
import { print_channel_page } from '@/commands/teams/channel-page.view';
import { banner_title } from '@/ui/banner-title';
import { Banner } from '@/ui/components/banner';
import { render_static_view } from '@/ui/render';

export interface TeamsReadOptions extends TeamsTenantOptions {
  team: string;
  snapshot: string;
  channel: string;
  cursor?: string;
  limit?: string;
  json?: boolean;
}

/**
 * Prints one page of a channel's stored threads, or with `--json` the page record. Reads storage
 * only. A damaged message leaves the rest of the page printed and exits 9 naming its key.
 */
export async function execute_teams_read(
  container: Container,
  options: TeamsReadOptions,
): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const catalog = container.get<TeamsCatalogUseCase>(TEAMS_CATALOG_USE_CASE_TOKEN);
  const json = options.json === true;
  // The use case refuses a limit outside 1 to 200, or a foreign cursor, before it reads storage.
  const listing = await run_with_json_logging(json, () =>
    read_listing(() =>
      catalog.read_channel_page(
        tenant_id,
        options.team,
        options.snapshot,
        options.channel,
        channel_page_options(options),
      ),
    ),
  );

  if (json) {
    print_json(listing.result);
  } else {
    await render_static_view(<Banner title={banner_title('teams', 'Read')} />);
    print_channel_page(listing.result);
    print_next_page_command(listing.result, options);
  }
  report_unreadable_keys(listing.unreadable_keys);
}

/** The page options the flags select; `--limit` is passed on as a number for the use case to check. */
function channel_page_options(options: TeamsReadOptions): TeamsChannelPageOptions {
  return {
    cursor: options.cursor,
    limit: options.limit === undefined ? undefined : Number(options.limit),
  };
}

/** Prints the command that reads the next page, when more threads follow. */
function print_next_page_command(page: TeamsChannelPage, options: TeamsReadOptions): void {
  if (page.next_cursor === undefined) return;
  const flags = [
    `--team ${options.team}`,
    `-s ${options.snapshot}`,
    `--channel ${options.channel}`,
    ...(options.limit === undefined ? [] : [`--limit ${options.limit}`]),
    ...(options.tenant === undefined ? [] : [`-t ${options.tenant}`]),
    `--cursor ${page.next_cursor}`,
  ];
  console.log('');
  logger.info('More threads follow. Read the next page with:');
  console.log(`  atlas teams read ${flags.join(' ')}`);
}

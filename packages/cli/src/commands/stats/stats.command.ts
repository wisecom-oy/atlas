import { Option } from 'commander';
import type { Command } from 'commander';
import type { Container } from 'inversify';
import type { AtlasConfig } from '@wisecom/atlas-core';
import { ATLAS_CONFIG_TOKEN } from '@wisecom/atlas-core';
import { print_bucket_stats, print_mailbox_stats } from '@/commands/stats/outlook.view';
import { print_drive_stats } from '@/commands/stats/drive.view';
import { print_calendar_stats, print_contacts_stats } from '@/commands/stats/full-snapshot.view';
import {
  collect_service_stats,
  resolve_stats_services,
  type CollectedStats,
} from '@/commands/stats/stats-collection';
import {
  reject_retired_short,
  with_tenant,
  STATS_SERVICES,
} from '@/commands/shared/shared-options';
import { register_stats_storage_command } from '@/commands/stats/storage.command';
import { print_json, run_with_json_logging } from '@/commands/shared/json-output';

type ContainerFactory = () => Container;

interface StatsOptions {
  tenant?: string;
  mailbox?: string;
  owner?: string;
  site?: string;
  service?: string;
  top?: string;
  json?: boolean;
}

const DEFAULT_TOP = '20';

/** Registers the `atlas stats` subcommand for storage statistics. */
export function register_stats_command(program: Command, get_container: ContainerFactory): void {
  const command = program
    .command('stats')
    .description(
      'Show backup statistics for Outlook, OneDrive, and SharePoint, and per mailbox for Calendar and Contacts',
    )
    .option(
      '-m, --mailbox <email|id>',
      'statistics for one mailbox: Outlook, or Calendar or Contacts with --service',
    )
    .option('-o, --owner <email|id>', 'OneDrive statistics for a specific owner')
    .option('--site <url|id>', 'SharePoint statistics for a specific site')
    .addOption(
      new Option('--service <name>', 'limit output to one service').choices([...STATS_SERVICES]),
    )
    .option('--top <n>', 'maximum owner/site rows in drive tables', DEFAULT_TOP)
    .option('--json', 'output raw JSON instead of formatted tables');
  // `-s` was this command's own spelling of --site while it meant --snapshot everywhere else.
  reject_retired_short(command, '-s', '--site');
  with_tenant(command).action((options: StatsOptions) => execute_stats(get_container(), options));
  register_stats_storage_command(command, get_container);
}

/** Collects stats for every selected service, then prints tables or a single JSON payload. */
async function execute_stats(container: Container, options: StatsOptions): Promise<void> {
  const tenant_id = resolve_tenant_id(container, options);
  const services = resolve_stats_services(options);
  const top = parse_top(options.top ?? DEFAULT_TOP);

  const collect = async (): Promise<CollectedStats[]> => {
    const collected: CollectedStats[] = [];
    for (const service of services) {
      collected.push(await collect_service_stats(container, tenant_id, service, options));
    }
    return collected;
  };
  // Resolving -m/-o logs a line; under --json it must not land in front of the payload.
  const collected = await run_with_json_logging(options.json === true, collect);

  if (options.json) {
    const [first] = collected;
    const payload =
      collected.length === 1 && first !== undefined
        ? first.stats
        : Object.fromEntries(collected.map(({ service, stats }) => [service, stats]));
    print_json(payload);
    return;
  }
  for (const result of collected) {
    await print_service_stats(result, top);
  }
}

/** Dispatches to the view of the service the stats came from. */
async function print_service_stats(collected: CollectedStats, top: number): Promise<void> {
  switch (collected.service) {
    case 'outlook':
      if ('mailbox_count' in collected.stats) return print_bucket_stats(collected.stats);
      return print_mailbox_stats(collected.stats);
    case 'onedrive':
    case 'sharepoint':
      return print_drive_stats(collected.stats, top);
    case 'calendar':
      return print_calendar_stats(collected.stats);
    case 'contacts':
      return print_contacts_stats(collected.stats);
  }
}

/** Resolves the tenant ID from CLI flag or config. */
function resolve_tenant_id(container: Container, options: StatsOptions): string {
  if (options.tenant) return options.tenant;
  return container.get<AtlasConfig>(ATLAS_CONFIG_TOKEN).tenant_id;
}

/** Parses and validates the --top row limit, which commander always supplies. */
function parse_top(raw: string): number {
  const value = Number.parseInt(raw, 10);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error('--top must be a positive integer');
  }
  return value;
}

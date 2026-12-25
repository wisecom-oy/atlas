import type { Container } from 'inversify';
import type { AtlasConfig } from '@wisecom/atlas-core';
import { ATLAS_CONFIG_TOKEN, logger } from '@wisecom/atlas-core';
import { compose_target_container } from '@/container';
import { track_command_container } from '@/adapters/command-process-holds';
import type { KeyValueItem } from '@/ui/components/key-value-list';

/** The destination option of a restore command, as the operator typed it. */
export interface RestoreTargetOption {
  readonly target_profile: string | undefined;
  readonly target: string | undefined;
  /** How messages name the option, e.g. `--target-owner`. */
  readonly flag: string;
  /** Where the restore writes without a target, e.g. `the source mailbox`. */
  readonly default_destination: string;
}

/**
 * Refuses a restore whose destination would be a guess, before any Graph or storage call.
 *
 * Object IDs differ between tenants, so a cross-tenant restore needs its target, and an empty or
 * blank one counts as missing: it is what an unset shell variable leaves behind (issue #1137).
 * Within the source tenant an empty target keeps meaning the default destination, because 7.x
 * scripts pass one for that, but the restore says so. A blank one never named an owner or site.
 */
export function validate_restore_target(option: RestoreTargetOption): void {
  const { target_profile, target, flag, default_destination } = option;
  const is_missing = target === undefined || target.trim() === '';
  if (!is_missing) return;
  if (target_profile !== undefined) {
    throw new Error(
      `--target-profile requires ${flag}: object IDs differ between tenants, so the destination is never guessed.`,
    );
  }
  if (target === undefined) return;
  if (target !== '') {
    throw new Error(`${flag} contains only whitespace. Name a target, or leave the option out.`);
  }
  logger.warn(`${flag} is empty, so this restore writes to ${default_destination}.`);
}

/**
 * The container a restore's writes go through. A target profile swaps in its Graph credentials
 * while storage, region, and passphrase stay the source's; without one, the source container is used.
 * A target container is tracked, so its cooldowns stop holding the process once the command ends.
 */
export function resolve_restore_container(
  container: Container,
  target_profile: string | undefined,
): Container {
  if (target_profile === undefined) return container;
  return track_command_container(
    compose_target_container(container.get<AtlasConfig>(ATLAS_CONFIG_TOKEN), target_profile),
  );
}

/** Banner rows naming the target profile and its tenant; empty when the restore stays in the source tenant. */
export function target_profile_items(
  target_profile: string | undefined,
  restore_container: Container,
): KeyValueItem[] {
  if (target_profile === undefined) return [];
  return [
    { label: 'Target profile', value: target_profile },
    {
      label: 'Target tenant',
      value: restore_container.get<AtlasConfig>(ATLAS_CONFIG_TOKEN).tenant_id,
    },
  ];
}

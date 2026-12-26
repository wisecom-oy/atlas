/**
 * Settles a mail folder create that ended without a clear answer (issue #1167).
 *
 * A create POST is sent once, because Graph can commit it and still answer `5xx` or drop the
 * connection. For a message that leaves an unknown outcome to report. A folder can be settled:
 * Exchange refuses a second folder of the same name under one parent, so looking the name up shows
 * whether the create landed, and sending it once more cannot make a second folder.
 */
import type { MailFolder } from '@wisecom/atlas-types';
import { WriteOutcomeUnknownError } from '@wisecom/atlas-types';
import { describe_graph_error, is_network_error } from '@wisecom/atlas-m365-graph';
import { is_run_fatal_error } from '@wisecom/atlas-core/services/shared/error-classification/run-fatal-error';
import { is_active_run_cancelled } from '@wisecom/atlas-core/services/shared/graph-traffic/graph-request-context';
import { logger } from '@wisecom/atlas-core/utils/logger';

/** One create, and one more when the lookup after it does not find the folder. */
const MAX_FOLDER_CREATES = 2;

/** Exchange's refusal of a second folder with the same name under one parent. */
const FOLDER_EXISTS_CODE = 'ErrorFolderExists';

/** The Graph calls that create one folder and find it by name under its parent. */
export interface RecoverableFolderCreate {
  readonly create: () => Promise<MailFolder>;
  readonly find: () => Promise<MailFolder | undefined>;
  /**
   * Whether a folder that was there before the first create may be used. True under a parent, where
   * two source folders can share a name Exchange treats as one. False at the top of the mailbox,
   * where such a folder belongs to the user or to another restore.
   */
  readonly may_use_existing: boolean;
}

/**
 * Creates a folder, looking it up after an unclear answer and creating it once more when it is not
 * there. Throws the create's own failure when that does not settle it.
 */
export async function create_folder_settling_outcome(
  folder: RecoverableFolderCreate,
): Promise<MailFolder> {
  let may_be_ours = folder.may_use_existing;
  for (let creates = 1; ; creates++) {
    try {
      return await folder.create();
    } catch (err) {
      const unclear = leaves_folder_unclear(err);
      if (!unclear && !(may_be_ours && is_folder_exists_refusal(err))) throw err;
      may_be_ours = true;
      const found = await find_after_failed_create(folder, err);
      if (found) return found;
      if (creates >= MAX_FOLDER_CREATES) throw err;
    }
  }
}

/** Looks the folder up, throwing the create's failure when the lookup fails as well. */
async function find_after_failed_create(
  folder: RecoverableFolderCreate,
  create_err: unknown,
): Promise<MailFolder | undefined> {
  logger.debug(`Folder create ended with ${describe_graph_error(create_err)}, looking it up`);
  try {
    return await folder.find();
  } catch (lookup_err) {
    // A refusal for the whole mailbox and Ctrl+C both end the run, so neither may be hidden.
    if (is_run_fatal_error(lookup_err) || is_active_run_cancelled()) throw lookup_err;
    logger.debug(`Folder lookup failed: ${describe_graph_error(lookup_err)}`);
    throw create_err;
  }
}

/** True when the create may have landed, or never reached Graph, so a lookup decides what to do. */
function leaves_folder_unclear(err: unknown): boolean {
  return err instanceof WriteOutcomeUnknownError || is_network_error(err);
}

/** True for Exchange's refusal of a name the parent already holds. */
function is_folder_exists_refusal(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === FOLDER_EXISTS_CODE;
}

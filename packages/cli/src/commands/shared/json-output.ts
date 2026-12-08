import { run_with_log_scope } from '@wisecom/atlas-core/utils/log-context';
import type { LogSink } from '@wisecom/atlas-types';

/** Writes every log line to stderr, keeping stdout for a JSON payload. */
const STDERR_LOG_SINK: LogSink = {
  debug: () => {},
  info: (message) => console.error(message),
  warn: (message) => console.error(message),
  error: (message) => console.error(message),
};

/**
 * Runs `work` with Atlas log lines sent to stderr when `json` is set, so a line such as the
 * mailbox lookup never lands in front of the JSON payload on stdout.
 */
export async function run_with_json_logging<T>(json: boolean, work: () => Promise<T>): Promise<T> {
  return json ? run_with_log_scope({ sink: STDERR_LOG_SINK }, work) : work();
}

/** Prints `value` to stdout as JSON with two-space indentation. */
export function print_json(value: unknown): void {
  console.log(JSON.stringify(value, null, 2));
}

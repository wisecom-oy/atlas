/**
 * Checks of what `doctor` relies on: finding the dispatcher slot fetch really
 * uses, and keeping the re-route probe on this machine when a re-route fails.
 * Hosts the guard must refuse use `.invalid`, so even a broken guard sends
 * nothing to Microsoft 365.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { find_fetch_dispatcher } from '../cli/fetch-dispatcher-check.mjs';
import { GUARD_URL, PROBE_CHILD, probe_reroutes } from '../cli/reroute-probe.mjs';

const exec_file = promisify(execFile);

const GUARD_CHILD = `
import https from 'node:https';
import { createServer } from 'node:http';
const out = {};
try { await fetch('https://guard-check.invalid/v1.0/probe'); out.fetch = 'sent'; }
catch (error) { out.fetch = error.cause?.code ?? error.message; }
out.https = await new Promise((resolve) => {
  const req = https.request('https://guard-check.invalid/token', () => resolve('sent'));
  req.on('error', (error) => resolve(error.code ?? error.message));
  req.end();
});
const server = createServer((req, res) => res.writeHead(204).end());
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
out.loopback = (await fetch('http://127.0.0.1:' + server.address().port + '/')).status;
server.close();
out.blocked = globalThis[Symbol.for('outagesoft-365.probe-guard.blocked')];
process.stdout.write(JSON.stringify(out));
`;

// Refuses every connection without setting the guard marker, so the probe child must not try.
const UNMARKED_BLOCKER = `data:text/javascript,${encodeURIComponent(
  "import net from 'node:net'; net.Socket.prototype.connect = function () { throw new Error('blocked'); };",
)}`;

/** Runs `script` in a fresh node with `imports` preloaded and no inherited NODE_OPTIONS; resolves its JSON output. */
async function run_child_json(imports, script) {
  const args = [
    ...imports.flatMap((url) => ['--import', url]),
    '--input-type=module',
    '-e',
    script,
  ];
  const { stdout } = await exec_file(process.execPath, args, {
    env: { ...process.env, NODE_OPTIONS: '' },
    timeout: 15000,
  });
  return JSON.parse(stdout);
}

/** Makes the dispatcher in `slot` lose `compose` while `fn` runs, then puts it back. */
async function with_uncomposable_slot(slot, fn) {
  const original = globalThis[slot];
  globalThis[slot] = { dispatch: (opts, handler) => original.dispatch(opts, handler) };
  try {
    return await fn();
  } finally {
    globalThis[slot] = original;
  }
}

/** Registers the doctor checks. */
export async function run_doctor_checks(check) {
  await check('doctor finds the one dispatcher slot fetch uses and restores it', async () => {
    const before = await find_fetch_dispatcher();
    assert.equal(before.used.length, 1, JSON.stringify(before));
    const slot = Symbol.for(before.used[0]);
    const dispatcher = globalThis[slot];
    await find_fetch_dispatcher();
    assert.equal(globalThis[slot], dispatcher, 'the marker dispatcher was left in place');
  });
  await check(
    'doctor fails the dispatcher when the slot fetch uses cannot be composed',
    async () => {
      const { used, slots } = await find_fetch_dispatcher();
      const after = await with_uncomposable_slot(Symbol.for(used[0]), find_fetch_dispatcher);
      assert.deepEqual(after.used, [], JSON.stringify({ slots, after }));
    },
  );
  await check('the probe guard refuses off-machine connections and allows loopback', async () => {
    const out = await run_child_json([GUARD_URL], GUARD_CHILD);
    assert.equal(out.fetch, 'EOUTAGESOFT_NOT_REROUTED', JSON.stringify(out));
    assert.equal(out.https, 'EOUTAGESOFT_NOT_REROUTED', JSON.stringify(out));
    assert.equal(out.loopback, 204);
    assert.deepEqual(out.blocked, ['guard-check.invalid', 'guard-check.invalid']);
  });
  await check('the probe child sends nothing when the guard is not installed', async () => {
    const out = await run_child_json([UNMARKED_BLOCKER], PROBE_CHILD);
    assert.deepEqual(Object.keys(out), ['guard'], JSON.stringify(out));
  });
  await check("doctor's probe re-routes fetch and node:https to the local upstream", async () => {
    const probe = await probe_reroutes();
    assert.ok(probe.fetch_ok && probe.https_ok, JSON.stringify(probe.detail));
  });
}

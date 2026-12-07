/**
 * Finds which undici global dispatcher slot `fetch` actually dispatches through.
 *
 * A slot that exists and can be composed proves nothing on its own: on Node 26
 * `undici.globalDispatcher.1` is composable but fetch never reads it. So every
 * composable slot is wrapped with a marker, one fetch goes to a loopback server
 * in this process, and the slot whose marker fired is the one fetch uses. The
 * originals are put back afterwards. Nothing leaves the machine.
 */
import { createServer } from 'node:http';
import {
  create_fetch_dispatcher_slots,
  slot_composable,
  undici_dispatcher_slots,
} from '../preload/undici-dispatchers.mjs';

/** Starts a loopback server that answers every request with 204. */
async function start_loopback_server() {
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(204).end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return server;
}

/** Wraps each composable slot with a marker that records its slot; returns the originals. */
function mark_composable_slots(slots, used) {
  const originals = new Map();
  for (const slot of slots.filter(slot_composable)) {
    originals.set(slot, globalThis[slot]);
    globalThis[slot] = globalThis[slot].compose((dispatch) => (opts, handler) => {
      used.add(slot.description);
      return dispatch(opts, handler);
    });
  }
  return originals;
}

/** Sends one fetch to `url` and swallows its outcome; only which marker fired matters. */
async function fetch_ignoring_outcome(url) {
  try {
    const response = await fetch(url);
    await response.arrayBuffer();
  } catch {
    /* a failed fetch still passed through the slot's dispatcher */
  }
}

/**
 * Resolves { slots, used }: every slot description present, and the composable
 * slots fetch dispatched through (empty when fetch uses none of them).
 */
export async function find_fetch_dispatcher() {
  create_fetch_dispatcher_slots();
  const slots = undici_dispatcher_slots();
  const used = new Set();
  const server = await start_loopback_server();
  const originals = mark_composable_slots(slots, used);
  try {
    await fetch_ignoring_outcome(`http://127.0.0.1:${server.address().port}/`);
  } finally {
    for (const [slot, dispatcher] of originals) globalThis[slot] = dispatcher;
    server.closeAllConnections();
    server.close();
  }
  return { slots: slots.map((slot) => slot.description), used: [...used] };
}

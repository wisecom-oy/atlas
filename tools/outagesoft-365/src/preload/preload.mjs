/**
 * outagesoft-365 preload: re-routes this process's Microsoft 365 traffic to
 * the run's local relay. Loaded with `node --import` through NODE_OPTIONS, so
 * it reaches every node process the command starts (pnpm, workers, the CLI).
 *
 * Global `fetch` is undici. Its global dispatcher sits in a numbered
 * `undici.globalDispatcher.<n>` slot whose number depends on the Node version
 * (see undici-dispatchers.mjs), so every slot present is re-routed. One
 * throwaway `data:` fetch creates the slots. Each dispatcher is then replaced
 * by a composed one that rewrites matching requests' origin to the relay and
 * prefixes the path with the run token and the original origin. Headers are
 * untouched, the client's `response.url` still reports the real URL, and
 * redirects are re-dispatched through the composed dispatcher, so they are
 * re-routed too.
 *
 * This file runs inside someone else's process. It must never throw: any
 * setup failure prints one warning and leaves traffic going direct. The parent
 * `run` notices, because the report says so when the relay saw no requests,
 * or saw token requests but no Graph or transfer request.
 * Even its own modules are imported dynamically inside a try, so a broken
 * install of this tool cannot stop the host process from starting.
 */
let is_m365_host;
let encode_relay_path;
let install_node_https_reroute;
let dispatchers;

const INSTALLED = Symbol.for('outagesoft-365.preload.installed');

/** Prints one warning about a re-route that could not be installed. */
function warn(what) {
  try {
    process.stderr.write(
      `[outagesoft-365] ${what}; this process talks to Microsoft 365 directly\n`,
    );
  } catch {
    /* nothing else can be done from inside a preload */
  }
}

/** Returns the relay-bound dispatch options for an allowlisted https origin, or the options unchanged. */
function reroute(opts, relay_origin, token) {
  try {
    const target = new URL(String(opts.origin));
    if (target.protocol !== 'https:' || !is_m365_host(target.hostname)) return opts;
    return {
      ...opts,
      origin: relay_origin,
      path: encode_relay_path(token, target.origin, opts.path),
    };
  } catch {
    return opts;
  }
}

/** Replaces every undici global dispatcher slot with one that re-routes Microsoft 365 origins. */
function install_fetch_reroute(relay_origin, token) {
  dispatchers.create_fetch_dispatcher_slots();
  const slots = dispatchers.undici_dispatcher_slots();
  const composable = slots.filter(dispatchers.slot_composable);
  if (composable.length === 0) {
    warn('fetch re-route unavailable (no composable undici global dispatcher)');
    return;
  }
  for (const slot of slots.filter((s) => !composable.includes(s))) {
    warn(`fetch re-route incomplete (${slot.description} cannot be composed)`);
  }
  // A re-routed request has the relay's http origin, which `reroute` leaves alone, so a slot that
  // delegates to another composed slot cannot re-route a request twice.
  for (const slot of composable) {
    globalThis[slot] = globalThis[slot].compose(
      (dispatch) => (opts, handler) => dispatch(reroute(opts, relay_origin, token), handler),
    );
  }
}

/** Loads the modules the re-routes need; false (after a warning) if any fails to load. */
async function load_dependencies() {
  try {
    ({ is_m365_host } = await import('../request/m365-hosts.mjs'));
    ({ encode_relay_path } = await import('../request/relay-route.mjs'));
    ({ install_node_https_reroute } = await import('./preload-node-https.mjs'));
    dispatchers = await import('./undici-dispatchers.mjs');
    return true;
  } catch (error) {
    warn(`preload modules failed to load (${error?.name ?? 'error'})`);
    return false;
  }
}

/** Installs both re-routes when OUTAGESOFT_RELAY and OUTAGESOFT_TOKEN are set; otherwise does nothing. */
async function install() {
  const relay = process.env.OUTAGESOFT_RELAY;
  const token = process.env.OUTAGESOFT_TOKEN;
  if (!relay || !token || globalThis[INSTALLED]) return;
  globalThis[INSTALLED] = true;
  if (!(await load_dependencies())) return;
  let relay_url;
  try {
    relay_url = new URL(relay);
  } catch {
    warn('OUTAGESOFT_RELAY is not a URL');
    return;
  }
  try {
    install_fetch_reroute(relay_url.origin, token);
  } catch (error) {
    warn(`fetch re-route failed (${error?.name ?? 'error'})`);
  }
  try {
    install_node_https_reroute(relay_url, token);
  } catch (error) {
    warn(`node:https re-route failed (${error?.name ?? 'error'})`);
  }
}

await install().catch(() => {});

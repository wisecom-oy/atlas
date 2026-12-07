/**
 * Keeps `doctor`'s re-route probe child on this machine. Loaded with
 * `node --import` into the probe child only, never into a `run`.
 *
 * The probe asks for real Microsoft 365 URLs and relies on the preload to send
 * them to the local relay. If a re-route is broken, the request would leave
 * the machine. Every TCP and TLS client socket goes through
 * `net.Socket.prototype.connect`, so that is wrapped: a connection to anything
 * but loopback or a local socket path is destroyed with
 * EOUTAGESOFT_NOT_REROUTED before a DNS lookup or a connect happens. The probe
 * child refuses to send anything unless the guard marker below is set, so a
 * guard that failed to install fails closed too.
 */
import net from 'node:net';

/** Set on globalThis once the guard is in place; the probe child checks it before any request. */
export const GUARD_INSTALLED = Symbol.for('outagesoft-365.probe-guard.installed');
/** Hosts the guard refused, in order, for the doctor's failure detail. */
export const GUARD_BLOCKED = Symbol.for('outagesoft-365.probe-guard.blocked');

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** The connect target from any `Socket#connect` signature: { path } or { host }. */
function connect_target(args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (first !== null && typeof first === 'object') {
    return first.path ? { path: first.path } : { host: first.host ?? 'localhost' };
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { host: typeof args[1] === 'string' ? args[1] : 'localhost' };
}

/** True when `target` stays on this machine. */
function is_local_target(target) {
  if (target.path) return true;
  return LOOPBACK_HOSTS.has(
    String(target.host)
      .toLowerCase()
      .replace(/^\[|\]$/g, ''),
  );
}

/** Wraps Socket#connect so only loopback and local socket connections go ahead. */
export function install_probe_network_guard() {
  const original_connect = net.Socket.prototype.connect;
  const blocked = [];
  net.Socket.prototype.connect = function guarded_connect(...args) {
    const target = connect_target(args);
    if (is_local_target(target)) return original_connect.apply(this, args);
    blocked.push(String(target.host));
    const error = new Error(
      `outagesoft-365 doctor: refused a connection to ${target.host}; the request was not re-routed`,
    );
    error.code = 'EOUTAGESOFT_NOT_REROUTED';
    process.nextTick(() => this.destroy(error));
    return this;
  };
  globalThis[GUARD_BLOCKED] = blocked;
  globalThis[GUARD_INSTALLED] = true;
}

install_probe_network_guard();

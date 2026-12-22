import dgram from 'node:dgram';
import net from 'node:net';

// The lab's network guard. fetch, node:http, node:https and every library on top of them open their connections through
// net.Socket.connect, so the rule sits there: a connection goes to a host on the list or to one of the lab's own ports
// on this machine, or it is refused before a name is looked up. Servers are held to 127.0.0.1 in the same way.

export const MODEL_HOST = 'api.anthropic.com';
export const SPEECH_HOST = 'api.elevenlabs.io';
const LOOPBACK = new Set(['127.0.0.1', '::1', 'localhost']);

/** Whether a request was addressed to this machine: a name of another site that points here is not the lab. */
export const localHost = (host: string | undefined): boolean => /^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '');

export class NetworkBlocked extends Error {
  override readonly name = 'NetworkBlocked';
  constructor() {
    super('the lab does not allow this connection');
  }
}

interface Rules {
  hosts: Set<string>;
  ports: Set<number>;
  installed: boolean;
}

// One set of rules per thread, whichever copy of this module asks.
const KEY = Symbol.for('rais.lab.network');
const holder = globalThis as unknown as Record<symbol, Rules | undefined>;
const rules: Rules = (holder[KEY] ??= { hosts: new Set(), ports: new Set(), installed: false });

/** Opens one of the two outside services; any other name is refused here as well. */
export function allowHost(host: string): void {
  if (host !== MODEL_HOST && host !== SPEECH_HOST) throw new NetworkBlocked();
  rules.hosts.add(host);
}

/** Lets the lab reach one of its own servers. */
export function allowLocalPort(port: number): void {
  rules.ports.add(port);
}

/** Opens what the run's keys are for: nothing without a key, so nothing in a scripted run. */
export function openOutside(keys: { anthropicKey: string | null; speechKey: string | null }): void {
  if (keys.anthropicKey !== null) allowHost(MODEL_HOST);
  if (keys.speechKey !== null) allowHost(SPEECH_HOST);
}

export function networkGuarded(): boolean {
  return rules.installed;
}

function allowed(target: { host?: unknown; port?: unknown; path?: unknown }): boolean {
  if (typeof target.path === 'string') return false;
  const port = Number(target.port);
  const host = typeof target.host === 'string' ? target.host.toLowerCase() : 'localhost';
  if (LOOPBACK.has(host)) return rules.ports.has(port);
  return port === 443 && rules.hosts.has(host);
}

/** What Socket.connect was asked for, in each of the forms node accepts. */
function targetOf(args: readonly unknown[]): { host?: unknown; port?: unknown; path?: unknown } {
  const first = Array.isArray(args[0]) ? (args[0] as unknown[])[0] : args[0];
  if (typeof first === 'object' && first !== null) return first;
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { path: first };
  return { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
}

export function installNetworkGuard(): void {
  if (rules.installed) return;
  rules.installed = true;
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver below
  const connect = net.Socket.prototype.connect as (...args: unknown[]) => net.Socket;
  net.Socket.prototype.connect = function (this: net.Socket, ...args: unknown[]): net.Socket {
    if (!allowed(targetOf(args))) {
      process.nextTick(() => this.destroy(new NetworkBlocked()));
      return this;
    }
    return connect.apply(this, args);
  };
  // Nothing in the lab is reachable from another machine: a server listens on 127.0.0.1 or not at all.
  // eslint-disable-next-line @typescript-eslint/unbound-method -- called with its own receiver below
  const listen = net.Server.prototype.listen as (...args: unknown[]) => net.Server;
  net.Server.prototype.listen = function (this: net.Server, ...args: unknown[]): net.Server {
    const target = targetOf(args);
    if (typeof target.path === 'string' || target.host !== '127.0.0.1') throw new NetworkBlocked();
    return listen.apply(this, args);
  } as typeof net.Server.prototype.listen;
  dgram.Socket.prototype.send = () => {
    throw new NetworkBlocked();
  };
}

// What the phone needs from the Mac, shared by the two that give it: the desktop app (app/phone.mjs) and the
// Terminal host (start.mjs). The pairing key, this Mac's Tailscale address, the link that carries both, and the
// phone's room in the shared server.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { privateHost } from './address.mjs';
import { createPhonePort } from './phone-port.mjs';
import { qrModules } from './qr.mjs';
import { listen } from './server.mjs';
import { openServerCore } from '../../app/server-core.mjs';
import { resolveMoondogStateDirectory } from '../../src/core/state-directory.mjs';
import { resolveMoondogAuthFile } from '../../src/runtime/pi/persistent-credential-store.mjs';
import { coded } from '../../src/runtime/server/protocol.mjs';

const run = promisify(execFile);
export const PHONE_PORT = 47831;

const newKey = () => randomBytes(24).toString('base64url');
async function keyFile(environment) {
  const folder = dirname(resolveMoondogAuthFile(environment));
  await mkdir(folder, { recursive: true, mode: 0o700 });
  return join(folder, 'iphone-pairing-key');
}

/** Puts a new key in the old one's place. A host that is open keeps the old one until it is opened again. */
export async function renewPairingKey(environment = process.env) {
  const file = await keyFile(environment);
  const next = `${file}.${process.pid}.new`;
  try {
    await writeFile(next, newKey(), { mode: 0o600 });
    await rename(next, file);
  } catch (error) {
    await rm(next, { force: true });
    throw error;
  }
}

/** The key a phone pairs with, made the first time it is asked for. It is the same for the app and for Terminal. */
export async function pairingKey(environment = process.env) {
  const file = await keyFile(environment);
  try {
    await writeFile(file, newKey(), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  const key = (await readFile(file, 'utf8')).trim();
  if (!/^[A-Za-z0-9_-]{32}$/.test(key)) throw new Error('Invalid iPhone pairing key file.');
  return key;
}

async function tailscaleAddress(environment) {
  // The GUI install on macOS need not add its CLI to PATH.
  for (const cli of ['tailscale', '/Applications/Tailscale.app/Contents/MacOS/Tailscale']) {
    try {
      return (await run(cli, ['ip', '-4'], { encoding: 'utf8', timeout: 4000, env: environment })).stdout.trim();
    } catch (error) {
      if (error.code !== 'ENOENT') break;
    }
  }
  return null;
}

/** The one address the phone reaches this Mac at. */
export async function phoneAddress(environment = process.env) {
  const host = environment.MOONDOG_PHONE_HOST || await tailscaleAddress(environment);
  const assigned = Object.values(networkInterfaces()).flat().some((address) => address?.address === host);
  if (!privateHost(host) || !assigned) {
    throw coded('tailscale_unavailable',
      'Connect Tailscale on this Mac, or set MOONDOG_PHONE_HOST to its Tailscale IPv4 address. Use 127.0.0.1 for Simulator.');
  }
  return host;
}

export const pairingLink = (host, key) => `moondog://pair?host=${host}&key=${key}`;

/**
 * The phone's room in the shared server, as the desktop's window has one. ended resolves with why it ended:
 * nothing, or the error. close() lets go of it; a reply under way goes on in the server.
 */
export function sharePhoneRoom({ port, version, environment = process.env, createClient }) {
  const listeners = [];
  const letGo = () => listeners.splice(0).forEach((listener) => port.removeListener('message', listener));
  const core = openServerCore({
    version, kind: 'phone', environment, createClient,
    connectPage: async ({ again }) => {
      if (again) port.renew();
      return {
        on(event, listener) {
          listeners.push(listener);
          port.on(event, listener);
        },
        start() {},
        postMessage: (message) => port.postMessage(message),
        close: letGo,
      };
    },
  });
  const ended = new Promise((resolve) => core.once('exit', (_code, error) => {
    letGo();
    resolve(error ?? null);
  }));
  return { ended, close: () => core.postMessage({ type: 'quit' }) };
}

/**
 * Everything the desktop app needs to take a phone: listens on the Tailscale address and opens the phone's room.
 * code: the pairing code's rows of "1" and "0", or null where this Mac can't draw one; the link still pairs.
 */
export async function openPhoneHost({ version, environment = process.env, onConnected, listenPort = PHONE_PORT, drawCode = qrModules, createClient }) {
  const host = await phoneAddress(environment);
  const key = await pairingKey(environment);
  const link = pairingLink(host, key);
  const code = await drawCode(link).catch(() => null);
  const port = createPhonePort({ onConnected });
  const server = await listen({ host, port: listenPort, token: key, room: port, generated: join(resolveMoondogStateDirectory(environment), 'generated') });
  const shared = sharePhoneRoom({ port, version, environment, createClient });
  return {
    link, code, address: server.address, ended: shared.ended,
    async close() {
      shared.close();
      await server.close();
    },
  };
}

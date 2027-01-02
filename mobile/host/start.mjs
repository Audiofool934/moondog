// The Mac side of Moondog for iPhone, from Terminal, for a Mac that runs Moondog without its desktop app, which
// does the same under Settings › iPhone (app/phone.mjs). It opens a room for the paired phone in the server that the
// desktop app and the terminal share, as the desktop's window does (app/server-core.mjs): the same conversations,
// models, library and On Air, through the window's own room (app/window-room.mjs) and player
// (app/preview-player.mjs), over a private WebSocket on this Mac's Tailscale address. Where no server can take the
// phone, it runs the `moondog` command itself, and then no other Moondog can be open.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { PHONE_PORT, pairingKey, pairingLink, phoneAddress, sharePhoneRoom } from './phone-host.mjs';
import { qrLines } from './qr.mjs';
import { createPhonePort } from './phone-port.mjs';
import { listen } from './server.mjs';
import { createWindowPreviewPlayer } from '../../app/preview-player.mjs';
import { runWindowRoom } from '../../app/window-room.mjs';
import { resolveMoondogStateDirectory } from '../../src/core/state-directory.mjs';
import { PHONE_HOST } from '../../src/runtime/server/phone-client.mjs';
import { runsWithoutServer, usesServer } from '../../src/runtime/server/protocol.mjs';

const token = await pairingKey();
if (process.argv.includes('--show-key')) {
  console.log(token);
  process.exit(0);
}
const host = await phoneAddress();
const link = pairingLink(host, token);
if (process.argv.includes('--qr')) {
  // The iPhone's Camera, or the app's own scanner, opens this link in Moondog and pairs.
  console.log(['', ...await qrLines(link), ''].join('\n'));
  console.log('Scan this code with your iPhone to pair it with Moondog.');
}
if (process.argv.includes('--copy')) {
  // The phone's Paste button reads this link through Universal Clipboard.
  execFileSync('pbcopy', { input: link });
  console.log('Copied the pairing link. Paste it in Moondog on your iPhone.');
}
const time = () => new Date().toLocaleTimeString();
const port = createPhonePort({ note: (text) => console.log(`${time()} iPhone: ${text}`) });
const server = await listen({ host, port: PHONE_PORT, token, room: port, generated: join(resolveMoondogStateDirectory(), 'generated') });
console.log(
  `Moondog for iPhone is listening on ${host}:${PHONE_PORT}. Run npm run --silent host -- --show-key to view the pairing key.`,
);
const quit = new AbortController();
process.once('SIGINT', () => quit.abort());
process.once('SIGTERM', () => quit.abort());

// The phone's room in the shared server. Resolves with why it ended: nothing, or the error.
async function share() {
  const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
  const shared = sharePhoneRoom({ port, version });
  quit.signal.addEventListener('abort', shared.close, { once: true });
  return shared.ended;
}

// The core in this process, the `moondog` command with no arguments.
async function runAlone() {
  globalThis[Symbol.for('moondog.host')] = {
    ...PHONE_HOST,
    // Ctrl-C lets running replies stop and be saved before the core closes.
    runRoom: (services) => runWindowRoom(services, { port, send: (message) => port.postMessage(message), quit: quit.signal }),
    musicPreviewPlayer: createWindowPreviewPlayer(port),
    closed: async () => {
      await server.close();
      process.exit(process.exitCode ?? 0);
    },
  };
  process.argv.splice(2);
  await import('../../scripts/moondog.mjs');
}

const problem = usesServer() ? await share() : null;
if (!quit.signal.aborted && (!usesServer() || problem?.code === 'phones_unsupported' || runsWithoutServer(problem))) {
  if (problem) console.log(`${problem.message} Trying without it.`);
  port.renew();
  await runAlone();
} else {
  if (problem) console.error(`moondog: ${problem.message}`);
  await server.close();
  process.exit(problem ? 1 : 0);
}

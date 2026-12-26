#!/usr/bin/env node
// The `moondog` command. A terminal whose room runs in the server needs little of Moondog itself, so it
// opens without loading the rest.
import { usesServer } from "../src/runtime/server/protocol.mjs";

const inServer = process.argv.length === 2 && !globalThis[Symbol.for("moondog.host")] && process.stdin.isTTY && process.stdout.isTTY && usesServer();
const next = inServer ? await (await import("../src/surfaces/cli/terminal-command.mjs")).openTerminalRoom() : [];
if (next) {
  process.argv.push(...next);
  await import("../src/surfaces/cli/launcher.mjs");
}

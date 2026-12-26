// `moondog` with nothing after it, when the listening room runs in the server.
import { createApplicationUpdater } from "../../core/application-update.mjs";
import { clientEnvironment } from "../../runtime/server/client-environment.mjs";
import { createRuntimeClient } from "../../runtime/server/runtime-client.mjs";
import { runTerminalClient } from "./terminal-client.mjs";
import { runUpdateCommand } from "./update-command.mjs";

/** Resolves with the arguments of the command to run next, or null when there is none. */
export async function openTerminalRoom() {
  let client = null;
  try {
    const updater = createApplicationUpdater();
    await updater.assertNotUpdating();
    client = createRuntimeClient({ version: await updater.version() });
    const { request, exitCode } = await runTerminalClient({ client, environment: clientEnvironment(),
      checkUpdates: (options) => updater.startupCheck(options),
      runUpdate: (args, options) => runUpdateCommand({ args, updater, deferInstall: true, ...options }) });
    process.exitCode = exitCode;
    return request?.update ? ["update", "--channel", request.update.channel] : null;
  } catch (error) {
    // A Moondog that keeps its own memory open is here, such as an older app. This one joins it as before the server.
    if (error.code === "memory_in_use") return [];
    // A server's words can hold a name or a path, but never codes for the terminal.
    process.stderr.write(`moondog: ${String(error.message).replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ")}\n`);
    process.exitCode = 1;
    return null;
  } finally { client?.close(); }
}

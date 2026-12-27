// `moondog` with nothing after it, when the listening room runs in the server.
import { createApplicationUpdater } from "../../core/application-update.mjs";
import { clientEnvironment } from "../../runtime/server/client-environment.mjs";
import { runsWithoutServer } from "../../runtime/server/protocol.mjs";
import { createRuntimeClient } from "../../runtime/server/runtime-client.mjs";
import { runTerminalClient } from "./terminal-client.mjs";
import { runUpdateCommand } from "./update-command.mjs";

/** Resolves with the arguments of the command to run next, or null when there is none. */
export async function openTerminalRoom() {
  let client = null;
  try {
    const updater = createApplicationUpdater();
    await updater.assertNotUpdating();
    client = createRuntimeClient({ version: await updater.version(),
      onWaiting: (why) => process.stderr.write(why === "ending" ? "Moondog's server is finishing a reply before it stops. Moondog opens after that, or within a minute.\n"
        : "Moondog's server is not answering yet. It is started again if it stays quiet.\n"),
      onRefused: () => process.stderr.write("Another Moondog is open without the server. Opening beside it.\n") });
    const { request, exitCode } = await runTerminalClient({ client, environment: clientEnvironment(),
      checkUpdates: (options) => updater.startupCheck(options),
      runUpdate: (args, options) => runUpdateCommand({ args, updater, deferInstall: true, ...options }) });
    process.exitCode = exitCode;
    return request?.update ? ["update", "--channel", request.update.channel] : null;
  } catch (error) {
    // A server's words can hold a name or a path, but never codes for the terminal.
    const words = String(error.message).replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ");
    // Such as beside an older app, which keeps its own memory open. This terminal joins it as before the server.
    if (runsWithoutServer(error)) {
      if (error.code !== "memory_in_use") process.stderr.write(`moondog: ${words} This terminal runs without it.\n`);
      return [];
    }
    process.stderr.write(`moondog: ${words}\n`);
    process.exitCode = 1;
    return null;
  } finally { client?.close(); }
}

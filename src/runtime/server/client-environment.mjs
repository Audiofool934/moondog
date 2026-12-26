// What a client's environment gives its own room: the terminal it runs in, its language, Moondog's settings,
// and the model and keys set there. It goes with the room and is never saved.
import { coded, RUN_VARIABLES } from "./protocol.mjs";

// What a terminal says about itself. The terminal library reads these from the process, wherever it draws.
const TERMINAL = /^(?:TERM|COLORTERM|COLORFGBG|TERM_PROGRAM(?:_VERSION)?|TERMINAL_EMULATOR|LC_TERMINAL(?:_VERSION)?|TMUX|STY|ZELLIJ|KITTY_WINDOW_ID|GHOSTTY_RESOURCES_DIR|WEZTERM_PANE|WARP_\w+|ITERM_SESSION_ID|WT_SESSION|SSH_CONNECTION|SSH_CLIENT|SSH_TTY|ALACRITTY_\w+|VTE_VERSION|KONSOLE_VERSION|ORCA_\w+|TERMUX_VERSION|NO_COLOR|FORCE_COLOR|PI_\w+)$/u;
// Where things are kept is the server's.
const OWN = /^(?:LANG|LC_ALL|LC_MESSAGES|MOONDOG_(?!STATE_HOME$|CONFIG_HOME$|SERVER$|CODE_CACHE$)\w+)$/u;
const only = (environment, wanted) => Object.fromEntries(Object.entries(environment).filter(([name, value]) => value !== undefined && wanted(name)));
const taken = (name) => TERMINAL.test(name) || OWN.test(name) || RUN_VARIABLES.includes(name);

export const terminalVariables = (environment) => only(environment, (name) => TERMINAL.test(name));
/** What a client sends with its room. */
export const clientEnvironment = (environment = process.env) => only(environment, taken);
/** The same, as it arrives. */
export function readClientEnvironment(sent) {
  if (!Object.entries(sent ?? {}).every(([name, value]) => typeof value === "string" && taken(name))) throw coded("invalid_request", "This client sent a setting the server does not take.");
  return { ...sent };
}
/** The environment of a client's room: the server's own, with what the client sent in place of the same kind. */
export const environmentFor = (sent, own = process.env) => ({ ...only(own, (name) => !taken(name) && name !== "COLUMNS" && name !== "LINES"), ...sent });

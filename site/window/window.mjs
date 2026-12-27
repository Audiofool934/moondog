// The window's document: its frames, held while nobody sees it, then the host, so the app's renderer finds its bridge and port, then the
// renderer itself, unchanged, then the few styles for what the page draws in the app's place.
import "./offscreen.mjs";
import "./host.mjs";
import "../../app/renderer/renderer.mjs";
import "./host.css";

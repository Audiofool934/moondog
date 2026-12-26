import { readdir, readFile } from "node:fs/promises";

/** The name in /Volumes of the drive that holds a path, or null for the Mac's own disk. */
export const volumeOf = (whole) => /^\/Volumes\/([^/]+)/u.exec(whole)?.[1].normalize("NFC") ?? null;

/** The mount that holds a path, from the text of Linux's mountinfo: its number and place. */
export function mountOf(whole, mountinfo) {
  let holds = null;
  for (const line of mountinfo.split("\n")) {
    const [id, , , , escaped] = line.split(" ");
    if (!escaped) continue;
    const place = escaped.replace(/\\([0-7]{3})/gu, (_, code) => String.fromCharCode(Number.parseInt(code, 8)));
    const bytes = Buffer.from(place, "latin1").toString("utf8");
    const within = bytes === "/" || whole === bytes || whole.startsWith(`${bytes}/`);
    // The last of two mounts in one place is the one in use.
    if (within && bytes.length >= (holds?.place.length ?? 0)) holds = { id, place: bytes };
  }
  return holds && `${holds.id} ${holds.place}`;
}

/**
 * Says for a path which connected drive holds it, as a text that changes when the drive goes or comes back. It asks the
 * system for its list of drives and never the drives themselves, so a sleeping drive stays asleep and a network drive
 * that has stopped answering holds nothing up. Null where the system has no such list.
 */
export async function connectedDrives(platform = process.platform) {
  if (platform === "darwin") {
    const volumes = new Set((await readdir("/Volumes")).map((name) => name.normalize("NFC")));
    return (whole) => { const volume = volumeOf(whole); return volume && !volumes.has(volume) ? "away" : "here"; };
  }
  if (platform === "linux") {
    // As latin1, because a place's bytes are put together again after its escapes are read.
    const mountinfo = await readFile("/proc/self/mountinfo", "latin1");
    return (whole) => mountOf(whole, mountinfo);
  }
  return null;
}

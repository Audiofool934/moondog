const songId = /^[1-9]\d{0,19}$/u;

// An Apple song URL names its recording directly. An album URL names it in the i parameter.
export function appleMusicSongId(track) {
  const url = URL.parse(track?.catalog_url);
  let linked = null;
  if (url?.protocol === "https:" && url.hostname === "music.apple.com") {
    if (/^\/(?:[a-z]{2}\/)?album\//u.test(url.pathname)) linked = url.searchParams.get("i");
    else linked = /^\/(?:[a-z]{2}\/)?song\/(?:[^/]+\/)?([1-9]\d{0,19})\/?$/u.exec(url.pathname)?.[1] ?? null;
  }
  const id = track?.catalog_id ?? linked;
  return typeof id === "string" && songId.test(id) && (!linked || linked === id) ? id : null;
}

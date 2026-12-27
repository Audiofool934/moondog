// Pictures: one read for the next message, and one opened at full size over the window.
import { make, name } from "./ui.mjs";

const IMAGE_SIDE = 2048;
const IMAGE_KEEP_BYTES = 1_500_000;
const dataOf = (blob) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.addEventListener("load", () => resolve(String(reader.result).split(",")[1] ?? ""), { once: true });
  reader.addEventListener("error", () => reject(reader.error), { once: true });
  reader.readAsDataURL(blob);
});
/** A file as the message carries it. `unnamed` is what a picture without a name is called. */
export async function readImage(file, unnamed) {
  let blob = file;
  let mimeType = file.type;
  // A GIF may move, so it goes as it is; a large still is drawn again at most 2048 pixels on its long side.
  if (mimeType !== "image/gif") {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
    if (scale < 1 || file.size > IMAGE_KEEP_BYTES) {
      const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.88 });
      mimeType = "image/jpeg";
    }
    bitmap.close();
  }
  const data = await dataOf(blob);
  // The window's content policy shows data: images, not blob: ones.
  return { data, mimeType, name: file.name || unnamed, url: `data:${mimeType};base64,${data}` };
}

/** The box a picture opens in. `button(image, className)` draws a small one that opens it. */
export function createLightbox({ box, t }) {
  // A picture that opens at full size over the window; a click anywhere or Escape closes it.
  function button(image, className) {
    const small = make("button", className);
    small.type = "button";
    const picture = make("img");
    picture.alt = image.name ?? "";
    picture.src = image.url;
    small.append(picture);
    name(small, t()("viewImage"));
    small.addEventListener("click", () => show(image));
    return small;
  }
  let opener = null;
  function show(image) {
    const picture = box.querySelector("img");
    picture.src = image.url;
    picture.alt = image.name ?? "";
    opener = document.activeElement;
    box.hidden = false;
  }
  function close() {
    if (box.hidden) return false;
    box.hidden = true;
    box.querySelector("img").removeAttribute("src");
    opener?.focus?.();
    opener = null;
    return true;
  }
  box.addEventListener("click", () => close());
  return { button, close };
}

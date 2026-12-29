# Moondog Brand

Decided by the project owner on 2026-10-27.

## Logo

The logo is drawn by code in [`src/surfaces/brand/logo.mjs`](../../src/surfaces/brand/logo.mjs).
Its dog, headphones, record, craters, and tonearm are measured from the [key visual](moondog-lunar-record/README.md), so the outline is the selected picture's own.
The logo is one ink with no background, and it works on light and dark.
The dog is solid; the bar mosaic and the paper stay with the key visual.
The desktop app's record is that key visual in motion, so it draws the mosaic too, from `logoPlate()` in the same module.

- [`moondog-logo.svg`](moondog-logo.svg) is the full logo, for sizes above 64 px.
- [`moondog-logo-small.svg`](moondog-logo-small.svg) is the small version, for 64 px and below.
  It keeps the vinyl with the rim, two heavy grooves, and a heavy tonearm, and its gaps stay open at 16 px.
Both SVG files follow the reader's light or dark setting.
The window's title-bar mark and the terminal's record draw the same dog through `logoFigure()`.

## App icon

Chosen by the project owner on 2026-12-29, for the desktop app and the iPhone app alike.
It is drawn by code in [`src/surfaces/brand/app-icon.mjs`](../../src/surfaces/brand/app-icon.mjs): the record as the app plays it, with broken grooves, a crescent moon in the earcup and a neck that comes apart.
The dog is the logo's own, eased by a unit or two so its outline is smooth at an icon's size.

- [`moondog-app-icon.png`](moondog-app-icon.png) is the desktop app's icon, in ink on warm paper.
- [`moondog-app-icon-dark.png`](moondog-app-icon-dark.png) is the dark tile, which the listener can choose in the app's Appearance settings on the Mac.

For iOS, `appIconSvg({ bleed: true })` fills the whole square, and the system rounds the corners.

## Changing the logo

Change the numbers in `logo.mjs` or `app-icon.mjs`, never the files it writes, and then run this command:

```sh
node scripts/generate-logo.mjs
```

It writes the SVG files, the app icons, and the project page's icon and link preview, and draws the PNGs with headless Chrome.
Keep the dog's outline as measured unless the project owner decides otherwise.

# Stego brand kit

Stego's identity is a crisp pixel-art Stegosaurus: durable, angular, and a little defiant. The visual system pairs an obsidian interface with electric cobalt and a restrained RGB chromatic fringe used only in hero artwork.

## Core colors

| Token            | Value     | Use                                       |
| ---------------- | --------- | ----------------------------------------- |
| Obsidian         | `#0d0e11` | Primary dark canvas, banner background    |
| Cobalt           | `#346bf1` | Primary mark, hero silhouette, icon badge |
| Cobalt bright    | `#4f7cff` | Small-icon contrast, interactive accents  |
| Cobalt highlight | `#6b94ff` | Pixel stipple and top-edge highlights     |
| Fringe red       | `#ff2e63` | Subtle chromatic offset only              |
| Fringe mint      | `#22e58a` | Subtle chromatic offset only              |
| White            | `#ffffff` | Mono lockup on dark surfaces              |
| Ink              | `#0d0e11` | Mono lockup on light surfaces             |

## Symbol

The symbol is a side-profile Stegosaurus on a strict pixel grid. Required features:

- stepped dorsal plates with visible negative space where the grid allows it
- low, sturdy body and four-legged stance
- tapered tail with paired spikes
- compact head facing right with a single eye cutout
- crisp square pixels, no gradients inside the silhouette

Use `shape-rendering="crispEdges"` for SVG pixel artwork. Do not round individual pixels.

## App icon

Stego in white on a cobalt badge that is a little lighter at the top. White on cobalt stands out on a dark and on a light taskbar; the obsidian badge it replaces vanished on the dark one.

- Every size is made of whole pixels, never scaled down from a larger one. Below 30 px the figure has fewer plates and details.
- Nothing else is on the badge: no halftone, no fringe.
- A nightly build has a violet badge, a development build an obsidian one.
- `node scripts/draw-app-icons.ts` draws all of them.

## Horizon

The picture behind the loading screen and the start pages: one cobalt light low behind the edge of a planet, fine grain in the sky, and Stego on the highest point.

- One light, one hue. A theme with an accent of its own takes that hue in place of cobalt.
- The ground keeps the interface's own background, so text reads there as it does anywhere else.
- Stego stands. It does not walk, float, tilt or grow. Its plates take in the light one after the other, quickly while something loads and slowly while nothing does.
- The light travels along the edge too slowly to be noticed at once. With reduced motion everything holds still.

## Asset inventory

| File                             | Purpose                                      |
| -------------------------------- | -------------------------------------------- |
| `assets/brand/logo-mark.svg`     | 24×24 cobalt pixel mark                      |
| `assets/brand/favicon.svg`       | 16×16 favicon badge                          |
| `assets/brand/logo-icon.svg`     | 128×128 app icon                             |
| `assets/brand/logo-wordmark.svg` | Pixel-accented `STEGO` wordmark              |
| `assets/brand/logo-full.svg`     | Horizontal mark + wordmark lockup            |
| `assets/brand/logo-white.svg`    | White monochrome lockup for dark backgrounds |
| `assets/brand/logo-black.svg`    | Ink monochrome lockup for light backgrounds  |
| `assets/brand/banner-github.svg` | 1280×360 GitHub hero banner                  |
| `apps/web/public/favicon.svg`    | Web favicon copy                             |

## Usage

- Dark UI: prefer the cobalt mark or white lockup on obsidian.
- Light UI: use `logo-black.svg` or the cobalt full lockup when contrast is sufficient.
- The red/mint fringe is decorative chromatic aberration for hero artwork and launch graphics. Do not use it as a general border, alert, or brand gradient.
- Keep clear space around the mark at least equal to two pixel units of the source grid.
- Do not rotate, skew, blur, outline, or redraw the dinosaur as a smooth vector mascot.

## Typography

The wordmark is geometric and pixel-accented. Interface copy uses the product's system font stack; the pixel wordmark is reserved for brand lockups, splash surfaces, and repository artwork.

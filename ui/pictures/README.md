# Pictures

Each SVG file here replaces a drawing in `../art.js`:

| File | Picture |
|---|---|
| `onfoot.svg` | Player on foot |
| `eva.svg` | Player in EVA |
| `spaceship.svg`, `ground.svg`, `gravlev.svg`, `boat.svg` | Vehicles, seen from above, nose up |

If a file is missing or can't be used, the deck shows the `art.js` drawing instead.

## Rules

- **Layers:** put every shape on a layer named `far`, `near`, `glass` or `detail` (the layer's Inkscape name, id or class).
  The deck shades each by its layer and leaves everything else out, so a `reference` layer for tracing is fine.
- **Order:** later layers and shapes cover earlier ones: usually `far`, then `near`, then `glass`, then `detail`.
- **Shapes only:** paths, circles, ellipses, rectangles, polygons and lines. Text, images, filters, colours and
  stroke widths are ignored; the deck adds its own shading, glow and damage colours.
- **Size:** the centre of the canvas (viewBox) is the centre of the picture. The player is about 200 units tall,
  like `onfoot.svg` (viewBox `-100 -100 200 200`). Vehicles are about 200 units long and must fit inside the
  shield ring, about 120 units from the centre.
- **Art:** your own drawings or original references only, no game screenshots or ship art.

Restart the deck after saving a file.

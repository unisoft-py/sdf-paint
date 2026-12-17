# SDF Paint

A drawing tool with a live SDF, right in the browser. Draw a shape in white on black on the left and
its signed distance field shows up on the right as you draw. Save the field as a PNG for a shader or a
game engine.

**[Open SDF Paint](https://unisoft-py.github.io/sdf-paint/)**

Nothing to install. Everything is computed in your browser, and the drawing is never sent anywhere.
The interface is in Russian.

![A smiley drawn on the left and its distance field on the right](docs/sdf.png)

## Features

- **Drawing**: brush, eraser, line, rectangle and ellipse. Shapes can fill or cut out; hold Shift for
  squares, circles and lines in 45° steps.
- **Your own picture**: load a PNG, JPG or WebP, or drop it on the canvas, and pick a threshold by
  brightness or transparency.
- **Live result**: the field is recomputed while you are still drawing the stroke, and the distance to
  the edge is shown under the cursor.
- **Field settings**: size from 64 to 1024 px and spread from 1 to 128 px.
- **Color view**: fill, outline, glow and background, to see at once what the field can do.
- **Saving to PNG**: the field itself, the black and white mask or the color view.
- **Undo and redo**: up to 30 steps.

![The same shape in the color view: white fill, orange outline and glow](docs/color.png)

## Keyboard shortcuts

| Keys | Action |
| --- | --- |
| B, E | brush, eraser |
| L, R, O | line, rectangle, ellipse |
| [ and ] | smaller, larger brush |
| Ctrl+Z | undo |
| Ctrl+Shift+Z or Ctrl+Y | redo |
| Esc | drop the shape you are drawing or the picture you are loading |

They also work in the Russian keyboard layout.

## Using the SDF in an engine

An SDF stores data, not color. In Unity, clear the sRGB checkbox of the texture; in Unreal, turn sRGB
off. Turn compression off if you can. The edge of the shape is where the value is 0.5: lighter inside,
darker outside.

## Requirements

A modern browser with JavaScript on. If the browser distorts canvas pixels to protect you from
fingerprinting, the page warns you: turn that protection off for the site, or the PNG may come out noisy.

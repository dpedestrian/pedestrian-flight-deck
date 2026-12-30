How to add your own art to Pedestrian Flight Deck
=================================================

You can replace the deck's pictures (you, and your ship or vehicle) and its window backgrounds with
your own, and give each ship a picture of its own. A picture can be a drawing (SVG), an image (PNG,
JPG or WebP) or a 3D model (GLB, glTF, OBJ or STL). Your art stays on your PC: the deck never sends it
anywhere or puts it in recordings.

If a file can't be used, the deck simply keeps its own art for that picture, and Settings > Art
tells you why. You can't break the deck with a bad file.


Quick start
-----------

1. In the deck, open Settings > Art and click "Open art folder".
2. Put your picture in the art folder with the right name, for example spaceship.png. Or copy a
   drawing from the "examples" folder up into the art folder and draw over it in Inkscape (free,
   inkscape.org).
3. Back in the deck, click "Reload art". The list shows whether each file was used, and why not.


Where the files go
------------------

    art\spaceship.png             pictures, straight in the art folder
    art\ships\DRAK_Cutlass.glb    a picture for one ship (see "A picture for each ship")
    art\backgrounds\flight.png    backgrounds, in the backgrounds folder
    art\examples\                 the deck's own drawings, to start from (not read by the deck)

Capitals don't matter, and spaces, - and _ count as the same: "On Foot.png", "on-foot.png" and
onfoot.png all work. Names the deck doesn't use are listed in Settings > Art as unused.


Pictures
--------

    onfoot      you, on foot
    eva         you, in EVA
    spaceship   any ship, seen from above, nose up
    ground      ground vehicles, from above, nose up
    gravlev     gravlev bikes, from above, nose up
    boat        boats, from above, nose up

Add the type to the name: spaceship.svg, spaceship.png, spaceship.glb and so on. Keep one file for
each picture. If there are several, the deck tries them in the order SVG, PNG, WebP, GLB, glTF,
OBJ, STL, JPG and uses the first that works.

Every picture should be nose up (or head up). If one points another way, click its "Turn" button
in Settings > Art: each click turns it a quarter to the right, and the deck remembers it. If all
your pictures point the same wrong way, "Turn all" turns every picture file at once, including
ships not loaded yet. "Reset turns" puts every picture back the way it came in, and each model
back to its first side.

Each kind has its strengths:

* Drawings (SVG) match the deck best: it shades them itself, and they turn amber or red as health
  drops. They take the most care to make (see "Drawings" below).
* Images (PNG, JPG or WebP) show as you made them, with a thin outline that turns amber or red as
  health drops.
* 3D models are drawn from above once, in their own colours and textures or in the deck's colour
  (see "3D models" below). After that they cost no more than an image.


Images (PNG, JPG or WebP)
-------------------------

* At most 2 MB. 512 x 512 pixels or larger looks sharp.
* Square, with the picture centred and filling the square: about the full width for you, the full
  length for a vehicle.
* Background: a see-through background is best. If the image has none, but sits on one plain
  colour (all four corners the same), the deck takes that colour out from the edges inward, so
  the same colour inside the picture stays. Settings > Art says what it did. If it guessed wrong,
  click "Keep background". A busy background (a photo, a gradient) is kept: cut the picture out
  first in an image editor.
* Margins: once the background is see-through, the deck trims the empty space around the
  picture, so it fills its place. You don't need to crop it yourself.
* Darker or mid tones read best on the deck.


3D models (GLB, glTF, OBJ or STL)
---------------------------------

* At most 100 MB, 10 million triangles and 15 million points. To reduce a model, use Blender's
  Decimate modifier.
* glTF must be one file: GLB, or glTF with everything embedded. Compressed models work as they are:
  the deck unpacks Draco and meshopt by itself.
* A glTF model shows in its own colours: textures (PNG, JPG or WebP, at most 8192 pixels a side),
  material colours, colours at its points, and see-through and glowing parts. An OBJ can have
  colours at its points; its material file (.mtl) isn't read. If you'd rather have the deck's
  colour, click "Deck's colour" in Settings > Art; "Own colours" brings the model's back. A model
  without colours, or in plain grey, always shows in the deck's colour.
* A texture that is missing or can't be read is left out: that part shows in its plain colour, and
  Settings > Art says how many there were. Textures must be inside the file.
* The model doesn't move: the deck draws it once and keeps the finished picture, so only the first
  time takes a moment. That is one to three seconds for most models, and 10 to 20 for the
  largest, which can also need 3 GB of memory for that time if packed with Draco. A lighter version
  of the same model needs less of both. The deck draws it again when you change the file, its
  side, its turn or its colours.
* While a model is being drawn, Settings > Art shows how far it is. If it takes longer than a
  second, the ship view does too, and the deck's own drawing, or your picture for all ships, shows
  until it is ready. There is no percentage while a large part is unpacked: the deck can't know it.
* A GLB, glTF or OBJ comes in seen from its +Y side with -Z up in the picture, and an STL from its
  +Z side with +Y up. Export a ship with its nose that way and it comes in right.
* Models don't agree on which way is up. If yours comes in seen from the side or pointing the
  wrong way, use its "Other side" and "Turn" buttons in Settings > Art. The deck remembers them.


A picture for each ship
-----------------------

Put a picture in the ships folder, named after the ship. Either name works: the ship's name, such
as "Drake Cutlass Black", or its class name, the name the game uses inside, such as
DRAK_Cutlass_Black. When you're in the ship, Settings > Art shows both. The ship's name with the
maker's short code works too: anvl-f8c-lightning for "Anvil F8C Lightning". Any picture type works:
ships\Drake Cutlass Black.png, ships\drake-cutlass-black.jpg, ships\MISC_Hull_C.glb...

A shorter start of a name covers more ships: ships\Drake Cutlass is used for every Cutlass that
has no file of its own, and ships\Drake for every Drake ship. The name must start the same way
as one of the ship's names: "Cutlass Black" without the maker doesn't match. Ships without a
picture of their own use spaceship, or the deck's own drawing. It works for ground vehicles too.

A ship's picture loads when you get in the ship, so a folder of many ships costs little. Until
then, Settings > Art lists it as "Ready".


Drawings (SVG)
--------------

At most 512 KB and 2,000 shapes. The rules, and why:

* Layers. Put every shape on a layer named far, near, glass or detail. The deck shades each layer
  itself, so pictures match the deck and can turn amber or red as health drops.
    far      parts underneath or further away (darker)
    near     the main body
    glass    canopy, visor, windows
    detail   thin lines on top: panel lines, markings
  In Inkscape, use Layer > Add Layer and type the name. Other programs: name the layer or group's
  id far, near, glass or detail. Shapes on any other layer are left out, so you can keep a
  reference layer to trace over.
* Shapes only. Paths, circles, ellipses, rectangles, polygons and lines are kept. Text, images,
  colours, gradients, filters and stroke widths are ignored, because the deck draws its own.
  Convert text to paths (Path > Object to Path) if you want lettering.
* Order. Later layers and shapes cover earlier ones: usually far, then near, then glass, then
  detail.
* Size. The centre of the page (the viewBox) is the centre of the picture. Use the examples' page,
  -100 to 100 each way. You should be about 200 units tall. Vehicles are about 200 units long and
  must stay within about 120 units of the centre, inside the shield ring.


Backgrounds
-----------

Backgrounds can be SVG, PNG, JPG or WebP, at most 4 MB. Put them in the backgrounds folder:

    flight     in a ship or vehicle, and anywhere not listed below
    onfoot     on foot
    eva        in EVA
    mining     mining

Keep one file per background. If there are two, such as flight.png and flight.jpg, the first in
the order SVG, PNG, JPG, WebP is used.

Each background fills the window and is cropped to fit, so keep anything important near the
middle. 1920 x 1200 suits most screens. Keep it dark and calm: the readings sit on top of it and
need to stay easy to read at a glance.

Your backgrounds keep their own colours when you change the deck's colours. To have SVG
backgrounds change with them, as the deck's own do, tick "Change my own backgrounds with the
colours" in Settings > General. The deck turns the colours set in the drawing (fills, strokes and
gradient stops written as #rrggbb or #rgb) and keeps how light each one is. Draw such a background
in blues, like the deck's own, so it matches the Blue colours as drawn. PNG, JPG and WebP
backgrounds always keep their colours.


What art you may use
--------------------

Use art you made yourself or have the right to use. Don't use screenshots, renders or files from
the game, or traced copies of them. If you share your art with others, you are sharing it under
your own name and rights.


When a file isn't used
----------------------

Settings > Art gives the reason. The usual ones:

* "Not a picture name the deck uses": rename it to one of the names above.
* "Not a plain file": the file is a link to a file somewhere else. Copy the real file into the
  art folder instead.
* "... is used for this picture instead": there are two files for the same picture. Keep one.
* "Background kept: the corners aren't one colour": cut the picture out in an image editor and
  save it as PNG with a see-through background.
* "Uses separate files": export the model again as one .glb file.
* "Can't read this kind of compression": export the model again with Draco or meshopt compression,
  or with none.
* "Damaged or cut off": the file isn't complete, or not what it says it is. Export it again.
* "No shapes on the layers far, near, glass, detail": name your layers.
* "Not valid SVG": save it again from your drawing program, as plain or Inkscape SVG.
* "Too big", "Too detailed", "Not enough memory" or "Took longer than 2 minutes": simplify it (Inkscape: Path > Simplify; Blender: Decimate), or
  make an image smaller or save a background as JPG.
* "The picture could not be shown": the file may be damaged. Save it again.

Delete a file, then click "Reload art", to get the deck's own art back.

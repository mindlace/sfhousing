# Reading San Francisco house fronts

Each picture is a page of up to six houses. Each column is one house, labelled at the top.

Two kinds of page:

- **Street pages** (label = lot number such as 1268041): photos flattened onto the wall. Two photos of the same house, one above the other; some have only one or "no view". The blue dashed lines are where the City's map puts the edges of this lot. The yellow dashed line is where our 3D model expects the roof silhouette. The house to read is the one BETWEEN the blue lines in the TOP photo; use the lower photo to see what the top one hides, if it shows the same house.
- **Reference pages** (label = R000 and up): a plain crop of one house, no lines. Write `-` for align.

Read only what you can see. If a car, tree or the edge of the photo hides something, write `?`. Never guess from the style.

Write one line per house, fields split by `|`, in this order, nothing else on the line:

label|align|type|stories|roof|bay|nbay|win|doorside|doorlevel|entry|stair|garage|garageside|shop|overhang|tone|colour|number|sure|note

- align: is it clear WHICH house belongs to this lot? `ok` = one house is plainly the one between the blue lines: it fills about three quarters or more of the space between them, even if the lines sit up to a couple of metres to one side and a strip of a neighbour shows; `off` = the space is split between two houses so that neither is plainly the one (each has a third or more), or the lines frame a gap, side wall or yard; `bad` = no usable front (blur, wall of trees, extreme close-up, view the wrong way, no view); `?` = cannot tell. Judge from party walls, colour changes and rooflines, not from the yellow line alone: a parapet, or a roof set back behind the front, can differ from yellow. One building may cover several lots: then `ok`. On a page, neighbouring columns are neighbouring lots: if the same house is the main one in two columns, the worse framed of the two is `off`
- type, one of:
  - `GB` gable and bay: steep street gable, bay window, porch; Victorian or Edwardian house
  - `FCB` flat cornice with bays: flat roofline with a cornice, one or more tall bays through the upper floors; row house or flats
  - `FC` flat cornice, no big bay: flat front, few wide windows or a small oriel; early 1900s to 1920s
  - `OG` upper floor over a wide garage: two floors; the upper floor pushed out over the garage, with some period dress (tile, arch, balcony rail, moulding, small gable or hip) and the entry in a low side wing, arch or tunnel; 1930s
  - `SS` stucco with outside stair: straight outside stair up one side to an arched entry, wide or bowed window over the garage; 1920s
  - `PB` postwar box over garage: two floors, plain, little or no ornament, plain door at the pavement beside the garage, front often in two planes; 1940s to 50s
  - `MR` Marina-style row house or flats: three floors (two of rooms over a garage), stucco or half-timber, Mediterranean, Tudor or plain 1930s dress: tile strip, slope or low gable at the street, balconies, arched windows, square or angled window bay; 1920s to about 1941
  - `CT` raised cottage: one floor of rooms, gable or hip roof, over a basement or garage, narrow lot, houses close together; often one bay
  - `SH` shop with rooms above: shop glass at the pavement, one or more floors of rooms above
  - `DH` detached house: gaps at the sides, hip or gable roof, garden
  - `MB` modern box: plain walls, big panes or full-width decks, no period ornament; 1960s on
  - `AP` apartment block: bigger than a row house: four or more floors, or more than about 12 m wide with many like windows
  - `CO` commercial or other: no homes to be seen (one-floor shop, office, church, school, garage, works)
  - `OT` none of these fits: say what it is in the note. A corner house seen from its long side: give the type if you can tell it, and write `side wall` in the note
  - `?` cannot tell
- stories: floors seen at the street, counting the garage or raised basement floor as one if it has a door or garage in it
- roof, as seen from the street: `gable` (steep or low gable facing the street), `hip`, `slope` (side gable or a full tile or shingle slope), `tile` (flat with a narrow tile or shingle strip along the edge), `shaped` (curved or stepped parapet), `cornice` (flat with a projecting cornice), `plain` (flat, little or no cornice), `other`, `?`
- bay: `angled`, `square`, `round`, `full` (the whole upper floor pushed out), `none`, `?`. A small oriel on one floor counts by its shape
- nbay: number of bays side by side, `?`
- win: windows across the top full floor, `?`. A group under one frame counts as one
- doorside: `left`, `right`, `centre`, `?`
- doorlevel: `ground` or `upper` (reached by outside steps of about a metre or more), `?`
- entry: `porch` (columns or roof stands out), `recessed`, `tunnel` (deep arch with a stair or passage inside), `flush`, `?`
- stair: `straight` (outside, toward the street), `side` (outside, along the wall), `inside` (inside the tunnel), `none`, `?`
- garage: `none`, `single`, `double` (one wide door or two doors), `more`, `?`
- garageside: `left`, `right`, `centre`, `both`, `-` if none, `?`
- shop: `y` or `n`
- overhang: `y` if an upper floor (not only a bay) stands out over the ground floor, else `n`
- tone of the main wall: `light`, `mid`, `dark`, `?`
- colour of the main wall: one plain word (white, cream, grey, tan, yellow, green, blue, pink, red, brown, brick, ...), `?`
- number: the house number ONLY if you can read every digit in the photo, else `-`. Never take it from the label or work it out
- sure: `h` high, `m` medium, `l` low: how sure you are of the type
- note: at most six words, only when needed, else `-`

If align is `off` or `bad`, still give the line: write `?` for what you cannot read of the house between the lines.

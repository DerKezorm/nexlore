# The atlas: the rules both sides keep

The map of nexlore is the atlas of one space, the same in the browser (`graph/atlas.ts`, `graph/AtlasView.tsx`,
`pages/GraphPage.tsx`) and in nexlore-ios (`Views/AreaMap.swift`, `Views/Atlas.swift`). Structure and functions are
the same, the look is each side's own. These are the rules; `atlas.fixture.json` holds numbers both sides must give
(`atlas.test.ts` here, a test reading the same file in the app).

## What it shows

- Always one space, fitted. A chooser on top (chips side by side where there is room, else one button with a list)
  with the space's symbol, colour, name and number of notes. Only spaces with notes. The choice is kept; a kept space
  without notes (or gone) gives way to the space with the most notes, on a tie the first by name.
- The inbox (`Eingang` or `Inbox` right at the top of the space) is no place on the map and not counted.
- Islands: the groups right below the space. Folders by default; in the browser also tags (each note under its first
  tag, nested tags within, „Ohne Tag“) and topics (as the server works them out). Groups within are lands, notes dots.
- Colours: a space its own (by hand, else its place among the spaces). A folder its colour by hand, else the one
  nexlore works out for its top folder (`folderColor`, FNV-1a of `f:<top folder>`); a folder's colour by hand holds for
  the folders in it. A note in its folder's colour, grey when it lies loose in the space. On a light ground colours are
  darkened (web: 72 % of the HSL lightness, app: 72 % of each channel).

## How it is laid out

- A note's radius `4 + min(4, √neighbours · 1.2)`; neighbours are distinct notes linked either way, in spaces one may read.
- A group's radius: its children packed (`packSiblings`, as d3: front chain, then the circle around the chain by 80
  steps of Bădoiu–Clarkson), each child counted `+3` (note) or `+6` (group) larger, plus `10`. A group without
  children `16 + 4.5 · √count`. The space: its children, packed the same.
- Children: groups before notes, each by name with numbers counted (`Teil 2` before `Teil 10`).
- Everything is open; the layout is worked out once per answer, nothing drifts.

## Camera

- Fitted into the room below the head (`topRoom`), above the bottom (`bottomRoom`), beside the legend where the view
  is wider than 1.05 × its height (`leftRoom`), 16 px at the sides, the box of the islands 6 px wider all round.
- Zoom between `0.8 ×` the fitted scale and `max(12, 30 × fitted)`. The space's middle never leaves the view (half a
  view beyond the box at most).
- Flights last 600 ms, ease in and out (cubic). To a note: at least `3.2 ×` the fitted scale, the note in the middle of
  the room. To a group: its circle fitted, 8 px wider.

## Drawing

- Close (`scale ≥ 1.9 × fitted`, or a note chosen, or 120 notes or fewer in the space): every link as a thin curve
  (bend 0.12), within an island fainter (0.16) than between islands (0.24); a chosen note's links in the accent.
- From afar: bands between islands (not the space) for the 16 pairs with the most links, as thick as
  `min(14, 1.5 + 1.4 · √links)`, from 60 % of one radius to 60 % of the other, bend 0.16, in both islands' colours; the
  number on a band from 2 links on, where the islands do not touch. Pairs and their order: by number of links, then by
  the islands' paths (the smaller path first in a pair).
- Islands: filled with the ground, a soft tint, a line; lands dashed. Dimmed while a note is chosen.
- Dots: in their colour; the notes with the most links (from the 5 % mark, at least 4 neighbours) glow; while a note is
  chosen (in the browser: also under the pointer) it and its neighbours are lit, the rest faint.

## Names

Whole in the view (4 px in) or not at all, never one over another, in this order:

1. Pills of the islands (symbol, name, count), then lands from a radius of 46 px on, the larger first. On the rim at
   the top while the circle is larger than 70 px, else in its middle.
2. The numbers on the bands.
3. Notes: the chosen one first, then its neighbours, then by links (and size); dots under 3.2 px only when chosen or a
   neighbour. Up to 90 names close, 24 from afar. Right of the dot, else left, else below. Names longer than 34
   characters are cut to 32 and „…“. Only the chosen note's own name stands where there is no room.

## Doing

- A click (tap) on a name or dot chooses the note: lit with its neighbours, its card with „Öffnen“ and „Hinfliegen“; a
  second click opens it. A click on an island still small on screen (under 30 % of the view) flies there; elsewhere it
  clears the choice. The legend (wide views): islands by size (then by name), and „Verbunden mit“: up to 4 spaces this
  one links to, by number of links; a click flies or switches.
- The search finds notes of every readable space by their title and flies there, in their space.
- Browser only: the pointer over a note lights it; keys `[` `]` space before/after, `0` whole space, `+` `−` zoom,
  arrows move, Escape clears.

# Scene reference

A scene is the page you put on the stage. It is a JSON object:

```json
{ "id": "optional-stable-id", "title": "Shown as the page heading", "note": "optional short line under it", "blocks": [ ... ] }
```

- Send it with `atolye show scene.json` (run inside the project, or add `-p <project>`), or write the file straight
  into `<project>/.atolye/scenes/<id>.json`: the viewer picks it up either way. `show` validates first and tells you
  what is wrong.
- Without `id` the scene gets a time-stamped one. Give an `id` when you plan to update the scene: sending the same
  `id` again replaces it in place.
- Layout is a 12-column grid that flows left to right, top to bottom. Every block takes `w` (2-12 columns) and an
  optional `title`. Defaults: view 7, text 5, params 5, table 5, image 6, chart 6, compare 12, choices 12, html 12.
- All coordinates are mm in the Sculta frame (Z up).

## view

A live 3D viewport. The user can orbit, measure, section and mark inside it, and open it on their bench.

| field | meaning |
|---|---|
| `design` | design id (`project/name` or a bare name) |
| `rev` | an older revision: git sha, `last` (newest commit of this design), `prev`, `prev2`…; omit for the working copy |
| `label` | short tag shown above the view |
| `h` | height in px (default 380) |
| `view` | `iso`, `front`, `back`, `left`, `right`, `top`, `bottom` |
| `eye`, `target`, `up` | exact camera, mm; use instead of `view` |
| `ortho`, `zoom` | orthographic camera; zoom > 1 moves closer |
| `display` | `{"mode": "shaded"｜"plain"｜"render"｜"wire"｜"xray", "part_colors": true, "explode": 0.4}` |
| `section` | `{"axis": "x"｜"y"｜"z", "offset": 0, "flip": false}` |
| `parts` | `{"visible": ["a", "b"], "ghost": true}` shows only those parts, the rest transparent |
| `annotations` | list of items drawn on the model, see below |
| `anim` | `{"preset": "open_deg"}` (a `# @anim` line of the script) or `{"param": "open_deg", "from": 0, "to": 90, "seconds": 2, "loop": "pingpong"}` |
| `compare` | sha (or `"live"`) of another revision overlaid as an orange ghost |
| `params` | `{"drawer": 1, "open_deg": 90}`: this view shows the design with these parameter values (the script is not touched); an `anim` keeps them fixed while it sweeps its own parameter. Use it to show configurations or poses side by side |

Annotation items:

```json
{ "type": "dist",   "a": [0,0,0], "b": [0,0,62], "text": "62 mm" }
{ "type": "circle", "center": [0,22,36], "axis": [0,1,0], "diameter": 22, "text": "Ø22" }
{ "type": "label",  "point": [34,5,6], "text": "M8 boşluk" }
{ "type": "arrow",  "from": [60,0,40], "to": [43,0,31], "text": "burası" }
{ "type": "angle",  "a": [0,0,0], "b": [10,0,10], "text": "45°" }
{ "type": "polyline", "points": [[0,0,0],[10,0,0],[10,10,0]], "text": "yol" }
```

## compare

Two revisions of one design. `{"type": "compare", "design": "...", "a": "last", "b": "live", "mode": "side"}`
(`a` and `b`: sha, `last`, `prev`, `prev2`… or `live`).

- `mode: "side"` (default): two linked views, `a` left and `b` right; `a_label`, `b_label` rename them.
- `mode: "ghost"`: one view of `b` with `a` overlaid in orange; only changed parts are ghosted.
- Takes the same `view`, `display`, `section`, `h` fields as a view.

## params

Sliders bound to the numeric top-level parameters of a script.
`{"type": "params", "design": "...", "names": ["tr", "H"], "ranges": {"tr": [4, 12, 0.5]}}`

- Moving a slider builds a preview aside and shows it in every view of that design in the scene; the script is not
  touched.
- **Betiğe yaz** writes the values into the script (no commit). You get a `params` event from `atolye wait` with the
  values; review, then commit.
- Without `names`, all parameters are listed. Default range: the `# @anim` range if there is one, else 0.5x to 1.5x.

## text

`{"type": "text", "md": "..."}`. Markdown: `#` headings, lists, `**bold**`, `*italic*`, `` `code` ``, fenced code,
`> quote`, links, tables (`| a | b |`), images `![](path)`. Math is typeset with KaTeX: `$a^2+b^2$` inline,
`$$...$$` on its own. In JSON remember to double the backslashes: `"$$\\sigma = \\frac{F}{A}$$"`.

## table

`{"type": "table", "columns": ["", "A", "B"], "rows": [["Kütle (g)", 41.2, 38.7]], "caption": "..."}`.
Numbers are right-aligned; cells may contain inline markdown and math.

## image

`{"type": "image", "src": "...", "caption": "..."}`. `src` is a path inside the project (`docs/foto.png`), a
screenshot you took (`build/shots/shot-....png` as printed by `atolye shot`), or an `https:`/`data:` URL.

## chart

`{"type": "chart", "kind": "line"｜"bar", "x": [0, 15, 30], "series": [{"name": "açıklık (mm)", "y": [0, 20.9, 41.4]}], "x_label": "θ (°)", "y_label": "mm"}`.
Several series share the axes. Keep it to what the argument needs.

## choices

`{"type": "choices", "id": "karar", "prompt": "Hangisi?", "options": [{"id": "a", "label": "A ile devam"}, {"id": "b", "label": "B"}]}`.
The press arrives through `atolye wait --types choice` as `{type: "choice", scene, block: "karar", button: "a"}`.

## html

`{"type": "html", "html": "<!doctype html>...", "h": 320}`. A sandboxed frame (scripts allowed, no access to the
viewer). Use it for anything the other blocks cannot draw: a custom diagram, an interactive calculator, an SVG.

## Patterns

- **Variants to choose from**: two or three `view` blocks (`w: 6` or `w: 4`) with `label`s, a `table` of the numbers
  that differ, then `choices`. Then `atolye wait`.
- **What changed**: `compare` in ghost mode, a `text` block with the reason, a `view` with annotations on the
  changed feature.
- **Mechanism**: a `view` with `anim`, a `params` block for the pose parameters, a `text` block with the kinematics.
- **Check of a requirement**: a `view` with `section` and `dist` annotations, a `table` of required against actual.

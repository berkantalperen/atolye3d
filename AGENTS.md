# Atölye3D — design workspace

Each design is one Sculta script, `designs/<name>.sculta`. Every change to a design is one git commit.
A live viewer (http://127.0.0.1:8770/) rebuilds and reloads the model whenever a script is saved.
The user looks at the model there, measures, and clicks points to leave notes for you.

## Tools
- Sculta CLI: `sculta` (on PATH, or the path in `studio/config.local.json`; on this PC
  `C:/Users/berka/Desktop/3d-agent-bench/tools/sculta/target/release/sculta.exe`)
  (language reference: `sculta spec`, topics `sculta spec --topic scene|curves|deform|uv|remesh`).
- MCP server `atolye3d` (`.mcp.json` for Claude Code, `.codex/config.toml` for Codex). It starts the viewer
  server by itself. The viewer is your canvas: use it to show the user things, not only to look.
  - Look: `set_view`, `screenshot` (all viewports in one image), `set_section`, `set_parts`, `set_display`
    (shaded / plain / render / wire / xray, part colours, explode), `compare` (ghost of another revision).
  - Several things at once: `set_layout` with 1-4 viewports (variants, revisions, display modes), `sync` cameras.
  - Explain: `annotate` (dimension lines, Ø circles, arrows, labels), `show_panel` (markdown card with a table,
    images, buttons), then `wait_for_user` to get the button the user pressed, a new note or measurement.
  - Read the model: `get_features` (holes/cylinders with Ø, axis, centre; planar faces), `get_status`.
  - Read the user: `get_notes`, `resolve_note`, `get_selection` (last click, measurements).
  - Laser marks: the user draws on the model (hold L, or ✎ İşaretle) to show "here". Each stroke is a numbered
    mark ✎1, ✎2 … that stays on the model. When the user says "here/this/şurası" or a ✎ number, call
    `get_gestures` (returns the marks you have not read yet: path points, parts and holes/faces touched, and for a
    circled region what is inside it). `clear_gestures` once a mark is handled. `get_pointer` = where the mouse is now.
    The user's live selection (Seç/Ölç modes) and the measurement between two selected items come from
    `get_selection`; a selection the user turns into a mark (✎ İşaret yap / Enter) is a mark of kind "seçim":
    `selection` lists each item, e.g. a face with area, plane normal+offset or cylinder Ø/axis/height, an edge with
    length, straight direction or circle Ø/centre, a part with its bbox. Use these numbers to find the exact line in
    the script (Sculta does not export face names, so match by position, Ø and the part name).
  - Motion: `animate` sweeps top-level numeric parameters (pose inputs like `open_deg = 0`) and plays the frames
    (`preset=<param>` uses a `# @anim <param> <from> <to> <sec>s <easing>` line under units()). `get_params` lists them.
    Show mechanisms moving instead of describing them.
  - Anything else: `eval_js` runs JavaScript in the viewer (`app`, `THREE`).

## Conventions
- Start every script with `units("mm")`; model at real size. All points the tools give or take are
  **mm in the Sculta frame (Z up)**; the "front" view looks along +Y.
- The viewer exports the whole scene (`--scene`): every name without a leading `_` is a part.
  Prefix helper meshes with `_` (`_rib = ...`) so only real parts show up.
- Put the main dimensions as named parameters at the top of the script, with a short comment.
- Keep the model watertight: the build runs `sculta eval --scene --critique --profile mechanical`;
  read the result with `get_status` (or `rebuild`).

## Working loop
1. `get_notes` (and `get_selection`) to see what the user asked for and where.
2. Edit `designs/<name>.sculta`. Save; the viewer rebuilds within a second.
3. `get_status` to confirm the build is OK; `set_view` + `screenshot` to look at the result
   (`set_section` to look inside, `annotate` to point at what changed, `compare` against the previous commit).
   When there is a real choice (variants, trade-offs), show them with `set_layout` + `show_panel` buttons and
   `wait_for_user` instead of guessing.
4. Commit that one change: `git add designs/<name>.sculta designs/<name>.notes.json && git commit -m "<name>: <what changed>"`.
5. `resolve_note` with a one-line reply for each note you handled.

New design: create `designs/<name>.sculta`, then `open_design` and commit it as `"<name>: first version"`.
Do not edit files under `studio/` unless the user asks for changes to the viewer itself.

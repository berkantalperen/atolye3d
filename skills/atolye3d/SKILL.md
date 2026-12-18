---
name: atolye3d
description: Design, change, inspect and present 3D parts and mechanisms together with the user in Atölye3D, a live 3D workshop (Sculta scripts, a browser viewer with a stage the agent composes and a bench the user explores, STEP export, FreeCAD). Use it whenever the user wants to model or modify a part, bracket, enclosure, mechanism or assembly, asks to see, compare, measure, animate or export a 3D design (STEP, STL, 3MF), mentions Atölye3D, Sculta, "tasarla", "modelle", "parça", "montaj", "sahne", "göster" for 3D work, or says they left a note, a mark or a request in the viewer ("bak", "şurayı düzelt", "✎2").
---

# Atölye3D

A live workshop for 3D design shared by you and the user. Designs are Sculta scripts (parametric text, mm). A local
viewer shows them in two modes:

- **Sahne (stage)**: yours. You compose one full page per answer: live 3D views, text with typeset math, tables,
  charts, parameter sliders, choice buttons, free HTML. Scenes are kept and the user can page back through them.
- **Keşfet (explore)**: the user's bench. They switch projects and designs, pick old revisions, measure, cut sections,
  draw laser marks, compare side by side, and press **Ajana gönder** to hand you a request with its context.

Everything goes through one command, which starts the viewer server by itself:

```
python "{{ATOLYE_HOME}}/atolye.py" <command>
```

If that line still shows a placeholder, the folder is two levels above this file (`<repo>/atolye.py`).
Below, `atolye` means that command. It prints JSON. `atolye doctor` checks the setup; `atolye tools` lists every tool.

## Rules that matter to this user

1. **Show in the viewer, not in chat.** Put designs, comparisons, numbers and choices on the stage (`atolye show`).
   In chat write one or two lines that say what is on screen. No screenshots or long write-ups in chat.
2. **Read before you ask.** Start every turn with `atolye inbox` and `atolye state`. The user points with marks,
   selections and notes; "this", "here", "şurası", "✎2" are answered there, not by asking.
3. **One commit per design change**, in the design's own project:
   `git add designs && git commit -m "<design>: <what changed>"`. No co-author lines.
4. **Units**: millimetres, Sculta frame, Z up. "Front" looks along +Y.
5. Equations are typeset: write `$...$` or `$$...$$` in text blocks, never plain-text formulas.

## Start of a turn

```
atolye inbox      # requests (text + context: design, revision, selection, measurements, marks, camera, screenshot path),
                  # open notes, unread laser marks, for the project you are in (or the one on screen)
atolye state      # what the user is looking at: ui, project, design, revision, scene, viewports, selection
```

Close what you handled: `atolye done <id> "one-line reply"` for a request, `atolye note-done <id> "reply" -d <design>`
for a note, `atolye call clear_gestures numbers=[2]` for a mark. Replies appear in the viewer.

## Where designs live

A project is a folder with `atolye3d.json`; designs are `designs/<name>.sculta` in it. Commands run inside a project
folder apply to that project. A design id is `project/name` (a bare name works when it is unique).

- `atolye projects`, `atolye designs`
- The current folder is not a project and the user starts something new: `atolye new "<name>"` creates a project with
  git in the Atölye3D workspace and prints its folder. Write the scripts there.
- An existing folder should become a project: `atolye init <path> --name "<name>"`.

## The design loop

1. `atolye inbox`, `atolye state`.
2. Write or edit `designs/<name>.sculta`. Saving rebuilds it in about a second and the viewer reloads it.
3. `atolye report <design>`: build status and Sculta's lint. Fix errors before showing anything.
4. Look yourself: `atolye shot <design> --view iso -o <file.png>` then read the PNG (also `front`, `top`, `right`…).
   `atolye features <design>` gives holes, cylinders and planes with diameters, axes and centres in mm.
5. Show the user: write a scene and `atolye show scene.json` (see below).
6. Commit that one change. Close the request or note.

### Writing Sculta

Sculta is the modelling engine (`sculta` on PATH or the path `atolye doctor` prints). Its language reference:
`sculta spec` (topics: `sculta spec --topic scene|curves|deform|uv|remesh`). Conventions here:

- Start with `units("mm")`; model at real size.
- Every top-level name without a leading `_` is a part of the scene; prefix helpers with `_`.
- Put the main dimensions as named numeric parameters at the top, each with a short comment: they become sliders
  (`params` block) and can be animated.
- A pose parameter plus `# @anim open_deg 0 90 2.5s ease-in-out` under `units()` gives a ready animation.
- Keep it watertight; the build runs with `--critique --profile mechanical`.

## Presenting: scenes

A scene is one JSON file. `atolye show <file>` (or `-` for stdin) validates it, saves it to
`<project>/.atolye/scenes/` and puts it on the user's screen. The same `id` replaces the scene (use that to update
what you just showed). Full block reference: `references/scenes.md` next to this file. Short version:

```json
{
  "id": "braket-v2",
  "title": "Braket: kaburga kalınlığı 8 mm",
  "blocks": [
    { "type": "view", "design": "motor_braketi", "w": 7, "h": 420, "view": "iso",
      "annotations": [ { "type": "circle", "center": [0, 22, 36], "axis": [0, 1, 0], "diameter": 22, "text": "Ø22" } ] },
    { "type": "text", "w": 5, "md": "## Ne değişti\nKaburga **6 → 8 mm**. Kesit alanı $A = t\\,h$ ile %33 arttı." },
    { "type": "params", "design": "motor_braketi", "names": ["tr", "H"], "w": 5 },
    { "type": "compare", "design": "motor_braketi", "a": "last", "b": "live", "mode": "ghost" },
    { "type": "choices", "id": "karar", "prompt": "Böyle kalsın mı?", "options": [ { "id": "ok", "label": "Tamam" }, { "id": "ince", "label": "7 mm dene" } ] }
  ]
}
```

Blocks: `view`, `compare`, `params`, `text`, `table`, `image`, `chart`, `choices`, `html`. The grid has 12 columns;
`w` is the width in columns, `h` the height of a 3D view in px.

- After a scene with `choices` or `params`, wait for the user: `atolye wait --timeout 100 --types choice,params,request`.
  It returns the button they pressed, the parameter values they wrote into the script, or a new request.
- Configurations or poses side by side: several `view` blocks of the same design, each with its own
  `"params": {"drawer": 1}` (the script is not touched).
- Show mechanisms moving (`"anim": {"preset": "open_deg"}` in a view) instead of describing motion.
- A real choice (variants, trade-offs) is two or three `view` blocks side by side plus `choices`, not a guess.
- `rev` in a view and `a`/`b` in compare take a revision of that design: a git sha, `last` (its newest commit),
  `prev` (the one before, `prev2`…), or `live` (the working copy). `HEAD` and `HEAD~1` mean the same as `last` and
  `prev`, counted per design. Before committing an edit, "what changed" is `a: "last", b: "live"`.

## Reading the user

| The user did | You read it with |
|---|---|
| pressed **Ajana gönder** | `atolye inbox` → `requests[]`, each with `context` (and `context.shot`, a PNG of their screen) |
| clicked a point and wrote a note | `atolye inbox` → `open_notes[]` (point, normal, part, hole/face under it) |
| drew on the model (L key) or turned a selection into a mark | `atolye marks <design>`: path, parts and holes touched, what a circled region contains |
| has something selected, measured two things | `atolye selection` |
| pressed a button on a scene, moved sliders and wrote them | `atolye wait` |

The numbers in marks and selections (Ø, axis, centre, plane offset, part name) are how you find the right line in
the script: Sculta does not export face names.

## Driving the user's view directly

Usually a scene is better. When you want to act on what they already have open (Keşfet):

```
atolye call set_view view=front fit=true
atolye call set_section axis=x offset=0
atolye call set_display mode=xray
atolye call annotate '{"items":[{"type":"dist","a":[0,0,0],"b":[0,0,62]}]}'
atolye call animate preset=open_deg
atolye call set_layout '{"viewports":[{"design":"a"},{"design":"b"}],"sync":true}'
atolye ui stage | explore
```

`atolye tools` prints every tool with its arguments. `atolye call eval_js code="..."` runs JavaScript in the viewer
as a last resort.

## Export and FreeCAD

- `atolye export <design> -f step -o <file>` (also `stl`, `3mf`, `obj`, `glb`). STEP is analytic B-rep where Sculta
  can lift it (planes, cylinders, cones); spheres and blends come out faceted.
- `atolye freecad <design>` opens the STEP in FreeCAD on the user's screen, for drawings and deep inspection.

## Files

```
<project>/atolye3d.json            manifest (id, name, sources)
<project>/designs/<name>.sculta    the design (source of truth, in git)
<project>/designs/<name>.notes.json  the user's point notes and your replies
<project>/.atolye/scenes/*.json    scenes shown on the stage
<project>/.atolye/inbox.json       requests sent with "Ajana gönder"
```

Build output (GLB, STEP, thumbnails, screenshots) stays in the Atölye3D folder under `build/`; do not write there.
Do not edit the viewer itself (`studio/`) unless the user asks for a change to Atölye3D.

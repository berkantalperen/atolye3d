# Atölye3D (the tool itself)

This repository is the Atölye3D tool: the viewer server, the command line, the agent skill and an example project.
Designs do not live here; each project is its own folder (see `README.md`).

## Designing with it

Read `skills/atolye3d/SKILL.md` and follow it. Everything goes through `python atolye.py <command>`:
`inbox` and `state` first, edit `designs/<name>.sculta` in the project, `report`, `shot`, then `show` a scene.
Present on the stage, not in chat. One commit per design change, in the project's own repository.

## Changing the tool

Only when the user asks for a change to Atölye3D itself.

- `studio/server.py`: watcher, builds, HTTP API, the agent tools (`TOOLS` list; served at `/api/tool` and `/mcp`).
- `studio/workspace.py`: projects (`atolye3d.json`), scenes (`.atolye/scenes`), inbox (`.atolye/inbox.json`).
- `studio/viewer/viewer.js`: the 3D viewport, picking, measuring, marks, animation, agent commands (`COMMANDS`).
- `studio/viewer/ui.js`: the two modes, library, revisions, compare tray, Ctrl+K, "Ajana gönder", the scene blocks
  (`BLOCKS`).
- `atolye.py`: thin command line over `/api/tool`; add a subcommand when a tool deserves a short name.
- `skills/atolye3d/`: what agents read. Update it in the same change as any tool or scene-block change, then run
  `python atolye.py install` so the installed copies match.

Standard library only on the Python side; no build step and no Node on the browser side. Open tabs reload
themselves when a file under `studio/viewer/` changes; restart the server (`python atolye.py stop`, then any
command) after changing Python. Check a change in the real viewer before calling it done.

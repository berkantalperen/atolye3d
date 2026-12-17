# Atölye3D — design workspace

Each design is one Sculta script, `designs/<name>.sculta`. Every change to a design is one git commit.
A live viewer (http://127.0.0.1:8770/) rebuilds and reloads the model whenever a script is saved.
The user looks at the model there, measures, and clicks points to leave notes for you.

## Tools
- Sculta CLI: `sculta` (on PATH, or the path in `studio/config.local.json`; on this PC
  `C:/Users/berka/Desktop/3d-agent-bench/tools/sculta/target/release/sculta.exe`)
  (language reference: `sculta spec`, topics `sculta spec --topic scene|curves|deform|uv|remesh`).
- MCP server `atolye3d` (configured in `.mcp.json` for Claude Code and `.codex/config.toml` for Codex):
  `list_designs`, `open_design`, `get_status`, `get_notes`, `resolve_note`, `get_selection`,
  `set_view`, `screenshot`, `set_section`, `set_parts`, `show_marker`, `clear_markers`, `rebuild`.
  It starts the viewer server by itself if it is not running.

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
   (use `set_section` to look inside, `show_marker` to point something out to the user).
4. Commit that one change: `git add designs/<name>.sculta designs/<name>.notes.json && git commit -m "<name>: <what changed>"`.
5. `resolve_note` with a one-line reply for each note you handled.

New design: create `designs/<name>.sculta`, then `open_design` and commit it as `"<name>: first version"`.
Do not edit files under `studio/` unless the user asks for changes to the viewer itself.

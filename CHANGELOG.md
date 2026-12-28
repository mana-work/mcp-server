# Changelog

## 1.2.13

### Fixed

- `download_file` showed an `.xlsx` (and any Office or OpenDocument file) as
  text: their type is `application/vnd.openxmlformats-…`, which carries the
  word "xml", and that was enough to call a file text. The bytes are looked at
  now — a zip, a PDF, or a NUL byte in the first 8 KB is saved to
  `/tmp/manawork-files` with its path returned, as every other binary is.

## 1.2.12

### Fixed

- `get_task` showed `Comments (0)` on every card: it still called the old
  `POST /data {mode:"commentsAndFiles"}` dispatch, which the backend
  removed (POST /data now only serves the "cards" listing). Comments and
  files now come from the dedicated `GET /get/comment/file/:id` route -
  verified live against production.

## 1.2.11

### Added

- `upload_file(taskId, filePath, name?)` - attach a local file to a card.
  Goes through the hardened backend endpoint: login + workspace membership
  required, 25 MB cap, and every upload is scanned (blocked extensions,
  executables disguised as images, EICAR, SVG with scripts, ClamAV when
  configured) before it is stored.

## 1.2.10

### Security

- Every path parameter interpolated into a request URL is now
  `encodeURIComponent`-encoded (42 sites) - agent-supplied IDs can no
  longer redirect a request to a different backend path through URL
  normalization.
- Attachments saved by `download_file` go to a 0700 directory with 0600
  files - other local users can no longer read them.
- The server version reported to clients now comes from package.json
  (was hardcoded "1.0.0").

## 1.2.9

### Fixed

- `download_file` actually works on local-disk storage (what production
  runs today): the backend now also exposes `GET /file/download/:taskId/:fileName`
  (same auth + project-membership checks) and the tool fetches the bytes
  itself - images return inline as image content blocks, text files as
  text, other binaries are saved to /tmp/manawork-files with the path
  returned. Presigned links are still preferred when S3 storage is on.

## 1.2.8

### Added

- `download_file(taskId, fileName)` - secure download links for card
  attachments. New backend endpoint `GET /file/link/:taskId/:fileName`
  authenticates the caller, verifies they are an admin/member of the task's
  project, and returns a 5-minute presigned URL (S3). This avoids the
  unauthenticated `/file/<taskId>/<name>` URL scheme (IDOR).
- `get_task` now points at `download_file` from its Files section, and the
  guide documents the attachment workflow.

### Security

- Attachment links require login + project membership; unauthorized callers
  get the same "not found" as missing files (no enumeration). File names are
  validated as a single path segment (traversal-proof).

## 1.2.7

### Fixed

- `move_card` within the same project failed every time: it read the task with
  `GET /get/task/:id`, a route the backend has never had, and since the client
  rejects non-JSON answers (an HTML 404) the tool aborted before moving anything.
  It now reads the task with `GET /gantt/:id` (the route `get_task` uses) to learn
  the card's project, and if that read fails it still moves the card through the
  `parentId` update instead of failing.

## 1.2.6

### Board visibility for AI agents

- `list_tasks` now groups cards by section (task list / swimlane). Every
  section header shows its ID and card/done counts, and each card sits
  under its own section - agents no longer have to guess board membership
  from raw `parentId` or old session notes. Optional `sectionId` param
  filters to one section.
- `list_tasks` uses a compact one-line-per-card format. The old 4-line
  format was cut off by clients mid-listing (an agent lost card 6 of 8).
  Full details still come from `get_task`.
- `get_task` now shows the card's `Section/Parent ID`.
- The guide's section model was corrected: a section is a top-level task
  whose `parentId` equals the projectId (not "a parent task with no
  parentId"), and it now points at the grouped `list_tasks` output.

## 1.2.5

### Fixed

- `list_project_members` and `list_workspace_members` failed on every call with
  `members.map is not a function`: they read the backend's answer as a plain
  list, while the backend groups the members by role (`admins`, `members`,
  `guest`) and gives each entry `_id`, `name` and `email`. Both tools list the
  members with their role now. A plain list that carries the role on each entry
  is still read.
- `get_workspace_summary` answered `"invalid data"` for every workspace: the
  backend requires `period` in the request (0 = all time). The tool sends it,
  accepts an optional `period` in days, and reports a failed request as such
  instead of printing the error text as if it were the dashboard.

## 1.2.4

### Added

- `manawork_guide` tool: comprehensive guide for AI agents with workflows,
  tool reference, and tips. Agents call this when unsure how to accomplish
  a task instead of saying "I can't do that".
- `list_project_members`: lists project members with names, emails, roles,
  and user IDs. Use before assigning tasks.
- `list_workspace_members`: lists workspace members.
- `move_card`: universal move tool. Supports section-to-section (same
  project), cross-project, or both. Optional rename (e.g., `[Dev]` prefix).
- `copy_card`: copy a card to another project.
- `move_task_list`: move an entire task list (section) with all cards to
  a different project.
- `copy_task_list`: copy an entire task list to a different project.
- `update_task` now supports `parentId` (change section/swimlane) and
  `status` ('active' or 'done').

### Changed

- Consolidated confusing `move_task`, `move_task_under_parent`, and
  `move_task_to_project_with_parent` into a single intuitive `move_card`.
- Tool descriptions now include usage context (e.g., "Use this before
  assigning tasks", common user phrases like "ย้ายการ์ด").

### Fixed

- AI agents no longer need raw curl to move cards between sections.
- AI agents can now discover project members before assigning tasks.

## 1.2.2

### Changed

- Docs now list every supported MCP client, including OpenCode,
  ChatGPT Desktop (Developer Mode), and Codex CLI. ChatGPT web/mobile
  connectors need a remote HTTPS bridge and are documented as such.
- Replaced em dashes with plain hyphens across docs and comments.

## 1.2.1

### Changed

- Package description and keywords now list all supported MCP clients
  (Claude Desktop, Claude Code, Cursor, Windsurf, Cline, VS Code) instead
  of Claude only - the server itself was always client-agnostic.
- README adds a copy-paste prompt users can give to any AI assistant
  to set up the Manawork MCP connection for them.

## 1.2.0

### Performance

- `list_workspaces` no longer makes one heavy `/get/all/projects` call per
  workspace (N+1). Project counts are still shown by `get_workspace`.
- All HTTP requests now time out after 30s instead of hanging forever.

### Changed

- README now recommends a global install (`npm i -g @mana-work/mcp-server`)
  which starts in ~0.5s, versus `npx -y` which adds ~4s to every session start.

## 1.1.0

### Fixed

- Correct MCP tool contracts for search, project, and task endpoints
- Align MCP tools with verified backend contracts across modules
- Correct project progress display and false success on task update
- Improve error detection and reporting for API failures

### Added

- Unit tests updated to the verified backend contracts (58 tests, all passing)

## 1.0.2

- Initial public release with API key authentication

# ytptube MCP Server

A local stdio [Model Context Protocol](https://modelcontextprotocol.io/) server
that lets an MCP client inspect and, when explicitly enabled, manage a
self-hosted [ytptube](https://github.com/arabcoders/ytptube) HTTP API.

## What is this?

This server gives an AI assistant a focused interface to your ytptube instance
without putting API credentials in prompts or source control. It can inspect
downloads, history, tasks, presets, logs, and service configuration. Changes
are disabled by default and are rejected locally before the server makes a
network request.

Ask your MCP client things such as:

- "Is my ytptube instance reachable?"
- "What is downloading right now?"
- "Show the latest completed downloads."
- "Inspect this video URL before I add it."
- "What scheduled tasks are configured?"
- "List my download presets."

When you deliberately enable write access, it can also add downloads, manage
the queue and history, update tasks and presets, mark videos as downloaded,
cancel Toolbox jobs, and generate metadata.

## Features

- **Safe by default** — `YTPTUBE_ALLOW_MUTATIONS=false` blocks every
  state-changing request before it reaches ytptube.
- **Focused API access** — inspect health, configuration, queue/history,
  archive entries, scheduled tasks, conditions, presets, Toolbox jobs, and
  recent logs.
- **Validated inputs** — download and task URLs must use HTTP or HTTPS; write
  tools reject raw yt-dlp CLI strings.
- **Credential-aware** — authentication is optional and accepts a ytptube API
  key or a username and password. Sensitive API results are redacted.
- **Small deployment surface** — standard input/output transport and a
  configured ytptube HTTP API; no file browser, shell access, notifications,
  task/preset deletion, or SSE.

## Quick start

### Prerequisites

- Node.js `^20.19.0` or `>=22.12.0`.
- A reachable self-hosted ytptube HTTP API. The tools target ytptube v2.8.6;
  see [ytptube compatibility](#ytptube-compatibility) for older servers.
- An MCP-compatible client, such as Codex or Claude Desktop.

### Install from npm

```sh
npm install --global ytptube-mcp
```

This makes the `ytptube-mcp` command available on your `PATH`. Configure the
server through your MCP client's environment, as shown below.

### Install from source

```sh
git clone https://github.com/Snuffy2/ytptube-mcp.git
cd ytptube-mcp
npm ci
cp .env.example .env
# Edit .env and set YTPTUBE_BASE_URL.
npm run build
```

The build produces `dist/index.js`. Re-run `npm run build` after changing the
TypeScript source.

At startup, the built server reads the `.env` file from the checkout that
contains `dist/index.js`, even when an MCP client starts it from another
directory. Explicit environment variables take precedence over `.env`.

## Configure your MCP client

For an npm installation, use the `ytptube-mcp` command and keep values specific
to your ytptube instance in its environment configuration:

```toml
[mcp_servers.ytptube]
command = "ytptube-mcp"

[mcp_servers.ytptube.env]
YTPTUBE_BASE_URL = "https://media.example.net/ytptube"
YTPTUBE_ALLOW_MUTATIONS = "false"
# Set only when the API requires authentication.
# YTPTUBE_API_KEY = "ytp_your-key"
```

For a source checkout, run its built server with Node. Replace the placeholder
with the absolute path to your checkout:

```toml
[mcp_servers.ytptube]
command = "node"
args = ["/absolute/path/to/ytptube-mcp/dist/index.js"]
```

The checkout's `.env` file supplies its configuration. Do not commit actual
credentials or store them in shared shell history.

### Environment variables

| Variable                                  | Required            | Description                                                                                                        |
| ----------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------ |
| `YTPTUBE_BASE_URL`                        | Yes                 | Root URL of the ytptube API, including any reverse-proxy path prefix.                                              |
| `YTPTUBE_API_KEY`                         | No                  | API key from your ytptube account (ytptube v2.7.0 or later). Cannot be combined with a username and password.      |
| `YTPTUBE_USERNAME` and `YTPTUBE_PASSWORD` | Together, if needed | Optional HTTP API credentials. Providing only one is a configuration error.                                        |
| `YTPTUBE_AUTH_MODE`                       | No                  | `basic` (default) sends credentials in the `Authorization` header; `apikey` uses the API fallback query parameter. |
| `YTPTUBE_TIMEOUT_MS`                      | No                  | Request timeout from `100` through `300000` milliseconds; defaults to `30000`.                                     |
| `YTPTUBE_ALLOW_MUTATIONS`                 | No                  | Exact string `true` enables state-changing tools. Defaults to `false`.                                             |

## Safety and write access

The server is read-only by default. With `YTPTUBE_ALLOW_MUTATIONS=false`, a
request such as `ytptube_add_downloads` returns `MUTATIONS_DISABLED` locally
and sends no request to ytptube. Read-only inspection tools remain available.

Set the value to the exact string `true` only for a session that must change
state, then restart the server/client so it receives the new setting. Return
it to `false` when you are done.

```dotenv
YTPTUBE_ALLOW_MUTATIONS=true
```

The gate covers download additions, retries and requeues, queue controls,
history and archive changes, task and preset changes, Toolbox job cancellation,
and metadata generation.
Clearing history does not remove media unless the request explicitly asks for
it.

`ytptube_archive_task_items` downloads nothing, but future scans skip every
video it marks, and this server has no tool to undo it for a whole task. It
lists the task's whole channel or playlist first, so its request timeout is
always `300000` milliseconds. Your MCP client may also need a longer tool
timeout for large ones.

## Available Tools

Every tool name begins with `ytptube_`. Tools marked **Yes** in the Mutating
column require `YTPTUBE_ALLOW_MUTATIONS=true`; otherwise the server rejects the
request before contacting ytptube.

### Health and Inspection Tools

| Tool                               | Description                                                                     | Mutating |
| ---------------------------------- | ------------------------------------------------------------------------------- | -------- |
| `ytptube_ping`                     | Check whether the API is reachable; v2.7.0 and later do not verify credentials. | No       |
| `ytptube_get_system_configuration` | Read system configuration with sensitive fields redacted.                       | No       |
| `ytptube_get_ytdlp_options`        | Read the active yt-dlp option configuration.                                    | No       |
| `ytptube_validate_cli_options`     | Parse and validate yt-dlp CLI options without starting a download.              | No       |
| `ytptube_inspect_url`              | Inspect a URL or a search target such as `ytsearch5:query` without queuing it.  | No       |
| `ytptube_list_logs`                | Read recent application logs when file logging is enabled.                      | No       |
| `ytptube_live_queue`               | Read current in-memory queue progress and counts.                               | No       |

### Queue and History Tools

| Tool                         | Description                                                           | Mutating |
| ---------------------------- | --------------------------------------------------------------------- | -------- |
| `ytptube_list_history`       | List a queue or history page, filtered by status or source task ID.   | No       |
| `ytptube_get_history_item`   | Read one queue or history item by ID.                                 | No       |
| `ytptube_add_downloads`      | Add one or more URLs to the download queue.                           | Yes      |
| `ytptube_retry_history_item` | Retry one history item with its saved settings, replacing its record. | Yes      |
| `ytptube_retry_history`      | Retry history items selected by IDs or a status filter.               | Yes      |
| `ytptube_requeue_download`   | Move a queued or active download to the back of the queue, paused.    | Yes      |
| `ytptube_queue_control`      | Start, pause, force-start, reorder, or cancel queued downloads.       | Yes      |
| `ytptube_set_queue_paused`   | Pause or resume the whole queue; active downloads continue.           | Yes      |
| `ytptube_clear_history`      | Delete selected queue/history records; media deletion is opt-in.      | Yes      |

### Archive and Metadata Tools

| Tool                             | Description                                                                                                        | Mutating |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------- |
| `ytptube_list_archive`           | List archive entries for a preset, optionally filtered by archive IDs.                                             | No       |
| `ytptube_get_archive_ids`        | Look up the archive IDs for video URLs.                                                                            | No       |
| `ytptube_add_archive_ids`        | Add specific archive IDs to a preset's archive so those videos are skipped.                                        | Yes      |
| `ytptube_set_history_archive`    | Archive or unarchive a history item using its configured archive file.                                             | Yes      |
| `ytptube_archive_task_items`     | Mark every video at a task's URL as downloaded, including ones never downloaded, so they are skipped from then on. | Yes      |
| `ytptube_generate_task_metadata` | Generate task metadata, NFO, and image sidecar files.                                                              | Yes      |
| `ytptube_generate_history_nfo`   | Generate an NFO sidecar for a completed history item.                                                              | Yes      |

### Task Tools

| Tool                       | Description                                                          | Mutating |
| -------------------------- | -------------------------------------------------------------------- | -------- |
| `ytptube_list_tasks`       | List scheduled tasks with pagination.                                | No       |
| `ytptube_get_task`         | Read a scheduled task by numeric ID.                                 | No       |
| `ytptube_inspect_task_url` | Preview task handling and items for a URL without queuing downloads. | No       |
| `ytptube_create_tasks`     | Create one or more scheduled tasks.                                  | Yes      |
| `ytptube_patch_task`       | Partially update a scheduled task.                                   | Yes      |
| `ytptube_update_task`      | Replace a scheduled task using the API PUT contract.                 | Yes      |

### Condition Tools

| Tool                      | Description                                                        | Mutating |
| ------------------------- | ------------------------------------------------------------------ | -------- |
| `ytptube_list_conditions` | List download conditions, whose names `ignore_conditions` accepts. | No       |
| `ytptube_get_condition`   | Read a download condition by numeric ID.                           | No       |
| `ytptube_test_condition`  | Test whether a filter expression matches a URL without saving it.  | No       |

### Preset Tools

| Tool                    | Description                                                       | Mutating |
| ----------------------- | ----------------------------------------------------------------- | -------- |
| `ytptube_list_presets`  | List download presets with pagination and sorting.                | No       |
| `ytptube_get_preset`    | Read a download preset by numeric ID.                             | No       |
| `ytptube_create_preset` | Create a download preset.                                         | Yes      |
| `ytptube_patch_preset`  | Partially update a non-default download preset.                   | Yes      |
| `ytptube_update_preset` | Replace a non-default download preset using the API PUT contract. | Yes      |

### Toolbox Tools

| Tool                         | Description                                                 | Mutating |
| ---------------------------- | ----------------------------------------------------------- | -------- |
| `ytptube_list_toolbox_tools` | List Toolbox tools, their availability, and option schemas. | No       |
| `ytptube_list_toolbox_jobs`  | List Toolbox jobs, optionally filtered by status.           | No       |
| `ytptube_get_toolbox_job`    | Read a Toolbox job's progress, result, and log.             | No       |
| `ytptube_cancel_toolbox_job` | Cancel a queued or running Toolbox job.                     | Yes      |

### ytptube compatibility

The tools follow the ytptube v2.8.6 API. These features need at least the
listed ytptube version:

- v2.7.0: API keys and both retry tools.
- v2.7.1: `resolve_ids` for task URL inspection.
- v2.7.3: task `ignore_conditions`.
- v2.7.4: history `source_id` filter and search-target inspection.
- v2.8.2: `ytptube_requeue_download` and the Toolbox tools.
- v2.8.3: preset `max_workers`.

### Important limits

- Toolbox access is limited to reading and cancelling jobs. The server does not
  submit or define Toolbox jobs, and preset tools do not accept `actions`.
  Updating a preset leaves its saved actions in place.
- Conditions are read-only. The server tests filter expressions but does not
  create, change, or delete conditions.
- Task URL inspection is a preview; ytptube does not offer a scheduled-task
  "run now" endpoint.
- Global yt-dlp options are read-only through this server.
- Write tools do not accept raw yt-dlp CLI strings. The validation tool only
  parses and validates a string; it never starts a download.
- Download `extras` accepts only `ignore_conditions`, a non-empty array of
  condition names. Use `"*"` to ignore all conditions.
- Per-download authentication and settings belong in presets. Task create and
  update inputs reject arbitrary configuration and cookies.

## Development

Install [`prek`](https://prek.j178.dev/installation/) to run the repository's
quality hooks or refresh its hooks with the dependency-update script.

```sh
# Install dependencies, type-check, test, and build.
./scripts/test.sh

# Run the repository quality hooks.
prek run --all-files
```

`prek` is the repository's only linter and formatter. It checks repository
files, GitHub Actions syntax, formatting, and TypeScript types.

## Troubleshooting

**The server says `YTPTUBE_BASE_URL is required`.** Set a valid HTTP or HTTPS
base URL in the MCP client environment or `.env`, including any proxy prefix.

**Authentication fails.** Confirm the URL is correct for your proxy and that
either `YTPTUBE_API_KEY` or both `YTPTUBE_USERNAME` and `YTPTUBE_PASSWORD` are
set. On ytptube v2.7.0 and later, `ytptube_ping` succeeds even with wrong credentials, so test with
`ytptube_live_queue`. Use `basic` unless your ytptube API/proxy specifically
requires the `apikey` fallback.

**A mutation is unavailable.** Confirm it is really required, set
`YTPTUBE_ALLOW_MUTATIONS=true`, restart the MCP client/server, perform the
operation, and then disable mutations again.

**A tool returns redacted values.** This is intentional: the server protects
credentials and sensitive values when it formats API results and errors.

## Contributing

Please open an issue before starting a large change. Keep the stdio transport,
the ytptube HTTP API boundary, and the read-only default intact. Run the local
test script and `prek` before opening a pull request.

## License

This project is licensed under the [MIT License](LICENSE.md).

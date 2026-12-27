import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z, type ZodRawShape } from "zod";

import {
  YtptubeApiError,
  YtptubeClient,
  type RequestOptions,
} from "./client.js";
import type { Config } from "./config.js";
import { redact } from "./redact.js";

type Input = Record<string, unknown>;
type ToolHandler = (input: Input) => Promise<unknown>;

const id = z.union([z.string().min(1), z.number().int().nonnegative()]);
const numericId = z.number().int().positive();
const ids = z.array(id).min(1);
// ytptube lists a task's whole channel or playlist before it answers, and by
// default allows that extraction at least 70 seconds.
const ARCHIVE_TASK_TIMEOUT_MS = 300_000;
// ytptube treats a filter with no status name, such as "!" or ",", as no filter
// and would select every record. KNOWN_STATUSES lists the status names ytptube
// records carry.
const KNOWN_STATUSES = [
  "finished",
  "error",
  "cancelled",
  "skip",
  "not_live",
  "preparing",
  "downloading",
  "postprocessing",
];
// Mirrors ytptube's _status_clause: entries are split on commas and trimmed, and
// an include entry makes the exclusions ignored.
function isAcceptableStatusFilter(value: string): boolean {
  const entries = value
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  if (!entries.every((entry) => entry.startsWith("!"))) return true;
  const names = entries
    .map((entry) => entry.slice(1).trim())
    .filter((name) => name !== "");
  return (
    names.length > 0 && names.every((name) => KNOWN_STATUSES.includes(name))
  );
}
const statusFilter = z
  .string()
  .trim()
  .refine(
    isAcceptableStatusFilter,
    `status must name a status; exclusions must be one of: ${KNOWN_STATUSES.join(", ")}`,
  )
  .optional();
// One archive line: an extractor name, a space, and a video ID. A line break
// would write extra entries to the archive file.
const archiveId = z
  .string()
  .trim()
  .regex(/^\S+ .*\S$/, 'Must be one archive ID such as "youtube VIDEO_ID"');
const page = z.number().int().min(1).optional();
const perPage = z.number().int().min(1).max(200).optional();
const downloadExtras = z
  .object({
    ignore_conditions: z.array(z.string().min(1)).min(1),
  })
  .strict();
const httpUrl = z
  .string()
  .url()
  .refine((value) => {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  }, "URL must use http or https");
// Mirrors ytptube's preview limits: an optional result count from 1 through 100.
const SEARCH_TARGET =
  /^(?:[a-z]*search|nicosearchdate|prxseries|prxstories)(?:[1-9]\d?|100)?:.*\S/;
const inspectTarget = z
  .string()
  .refine(
    (value) =>
      SEARCH_TARGET.test(value) ||
      (URL.canParse(value) && httpUrl.safeParse(value).success),
    "Must be an http or https URL, or a yt-dlp search target such as ytsearch5:query",
  );
const download = z
  .object({
    url: httpUrl,
    preset: z.string().optional(),
    folder: z.string().optional(),
    cookies: z.string().optional(),
    template: z.string().optional(),
    auto_start: z.boolean().optional(),
    extras: downloadExtras.optional(),
  })
  .strict();
const taskFields = {
  name: z.string().trim().min(1),
  url: httpUrl,
  timer: z.string().optional(),
  preset: z.string().optional(),
  folder: z.string().optional(),
  template: z.string().optional(),
  ignore_conditions: z.array(z.string().trim().min(1)).optional(),
  auto_start: z.boolean().optional(),
  handler_enabled: z.boolean().optional(),
  enabled: z.boolean().optional(),
};
const taskCreate = z.object(taskFields).strict();
const subsequentTaskCreate = z
  .object({ ...taskFields, name: taskFields.name.optional() })
  .strict();
const taskCreatePayload = z.union([
  taskCreate,
  z.tuple([taskCreate]).rest(subsequentTaskCreate),
]);
const taskPatch = z
  .object({
    ...taskFields,
    name: taskFields.name.optional(),
    url: taskFields.url.optional(),
  })
  .strict()
  .refine(
    (value) => Object.keys(value).length > 0,
    "changes must not be empty",
  );
const preset = z
  .object({
    name: z.string().min(1),
    description: z.string().optional(),
    folder: z.string().optional(),
    template: z.string().optional(),
    cookies: z.string().optional(),
    max_workers: z.number().int().min(0).max(1000).optional(),
  })
  .strict();
const presetPatch = preset
  .partial()
  .refine(
    (value) => Object.keys(value).length > 0,
    "changes must not be empty",
  );

function replyItems(reply: unknown): unknown[] {
  const items = (reply as Input | null)?.items;
  if (!Array.isArray(items)) throw new Error("ytptube returned no item list");
  return items;
}

function result(value: unknown, isError = false) {
  return {
    content: [
      { type: "text" as const, text: JSON.stringify(redact(value), null, 2) },
    ],
    isError,
  };
}

function errorResult(error: unknown) {
  if (error instanceof YtptubeApiError) {
    return result(
      {
        error: error.message,
        code: error.code,
        status: error.status,
        detail: error.details,
      },
      true,
    );
  }
  return result(
    { error: error instanceof Error ? error.message : "Unexpected error" },
    true,
  );
}

export function createServer(
  config: Config,
  client = new YtptubeClient(config),
): McpServer {
  const server = new McpServer({ name: "ytptube-mcp", version: "0.1.0" });

  const register = (
    name: string,
    description: string,
    inputSchema: ZodRawShape,
    handler: ToolHandler,
    mutation = false,
    destructive = false,
  ) => {
    server.registerTool(
      name,
      {
        description,
        inputSchema,
        annotations: {
          readOnlyHint: !mutation,
          destructiveHint: destructive,
          idempotentHint: !mutation,
          openWorldHint: true,
        },
      },
      async (input) => {
        if (mutation && !config.allowMutations) {
          return result(
            {
              error:
                "Mutations are disabled; set YTPTUBE_ALLOW_MUTATIONS=true to enable this tool",
              code: "MUTATIONS_DISABLED",
            },
            true,
          );
        }
        try {
          return result(await handler(input));
        } catch (error) {
          return errorResult(error);
        }
      },
    );
  };

  const call = (path: string, options?: RequestOptions) =>
    client.request(path, options);
  const pathId = (value: unknown) => encodeURIComponent(String(value));

  register(
    "ytptube_ping",
    "Check whether the configured YTPTube API is reachable. On ytptube v2.7.0 and later this endpoint is public and does not verify credentials.",
    {},
    () => call("/api/ping"),
  );
  register(
    "ytptube_get_system_configuration",
    "Read YTPTube system configuration. Sensitive fields are recursively redacted.",
    {},
    () => call("/api/system/configuration"),
  );
  register(
    "ytptube_get_ytdlp_options",
    "Read the active yt-dlp option configuration.",
    {},
    () => call("/api/yt-dlp/options"),
  );
  register(
    "ytptube_validate_cli_options",
    "Parse and validate yt-dlp CLI options without starting a download.",
    {
      args: z.string(),
    },
    ({ args }) =>
      call("/api/yt-dlp/convert", { method: "POST", body: { args } }),
  );
  register(
    "ytptube_inspect_url",
    "Inspect a URL or yt-dlp search target (for example ytsearch5:query) without adding it to the download queue.",
    z
      .object({
        url: inspectTarget,
        preset: z.string().optional(),
        force: z.boolean().optional(),
        entries: z.boolean().optional(),
      })
      .strict() as unknown as ZodRawShape,
    (input) =>
      call("/api/yt-dlp/url/info", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_list_logs",
    "Read recent YTPTube application logs (when file logging is enabled).",
    {
      offset: z.number().int().min(0).optional(),
      limit: z.number().int().min(1).max(150).optional(),
    },
    (input) => call("/api/logs", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_live_queue",
    "Read current in-memory queue progress and counts.",
    {
      limit: z.number().int().min(0).optional(),
    },
    (input) =>
      call("/api/history/live", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_list_history",
    "List a paginated queue or completed-history page, optionally filtered by status or source task ID.",
    {
      type: z.enum(["queue", "done"]),
      page,
      per_page: perPage,
      order: z.enum(["ASC", "DESC"]).optional(),
      status: z.string().optional(),
      source_id: numericId.optional(),
    },
    (input) =>
      call("/api/history", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_get_history_item",
    "Read one queue or history item by ID.",
    { id },
    ({ id }) => call(`/api/history/${pathId(id)}`),
  );

  register(
    "ytptube_add_downloads",
    "Add one or more URLs to the download queue.",
    {
      items: z.union([download, z.array(download).min(1)]),
    },
    ({ items }) =>
      call("/api/history", {
        method: "POST",
        body: items,
      }),
    true,
  );
  register(
    "ytptube_retry_history_item",
    "Retry one completed-history item with its saved settings. ytptube removes the history record and requeues it asynchronously; a count of 0 means no item matched. If the item is still in its preset's download archive, ytptube does not requeue it and by default replaces its history record with a skip record without the filename, so unarchive it first with ytptube_set_history_archive.",
    { id },
    ({ id }) =>
      call("/api/history/retry", {
        method: "POST",
        body: { ids: [String(id)] },
      }),
    true,
    true,
  );
  register(
    "ytptube_retry_history",
    "Retry completed-history items selected by IDs or a status filter such as error or !finished,!skip. History statuses: finished, error, cancelled, skip, not_live. ytptube removes the matching history records and requeues them asynchronously. Items still in their preset's download archive are not requeued; by default their history record becomes a skip record without the filename, so unarchive them first with ytptube_set_history_archive.",
    {
      ids: ids.optional(),
      status: statusFilter,
    },
    ({ ids, status }) => {
      if ((ids === undefined) === (status === undefined))
        throw new Error("Provide exactly one of ids or status");
      return call("/api/history/retry", {
        method: "POST",
        body: Array.isArray(ids) ? { ids: ids.map(String) } : { status },
      });
    },
    true,
    true,
  );
  register(
    "ytptube_requeue_download",
    'Move a queued or active download to the back of the queue and leave it paused. For an active download, ytptube returns "stopping" and the move and pause happen after the attempt stops; if that attempt finishes with a file, the file and its history record stay and the paused copy gets a new ID.',
    { id },
    ({ id }) => call(`/api/history/${pathId(id)}/requeue`, { method: "POST" }),
    true,
    true,
  );
  register(
    "ytptube_queue_control",
    "Start, pause, force-start, reorder, or cancel queued downloads.",
    {
      action: z.enum([
        "start",
        "pause",
        "force-start",
        "front",
        "back",
        "cancel",
      ]),
      ids,
    },
    ({ action, ids }) => {
      const position = action === "front" || action === "back";
      const normalizedIds = (ids as Array<string | number>).map(String);
      return call(
        position ? "/api/history/position" : `/api/history/${action}`,
        {
          method: "POST",
          body: position
            ? { ids: normalizedIds, position: action }
            : { ids: normalizedIds },
        },
      );
    },
    true,
    true,
  );
  register(
    "ytptube_set_queue_paused",
    "Pause or resume the whole download queue. Pausing holds downloads that have not started; active downloads continue. Returns an error if the queue is already in the requested state.",
    { paused: z.boolean() },
    ({ paused }) =>
      call(paused ? "/api/system/pause" : "/api/system/resume", {
        method: "POST",
      }),
    true,
  );
  register(
    "ytptube_clear_history",
    "Delete queue/history records selected by IDs or a status filter; media deletion is opt-in. Status filters for type done use finished, error, cancelled, skip, not_live; for type queue they use preparing, downloading, postprocessing.",
    {
      type: z.enum(["queue", "done"]),
      ids: ids.optional(),
      status: statusFilter,
      delete_media: z.boolean().default(false),
    },
    ({ type, ids, status, delete_media }) => {
      if ((ids === undefined) === (status === undefined))
        throw new Error("Provide exactly one of ids or status");
      return call("/api/history", {
        method: "DELETE",
        body: {
          type,
          ids: Array.isArray(ids)
            ? (ids as Array<string | number>).map(String)
            : undefined,
          status,
          remove_file: delete_media,
        },
      });
    },
    true,
    true,
  );
  register(
    "ytptube_list_archive",
    "List archive entries for a preset, optionally filtered by archive IDs.",
    {
      preset: z.string().min(1),
      ids: z.array(z.string().min(1)).optional(),
    },
    ({ preset, ids }) =>
      call("/api/archiver", {
        query: {
          preset: String(preset),
          ids: Array.isArray(ids) ? ids.join(",") : undefined,
        },
      }),
  );
  register(
    "ytptube_get_archive_ids",
    "Look up the download archive IDs for video URLs without downloading or archiving them. A URL that has no recognizable ID returns a null archive_id.",
    { urls: z.array(httpUrl).min(1) },
    ({ urls }) =>
      call("/api/yt-dlp/archive_id", { method: "POST", body: urls }),
  );
  register(
    "ytptube_add_archive_ids",
    "Add specific archive IDs to a preset's download archive so those videos are skipped from then on, even if they were never downloaded. Get IDs from ytptube_get_archive_ids.",
    {
      preset: z.string().min(1),
      ids: z.array(archiveId).min(1),
    },
    async ({ preset, ids }) => {
      try {
        return await call("/api/archiver", {
          method: "POST",
          body: { preset, items: ids },
        });
      } catch (error) {
        if (!(error instanceof YtptubeApiError) || error.status !== 304)
          throw error;
        // ytptube answers 304 both when every ID is already archived and when
        // the archive write fails, so read the archive to tell them apart. Read
        // all of it: its ID filter splits on commas, which IDs may contain.
        const archived = new Set(
          replyItems(
            await call("/api/archiver", { query: { preset: String(preset) } }),
          ),
        );
        const missing = (ids as string[]).filter((id) => !archived.has(id));
        if (missing.length > 0)
          throw new Error(
            `ytptube added no IDs, and these are not in the archive: ${missing.join(", ")}. The archive file may not be writable; check ytptube_list_logs.`,
          );
        return {
          status: false,
          message:
            "No IDs were added because all of them are archived already.",
        };
      }
    },
    true,
    true,
  );
  register(
    "ytptube_set_history_archive",
    "Archive or unarchive a history item using its configured archive file.",
    {
      id,
      archived: z.boolean(),
    },
    ({ id, archived }) =>
      call(`/api/history/${pathId(id)}/archive`, {
        method: archived ? "POST" : "DELETE",
      }),
    true,
    true,
  );
  register(
    "ytptube_archive_task_items",
    "Mark every video that a scheduled task's channel or playlist URL lists as downloaded in its download archive, including videos that were never downloaded; ytptube rejects single-video URLs. Nothing is downloaded, and all of those videos are skipped from then on. Large channels or playlists can take a while, and a timeout does not stop the marking.",
    { id: numericId },
    async ({ id }) => {
      let reply: Input | null;
      try {
        reply = (await call(`/api/tasks/${pathId(id)}/mark`, {
          method: "POST",
          minTimeoutMs: ARCHIVE_TASK_TIMEOUT_MS,
        })) as Input | null;
      } catch (error) {
        // The client gave up waiting, but ytptube keeps marking after a disconnect.
        if (error instanceof YtptubeApiError && error.code === "TIMEOUT")
          throw new YtptubeApiError(
            "YTPTube request timed out; ytptube may still finish marking this task's videos. Check ytptube_list_archive or ytptube_list_logs before retrying.",
            undefined,
            "TIMEOUT",
          );
        throw error;
      }
      // ytptube also sends this message when the archive write fails.
      if (reply?.message === "No new items to mark as downloaded.")
        return {
          ...reply,
          message:
            "This request marked nothing. Either every video is archived already, the URL listed no videos, or ytptube could not write the archive file; check ytptube_list_logs for a failed archive write.",
        };
      return reply;
    },
    true,
    true,
  );
  register(
    "ytptube_generate_task_metadata",
    "Generate task metadata, NFO, and image sidecar files.",
    { id: numericId },
    ({ id }) => call(`/api/tasks/${pathId(id)}/metadata`, { method: "POST" }),
    true,
  );
  register(
    "ytptube_generate_history_nfo",
    "Generate an NFO sidecar for a completed history item.",
    {
      id,
      type: z.enum(["tv", "movie"]).default("tv"),
      overwrite: z.boolean().default(false),
    },
    ({ id, type, overwrite }) =>
      call(`/api/history/${pathId(id)}/nfo`, {
        method: "POST",
        body: { type, overwrite },
      }),
    true,
    true,
  );

  register(
    "ytptube_list_tasks",
    "List scheduled tasks with pagination.",
    { page, per_page: perPage },
    (input) => call("/api/tasks", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_get_task",
    "Read a scheduled task by numeric ID.",
    { id: numericId },
    ({ id }) => call(`/api/tasks/${pathId(id)}`),
  );
  register(
    "ytptube_inspect_task_url",
    "Preview the task handler and items for a URL; this only calls /api/tasks/inspect and never queues downloads.",
    {
      url: httpUrl,
      preset: z.string().optional(),
      handler: z.string().optional(),
      static_only: z.boolean().default(false),
      resolve_ids: z.boolean().optional(),
    },
    (input) => call("/api/tasks/inspect", { method: "POST", body: input }),
  );
  register(
    "ytptube_create_tasks",
    "Create one or more scheduled tasks.",
    {
      tasks: taskCreatePayload,
    },
    ({ tasks }) => call("/api/tasks", { method: "POST", body: tasks }),
    true,
  );
  register(
    "ytptube_patch_task",
    "Partially update a scheduled task.",
    {
      id: numericId,
      changes: taskPatch,
    },
    ({ id, changes }) =>
      call(`/api/tasks/${pathId(id)}`, {
        method: "PATCH",
        body: changes,
      }),
    true,
  );
  register(
    "ytptube_update_task",
    "Replace a scheduled task using the API PUT contract.",
    {
      id: numericId,
      task: taskCreate,
    },
    ({ id, task }) =>
      call(`/api/tasks/${pathId(id)}`, { method: "PUT", body: task }),
    true,
  );

  register(
    "ytptube_list_conditions",
    "List download conditions with pagination. Their names are the values that ignore_conditions accepts.",
    { page, per_page: perPage },
    (input) =>
      call("/api/conditions", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_get_condition",
    "Read a download condition by numeric ID.",
    { id: numericId },
    ({ id }) => call(`/api/conditions/${pathId(id)}`),
  );
  register(
    "ytptube_test_condition",
    "Test whether a condition filter expression matches a URL, without saving the condition or queuing a download. Returns only the match status; use ytptube_inspect_url to see the video's fields.",
    {
      url: httpUrl,
      condition: z.string().trim().min(1),
      preset: z.string().min(1).optional(),
    },
    async (input) => {
      const { preset } = input;
      if (typeof preset === "string") {
        // ytptube silently ignores an unknown preset here. Match names the way
        // it does: exactly, or lowercased with whitespace as underscores.
        const names = [
          preset,
          preset.trim().toLowerCase().replace(/\s+/g, "_"),
        ];
        const presets = replyItems(
          await call("/api/presets", { query: { per_page: 1000 } }),
        ) as Input[];
        if (!presets.some(({ name }) => names.includes(String(name))))
          throw new Error(
            `Preset '${preset}' does not exist; use ytptube_list_presets to see the names.`,
          );
      }
      const reply = (await call("/api/conditions/test", {
        method: "POST",
        body: input,
      })) as Input | null;
      if (typeof reply?.status !== "boolean")
        throw new Error("ytptube returned no condition test result");
      const { status, condition } = reply;
      // The reply also carries the video's full metadata, which is very large.
      return { status, condition };
    },
  );

  register(
    "ytptube_list_presets",
    "List download presets with pagination and sorting.",
    {
      page,
      per_page: perPage,
      sort: z.string().optional(),
      order: z.string().optional(),
      exclude_defaults: z.boolean().optional(),
    },
    (input) =>
      call("/api/presets", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_get_preset",
    "Read a download preset by numeric ID.",
    { id: numericId },
    ({ id }) => call(`/api/presets/${pathId(id)}`),
  );
  register(
    "ytptube_create_preset",
    "Create a download preset.",
    { preset },
    ({ preset: input }) =>
      call("/api/presets", { method: "POST", body: input }),
    true,
  );
  register(
    "ytptube_patch_preset",
    "Partially update a non-default download preset.",
    {
      id: numericId,
      changes: presetPatch,
    },
    ({ id, changes }) =>
      call(`/api/presets/${pathId(id)}`, {
        method: "PATCH",
        body: changes,
      }),
    true,
  );
  register(
    "ytptube_update_preset",
    "Replace a non-default download preset using the API PUT contract.",
    {
      id: numericId,
      preset,
    },
    ({ id, preset: input }) =>
      call(`/api/presets/${pathId(id)}`, { method: "PUT", body: input }),
    true,
  );

  register(
    "ytptube_list_toolbox_tools",
    "List Toolbox tools with their availability and option schemas.",
    {},
    () => call("/api/toolbox/tools"),
  );
  register(
    "ytptube_list_toolbox_jobs",
    "List Toolbox jobs, including those started by preset after-download actions.",
    {
      page,
      per_page: perPage,
      status: z
        .enum([
          "queued",
          "running",
          "succeeded",
          "skipped",
          "failed",
          "cancelled",
          "interrupted",
        ])
        .optional(),
    },
    (input) =>
      call("/api/toolbox/jobs", { query: input as RequestOptions["query"] }),
  );
  register(
    "ytptube_get_toolbox_job",
    "Read a Toolbox job by numeric ID, including its progress, result, and log.",
    { id: numericId },
    ({ id }) => call(`/api/toolbox/jobs/${pathId(id)}`),
  );
  register(
    "ytptube_cancel_toolbox_job",
    "Cancel a queued or running Toolbox job by numeric ID. A running job may still show as running until it stops; a finished job is returned unchanged.",
    { id: numericId },
    ({ id }) =>
      call(`/api/toolbox/jobs/${pathId(id)}/cancel`, { method: "POST" }),
    true,
    true,
  );

  return server;
}

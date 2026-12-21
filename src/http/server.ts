import { createServer as createHttpServer, type Server, type ServerResponse, type IncomingMessage } from "node:http";
import { readFile } from "node:fs/promises";
import { createHash, timingSafeEqual } from "node:crypto";
import { SHUTDOWN_PATH, SHUTDOWN_TOKEN_HEADER } from "../daemon/shutdown.js";
import { fileURLToPath } from "node:url";
import { dirname, extname, isAbsolute, resolve } from "node:path";
import { isWithin } from "../store/paths.js";
import { createMcpHttpHandler, type ProjectResolver } from "../mcp/index.js";
import { handleToolsApi } from "./tools-api.js";
import { handlePreviewRoutes } from "./preview-routes.js";
import { handleCommentsRoutes } from "./comments-routes.js";
import { handleProjectsApi } from "./projects-routes.js";
import { handleFsApi } from "./fs-routes.js";
import { handleWhatsNewApi } from "./whats-new-routes.js";
import { readChangelog } from "../changelog.js";
import { handleAboutApi } from "./about-routes.js";
import { handleSetupApi } from "./setup-routes.js";
import { handleSettingsApi } from "./settings-routes.js";
import { handleSseConnection } from "./sse.js";
import { isAllowedHost, isAllowedOrigin, hasJsonContentType } from "./origin-guard.js";
import { sendJson } from "./json.js";
import type { ProjectRegistry, ProjectHandle } from "../daemon/project-registry.js";
import type { Workspace } from "../workspace/index.js";
import { createPresenceRegistry, type PresenceRegistry } from "../daemon/presence.js";
import { ToolError, type ViewState, type BoardStatePatch, type ToolHandlerContext } from "../tools/index.js";
import { readVersion } from "../version.js";
import { createUpdateChecker, type UpdateChecker } from "../daemon/update-status.js";
import { BUNDLED_MATERIAL_SYMBOLS_URL } from "../model/fonts.js";

// This module lives at src/http/server.ts (dev) or dist/http/server.js (build);
// both are two directories below the package root, next to src/preview.
const PREVIEW_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "preview");

const STATIC_CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
};

// The preview chrome's icon font (CHR-910): the bundled Material Symbols file the render path already ships. One allowlisted URL — nothing else under `assets/` is reachable.
const PREVIEW_ICON_FONT_PATH = "/fonts/material-symbols-rounded.woff2";

let iconFont: Promise<{ body: Buffer; etag: string }> | undefined;

/** Read once, lazily — the file only changes with a release, and a restart picks that up. */
function loadIconFont(): Promise<{ body: Buffer; etag: string }> {
  iconFont ??= readFile(BUNDLED_MATERIAL_SYMBOLS_URL).then((body) => ({
    body,
    etag: `"${createHash("sha1").update(body).digest("hex")}"`,
  }));
  iconFont.catch(() => {
    iconFont = undefined; // do not cache a failed read
  });
  return iconFont;
}

/** Serves the icon font for the preview chrome with no project open. The URL never changes, so it revalidates (`no-cache` + ETag, 304) instead of being cached as immutable — a release with a new font must not be shadowed by an old cached one. GET/HEAD only. */
function serveIconFont(req: IncomingMessage, res: ServerResponse): void {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "content-type": "text/plain", allow: "GET, HEAD" });
    res.end("Method not allowed");
    return;
  }
  loadIconFont()
    .then(({ body, etag }) => {
      const headers = { etag, "cache-control": "no-cache" };
      if (req.headers["if-none-match"] === etag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
      res.writeHead(200, { ...headers, "content-type": "font/woff2", "content-length": body.length });
      res.end(req.method === "HEAD" ? undefined : body);
    })
    .catch(() => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    });
}

/** Serves a static file from `src/preview/` — the only build-free way to give `.js` modules and `.css` their required MIME type. `/` maps to `index.html`; anything outside the known extensions or the preview dir 404s. Served even with zero projects open — the empty-state UI has to load from somewhere. */
function servePreviewFile(pathname: string, res: ServerResponse): void {
  const relative = pathname === "/" ? "index.html" : pathname.slice(1);
  const ext = extname(relative);
  const contentType = STATIC_CONTENT_TYPES[ext];
  const filePath = resolve(PREVIEW_DIR, relative);
  if (!contentType || !isWithin(PREVIEW_DIR, filePath)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
    return;
  }
  readFile(filePath)
    .then((body) => {
      res.writeHead(200, { "content-type": contentType });
      res.end(body);
    })
    .catch(() => {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
    });
}

/** Wires `POST /api/daemon/shutdown`; absent (404) when the daemon is started without it (tests, embedders). */
export type ShutdownControl = { token: string; onShutdown: () => void };

/**
 * Graceful stop for platforms where SIGTERM is a hard kill (Windows). Runs after the Host guard. A browser request is
 * refused outright (any Origin header, i.e. every cross-origin fetch), and the per-start token from `daemon.lock` —
 * which a web page cannot read — is required on top.
 */
function handleShutdown(req: IncomingMessage, res: ServerResponse, shutdown: ShutdownControl): void {
  if (req.method !== "POST") {
    sendJson(res, 405, { code: "validation_failed", message: "method not allowed" });
    return;
  }
  if (req.headers.origin !== undefined) {
    rejectForbidden(res);
    return;
  }
  const given = req.headers[SHUTDOWN_TOKEN_HEADER];
  const a = Buffer.from(typeof given === "string" ? given : "");
  const b = Buffer.from(shutdown.token);
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    rejectForbidden(res, "forbidden: bad shutdown token");
    return;
  }
  res.writeHead(202, { "content-type": "application/json", connection: "close" });
  res.end(JSON.stringify({ status: "stopping" }), () => shutdown.onShutdown());
}

/** Sends a 500 if nothing was written yet — a last-resort net for a rejection that escaped a handler. */
function failSafe(res: ServerResponse, err: unknown): void {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err);
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(500, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: "io_error", message: "internal server error" }));
}

function rejectForbidden(res: ServerResponse, message = "forbidden: cross-origin request"): void {
  res.writeHead(403, { "content-type": "application/json" });
  res.end(JSON.stringify({ code: "validation_failed", message }));
}

/** A bare 500 mid-MCP-request looks like a server bug to a JSON-RPC client; this is a well-formed (if id-less, since the request body was never parsed) JSON-RPC error instead — used only for project resolution failures that happen before a transport is even created. -32602 is JSON-RPC 2.0's standard "Invalid params" code, an apt fit for a request carrying the removed `?project=` parameter. */
function sendMcpError(res: ServerResponse, message: string): void {
  res.writeHead(400, { "content-type": "application/json" });
  res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32602, message } }));
}

/**
 * Composes the tools layer's `ViewState` (CHR-624/ADR-005) over one
 * resolved project's `boardState` + `sseHub` — the one place a board-state
 * mutation and its broadcast happen together: apply the patch, and only if
 * it actually changed something, broadcast it, tagged with `source`.
 */
function buildViewState(handle: ProjectHandle, source: "agent" | "human"): ViewState {
  return {
    getBoardState: () => handle.boardState.get(),
    setBoardState: (patch: BoardStatePatch) => {
      const { state, changed } = handle.boardState.set(patch);
      if (changed) handle.sseHub.broadcastBoardState(state, source);
      return state;
    },
    pruneScreen: (name: string) => {
      const { state, changed } = handle.boardState.pruneScreen(name);
      if (changed) handle.sseHub.broadcastBoardState(state, source);
    },
  };
}

/** Builds the `ToolHandlerContext` for one request — `source` is set by the caller: `"agent"` for `/mcp`, `"human"` for `POST /api/tools/<name>`. `viewState` is undefined when no project resolved (bootstrap mode) — nothing to compose it over. */
function buildToolContext(handle: ProjectHandle | undefined, registry: ProjectRegistry, source: "agent" | "human", workspace?: Workspace, presence?: PresenceRegistry): ToolHandlerContext {
  return {
    ...(workspace ? { workspace } : {}),
    ...(presence ? { listAgents: () => presence.snapshot(true) } : {}),
    openProject: (dir: string) => registry.open(dir),
    listProjects: () => registry.listKnown(),
    listFolderRoots: () => registry.listFolderRoots(),
    viewState: handle ? buildViewState(handle, source) : undefined,
    source,
  };
}

/** `?project=` with no value, or all whitespace, is treated the same as an absent param — otherwise it resolves to `resolve("")`, the daemon's own cwd, which is never the caller's intent. */
function normalizeProjectParam(url: URL): string | undefined {
  const raw = url.searchParams.get("project");
  if (raw === null) return undefined;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Resolves a tool call's `project` input against the registry: an absolute
 * path opens that folder if it isn't open yet (MCP clients are trusted
 * callers, unlike the browser UI — see `resolveUiProject` below); anything
 * else is a known project's name. There is deliberately no fallback to the
 * active project — that slot belongs to the preview UI.
 */
function createMcpProjectResolver(registry: ProjectRegistry, workspace?: Workspace, presence?: PresenceRegistry): ProjectResolver {
  return async (project) => {
    const requested = project?.trim();
    if (!requested) throw new ToolError("validation_failed", "project is required — call list_projects");

    let handle: ProjectHandle | undefined;
    if (isAbsolute(requested)) {
      try {
        handle = registry.get(requested) ?? (await registry.open(requested));
      } catch (err) {
        throw new ToolError("not_found", err instanceof Error ? err.message : String(err));
      }
    } else {
      const matches = (await registry.listKnown()).filter((p) => p.name === requested);
      if (matches.length === 0) {
        throw new ToolError("not_found", `unknown project "${requested}" — call list_projects, or pass an absolute path`);
      }
      if (matches.length > 1) {
        throw new ToolError(
          "validation_failed",
          `project name "${requested}" is ambiguous — pass the root instead: ${matches.map((p) => p.root).join(", ")}`,
        );
      }
      const root = matches[0]!.root;
      try {
        handle = registry.get(root) ?? (await registry.open(root));
      } catch (err) {
        throw new ToolError("not_found", err instanceof Error ? err.message : String(err));
      }
    }
    return { store: handle.store, ctx: buildToolContext(handle, registry, "agent", workspace, presence), activity: handle.sseHub, root: handle.root };
  };
}

/**
 * `/mcp` is not bound to a project: each tool call names its own (see
 * `createMcpProjectResolver`). The old `?project=` query parameter is gone —
 * a request still carrying it gets a JSON-RPC error saying how to
 * reconfigure, rather than being silently served against the wrong project.
 *
 * Zero projects open is fine: `list_projects` and `init_project` need none.
 */
async function handleMcpRoute(req: IncomingMessage, res: ServerResponse, registry: ProjectRegistry, url: URL, workspace?: Workspace, presence?: PresenceRegistry): Promise<void> {
  if (url.searchParams.has("project")) {
    sendMcpError(
      res,
      "the ?project= parameter was removed from /mcp: every tool call now names its project in a `project` input (see list_projects). Reconfigure your MCP entry without it — run `artisign setup`.",
    );
    return;
  }

  const mcpHandler = createMcpHttpHandler(undefined, buildToolContext(undefined, registry, "agent", workspace, presence), undefined, createMcpProjectResolver(registry, workspace, presence), presence);
  await mcpHandler(req, res);
}

/**
 * Resolves `?project=<path>` for the browser UI routes — unlike the MCP
 * route, an explicit but unopened project 404s rather than auto-opening
 * (only `POST /api/projects/open|init` open a project from the UI). Absent
 * param falls back to the active project.
 */
function resolveUiProject(registry: ProjectRegistry, url: URL): { handle: ProjectHandle | undefined; explicitMiss: boolean } {
  const projectParam = normalizeProjectParam(url);
  if (projectParam !== undefined) {
    const handle = registry.get(projectParam);
    return { handle, explicitMiss: handle === undefined };
  }
  const active = registry.activeProject;
  return { handle: active !== undefined ? registry.get(active) : undefined, explicitMiss: false };
}

export type HttpServer = {
  server: Server;
  /** For the `/api/about` handler: `{ version, ...updateChecker.status() }`. */
  updateChecker: UpdateChecker;
  /** The daemon's agent presence; the daemon closes it first on shutdown (it waits for locates running git inside project folders). */
  presence: PresenceRegistry;
};

/**
 * The version this process started with. Read once: `npm install -g` overwrites package.json while an old daemon keeps
 * running its old code, and `/health` must not claim the new version for it (`update` and `setup` compare against it).
 */
export const STARTED_VERSION = readVersion();
/** The changelog as shipped with `STARTED_VERSION`, read once for the same reason. */
const STARTED_CHANGELOG = readChangelog();

/**
 * Routes every request. `/health`, `/api/projects*`, `/api/fs/dirs`, and the
 * static preview files (including `/`) work with zero projects open — the
 * daemon itself, the project registry, and the empty-state UI don't depend
 * on one.
 * `/mcp`, `/api/tools/*`, and `/events` also work with zero projects open,
 * each in its own bootstrap-appropriate way (see `handleMcpRoute`,
 * `handleToolsApi`, and `handleSseConnection`); `/api/comments` and the GET
 * preview routes (`/api/screens`, `/api/render/*`, etc.) genuinely need a
 * resolved project and 503 without one. Every project-dependent route
 * resolves via `?project=` (falling back to the registry's active project)
 * — see `handleMcpRoute` and `resolveUiProject` for the two different
 * resolution policies.
 */
export function createServer(
  registry: ProjectRegistry,
  updateChecker: UpdateChecker = createUpdateChecker(),
  shutdown?: ShutdownControl,
  workspace?: Workspace,
): HttpServer {
  // ADR-016 §6: one presence registry per daemon, fed by the MCP wrapper only, announced on the daemon-wide lifecycle stream.
  const presence = createPresenceRegistry({
    ...(workspace ? { locate: (dir: string) => workspace.locate(dir) } : {}),
    broadcast: (agents) => registry.lifecycle.broadcast({ type: "agents", agents }),
    hasClients: () => registry.lifecycle.hasClients(),
  });
  const server = createHttpServer((req, res) => {
    // First check, before /health and routing: blocks DNS rebinding (see isAllowedHost).
    if (!isAllowedHost(req)) {
      rejectForbidden(res, "forbidden: host not allowed");
      return;
    }
    if (shutdown && req.url === SHUTDOWN_PATH) {
      handleShutdown(req, res, shutdown);
      return;
    }
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ status: "ok", version: STARTED_VERSION }));
      return;
    }

    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const isMcp = url.pathname === "/mcp";
    const isToolsApi = url.pathname.startsWith("/api/tools/");
    const isCommentsApi = url.pathname === "/api/comments";
    const isProjectsApi = url.pathname === "/api/projects" || url.pathname.startsWith("/api/projects/");
    const isFsApi = (req.method === "GET" || req.method === "POST") && url.pathname === "/api/fs/dirs";
    const isAboutApi = url.pathname === "/api/about";
    const isSetupApi = url.pathname === "/api/setup";
    const isWhatsNewApi = url.pathname === "/api/whats-new";
    const isSettingsApi = url.pathname === "/api/settings" || url.pathname.startsWith("/api/settings/");
    const isSse = req.method === "GET" && url.pathname === "/events";
    const isApiPath = url.pathname.startsWith("/api/");
    const isPreviewApi =
      req.method === "GET" &&
      isApiPath &&
      !isToolsApi &&
      !isCommentsApi &&
      !isProjectsApi &&
      !isFsApi &&
      !isAboutApi &&
      !isSetupApi &&
      !isWhatsNewApi &&
      !isSettingsApi;

    // A `handle*Routes` helper returns `false` when it recognized the path
    // prefix but not this exact method/pattern (e.g. DELETE /api/comments,
    // GET /api/tools/x, or an /api/render/<screen> that doesn't match). Left
    // unchecked, that boolean was discarded and the request just hung with
    // no response. Every `/api/*` request must resolve to a response.
    const respondUnhandled = (handled: boolean): void => {
      if (!handled) sendJson(res, 404, { code: "not_found", message: "unknown API route" });
    };

    if (isMcp || isToolsApi || isCommentsApi || isProjectsApi || isFsApi || isAboutApi || isSetupApi || isWhatsNewApi || isSettingsApi || isSse || isPreviewApi) {
      if (!isAllowedOrigin(req) || (req.method === "POST" && !hasJsonContentType(req))) {
        rejectForbidden(res);
        return;
      }

      if (isProjectsApi) {
        handleProjectsApi(req, res, registry).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
        return;
      }

      if (isFsApi) {
        handleFsApi(req, res).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
        return;
      }

      if (isAboutApi) {
        handleAboutApi(req, res, STARTED_VERSION, () => updateChecker.status()).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
        return;
      }

      if (isSetupApi) {
        handleSetupApi(req, res, STARTED_VERSION).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
        return;
      }

      if (isWhatsNewApi) {
        handleWhatsNewApi(req, res, STARTED_VERSION, STARTED_CHANGELOG).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
        return;
      }

      if (isSettingsApi) {
        handleSettingsApi(req, res).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
        return;
      }

      if (isMcp) {
        handleMcpRoute(req, res, registry, url, workspace, presence).catch((err: unknown) => failSafe(res, err));
        return;
      }

      const { handle, explicitMiss } = resolveUiProject(registry, url);
      if (explicitMiss) {
        sendJson(res, 404, { code: "unknown_project", message: `project not open: ${normalizeProjectParam(url)}` });
        return;
      }

      // Bootstrap-capable routes: proceed with `handle` possibly undefined
      // (only when nothing was explicitly requested — an explicit miss
      // already returned above) rather than 503ing before dispatch.
      if (isToolsApi) {
        handleToolsApi(req, res, handle?.store, buildToolContext(handle, registry, "human", workspace, presence))
          .then(respondUnhandled)
          .catch((err: unknown) => failSafe(res, err));
        return;
      }
      if (isSse) {
        handleSseConnection(res, registry.lifecycle, handle?.sseHub);
        return;
      }

      if (!handle) {
        sendJson(res, 503, { code: "no_project", message: "no project open" });
        return;
      }

      if (isCommentsApi) {
        handleCommentsRoutes(req, res, handle.store).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
      } else {
        handlePreviewRoutes(req, res, handle.store, handle.boardState).then(respondUnhandled).catch((err: unknown) => failSafe(res, err));
      }
      return;
    }

    if (isApiPath) {
      sendJson(res, 404, { code: "not_found", message: "unknown API route" });
      return;
    }

    if (url.pathname === PREVIEW_ICON_FONT_PATH) {
      serveIconFont(req, res);
      return;
    }

    servePreviewFile(url.pathname, res);
  });

  return { server, updateChecker, presence };
}

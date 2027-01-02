import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Store } from "../store/index.js";
import type { BoardStateStore } from "../daemon/board-state.js";
import { getDesignSystem } from "../tools/reads.js";
import { buildRenderContext, renderScreenDocument, renderMockupDocument, resolveFontFaceCss } from "../tools/render-context.js";
import { readMockupMetaOrDefault } from "../tools/mockups.js";
import { variantLinks, variantFields } from "../tools/variants.js";
import { readAllFlows, toPublicFlowRecord } from "../tools/flows.js";
import { compareScreens } from "../tools/compare.js";
import { ToolError } from "../tools/types.js";
import { poolEntryWarnings } from "../tools/usecases.js";
import { handleAnalysisRoute } from "./analysis-route.js";
import { handleValidationRoute } from "./validation-route.js";
import { InvalidFileError, isValidId } from "../usecases/index.js";
import {
  parseScreen,
  renderScreen,
  parseComponentDefinition,
  wrapRenderedHtml,
  isMaterialSymbolsAvailable,
  fontsDir,
  resolveAssetRefs,
  assetContentType,
} from "../model/index.js";
import { sendJson } from "./json.js";

const SCREEN_NAME_RE = /^[\w-]+$/;
const FONT_FILENAME_RE = /^[\w.-]+\.woff2$/;

type ComponentDefinitionJson = {
  name: string;
  file: string;
  html_aug: string;
  variants: { name: string; html_aug: string }[];
};

type PatternDefinitionJson = {
  name: string;
  file: string;
  html_aug: string;
};

/**
 * Thin GET routes for the preview frontend: screen list, a screen's
 * resolved (rendered) HTML, and the design system with every component
 * variant rendered. Everything here is a wrapper over the existing
 * tool-layer / model code — no logic lives here beyond routing and shaping
 * the response for the browser. Returns `false` when `req` doesn't match
 * any of these routes, so the caller can fall through to its next handler.
 *
 * /api/flows exposes flows.json (via the tool layer's `readAllFlows`) for
 * the Board view, which lists click paths across screens rather than
 * inspecting one rendered screen's DOM at a time.
 *
 * /api/board-state (CHR-624/ADR-005) is a read-only mirror of the Board's
 * shared filter/pinned state, for the browser's initial paint / resync — a
 * write goes through `POST /api/tools/set_board_state` instead (the one
 * tool, shared with MCP agents), not a dedicated write route here.
 */
export async function handlePreviewRoutes(req: IncomingMessage, res: ServerResponse, store: Store, boardState: BoardStateStore): Promise<boolean> {
  if (req.method !== "GET") return false;
  const url = new URL(req.url ?? "/", "http://127.0.0.1");

  if (url.pathname === "/api/analysis" || url.pathname === "/api/journeys") {
    await handleAnalysisRoute(req, res, store, url);
    return true;
  }

  if (url.pathname === "/api/validation") {
    await handleValidationRoute(req, res, store, url);
    return true;
  }

  if (url.pathname === "/api/board-state") {
    sendJson(res, 200, boardState.get());
    return true;
  }

  if (url.pathname === "/api/screens") {
    const names = await store.listScreens();
    const metas = await Promise.all(names.map((name) => store.readScreenMeta(name)));
    const links = variantLinks(names, metas);
    const screens = names.map((name, i) => ({ name, tags: metas[i]!.tags, notes: metas[i]!.notes, ...variantFields(links.get(name)), ...(metas[i]!.flow_role ? { flow_role: metas[i]!.flow_role } : {}) }));
    sendJson(res, 200, { screens });
    return true;
  }

  if (url.pathname === "/api/compare") {
    // Thin wrapper over compareScreens (CHR-738/ADR-006): any screens can be
    // compared, the variant tree is not consulted.
    const base = url.searchParams.get("base") ?? "";
    const others = (url.searchParams.get("others") ?? "").split(",").filter((name) => name !== "");
    const invalid = !base
      ? "base query parameter is required"
      : others.length < 1 || others.length > 3
        ? "others must list 1 to 3 screens"
        : new Set(others).size !== others.length
          ? "others must not contain duplicates"
          : others.includes(base)
            ? "base must not be listed in others"
            : [base, ...others].some((name) => !SCREEN_NAME_RE.test(name))
              ? "screen names must match ^[\\w-]+$"
              : undefined;
    if (invalid) {
      sendJson(res, 400, { code: "validation_failed", message: invalid });
      return true;
    }
    try {
      sendJson(res, 200, await compareScreens(store, base, others));
    } catch (err) {
      if (err instanceof ToolError && err.code === "not_found") {
        sendJson(res, 404, { code: err.code, message: err.message });
        return true;
      }
      throw err;
    }
    return true;
  }

  if (url.pathname === "/api/use-case") {
    // The stored use case exactly as written, variants and their step ops included — the edit form needs what get_use_case's resolved bundle does not return (the variant definitions). Read-only and not a tool: the palette stays as it is.
    const id = url.searchParams.get("id") ?? "";
    if (!isValidId(id)) {
      sendJson(res, 400, { code: "validation_failed", message: "id must be a lowercase kebab-case use case id" });
      return true;
    }
    try {
      sendJson(res, 200, { use_case: await store.readUseCase(id) });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") sendJson(res, 404, { code: "not_found", message: `use case "${id}" was not found` });
      else if (err instanceof InvalidFileError) sendJson(res, 422, { code: "invalid_state", message: err.message });
      else throw err;
    }
    return true;
  }

  if (url.pathname === "/api/world") {
    // The world pool as stored (entities, relationship types, constellations): the preview's World tab and the constellation filter read it here, because no tool lists it. Read-only and not a tool; a project without world.json gets empty lists and nothing is created.
    try {
      // Invalid entries are skipped and named in `warnings` (the same invalid_file shape as the tools); the rest loads.
      const { world, invalid } = await store.readWorldLenient();
      sendJson(res, 200, invalid.length > 0 ? { ...world, warnings: poolEntryWarnings(invalid) } : world);
    } catch (err) {
      if (err instanceof InvalidFileError) sendJson(res, 422, { code: "invalid_state", message: err.message });
      else throw err;
    }
    return true;
  }

  if (url.pathname === "/api/flows") {
    const records = await readAllFlows(store);
    sendJson(res, 200, { flows: records.map(toPublicFlowRecord) });
    return true;
  }

  if (url.pathname === "/api/tags") {
    // Its own route, not folded into /api/screens — a spec tag shared by
    // every screen in a project would otherwise ride along in each of their
    // responses, the exact duplication this feature exists to remove.
    // Empty notes are dropped, the same way readTagNotes drops them for
    // get_project/get_screen: a sidecar left behind with notes:"" is not a
    // tag that has a spec, and shipping it here would open the notes panel
    // on an empty section for every screen carrying that tag.
    const tags = await store.listTagMetas();
    const notes = await Promise.all(tags.map((tag) => store.readTagMeta(tag)));
    sendJson(res, 200, {
      tags: tags.map((tag, i) => ({ tag, notes: notes[i]!.notes })).filter((t) => t.notes.length > 0),
    });
    return true;
  }

  if (url.pathname === "/api/mockups") {
    const names = await store.listMockups();
    const mockups = await Promise.all(
      names.map(async (name) => {
        const meta = await readMockupMetaOrDefault(store, name);
        return { name, title: meta.title, description: meta.description, tags: meta.tags ?? [], variants: meta.variants };
      }),
    );
    sendJson(res, 200, { mockups });
    return true;
  }

  const mockupRenderMatch = /^\/api\/render\/mockup\/([\w-]+)\/([\w-]+)$/.exec(url.pathname);
  if (mockupRenderMatch) {
    const [, name, variantId] = mockupRenderMatch;
    let documentHtml: string;
    try {
      ({ documentHtml } = await renderMockupDocument(store, name!, variantId!, { fontMode: "url" }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        sendJson(res, 404, { code: "not_found", message: `mockup "${name}" variant "${variantId}" was not found` });
        return true;
      }
      throw err;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(documentHtml);
    return true;
  }

  const renderMatch = /^\/api\/render\/([\w-]+)$/.exec(url.pathname);
  if (renderMatch) {
    const screen = renderMatch[1]!;
    let documentHtml: string;
    try {
      ({ documentHtml } = await renderScreenDocument(store, screen, { fontMode: "url" }));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        sendJson(res, 404, { code: "not_found", message: `screen "${screen}" was not found` });
        return true;
      }
      throw err;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(documentHtml);
    return true;
  }

  if (url.pathname === "/api/design-system") {
    const [summary, ctx] = await Promise.all([
      getDesignSystem(store, { view: "full" }),
      buildRenderContext(store),
    ]);
    const fontFaceCss = await resolveFontFaceCss(store, ctx.tokens, "url");
    ctx.iconFontAvailable = isMaterialSymbolsAvailable(store.projectDir);
    const renderVariants = (name: string, variants: { name: string; html_aug: string }[]) =>
      Promise.all(
        variants.map(async (variant) => {
          const { doc } = parseScreen(variant.html_aug, `__preview_${name}_${variant.name}__`, ctx.registry);
          const rendered_html = await resolveAssetRefs(wrapRenderedHtml(renderScreen(doc, ctx), { fontFaceCss }), store, "url");
          return { ...variant, rendered_html };
        }),
      );

    const componentDefinitions = (summary.component_definitions as ComponentDefinitionJson[] | undefined) ?? [];
    const rendered = await Promise.all(
      componentDefinitions.map(async (component) => ({
        ...component,
        variants: await renderVariants(component.name, component.variants),
      })),
    );

    // The tool layer returns a pattern as its raw file contents — patterns have
    // no variant model of their own. The pane still has to show them, so the
    // same `<template data-variant>` grammar is applied here, at the preview
    // edge only, leaving the MCP response shape untouched.
    const patternDefinitions = (summary.pattern_definitions as PatternDefinitionJson[] | undefined) ?? [];
    const renderedPatterns = await Promise.all(
      patternDefinitions.map(async (pattern) => {
        const def = parseComponentDefinition(pattern.name, pattern.html_aug);
        const variants = def.variants.map((v) => ({ name: v.name, html_aug: v.htmlAug }));
        return { ...pattern, variants: await renderVariants(pattern.name, variants) };
      }),
    );

    sendJson(res, 200, { ...summary, component_definitions: rendered, pattern_definitions: renderedPatterns });
    return true;
  }

  const fontMatch = /^\/api\/fonts\/([^/]+)$/.exec(url.pathname);
  if (fontMatch) {
    const filename = fontMatch[1]!;
    if (!FONT_FILENAME_RE.test(filename)) {
      sendJson(res, 404, { code: "not_found", message: "font file was not found" });
      return true;
    }
    try {
      const body = await readFile(join(fontsDir(store.projectDir), filename));
      res.writeHead(200, { "content-type": "font/woff2", "cache-control": "max-age=31536000, immutable" });
      res.end(body);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        sendJson(res, 404, { code: "not_found", message: "font file was not found" });
        return true;
      }
      throw err;
    }
    return true;
  }

  const assetMatch = /^\/api\/assets\/(.+)$/.exec(url.pathname);
  if (assetMatch) {
    let relPath: string;
    try {
      relPath = decodeURIComponent(assetMatch[1]!);
    } catch {
      sendJson(res, 404, { code: "not_found", message: "asset was not found" });
      return true;
    }
    try {
      const body = await store.readAsset(relPath);
      const contentType = assetContentType(relPath) ?? "application/octet-stream";
      res.writeHead(200, {
        "content-type": contentType,
        // A project asset can be an SVG a user downloaded from the web and
        // dropped into `assets/` — served bare, it would run as script on
        // the daemon's own origin (same-origin requests reach the full tool
        // API, per `isAllowedOrigin`). These two headers close that off:
        // `sandbox` (no scripts, no same-origin) if it's ever opened as a
        // top-level navigation, `nosniff` so a non-image extension never
        // gets sniffed into something executable.
        "content-security-policy": "default-src 'none'; sandbox",
        "x-content-type-options": "nosniff",
      });
      res.end(body);
    } catch {
      // `store.readAsset` throws both for a missing file (ENOENT) and for a
      // path that escapes `assets/` (e.g. `../..`) — either way, 404 rather
      // than leaking which one it was.
      sendJson(res, 404, { code: "not_found", message: "asset was not found" });
    }
    return true;
  }

  return false;
}

export type {
  NodeId,
  ScreenId,
  TokenPath,
  ComponentName,
  VariantName,
  ModifierFn,
  TokenRefAtom,
  MixedTokenValue,
  TokenRef,
  NodeKind,
  NodeRefs,
  NodeSubtree,
  Node,
  FlowTriggerEvent,
  Flow,
  ScreenDocument,
  ValidationErrorCode,
  ValidationWarningKind,
  ValidationIssue,
  ValidationWarning,
  ParseResult,
} from "./types.js";
export { NodeIdAllocator, isGeneratedId } from "./node-id.js";
export { isMixedTokenValue, tokenRefPaths } from "./token-ref.js";
export { loadRegistry, type DesignSystemRegistry } from "./registry.js";
export { ALLOWED_FLOW_TRIGGERS, collectFillFlows, collectFills, flowFromAttributes, flowToAttributes, forEachFill, guessFlowTargetKind, type FillLocation } from "./fill-flows.js";
export { parseScreen, parseSubtreeFragment, parseTokenValue, type ParseScreenOptions, type TokenValueParse } from "./parser.js";
export { serializeScreen, serializeNodeSubtree, serializeDetachedSubtree, serializeTokenRef } from "./serializer.js";
export {
  computeDriftWarnings,
  computeRepeatedPatternWarnings,
  isRepeatedPatternCandidate,
  isAdHocDesignElement,
  countLiteralDesignValues,
  repeatedPatternFingerprint,
  type StyleOccurrenceIndex,
} from "./validate.js";
export { buildIndex, rebuildAndPersistIndex, type ProjectIndex, type IndexedNode } from "./index-builder.js";
export { watchAndReindex, type WatchAndReindexHandle } from "./live-index.js";
export { parseComponentDefinition, type ComponentDefinitionSummary, type ComponentVariant } from "./component.js";
export { rewriteLiteralStyleValueInDefinition } from "./rewrite-literal-style.js";
export {
  patchDefinitionNode,
  explicitNodeIds,
  readDefinitionNodeAttrs,
  type PatchDefinitionOperation,
  type PatchDefinitionResult,
} from "./patch-definition.js";
export {
  renderScreen,
  type BackdropRender,
  resolveTokenRef,
  resolveSlotFillEntries,
  collectInstanceFlows,
  type InstanceFlow,
  slotsWithDiscardedStyling,
  collectTemplateSlots,
  type RenderContext,
  type SlotFillEntry,
} from "./render.js";
export { wrapRenderedHtml, forbidScripts, RENDER_BASELINE_CSS, type WrapRenderedHtmlOptions } from "./render-document.js";
export {
  extractFontFamilies,
  extractFontVariants,
  ensureFontsCached,
  buildFontFaceCss,
  isMaterialSymbolsAvailable,
  fontsDir,
  __setFetchForTests,
  __resetFontMemoForTests,
} from "./fonts.js";
export { assetContentType, resolveAssetRefs } from "./assets.js";

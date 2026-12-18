/**
 * CodeMirror 6 vendor bundle entry.
 *
 * This module exists only at build time. `scripts/build-vendor.mjs` bundles it
 * into a single IIFE at `client/vendor/cm6/cm6.min.js`, which is committed to
 * the repository. The shipped client (`client/client.js`) is hand-written and
 * has no bundler and no runtime dependencies, so nothing here may be imported
 * at runtime: the client only touches the global installed below.
 *
 * Every symbol is imported from the package that actually declares it (verified
 * against each package's dist/index.d.ts, not by assumption):
 *   @codemirror/view          EditorView, keymap, lineNumbers,
 *                             highlightActiveLine, highlightActiveLineGutter
 *   @codemirror/state         EditorState
 *   @codemirror/commands      history, historyKeymap, defaultKeymap, indentWithTab
 *   @codemirror/language      bracketMatching, syntaxHighlighting, HighlightStyle,
 *                             indentUnit
 *   @codemirror/autocomplete  closeBrackets, closeBracketsKeymap
 *   @codemirror/search        searchKeymap, highlightSelectionMatches
 *   @codemirror/lang-cpp      cpp
 *   @lezer/highlight          tags
 *
 * No theme package is bundled: `oneDark` was deliberately excluded, so there is
 * no `oneDark` / `oneDarkOrNothing` export here.
 */

import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  Decoration,
  ViewPlugin,
  WidgetType,
  GutterMarker,
  gutterLineClass,
} from "@codemirror/view";
import {
  EditorState,
  StateField,
  StateEffect,
  RangeSetBuilder,
} from "@codemirror/state";
import {
  history,
  historyKeymap,
  defaultKeymap,
  indentWithTab,
  toggleComment,
} from "@codemirror/commands";
import {
  bracketMatching,
  syntaxHighlighting,
  HighlightStyle,
  indentUnit,
} from "@codemirror/language";
import {
  autocompletion,
  CompletionContext,
  startCompletion,
  closeBrackets,
  closeBracketsKeymap,
} from "@codemirror/autocomplete";
import {
  searchKeymap,
  highlightSelectionMatches,
  search,
  SearchQuery,
  setSearchQuery,
  getSearchQuery,
  openSearchPanel,
  closeSearchPanel,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  searchPanelOpen,
} from "@codemirror/search";
import { setDiagnostics, lintGutter } from "@codemirror/lint";
import { cpp } from "@codemirror/lang-cpp";
import { tags } from "@lezer/highlight";

/**
 * The public surface. Exactly these keys, nothing else: the host client
 * feature-detects the bundle by these names.
 */
export const cm6 = {
  setDiagnostics,
  autocompletion,
  startCompletion,
  CompletionContext,
  lintGutter,
  EditorView,
  EditorState,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
  history,
  historyKeymap,
  defaultKeymap,
  indentWithTab,
  bracketMatching,
  closeBrackets,
  closeBracketsKeymap,
  searchKeymap,
  highlightSelectionMatches,
  search,
  SearchQuery,
  setSearchQuery,
  getSearchQuery,
  openSearchPanel,
  closeSearchPanel,
  findNext,
  findPrevious,
  replaceNext,
  replaceAll,
  searchPanelOpen,
  toggleComment,
  cpp,
  syntaxHighlighting,
  HighlightStyle,
  tags,
  indentUnit,
  /* S395：语言服务的装饰层（同一符号高亮、语义着色）要用到这几个；以前没导出，客户端只能用 DOM 遮罩。 */
  Decoration,
  StateField,
  StateEffect,
  RangeSetBuilder,
  ViewPlugin,
  WidgetType,
  /* S400：调试断点/当前执行行要画在行号槽里。 */
  GutterMarker,
  gutterLineClass,
};

/** Factory form: returns the very same object the global exposes. */
export function createCM6() {
  return cm6;
}

export default createCM6;

if (typeof window !== "undefined") {
  window.__DSH_STM32_CM6__ = cm6;
  // Non-enumerable so `Object.keys(window.__DSH_STM32_CM6__)` is still exactly
  // the list above while the factory stays reachable from the global.
  Object.defineProperty(cm6, "create", {
    value: createCM6,
    enumerable: false,
    configurable: true,
    writable: false,
  });
}

import * as React from "react";
import { Play, RotateCcw, Clock, Square } from "lucide-react";
import { Spinner } from "@/components/ui/spinner";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import { useDarkMode } from "@/charts/use-dark-mode";
import { resolveLanguageExt } from "@/lib/language-resolvers";
import type { DatabaseSchema } from "@/lib/schema-transforms";
import { hideTerms, termOption } from "@/lib/term-meaning";
import type { TermMeaning } from "@/lib/term-meaning";
import { parameterExtension } from "@/lib/parameter-completion";
import type { ParameterSuggestion } from "@/lib/parameter-completion";
import type { Extension } from "@codemirror/state";

// ---------------------------------------------------------------------------
// CodeMirror type aliases (dynamic imports — never imported at module level
// so the heavy editor code is only loaded in the browser).
// ---------------------------------------------------------------------------
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM view
type CMEditorView = any;

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/** What a parent can ask of the editor (#1693). */
export interface QueryEditorHandle {
  /** Replaces the selection (or inserts at the cursor) and puts the cursor after the text. */
  insert: (text: string) => void;
}

export interface QueryEditorProps {
  ref?: React.Ref<QueryEditorHandle>;
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  onRun?: (query: string) => void;
  running?: boolean;
  /**
   * Ends the running query. While `running`, the toolbar's Run becomes an
   * enabled Stop that calls it (#2445).
   */
  onStop?: () => void;
  /**
   * Whether Stop may show yet. Until then a running toolbar keeps its disabled
   * Run, so a click aimed at Run cannot land on Stop (#2445).
   */
  stoppable?: boolean;
  history?: string[];
  placeholder?: string;
  /**
   * Query language ("cypher" | "sql") — selects the language extension. Never
   * a connector type. Omitted or unknown = a plain-text editor, no label.
   */
  language?: "cypher" | "sql" | string;
  readOnly?: boolean;
  className?: string;
  /** When provided, a hint for the run-and-save keyboard shortcut is displayed next to the Run button. */
  runAndSaveHint?: boolean;
  /** Schema for autocompletion. Passed from the app layer. */
  schema?: DatabaseSchema;
  /**
   * What a creator said about the schema's terms (#2415): hidden terms are left
   * out of autocomplete, and a described one shows its name and description.
   */
  terms?: readonly TermMeaning[];
  /** Parameters offered after a `$`, with what each filters (#2485). */
  parameters?: readonly ParameterSuggestion[];
  /** Accessible name of the text field (#2345). Defaults to "Query editor". */
  "aria-label"?: string;
  /** Id of the element that names the text field; wins over `aria-label`. */
  "aria-labelledby"?: string;
  /**
   * Show the Run button in the toolbar (default). Ctrl/Cmd+Enter runs either
   * way. The widget editor hides it while its preview, which has the Run, is
   * on screen (#2388).
   */
  showRun?: boolean;
  /** Take focus once built: the editor loads late, so no caller can do it. */
  autoFocus?: boolean;
  /** Extra controls in the toolbar, after the language: one toolbar, which wraps (#2388). */
  toolbar?: React.ReactNode;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const token = (name: string, alpha?: number) =>
  alpha === undefined
    ? `hsl(var(--${name}))`
    : `hsl(var(--${name}) / ${alpha})`;

/**
 * The editor's theme (#2329). Colours are the app's design tokens, so the
 * ground, ink and rule are the dialog's own in either theme; `dark` only picks
 * CodeMirror's dark-mode flag and the syntax colours, and is swapped live
 * through a compartment when the app theme changes.
 */
// Built once per mode: CodeMirror's style-mod never removes a stylesheet, so a
// theme rebuilt on every toggle would grow the document's styles each time.
const themeCache = new Map<boolean, Promise<Extension[]>>();

function resolveTheme(dark: boolean) {
  let theme = themeCache.get(dark);
  if (!theme) {
    theme = buildTheme(dark);
    themeCache.set(dark, theme);
    theme.catch(() => themeCache.delete(dark));
  }
  return theme;
}

async function buildTheme(dark: boolean): Promise<Extension[]> {
  const [
    { EditorView },
    { syntaxHighlighting },
    { lightHighlightStyle, darkHighlightStyle },
  ] = await Promise.all([
    import("@codemirror/view"),
    import("@codemirror/language"),
    import("./query-editor-highlight"),
  ]);
  return [
    EditorView.theme(
      {
        "&": {
          color: token("foreground"),
          backgroundColor: token("field"),
          // Fill the frame: a flex item grows without a definite parent height.
          flex: "1 1 auto",
          minHeight: "120px",
        },
        ".cm-content": { caretColor: token("foreground") },
        ".cm-cursor, .cm-dropCursor": { borderLeftColor: token("foreground") },
        // The design system's focus ring, drawn inside the frame so the dialog's
        // overflow does not clip it; keyboard users see where the editor is.
        "&.cm-focused": {
          outline: `2px solid ${token("ring")}`,
          outlineOffset: "-2px",
        },
        ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-content ::selection":
          { backgroundColor: token("ring", 0.25) },
        ".cm-gutters": {
          backgroundColor: token("field"),
          color: token("muted-foreground"),
          borderRight: `1px solid ${token("rule")}`,
        },
        ".cm-placeholder": { color: token("muted-foreground") },
        ".cm-tooltip": {
          backgroundColor: token("card"),
          color: token("card-foreground"),
          border: `1px solid ${token("rule-strong")}`,
        },
        ".cm-tooltip-autocomplete ul li[aria-selected]": {
          backgroundColor: token("ring", 0.2),
          color: token("foreground"),
        },
      },
      { dark },
    ),
    syntaxHighlighting(dark ? darkHighlightStyle : lightHighlightStyle),
  ];
}

/** Compartment-wrapped extensions, each reconfigured on its own later. */
interface CompartmentExts {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM Compartment-wrapped extension
  lang: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM Compartment-wrapped extension
  readOnly: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM Compartment-wrapped extension
  theme: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM Compartment-wrapped extension
  name: any;
}

async function buildExtensions(
  placeholder: string,
  onUpdate: (newValue: string) => void,
  onRun: () => void,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM Compartment
  placeholderCompartment: any,
  compartments: CompartmentExts,
  getTerms: () => readonly TermMeaning[] | undefined,
  getParameters: () => readonly ParameterSuggestion[] | undefined,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic CM types
): Promise<any[]> {
  const [
    { EditorView, keymap, placeholder: cmPlaceholder },
    { defaultKeymap, historyKeymap, history: historyExt },
    { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap },
    { EditorState: CMState },
  ] = await Promise.all([
    import("@codemirror/view"),
    import("@codemirror/commands"),
    import("@codemirror/autocomplete"),
    import("@codemirror/state"),
  ]);

  // Cmd/Ctrl+Enter → run
  const runKeymap = keymap.of([
    {
      key: "Ctrl-Enter",
      mac: "Cmd-Enter",
      run: () => {
        onRun();
        return true;
      },
    },
  ]);

  // Value change listener
  const updateListener = EditorView.updateListener.of(
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM ViewUpdate
    (update: any) => {
      if (update.docChanged) {
        onUpdate(update.state.doc.toString());
      }
    },
  );

  const baseTheme = EditorView.theme({
    ".cm-scroller": {
      overflow: "auto",
      fontFamily: "var(--font-mono, monospace)",
      fontSize: "0.875rem",
      paddingBottom: "0.5rem",
    },
    ".cm-content": { padding: "1rem" },
  });

  return [
    historyExt(),
    // A long line wraps instead of running off the edge (#2388).
    EditorView.lineWrapping,
    closeBrackets(),
    keymap.of([
      ...defaultKeymap,
      ...historyKeymap,
      ...completionKeymap,
      ...closeBracketsKeymap,
    ]),
    runKeymap,
    compartments.lang,
    autocompletion({ addToOptions: [termOption(getTerms)] }),
    // Beside the language's own sources, in every language (#2485).
    parameterExtension(CMState, getParameters),
    placeholderCompartment.of(cmPlaceholder(placeholder)),
    compartments.theme,
    compartments.name,
    baseTheme,
    updateListener,
    compartments.readOnly,
  ];
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

function QueryEditor({
  ref,
  value,
  defaultValue = "",
  onChange,
  onRun,
  running = false,
  onStop,
  stoppable = false,
  history,
  placeholder = "Enter your query...",
  language = "",
  readOnly = false,
  className,
  runAndSaveHint = false,
  schema: rawSchema,
  terms,
  parameters,
  "aria-label": ariaLabel = "Query editor",
  "aria-labelledby": ariaLabelledby,
  autoFocus = false,
  showRun = true,
  toolbar,
}: QueryEditorProps) {
  const [internalValue, setInternalValue] = React.useState(defaultValue);
  const currentValue = value ?? internalValue;

  const containerRef = React.useRef<HTMLDivElement>(null);
  const viewRef = React.useRef<CMEditorView>(null);
  React.useImperativeHandle(ref, () => ({
    insert(text: string) {
      const view = viewRef.current;
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({
        changes: { from, to, insert: text },
        // CodeMirror stores CRLF as LF, so measure the text as it will be stored.
        selection: { anchor: from + view.state.toText(text).length },
        scrollIntoView: true,
      });
    },
  }));
  // Prevent the CM update listener from triggering onChange while we are
  // programmatically pushing a value into the editor.
  const suppressUpdate = React.useRef(false);
  // Replace the whole document without notifying onChange. The cursor follows
  // the new text, so a name inserted next lands at its end; its offset is read
  // from the stored text (CRLF becomes LF), and the flag resets even on a throw.
  const replaceDoc = (view: CMEditorView, text: string) => {
    suppressUpdate.current = true;
    try {
      view.dispatch({
        changes: { from: 0, to: view.state.doc.length, insert: text },
        selection: { anchor: view.state.toText(text).length },
      });
    } finally {
      suppressUpdate.current = false;
    }
  };

  // Keep the latest callbacks and prop values in refs so the async initEditor
  // closure always reads the current values when it finishes initialising.
  const onChangeRef = React.useRef(onChange);
  const onRunRef = React.useRef(onRun);
  const runningRef = React.useRef(running);
  const currentValueRef = React.useRef(currentValue);
  // language and readOnly can change while initEditor is still awaiting module
  // imports. Track them in refs so initEditor picks up the latest values when
  // it creates the editor, preventing a readOnly-stuck-on-true race condition.
  const languageRef = React.useRef(language);
  const readOnlyRef = React.useRef(readOnly);
  const schema = React.useMemo(
    () => (rawSchema && terms ? hideTerms(rawSchema, terms) : rawSchema),
    [rawSchema, terms],
  );
  const termsRef = React.useRef(terms);
  React.useEffect(() => {
    termsRef.current = terms;
  }, [terms]);
  const parametersRef = React.useRef(parameters);
  React.useEffect(() => {
    parametersRef.current = parameters;
  }, [parameters]);
  const autoFocusRef = React.useRef(autoFocus);
  const schemaRef = React.useRef(schema);
  const placeholderRef = React.useRef(placeholder);
  const nameAttrs = (): Record<string, string> =>
    ariaLabelledby
      ? { "aria-labelledby": ariaLabelledby }
      : { "aria-label": ariaLabel };
  const nameAttrsRef = React.useRef(nameAttrs());
  const dark = useDarkMode();
  const darkRef = React.useRef(dark);
  React.useEffect(() => {
    darkRef.current = dark;
  }, [dark]);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);
  React.useEffect(() => {
    onRunRef.current = onRun;
  }, [onRun]);
  React.useEffect(() => {
    runningRef.current = running;
  }, [running]);
  React.useEffect(() => {
    currentValueRef.current = currentValue;
  }, [currentValue]);
  React.useEffect(() => {
    languageRef.current = language;
  }, [language]);
  React.useEffect(() => {
    readOnlyRef.current = readOnly;
  }, [readOnly]);
  React.useEffect(() => {
    schemaRef.current = schema;
  }, [schema]);
  React.useEffect(() => {
    placeholderRef.current = placeholder;
  }, [placeholder]);

  // Shared abort signal so any new initEditor call cancels the previous one.
  const initAbortRef = React.useRef<{ aborted: boolean }>({ aborted: false });

  // Whether the component is in "controlled" mode (value prop provided)
  const isControlled = value !== undefined;

  // Compartment refs — used to reconfigure language and readOnly in-place
  // without destroying and re-creating the editor.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM Compartment
  const languageCompartmentRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM Compartment
  const readOnlyCompartmentRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM Compartment
  const placeholderCompartmentRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM Compartment
  const themeCompartmentRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM Compartment
  const nameCompartmentRef = React.useRef<any>(null);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- CM EditorView.contentAttributes facet
  const contentAttributesRef = React.useRef<any>(null);
  // Cache EditorState after first load so the readOnly effect can reconfigure
  // the compartment synchronously (no extra async import tick).
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- opaque CM EditorState
  const editorStateRef = React.useRef<any>(null);
  // CodeMirror's closeCompletion command: true when it closed an open list.
  const closeCompletionRef = React.useRef<
    ((view: CMEditorView) => boolean) | null
  >(null);

  // Escape on an open completion list closes the list and nothing else
  // (#2054). A dialog around the editor hears Escape before CodeMirror's
  // keymap does — Radix listens on the document in the capture phase — and
  // closed itself instead. The window's capture phase runs earlier still.
  React.useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const view = viewRef.current;
      if (e.key !== "Escape" || !view?.dom.contains(e.target as Node)) return;
      if (!closeCompletionRef.current?.(view)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, []);

  // -------------------------------------------------------------------------
  // Cleanup helper
  // -------------------------------------------------------------------------
  function destroyEditor() {
    if (viewRef.current) {
      viewRef.current.destroy();
      viewRef.current = null;
    }
  }

  // -------------------------------------------------------------------------
  // Create the CodeMirror editor — unified path for all languages
  // -------------------------------------------------------------------------
  const initEditor = React.useCallback(
    async (abortSignal: { aborted: boolean }) => {
      // Cancel any previous in-flight init so we don't end up with two editors.
      initAbortRef.current.aborted = true;
      initAbortRef.current = abortSignal;

      // Tear down any existing editor
      destroyEditor();

      if (typeof window === "undefined" || !containerRef.current) return;

      // Remove leftover DOM nodes and clear the ready signal + stale E2E handle
      delete containerRef.current.dataset.editorReady;
      delete containerRef.current.dataset.cmReadonly;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      delete (containerRef.current as any).__cmView;
      while (containerRef.current.firstChild) {
        containerRef.current.removeChild(containerRef.current.firstChild);
      }

      const [
        { EditorView },
        { EditorState, Compartment },
        { closeCompletion },
      ] = await Promise.all([
        import("@codemirror/view"),
        import("@codemirror/state"),
        import("@codemirror/autocomplete"),
      ]);

      if (abortSignal.aborted) return;

      editorStateRef.current = EditorState;
      closeCompletionRef.current = closeCompletion;

      const langCompartment = new Compartment();
      const readOnlyCompartment = new Compartment();
      const placeholderCompartment = new Compartment();
      languageCompartmentRef.current = langCompartment;
      readOnlyCompartmentRef.current = readOnlyCompartment;
      placeholderCompartmentRef.current = placeholderCompartment;
      const themeCompartment = new Compartment();
      themeCompartmentRef.current = themeCompartment;
      const nameCompartment = new Compartment();
      nameCompartmentRef.current = nameCompartment;
      contentAttributesRef.current = EditorView.contentAttributes;
      const initialDark = darkRef.current;
      const themeExt = await resolveTheme(initialDark);
      if (abortSignal.aborted) return;

      // Capture the schema at the start — it may change while we await imports.
      const initialSchema = schemaRef.current;
      const langExts = await resolveLanguageExt(
        languageRef.current,
        initialSchema,
      );
      if (abortSignal.aborted) return;

      const onUpdate = (newValue: string) => {
        if (suppressUpdate.current) return;
        if (!isControlled) setInternalValue(newValue);
        onChangeRef.current?.(newValue);
      };

      const onRunCallback = () => {
        const v =
          viewRef.current?.state.doc.toString() ?? currentValueRef.current;
        if (v.trim() && !runningRef.current) {
          onRunRef.current?.(v);
        }
      };

      const extensions = await buildExtensions(
        placeholderRef.current,
        onUpdate,
        onRunCallback,
        placeholderCompartment,
        {
          lang: langCompartment.of(langExts),
          readOnly: readOnlyCompartment.of(
            EditorState.readOnly.of(readOnlyRef.current),
          ),
          theme: themeCompartment.of(themeExt),
          name: nameCompartment.of(
            EditorView.contentAttributes.of(nameAttrsRef.current),
          ),
        },
        () => termsRef.current,
        () => parametersRef.current,
      );

      if (abortSignal.aborted || !containerRef.current) return;

      // The value as it is now: one that arrived during the imports found no
      // view to be synced into.
      const state = EditorState.create({
        doc: currentValueRef.current,
        extensions,
      });
      viewRef.current = new EditorView({ state, parent: containerRef.current });
      if (autoFocusRef.current) viewRef.current.focus();

      // If the schema arrived while we were awaiting imports, reconfigure now.
      if (schemaRef.current !== initialSchema) {
        await resolveLanguageExt(languageRef.current, schemaRef.current)
          .then((updatedExts) => {
            if (!abortSignal.aborted && viewRef.current) {
              viewRef.current.dispatch({
                effects: langCompartment.reconfigure(updatedExts),
              });
            }
          })
          .catch(() => {
            // Defensive: dynamic import or language extension init can fail
          });
      }

      // Same for the theme: the [dark] effect skips while the view is null.
      if (darkRef.current !== initialDark) {
        const view = viewRef.current;
        await resolveTheme(darkRef.current)
          .then((ext) => {
            if (!abortSignal.aborted && viewRef.current === view) {
              view.dispatch({
                effects: themeCompartment.reconfigure(ext),
              });
            }
          })
          .catch(() => {
            // Defensive: dynamic import can fail
          });
      }

      containerRef.current?.setAttribute("data-editor-ready", "true");
      // Reflect actual CM6 readOnly state for E2E (React prop may lag behind)
      containerRef.current?.setAttribute(
        "data-cm-readonly",
        String(viewRef.current.state.readOnly),
      );
      // Expose the EditorView on the DOM element for E2E test access.
      if (containerRef.current) {
        (
          containerRef.current as HTMLElement & { __cmView?: unknown }
        ).__cmView = viewRef.current;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- isControlled: a caller passes `value` for the editor's whole life or never, and a new callback would not rebuild the editor
    [],
  );

  // Initial mount
  React.useEffect(() => {
    const abortSignal = { aborted: false };
    void initEditor(abortSignal);
    return () => {
      abortSignal.aborted = true;
      destroyEditor();
      // Clear leftover DOM children to prevent duplicate editors.
      if (containerRef.current) {
        while (containerRef.current.firstChild) {
          containerRef.current.removeChild(containerRef.current.firstChild);
        }
      }
    };
    // Only runs once; language/readOnly changes are handled by effects.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initEditor: a useCallback with no dependencies, so it never changes
  }, []);

  // Language change: reconfigure the language compartment in place.
  // No destroy/recreate — cursor position, undo history, and scroll are preserved.
  React.useEffect(() => {
    if (!viewRef.current || !languageCompartmentRef.current) return;
    let cancelled = false;
    resolveLanguageExt(language, schemaRef.current)
      .then((exts) => {
        if (!cancelled && viewRef.current) {
          viewRef.current.dispatch({
            effects: languageCompartmentRef.current.reconfigure(exts),
          });
        }
      })
      .catch(() => {
        // Defensive: dynamic import or language extension init can fail
      });
    return () => {
      cancelled = true;
    };
  }, [language]);

  // Placeholder change: reconfigure the placeholder compartment in place.
  // Switching language (Cypher ↔ SQL) swaps the example query passed as the
  // placeholder prop; without this the initial-mount placeholder stayed stale.
  React.useEffect(() => {
    if (!viewRef.current || !placeholderCompartmentRef.current) return;
    let cancelled = false;
    import("@codemirror/view")
      .then(({ placeholder: cmPlaceholder }) => {
        if (!cancelled && viewRef.current) {
          viewRef.current.dispatch({
            effects: placeholderCompartmentRef.current.reconfigure(
              cmPlaceholder(placeholder),
            ),
          });
        }
      })
      .catch(() => {
        // Defensive: dynamic import can fail
      });
    return () => {
      cancelled = true;
    };
  }, [placeholder]);

  // Theme: follow the app theme live, in place (#2329, #1583).
  React.useEffect(() => {
    if (!viewRef.current || !themeCompartmentRef.current) return;
    let cancelled = false;
    resolveTheme(dark)
      .then((ext) => {
        if (!cancelled && viewRef.current) {
          viewRef.current.dispatch({
            effects: themeCompartmentRef.current.reconfigure(ext),
          });
        }
      })
      .catch(() => {
        // Defensive: dynamic import can fail
      });
    return () => {
      cancelled = true;
    };
  }, [dark]);

  // Accessible name: follow the props live, in place.
  React.useEffect(() => {
    nameAttrsRef.current = nameAttrs();
    if (!viewRef.current || !nameCompartmentRef.current) return;
    viewRef.current.dispatch({
      effects: nameCompartmentRef.current.reconfigure(
        contentAttributesRef.current.of(nameAttrsRef.current),
      ),
    });
  }, [ariaLabel, ariaLabelledby]);

  // readOnly: synchronous compartment reconfigure — one path for all languages
  React.useEffect(() => {
    const view = viewRef.current;
    const compartment = readOnlyCompartmentRef.current;
    const EditorState = editorStateRef.current;
    if (!view || !compartment || !EditorState) return;
    view.dispatch({
      effects: compartment.reconfigure(EditorState.readOnly.of(readOnly)),
    });
    // Reflect actual CM6 readOnly state for E2E — set in the same synchronous
    // turn as the compartment reconfigure so there is no race.
    containerRef.current?.setAttribute("data-cm-readonly", String(readOnly));
  }, [readOnly]);

  // Schema update: reconfigure language compartment with new schema. A schema
  // taken away (#2686) is reconfigured to none, else its names stay offered.
  const hadSchemaRef = React.useRef(false);
  React.useEffect(() => {
    const hadSchema = hadSchemaRef.current;
    hadSchemaRef.current = !!schema;
    if (!viewRef.current || !languageCompartmentRef.current) return;
    if (!schema && !hadSchema) return;
    let cancelled = false;
    resolveLanguageExt(language, schema)
      .then((exts) => {
        if (!cancelled && viewRef.current) {
          viewRef.current.dispatch({
            effects: languageCompartmentRef.current.reconfigure(exts),
          });
        }
      })
      .catch(() => {
        // Defensive: dynamic import or language extension init can fail
      });
    return () => {
      cancelled = true;
    };
  }, [schema, language]);

  // -------------------------------------------------------------------------
  // Sync controlled `value` into the editor when it changes externally
  // -------------------------------------------------------------------------
  React.useEffect(() => {
    if (!isControlled) return;
    const view = viewRef.current;
    if (!view) return;
    const doc = view.state.doc.toString();
    if (doc !== value) {
      replaceDoc(view, value);
    }
  }, [value, isControlled]);

  // -------------------------------------------------------------------------
  // UI handlers
  // -------------------------------------------------------------------------
  const handleRun = () => {
    if (currentValue.trim() && !running) {
      onRun?.(currentValue);
    }
  };

  const handleHistorySelect = (query: string) => {
    const view = viewRef.current;
    if (view) {
      replaceDoc(view, query);
    }
    if (!isControlled) setInternalValue(query);
    onChange?.(query);
  };

  const handleClear = () => {
    const view = viewRef.current;
    if (view) {
      replaceDoc(view, "");
      view.focus();
    }
    if (!isControlled) setInternalValue("");
    onChange?.("");
  };

  const languageLabelMap: Record<string, string> = {
    sql: "SQL",
    cypher: "Cypher",
  };
  const languageLabel = languageLabelMap[language] ?? language;

  return (
    <div
      className={cn("rounded-xl border bg-muted/30 flex flex-col", className)}
    >
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-3 py-2 shrink-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {languageLabel && (
            <span
              data-testid="query-editor-language"
              className="text-xs font-medium text-muted-foreground"
            >
              {languageLabel}
            </span>
          )}
          {toolbar}
          {history && history.length > 0 && (
            <Select onValueChange={handleHistorySelect}>
              <SelectTrigger
                aria-label="History"
                className="h-7 w-auto gap-1 border-none bg-transparent text-xs text-muted-foreground hover:text-foreground"
              >
                <Clock className="h-3 w-3" />
                <SelectValue placeholder="History" />
              </SelectTrigger>
              <SelectContent>
                {history.map((query, i) => (
                  <SelectItem
                    key={i}
                    value={query}
                    className="text-xs font-mono"
                  >
                    {query.length > 60 ? query.slice(0, 60) + "..." : query}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        <div className="flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon"
            className="h-7 w-7"
            onClick={handleClear}
            disabled={!currentValue || running}
            aria-label="Clear query"
          >
            <RotateCcw className="h-3 w-3" />
          </Button>
          {runAndSaveHint && (
            <span
              className="hidden sm:inline-flex items-center text-[10px] text-muted-foreground select-none mr-1"
              aria-label="Run and save shortcut: Command Shift Enter"
              title="Run & Save: ⌘⇧↵ / Ctrl+Shift+Enter"
            >
              <kbd className="font-mono">⌘⇧↵</kbd>
              <span className="ml-1">Run &amp; Save</span>
            </span>
          )}
          {showRun &&
            (running && stoppable && onStop ? (
              <Button
                size="sm"
                className="h-7 gap-1"
                // The second click of a double-click on Run lands here.
                onClick={(e) => {
                  if (e.detail < 2) onStop();
                }}
                title="Stop the query"
              >
                <Square className="h-3 w-3 fill-current" aria-hidden="true" />
                Stop
              </Button>
            ) : (
              <Button
                size="sm"
                className="h-7 gap-1"
                // A double-click on Stop that settles in between lands here.
                onClick={(e) => {
                  if (e.detail < 2) handleRun();
                }}
                disabled={!currentValue.trim() || running}
                title="Run query (Ctrl+Enter / ⌘+Enter)"
              >
                {running ? (
                  <Spinner size="sm" className="h-3 w-3" aria-hidden="true" />
                ) : (
                  <Play className="h-3 w-3" />
                )}
                {running ? "Running" : "Run"}
              </Button>
            ))}
        </div>
      </div>

      {/* CodeMirror mount point */}
      <div
        ref={containerRef}
        className="flex flex-1 flex-col overflow-hidden [&_.cm-scroller]:overflow-auto"
        data-testid="codemirror-container"
        data-readonly={readOnly}
      />
    </div>
  );
}

export { QueryEditor };

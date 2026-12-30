"use client";

import * as React from "react";
import { cn } from "@/lib/utils";
import { escapeHtml } from "@/charts/chart-utils";
import { EmptyState } from "./empty-state";
import { highlightSync, ensureHighlighter } from "@/lib/code-highlighter";

export interface MarkdownWidgetProps {
  /** Markdown content to render */
  content?: string;
  /** Body size: sm 13px, md 14px (today's), lg 18px. Headings scale with it. */
  textSize?: "sm" | "md" | "lg";
  /** Alignment of paragraphs, headings, lists and quotes; tables and code keep their own. */
  textAlign?: "left" | "center" | "right";
  className?: string;
}

// Only the non-default values have an entry, so an unset or unknown value
// renders exactly today's classes (#2392).
const SIZE_CLASS = { sm: "text-caption", lg: "text-lg" } as const;
// Headings are fixed rem classes; this multiplies them by size/14px.
const SIZE_SCALE = { sm: "0.9286", lg: "1.2857" } as const;
const SCALED_HEADINGS =
  "[&_h1]:text-[length:calc(1.5rem*var(--md-scale))] [&_h2]:text-[length:calc(1.25rem*var(--md-scale))] [&_:is(h3,h4,h5,h6)]:text-[length:calc(0.9375rem*var(--md-scale))] [&_:is(h1,h2,h3,h4,h5,h6)]:leading-snug";
const ALIGN_CLASS = {
  // Bullets travel with the text (list-inside); images are block, so margins move them.
  center:
    "text-center [&_pre]:text-left [&_:is(ul,ol)]:list-inside [&_:is(ul,ol)]:pl-0 [&_img]:mx-auto",
  right:
    "text-right [&_pre]:text-left [&_:is(ul,ol)]:list-inside [&_:is(ul,ol)]:pl-0 [&_img]:ml-auto",
} as const;

/**
 * Returns true if a URL is safe for use in `<a href>`.
 * Only allows http:, https:, and relative URLs.
 * Blocks data:, javascript:, vbscript:, blob:, file:, etc.
 */
function isSafeLinkUrl(url: string): boolean {
  // Strip ASCII tabs and newlines that browsers silently remove before parsing,
  // which could bypass protocol checks (e.g. "ja\tvascript:" → "javascript:")
  // A browser also ignores leading control characters.
  const trimmed = url
    .replace(/[\t\n\r]/g, "")
    .replace(/^[\s\p{Cc}]+/u, "")
    .trim()
    .toLowerCase();
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://"))
    return true;
  if (
    trimmed.startsWith("/") ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("?")
  )
    return true;
  if (/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) return false;
  return true;
}

/**
 * Returns true if a URL is safe for use in `<img src>`.
 * Allows http:, https:, data:image/ (inline images), and relative URLs.
 * data: URIs are only safe in img src (cannot execute scripts), never in links.
 */
function isSafeImageUrl(url: string): boolean {
  const trimmed = url
    .replace(/[\t\n\r]/g, "")
    .trim()
    .toLowerCase();
  if (trimmed.startsWith("data:image/")) return true;
  return isSafeLinkUrl(url);
}

/**
 * Checks whether a line is a GFM table alignment row (e.g. `| --- | :---: |`).
 * Uses a linear split-and-check approach instead of a single regex to avoid
 * ReDoS (catastrophic backtracking) on adversarial input.
 */
function isTableAlignmentRow(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  // Split by pipe, trim each cell, filter out empty leading/trailing cells
  const cells = trimmed.split("|").map((c) => c.trim());
  // Remove empty strings caused by leading/trailing pipes
  const filtered = cells.filter(
    (c, i) => c.length > 0 || (i > 0 && i < cells.length - 1),
  );
  if (filtered.length === 0) return false;
  // Each non-empty cell must match :?-{3,}:?
  const cellPattern = /^:?-{3,}:?$/;
  return filtered.every((c) => c.length === 0 || cellPattern.test(c));
}

/** h1/h2 take the preset's display sizes; h3-h6 take the section step (the sans, like every heading but a page title). */
const HEADING_SIZE = { 1: "text-h2", 2: "text-h3" } as const;

/**
 * Simple markdown parser that converts a subset of markdown to HTML.
 * Handles: headings, bold, italic, code, links, lists, blockquotes, paragraphs.
 *
 * Does NOT use a full markdown library (like marked/remark) to keep the bundle
 * minimal. For a dashboard widget, the common subset is sufficient.
 */
function parseMarkdown(md: string): string {
  // Process line-by-line for block elements
  const lines = md.split("\n");
  const result: string[] = [];
  let listType: "ul" | "ol" | null = null;
  let inBlockquote = false;
  let inFencedCode = false;
  let fencedCodeLines: string[] = [];
  let fencedCodeLang = "";

  const closeList = () => {
    if (listType) {
      result.push(`</${listType}>`);
      listType = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    // Fenced code blocks (```lang...```)
    if (line.startsWith("```")) {
      if (!inFencedCode) {
        // Opening fence — extract optional language tag and start collecting
        closeList();
        if (inBlockquote) {
          result.push("</blockquote>");
          inBlockquote = false;
        }
        inFencedCode = true;
        fencedCodeLang = line.slice(3).trim();
        fencedCodeLines = [];
      } else {
        // Closing fence — emit highlighted or plain block
        inFencedCode = false;
        const code = fencedCodeLines.join("\n");
        const highlighted = fencedCodeLang
          ? highlightSync(code, fencedCodeLang)
          : null;
        if (highlighted) {
          // Shiki output includes <pre><code> — wrap with our spacing classes.
          // Sanitize as defense-in-depth: strip <script>, <style>, and on* attributes.
          // \son, not \s+on: \s+ backtracked quadratically on a long blank line (#2101).
          const sanitized = highlighted
            .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
            .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
            .replace(/\son\w+\s*=\s*["'][^"']*["']/gi, "");
          result.push(
            `<div class="rounded-md overflow-x-auto my-3 text-[12.5px] leading-[1.6] font-mono [&_pre]:px-3 [&_pre]:py-2.5 [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_code]:font-mono">${sanitized}</div>`,
          );
        } else {
          result.push(
            `<pre class="bg-code-bg rounded-md px-3 py-2.5 overflow-x-auto text-[12.5px] leading-[1.6] font-mono my-3"><code>${escapeHtml(code)}</code></pre>`,
          );
        }
        fencedCodeLines = [];
        fencedCodeLang = "";
      }
      continue;
    }

    if (inFencedCode) {
      fencedCodeLines.push(line);
      continue;
    }

    // Headings
    const headingMatch = line.match(/^(#{1,6})\s+(.+)/);
    if (headingMatch) {
      closeList();
      if (inBlockquote) {
        result.push("</blockquote>");
        inBlockquote = false;
      }
      const level = headingMatch[1].length;
      // The wrapper used to carry `prose prose-sm dark:prose-invert`, which
      // emits no CSS — @tailwindcss/typography is not a dependency. Preflight
      // resets headings to font-size: inherit and the wrapper pins text-sm, so
      // every level rendered at 14px, differing only by weight (#1290). Sizes
      // come from the preset's own heading scale (component/tailwind-preset.cjs).
      const size =
        HEADING_SIZE[level as keyof typeof HEADING_SIZE] ?? "text-section";
      result.push(
        `<h${level} class="${size} font-body font-semibold text-foreground mt-4 mb-1.5">${processInline(headingMatch[2])}</h${level}>`,
      );
      continue;
    }

    // Blockquotes
    if (line.startsWith("> ")) {
      closeList();
      if (!inBlockquote) {
        result.push(
          '<blockquote class="border-l-4 border-muted-foreground/30 pl-4 my-2 text-muted-foreground italic">',
        );
        inBlockquote = true;
      }
      result.push(`<p>${processInline(line.slice(2))}</p>`);
      continue;
    } else if (inBlockquote) {
      result.push("</blockquote>");
      inBlockquote = false;
    }

    // GFM tables: pipe-delimited rows where the next line is the alignment row
    if (
      line.includes("|") &&
      i + 1 < lines.length &&
      isTableAlignmentRow(lines[i + 1])
    ) {
      closeList();
      const parseCells = (row: string) => {
        // `\|` is a literal pipe, inside backticks too, as in GFM.
        const parts = row
          .split(/(?<!\\)\|/)
          .map((c) => c.replaceAll(String.raw`\|`, "|").trim());
        // Strip leading/trailing empty strings produced by outer pipes,
        // but preserve empty middle cells to maintain column alignment.
        if (parts.length > 0 && parts[0] === "") parts.shift();
        if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
        return parts;
      };
      const headers = parseCells(line);
      // Parse alignment markers (:---, :---:, ---:) from the separator row
      const alignments = parseCells(lines[i + 1]).map((cell) => {
        const v = cell.trim();
        if (v.startsWith(":") && v.endsWith(":")) return "text-center";
        if (v.endsWith(":")) return "text-right";
        return "text-left";
      });
      i++; // skip alignment row
      const bodyRows: string[][] = [];
      while (i + 1 < lines.length && lines[i + 1].includes("|")) {
        i++;
        bodyRows.push(parseCells(lines[i]));
      }
      result.push('<table class="w-full border-collapse my-3 text-[13px]">');
      result.push("<thead><tr>");
      for (let h = 0; h < headers.length; h++) {
        const align = alignments[h] ?? "text-left";
        result.push(
          `<th class="h-8 px-2 text-xs font-medium text-muted-foreground border-b border-rule-strong ${align}">${processInline(headers[h])}</th>`,
        );
      }
      result.push("</tr></thead><tbody>");
      for (const row of bodyRows) {
        result.push("<tr>");
        for (let c = 0; c < headers.length; c++) {
          const align = alignments[c] ?? "text-left";
          result.push(
            `<td class="h-8 px-2 border-b border-rule ${align}">${processInline(row[c] ?? "")}</td>`,
          );
        }
        result.push("</tr>");
      }
      result.push("</tbody></table>");
      continue;
    }

    // Unordered lists
    if (line.match(/^[-*+]\s+/)) {
      if (listType !== "ul") {
        closeList();
        result.push('<ul class="list-disc pl-5 mb-2.5 space-y-1">');
        listType = "ul";
      }
      result.push(`<li>${processInline(line.replace(/^[-*+]\s+/, ""))}</li>`);
      continue;
    } else if (listType === "ul") {
      closeList();
    }

    // Ordered lists
    if (line.match(/^\d+\.\s+/)) {
      if (listType !== "ol") {
        closeList();
        result.push('<ol class="list-decimal pl-5 mb-2.5 space-y-1">');
        listType = "ol";
      }
      result.push(`<li>${processInline(line.replace(/^\d+\.\s+/, ""))}</li>`);
      continue;
    }

    // Horizontal rule
    if (
      line.match(/^---+$/) ||
      line.match(/^\*\*\*+$/) ||
      line.match(/^___+$/)
    ) {
      closeList();
      result.push('<hr class="my-4 border-border" />');
      continue;
    }

    // Empty lines
    if (line.trim() === "") {
      continue;
    }

    // Paragraphs (default)
    closeList();
    result.push(
      `<p class="mb-2.5 text-foreground-2">${processInline(line)}</p>`,
    );
  }

  // Close any open fenced code block (unterminated)
  if (inFencedCode && fencedCodeLines.length > 0) {
    result.push(
      `<pre class="bg-code-bg rounded-md px-3 py-2.5 overflow-x-auto text-[12.5px] leading-[1.6] font-mono my-3"><code>${escapeHtml(fencedCodeLines.join("\n"))}</code></pre>`,
    );
  }

  closeList();
  if (inBlockquote) result.push("</blockquote>");

  return result.join("\n");
}

/**
 * A run of `n` underscores that opens and closes emphasis only outside a word,
 * per CommonMark's flanking rule, so snake_case and __dunder__-inside-words
 * survive (#1407). `*` has no such rule, so its passes stay loose. Combining
 * marks (\p{M}) are part of a word. The body is capped at 500 characters, like
 * the link text, so an unclosed opener scans a bounded window instead of the
 * rest of the line (otherwise a line of `(_a)` runs is quadratic).
 */
const underscoreRun = (n: number) =>
  new RegExp(
    String.raw`(^|[^\p{L}\p{M}\p{N}_])_{${n}}(.{1,500}?)_{${n}}(?![\p{L}\p{M}\p{N}_])`,
    "gu",
  );
const UNDERSCORE_3 = underscoreRun(3);
const UNDERSCORE_2 = underscoreRun(2);
const UNDERSCORE_1 = underscoreRun(1);

const CODE_OPEN =
  '<code class="bg-code-bg rounded px-1 py-0.5 text-[0.9em] font-mono">';
const CODE_CLOSE = "</code>";

/** processInline's stash placeholder, `<tN>`. */
const PLACEHOLDER = /<t\d+>/;
const PLACEHOLDERS = /<t(\d+)>/g;

/** Escapes only the double-quote character for safe use in HTML attributes. */
function escapeAttr(value: string): string {
  return value.replace(/"/g, "&quot;");
}

/**
 * Process inline markdown: bold, italic, code, links, images.
 * URLs in links and images are validated against dangerous schemes.
 *
 * The input text is HTML-escaped at the start so that raw user-supplied HTML
 * (e.g. `<a href="javascript:...">`) cannot reach dangerouslySetInnerHTML.
 * Only tags generated by this function are rendered as real HTML.
 */
function processInline(text: string): string {
  // Escape user input so raw HTML tags become literal text.
  // Subsequent regex captures are already escaped; only URLs need attribute-safe quoting.
  let result = escapeHtml(text);

  // Tags this function emits, parked behind placeholders so the emphasis
  // passes below cannot see them. They used to: a `_` inside a URL, or the one
  // in the generated target="_blank", read as user emphasis and got <em>
  // spliced into href/src/target, leaving a dead link (#1290). Only the TAG is
  // stashed — link text stays in the stream so [*emphasised*](url) still works.
  //
  // `<tN>` is collision-proof by construction, not by luck: escapeHtml has
  // already turned every user `<` into `&lt;`, so any raw `<` remaining in the
  // stream is one we wrote. It also carries no markdown metacharacter, so the
  // bold/italic/strikethrough passes below step over it.
  const tags: string[] = [];
  const stash = (tag: string) => `<t${tags.push(tag) - 1}>`;

  // Inline code — stashed whole, content included, so no later pass (links,
  // emphasis) parses inside backticks (#1407). `code` is already HTML-escaped.
  result = result.replace(/`([^`]+)`/g, (_match, code: string) =>
    stash(CODE_OPEN + code + CODE_CLOSE),
  );

  // Images: ![alt](url) — validate URL.
  // alt is already HTML-escaped; url needs attribute-quoting via escapeAttr.
  result = result.replace(
    /!\[([^\]]*)\]\(([^)]+)\)/g,
    (match, alt: string, url: string) => {
      // A code span is literal text, never a URL.
      if (PLACEHOLDER.test(url)) return match;
      if (!isSafeImageUrl(url)) return `[image blocked: unsafe URL]`;
      // alt is an attribute: a code span in it collapses to its plain text.
      // Only code spans are stashed before this pass, so every placeholder
      // here is CODE_OPEN + text + CODE_CLOSE.
      const plainAlt = alt.replace(PLACEHOLDERS, (_m, i: string) =>
        tags[+i].slice(CODE_OPEN.length, -CODE_CLOSE.length),
      );
      return stash(
        `<img src="${escapeAttr(url)}" alt="${plainAlt}" class="max-w-full rounded my-1" />`,
      );
    },
  );

  // Links: [text](url) — validate URL.
  // linkText is already HTML-escaped; url needs attribute-quoting via escapeAttr.
  // Use atomic-style groups (negated char classes) to prevent catastrophic backtracking.
  result = result.replace(
    /\[([^\]]{1,500})\]\(([^)\s]{1,2000})\)/g,
    (match, linkText: string, url: string) => {
      if (PLACEHOLDER.test(url)) return match;
      if (!isSafeLinkUrl(url)) return linkText;
      return (
        stash(
          `<a href="${escapeAttr(url)}" target="_blank" rel="noopener noreferrer" class="text-primary underline hover:text-primary/80">`,
        ) +
        linkText +
        stash("</a>")
      );
    },
  );

  // Bold+Italic: ***text*** or ___text___
  result = result.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  result = result.replace(UNDERSCORE_3, "$1<strong><em>$2</em></strong>");

  // Bold: **text** or __text__
  result = result.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  result = result.replace(UNDERSCORE_2, "$1<strong>$2</strong>");

  // Italic: *text* or _text_
  result = result.replace(/\*(.+?)\*/g, "<em>$1</em>");
  result = result.replace(UNDERSCORE_1, "$1<em>$2</em>");

  // Strikethrough: ~~text~~
  result = result.replace(/~~(.+?)~~/g, "<del>$1</del>");

  return result.replace(PLACEHOLDERS, (_m, i: string) => tags[+i]);
}

function MarkdownWidget({
  content,
  textSize,
  textAlign,
  className,
}: Readonly<MarkdownWidgetProps>) {
  const sizeKey = textSize === "sm" || textSize === "lg" ? textSize : undefined;
  const alignKey =
    textAlign === "center" || textAlign === "right" ? textAlign : undefined;
  // Lazy-load Shiki highlighter. On first render code blocks are plain text;
  // once Shiki loads, highlighterReady flips to true and we re-render with
  // syntax-highlighted output via highlightSync().
  const [highlighterReady, setHighlighterReady] = React.useState(false);
  React.useEffect(() => {
    // Only load if content has fenced code blocks with a language tag
    if (!content || !content.includes("```")) return;
    let cancelled = false;
    void ensureHighlighter().then((ok) => {
      if (!cancelled && ok) setHighlighterReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [content]);

  // useMemo must be declared before any early return to satisfy Rules of Hooks.
  // Re-compute when highlighterReady changes so code blocks get highlighted.
  const html = React.useMemo(
    () => (content ? parseMarkdown(content) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- highlighterReady: listed although not read here, because parseMarkdown reads the loaded highlighter; without it code blocks stay plain
    [content, highlighterReady],
  );

  // Is there more below the fold? Overlay scrollbars show nothing (#2335).
  const sectionRef = React.useRef<HTMLElement>(null);
  const [moreBelow, setMoreBelow] = React.useState(false);
  const measure = React.useCallback(() => {
    const el = sectionRef.current;
    if (el) {
      setMoreBelow(el.scrollHeight - el.clientHeight - el.scrollTop > 1);
    }
  }, []);
  React.useLayoutEffect(() => {
    measure();
    const el = sectionRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    // The observer sees the section box, not its content: an image or font that
    // loads later grows the content without resizing the box. `load` does not
    // bubble, so listen in the capture phase.
    el.addEventListener("load", measure, true);
    return () => {
      ro.disconnect();
      el.removeEventListener("load", measure, true);
    };
    // sizeKey and alignKey change the text's height without touching the box.
  }, [measure, html, sizeKey, alignKey]);

  if (!content) {
    return (
      <div data-testid="markdown-widget" className={cn("h-full", className)}>
        <EmptyState
          title="No content"
          description="Add markdown content in the widget settings."
          className="py-6"
        />
      </div>
    );
  }

  return (
    <div className="relative h-full min-h-0">
      <section
        ref={sectionRef}
        onScroll={measure}
        data-testid="markdown-widget"
        // A scrollable region must be focusable or keyboard users cannot scroll
        // it (axe scrollable-region-focusable, #1505); Sonar's S6842 disagrees.
        tabIndex={0} // NOSONAR
        aria-label="Markdown content"
        className={cn(
          "h-full overflow-auto p-4 max-w-none",
          "font-body",
          sizeKey ? [SIZE_CLASS[sizeKey], SCALED_HEADINGS] : "text-sm",
          "leading-[1.6] text-foreground [&_strong]:font-semibold",
          moreBelow &&
            "[mask-image:linear-gradient(to_bottom,black_calc(100%-2.5rem),transparent)]",
          alignKey && ALIGN_CLASS[alignKey],
          className,
        )}
        data-more-below={moreBelow ? "" : undefined}
        // The fade is a mask on the text itself, so it works on any surface
        // (card, tinted card, the fullscreen dialog) and takes no pointer.
        style={
          sizeKey
            ? ({ "--md-scale": SIZE_SCALE[sizeKey] } as React.CSSProperties)
            : undefined
        }
        // Safe: parseMarkdown escapes all user text via escapeHtml and validates
        // URLs via isSafeLinkUrl/isSafeImageUrl. No raw user HTML reaches the DOM.
        dangerouslySetInnerHTML={{ __html: html! }} // NOSONAR
      />
    </div>
  );
}

// parseMarkdown is exported for its linear-time test (#1937); the package
// barrel re-exports only MarkdownWidget.
export { MarkdownWidget, parseMarkdown };

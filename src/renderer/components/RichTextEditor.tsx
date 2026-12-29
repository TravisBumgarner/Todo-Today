import CodeIcon from "@mui/icons-material/Code";
import FormatBoldIcon from "@mui/icons-material/FormatBold";
import LinkIcon from "@mui/icons-material/Link";
import { Box, type SxProps } from "@mui/material";
import type { Theme } from "@mui/material/styles";
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { sanitizeDetailsHtml, wrapCheckboxLines } from "../utilities";
import { changeKind, useRichTextHistory } from "./richTextHistory";

interface Props {
  value: string;
  onChange: (html: string) => void;
  placeholder?: string;
}

// execCommand is deprecated on paper but the lightest way to get bold / lists /
// links in a contentEditable, and works fully in Electron's Chromium.
const exec = (command: string, arg?: string) =>
  document.execCommand(command, false, arg);

/**
 * Insert a checkbox (plus its padding space) at the caret and leave the caret
 * after it. Done with DOM APIs rather than execCommand("insertHTML") because
 * Chromium mis-places the caret when a contenteditable=false element starts a
 * block — it lands before the element, which reads as jumping to the line above.
 *
 * A checkbox is a non-editable span whose state lives in a data attribute, so
 * it serializes into innerHTML for free (no separate persistence needed).
 */
const insertCheckboxAtCaret = (root: HTMLElement) => {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return;
  const range = sel.getRangeAt(0);
  range.deleteContents();

  const span = document.createElement("span");
  span.className = "rte-check";
  span.setAttribute("contenteditable", "false");
  span.setAttribute("data-checked", "false");
  const pad = document.createTextNode(" ");

  // insertNode puts each node at the range start, so insert pad first.
  range.insertNode(pad);
  range.insertNode(span);

  // A checkbox typed on the editor's first line lands unwrapped, with no
  // element standing for "that line" — give it one before placing the caret,
  // so ticking the box can strike the line through.
  wrapCheckboxLines(root);

  const after = document.createRange();
  after.setStart(pad, 1);
  after.collapse(true);
  sel.removeAllRanges();
  sel.addRange(after);
};

/** Wrap loose checkbox lines in a stored details blob, without touching the DOM. */
const normalizeStoredHtml = (html: string) => {
  if (!html.includes("rte-check")) return html;
  const doc = new DOMParser().parseFromString(html, "text/html");
  wrapCheckboxLines(doc.body);
  return doc.body.innerHTML;
};

const NBSP = / /g;
const isBlank = (s: string | null | undefined) => !(s ?? "").replace(NBSP, "").trim();

/** Text sitting after a checkbox on its own line (stops at a <br> or block end). */
const textAfterCheckbox = (check: Element) => {
  let text = "";
  let n = check.nextSibling;
  while (n && !(n.nodeType === Node.ELEMENT_NODE && (n as HTMLElement).tagName === "BR")) {
    text += n.textContent || "";
    n = n.nextSibling;
  }
  return text;
};

/** Drop a checkbox plus every blank/padding node that follows it. */
const removeCheckbox = (check: Element) => {
  let n = check.nextSibling;
  while (n && n.nodeType === Node.TEXT_NODE && isBlank(n.textContent)) {
    const next = n.nextSibling;
    n.parentNode?.removeChild(n);
    n = next;
  }
  check.parentNode?.removeChild(check);
};

const placeCaret = (node: Node, offset: number) => {
  const range = document.createRange();
  range.setStart(node, offset);
  range.collapse(true);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
};

/** The nearest element around the caret matching `selector`, inside the editor. */
const caretAncestor = (root: HTMLElement, selector: string): HTMLElement | null => {
  const node = window.getSelection()?.anchorNode;
  if (!node || !root.contains(node)) return null;
  const el = node.nodeType === Node.ELEMENT_NODE ? (node as HTMLElement) : node.parentElement;
  const found = el?.closest<HTMLElement>(selector) ?? null;
  return found && found !== root && root.contains(found) ? found : null;
};

// --- Code: `inline` spans are <code>, fenced blocks are <pre>. ---

/**
 * Open a code block on the line whose text node holds the "``" just typed
 * (ending at `offset`). Built by hand: execCommand("formatBlock") acts on the
 * line above once the backticks are gone and the line is left empty.
 */
const startCodeBlock = (root: HTMLElement, node: Text, offset: number) => {
  const rest = node.data.slice(offset);
  const pre = document.createElement("pre");
  if (rest) pre.textContent = rest;
  else pre.appendChild(document.createElement("br"));

  // A line that is nothing but this text becomes the block; otherwise the
  // block takes the text's place within its line.
  const parent = node.parentElement;
  const ownsLine =
    !!parent &&
    parent !== root &&
    parent.parentNode === root &&
    (parent.tagName === "DIV" || parent.tagName === "P") &&
    Array.from(parent.childNodes).every(
      (child) => child === node || (child as HTMLElement).tagName === "BR"
    );
  if (ownsLine && parent) {
    parent.replaceWith(pre);
  } else {
    const next = node.nextSibling;
    if (next && (next as HTMLElement).tagName === "BR") next.remove();
    node.replaceWith(pre);
  }
  placeCaret(pre, 0);
};

/** A code block's text, with the <br>s Chromium may have typed turned back into newlines. */
const codeBlockText = (pre: HTMLElement) => {
  const copy = pre.cloneNode(true) as HTMLElement;
  for (const br of Array.from(copy.querySelectorAll("br"))) br.replaceWith("\n");
  return copy.textContent ?? "";
};

/** Whether the caret sits on an empty last line of `pre` — the cue to leave the block. */
const onEmptyLastLine = (pre: HTMLElement) => {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || !sel.anchorNode) return false;

  const after = document.createRange();
  after.selectNodeContents(pre);
  after.setStart(sel.anchorNode, sel.anchorOffset);
  const rest = document.createElement("div");
  rest.appendChild(after.cloneContents());
  if (codeBlockText(rest).replace(/\n/g, "") !== "") return false;

  const before = document.createRange();
  before.selectNodeContents(pre);
  before.setEnd(sel.anchorNode, sel.anchorOffset);
  const lead = document.createElement("div");
  lead.appendChild(before.cloneContents());
  return codeBlockText(lead).endsWith("\n");
};

/** Step out of a code block onto a fresh line below it, dropping the blank line that asked. */
const exitCodeBlock = (pre: HTMLElement) => {
  const text = codeBlockText(pre).replace(/\n+$/, "");
  const line = document.createElement("div");
  line.appendChild(document.createElement("br"));
  pre.after(line);
  if (text) pre.textContent = text;
  else pre.remove();
  placeCaret(line, 0);
};

/** Turn a code block back into ordinary lines. */
const unwrapCodeBlock = (pre: HTMLElement) => {
  const lines = codeBlockText(pre).replace(/\n+$/, "").split("\n");
  const blocks = lines.map((text) => {
    const div = document.createElement("div");
    if (text) div.textContent = text;
    else div.appendChild(document.createElement("br"));
    return div;
  });
  pre.replaceWith(...blocks);
  const last = blocks[blocks.length - 1];
  placeCaret(last, last.childNodes.length);
};

const caretIsAtEndOf = (el: HTMLElement) => {
  const sel = window.getSelection();
  if (!sel || !sel.isCollapsed || sel.rangeCount === 0) return false;
  const caret = sel.getRangeAt(0);
  const inside = document.createRange();
  inside.selectNodeContents(el);
  inside.collapse(false);
  const outside = document.createRange();
  outside.setStartAfter(el);
  outside.collapse(true);
  return (
    caret.compareBoundaryPoints(Range.START_TO_START, inside) >= 0 &&
    caret.compareBoundaryPoints(Range.START_TO_START, outside) <= 0
  );
};

const normalizeUrl = (url: string) => {
  const t = url.trim();
  if (!t) return "";
  return /^(https?:|mailto:)/i.test(t) ? t : `https://${t}`;
};

const RichTextEditor = ({ value, onChange, placeholder }: Props) => {
  const ref = useRef<HTMLDivElement>(null);
  const popRef = useRef<HTMLDivElement>(null);
  const savedRange = useRef<Range | null>(null);
  // The last HTML this editor handed upwards. Anything else arriving as `value`
  // came from outside and is worth seeding; our own echo is not.
  const lastEmitted = useRef<string | null>(null);
  // True while an IME is mid-word (dead keys, pinyin, etc).
  const composing = useRef(false);
  // The inline <code> that was just closed. Chromium keeps a caret that sits
  // right after an inline element inside it, so the next character typed has
  // to be placed after the element by hand or it would join the code.
  const justClosedCode = useRef<HTMLElement | null>(null);
  const [pop, setPop] = useState<{
    top: number;
    left: number;
    below: boolean;
  } | null>(null);
  const [linkMode, setLinkMode] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");

  // Hand the current markup upwards without touching the undo stack — used by
  // undo/redo themselves, which have already moved the stack where they want it.
  const emit = useCallback(() => {
    const html = ref.current?.innerHTML ?? "";
    lastEmitted.current = html;
    onChange(html);
  }, [onChange]);

  const { reset, record, undo, redo } = useRichTextHistory(ref, emit);

  /** Record an edit as an undo step and persist it. */
  const save = useCallback(
    (kind: string | null = null) => {
      record(kind);
      emit();
    },
    [record, emit]
  );

  const handleInput = useCallback(
    (e: React.FormEvent<HTMLDivElement>) => {
      // Mid-composition the text is still in flux and the DOM is not ours to
      // tidy — persist it, but leave the undo step until the IME commits.
      if (composing.current) {
        emit();
        return;
      }
      save(changeKind(e.nativeEvent as InputEvent));
    },
    [save, emit]
  );

  const handleCompositionEnd = useCallback(() => {
    composing.current = false;
    save();
  }, [save]);

  // Seed the editor from stored value when it changes externally. Never while
  // the user is mid-edit — replacing innerHTML would jump the caret, and it
  // would also detach the range a half-finished link is waiting on.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (value === lastEmitted.current) return;
    if (document.activeElement === el) return;
    if (popRef.current?.contains(document.activeElement)) return;

    const next = normalizeStoredHtml(value ?? "");
    if (el.innerHTML !== next) el.innerHTML = next;
    // Remember what the DOM now reflects, so a later update back to a value the
    // user once typed still seeds instead of being mistaken for our own echo.
    lastEmitted.current = value ?? "";
    // A load from outside is a different document — there is nothing sensible
    // to undo back to.
    reset();
  }, [value, reset]);

  // The Edit menu's Undo/Redo reach the renderer as a beforeinput event rather
  // than a keystroke, so they need catching here too. (Chromium only fires it
  // when its own stack is non-empty, which is why the keydown handler carries
  // the load — this is the menu's path in.)
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onHistoryInput = (e: InputEvent) => {
      if (e.inputType === "historyUndo") {
        e.preventDefault();
        undo();
      } else if (e.inputType === "historyRedo") {
        e.preventDefault();
        redo();
      }
    };
    el.addEventListener("beforeinput", onHistoryInput);
    return () => el.removeEventListener("beforeinput", onHistoryInput);
  }, [undo, redo]);

  // Show a floating toolbar above the current selection (if any).
  const refreshPopover = useCallback(() => {
    const el = ref.current;
    const sel = window.getSelection();
    if (
      !el ||
      !sel ||
      sel.rangeCount === 0 ||
      sel.isCollapsed ||
      !el.contains(sel.anchorNode)
    ) {
      if (!linkMode) setPop(null);
      return;
    }
    const rect = sel.getRangeAt(0).getBoundingClientRect();
    // Keep the popover on screen: clamp horizontally (it's centered on the
    // selection) and flip below the selection when there's no room above.
    const margin = 8;
    const halfWidth = 120; // wide enough to cover the link-input state
    const left = Math.min(
      Math.max(rect.left + rect.width / 2, halfWidth + margin),
      window.innerWidth - halfWidth - margin
    );
    const below = rect.top < 46;
    setPop({ top: below ? rect.bottom + 6 : rect.top - 6, left, below });
  }, [linkMode]);

  /** The checkbox owning the line the caret is on, if any. */
  const checkboxOnCurrentLine = useCallback((): HTMLElement | null => {
    const root = ref.current;
    const sel = window.getSelection();
    if (!root || !sel?.anchorNode) return null;

    // When the caret is inside a block element, that block is the line.
    let block: HTMLElement | null =
      sel.anchorNode.nodeType === Node.TEXT_NODE
        ? sel.anchorNode.parentElement
        : (sel.anchorNode as HTMLElement);
    while (block && block !== root && block.parentElement !== root) {
      block = block.parentElement;
    }
    if (block && block !== root) {
      return block.querySelector(":scope > .rte-check");
    }

    // Unwrapped line (common for the first one): walk back to the previous <br>.
    let cur: Node | null =
      sel.anchorNode.nodeType === Node.TEXT_NODE
        ? sel.anchorNode
        : (sel.anchorNode.childNodes[sel.anchorOffset - 1] ?? sel.anchorNode);
    while (cur) {
      if (cur.nodeType === Node.ELEMENT_NODE) {
        const el = cur as HTMLElement;
        if (el.tagName === "BR") return null;
        if (el.classList?.contains("rte-check")) return el;
      }
      cur = cur.previousSibling;
    }
    return null;
  }, []);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      const root = ref.current;
      if (!root) return;

      // Undo / redo. The editor keeps its own stack (see richTextHistory), so
      // these must never reach Chromium's.
      if ((e.metaKey || e.ctrlKey) && !e.altKey && (e.key === "z" || e.key === "Z")) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }

      const closedCode = justClosedCode.current;
      justClosedCode.current = null;

      // Inside a code block the keys mean code things, and none of the
      // shortcuts below apply — "[]" and "- " are just text there.
      const pre = caretAncestor(root, "pre");
      if (pre) {
        if (e.metaKey || e.ctrlKey) return;
        if (e.key === "Tab") {
          e.preventDefault();
          exec("insertText", "  ");
          save();
        } else if (e.key === "Enter") {
          e.preventDefault();
          // A second Enter on an empty last line leaves the block, the way an
          // empty bullet leaves its list.
          if (onEmptyLastLine(pre)) exitCodeBlock(pre);
          else exec("insertLineBreak");
          save();
        } else if (e.key === "Backspace" && codeBlockText(pre).replace(/\n/g, "") === "") {
          e.preventDefault();
          unwrapCodeBlock(pre);
          save();
        }
        return;
      }

      // The first character after closing `inline code` goes after it.
      if (
        closedCode &&
        e.key.length === 1 &&
        !e.metaKey &&
        !e.ctrlKey &&
        root.contains(closedCode) &&
        caretIsAtEndOf(closedCode)
      ) {
        e.preventDefault();
        // A trailing plain space would collapse away; Chromium types a
        // non-breaking one here too.
        const text = document.createTextNode(e.key === " " ? "\u00A0" : e.key);
        closedCode.after(text);
        placeCaret(text, 1);
        save("type");
        return;
      }

      // Code — closing a pair of backticks makes inline code, and a third
      // backtick at the start of a line opens a code block.
      if (e.key === "`" && !e.metaKey && !e.ctrlKey && !caretAncestor(root, "code")) {
        const sel = window.getSelection();
        const node = sel?.anchorNode;
        if (sel?.isCollapsed && node?.nodeType === Node.TEXT_NODE) {
          const before = node.textContent?.slice(0, sel.anchorOffset) ?? "";
          const open = before.lastIndexOf("`");
          const content = open === -1 ? "" : before.slice(open + 1);

          if (before === "``") {
            e.preventDefault();
            startCodeBlock(root, node as Text, sel.anchorOffset);
            save();
            return;
          }
          if (content.trim()) {
            e.preventDefault();
            const range = sel.getRangeAt(0);
            range.setStart(node, open);
            range.deleteContents();
            const code = document.createElement("code");
            code.textContent = content;
            range.insertNode(code);
            const parent = code.parentNode as Node;
            placeCaret(parent, Array.prototype.indexOf.call(parent.childNodes, code) + 1);
            justClosedCode.current = code;
            save();
            return;
          }
        }
      }

      // Bold — Cmd/Ctrl+B
      if ((e.metaKey || e.ctrlKey) && (e.key === "b" || e.key === "B")) {
        e.preventDefault();
        exec("bold");
        save();
        return;
      }
      // Indent / outdent for nested bullets
      if (e.key === "Tab") {
        e.preventDefault();
        exec(e.shiftKey ? "outdent" : "indent");
        save();
        return;
      }
      // Checklist: typing "[]" at the start of a line becomes a checkbox
      if (e.key === "]") {
        const sel = window.getSelection();
        const node = sel?.anchorNode;
        if (sel?.isCollapsed && node?.nodeType === Node.TEXT_NODE) {
          const before = node.textContent?.slice(0, sel.anchorOffset) ?? "";
          if (before === "[") {
            e.preventDefault();
            // A line only ever carries one checkbox. Enter already puts one on
            // the new line, so typing "[]" there out of habit should quietly
            // come to nothing rather than stack up a second box.
            const already = checkboxOnCurrentLine();
            const range = sel.getRangeAt(0);
            range.setStart(node, sel.anchorOffset - 1);
            range.deleteContents();
            if (!already) insertCheckboxAtCaret(root);
            save();
            return;
          }
        }
      }

      // Backspace with nothing but padding between the caret and its checkbox
      // removes the checkbox in one press. Measuring with a Range (rather than
      // walking siblings) keeps this working however Chromium happens to have
      // split the text nodes.
      if (e.key === "Backspace") {
        const sel = window.getSelection();
        const check = sel?.isCollapsed ? checkboxOnCurrentLine() : null;
        if (check && sel?.anchorNode) {
          try {
            const between = document.createRange();
            between.setStartAfter(check);
            between.setEnd(sel.anchorNode, sel.anchorOffset);
            if (isBlank(between.toString())) {
              e.preventDefault();
              // Clear the padding between the caret and the checkbox, then the
              // checkbox itself — otherwise a stray space is left behind.
              between.deleteContents();
              removeCheckbox(check);
              save();
              return;
            }
          } catch {
            // caret sits before the checkbox — let the browser handle it
          }
        }
      }

      // Enter on a checkbox line: continue the checklist, or exit it when the
      // line is empty (mirrors how bullet lists behave).
      if (e.key === "Enter" && !e.shiftKey) {
        const check = checkboxOnCurrentLine();
        if (check) {
          e.preventDefault();
          if (isBlank(textAfterCheckbox(check))) {
            const parent = check.parentNode;
            const index = parent
              ? Array.prototype.indexOf.call(parent.childNodes, check)
              : 0;
            removeCheckbox(check);
            if (parent) {
              const range = document.createRange();
              range.setStart(parent, Math.min(index, parent.childNodes.length));
              range.collapse(true);
              const s = window.getSelection();
              s?.removeAllRanges();
              s?.addRange(range);
            }
            save();
            return;
          }
          exec("insertParagraph");
          insertCheckboxAtCaret(root);
          save();
          return;
        }
      }

      // Markdown-style list: typing "- " at the start of a line
      if (e.key === " ") {
        const sel = window.getSelection();
        const node = sel?.anchorNode;
        if (sel?.isCollapsed && node?.nodeType === Node.TEXT_NODE) {
          const before = node.textContent?.slice(0, sel.anchorOffset) ?? "";
          if (before === "-") {
            e.preventDefault();
            const range = sel.getRangeAt(0);
            range.setStart(node, sel.anchorOffset - 1);
            range.deleteContents();
            exec("insertUnorderedList");
            save();
          }
        }
      }
    },
    [save, checkboxOnCurrentLine, undo, redo]
  );

  // Paste through the same filter the rest of the app renders details with, so
  // copying out of a browser brings the text and its links, not headings,
  // colours and tables that nothing else in the app knows how to display.
  const handlePaste = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      const root = ref.current;
      if (!root) return;
      e.preventDefault();

      const html = e.clipboardData.getData("text/html");
      const plain = e.clipboardData.getData("text/plain");
      if (caretAncestor(root, "pre, code")) {
        // Code takes the text as it is — escaped, so its line breaks and any
        // angle brackets land as characters rather than markup.
        const holder = document.createElement("div");
        holder.textContent = plain;
        exec("insertHTML", holder.innerHTML);
      } else if (html) {
        exec("insertHTML", sanitizeDetailsHtml(html));
        wrapCheckboxLines(root);
      } else {
        exec("insertText", plain);
      }
      save();
    },
    [save]
  );

  const boldSelection = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      exec("bold");
      save();
      refreshPopover();
    },
    [save, refreshPopover]
  );

  // Code button: a selection on one line becomes inline code, one that spans
  // lines becomes a block, and one already in code goes back to plain text.
  const codeSelection = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      const root = ref.current;
      const sel = window.getSelection();
      if (!root || !sel || sel.rangeCount === 0 || sel.isCollapsed) return;

      const existing = caretAncestor(root, "pre, code");
      if (existing?.tagName === "PRE") {
        unwrapCodeBlock(existing);
      } else if (existing) {
        const text = document.createTextNode(existing.textContent ?? "");
        existing.replaceWith(text);
        placeCaret(text, text.length);
      } else {
        const text = sel.toString().replace(/\n+$/, "");
        if (!text.trim()) return;
        const range = sel.getRangeAt(0);
        range.deleteContents();

        if (text.includes("\n")) {
          const pre = document.createElement("pre");
          pre.textContent = text;
          // A block belongs between lines, not inside whichever one the
          // selection happened to start in.
          let line: Node | null = range.startContainer;
          while (line && line !== root && line.parentNode !== root) line = line.parentNode;
          if (line && line !== root && line.nodeType === Node.ELEMENT_NODE) {
            (line as HTMLElement).after(pre);
          } else {
            range.insertNode(pre);
          }
          // The lines the text came out of are left behind as empty shells.
          for (const shell of [pre.previousSibling, pre.nextSibling]) {
            if (shell?.nodeType === Node.ELEMENT_NODE && shell.childNodes.length === 0) {
              shell.remove();
            }
          }
          placeCaret(pre, pre.childNodes.length);
        } else {
          const code = document.createElement("code");
          code.textContent = text;
          range.insertNode(code);
          const parent = code.parentNode as Node;
          placeCaret(parent, Array.prototype.indexOf.call(parent.childNodes, code) + 1);
          justClosedCode.current = code;
        }
      }
      save();
      setPop(null);
    },
    [save]
  );

  const startLink = useCallback((e: MouseEvent) => {
    e.preventDefault();
    const sel = window.getSelection();
    savedRange.current =
      sel && sel.rangeCount > 0 ? sel.getRangeAt(0).cloneRange() : null;
    setLinkUrl("");
    setLinkMode(true);
  }, []);

  const closeLink = useCallback(() => {
    savedRange.current = null;
    setLinkMode(false);
    setLinkUrl("");
    setPop(null);
  }, []);

  const applyLink = useCallback(() => {
    const el = ref.current;
    const range = savedRange.current;
    const href = normalizeUrl(linkUrl);
    // The range is only good while the nodes it points at are still in the
    // editor; anything else would make createLink a no-op on nothing.
    if (el && href && range && el.contains(range.commonAncestorContainer)) {
      el.focus();
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      exec("createLink", href);
      // Leave the caret after the new link rather than on top of it, so the
      // next keystroke doesn't replace the text that was just linked.
      const after = window.getSelection();
      if (after && after.rangeCount > 0) {
        const collapsed = after.getRangeAt(0);
        collapsed.collapse(false);
        after.removeAllRanges();
        after.addRange(collapsed);
      }
      save();
    }
    closeLink();
  }, [linkUrl, save, closeLink]);

  const handleBlur = useCallback(
    (e: React.FocusEvent<HTMLDivElement>) => {
      save();
      // Keep the popover open if focus moved into it (the link input/buttons).
      if (popRef.current?.contains(e.relatedTarget)) return;
      setPop(null);
      setLinkMode(false);
    },
    [save]
  );

  const handleClick = useCallback(
    (e: MouseEvent) => {
      // Toggle a checkbox
      const box = (e.target as HTMLElement).closest(".rte-check");
      if (box) {
        e.preventDefault();
        box.setAttribute(
          "data-checked",
          box.getAttribute("data-checked") === "true" ? "false" : "true"
        );
        save();
        return;
      }
      // Open http(s) links in the default browser (main handles the open).
      const anchor = (e.target as HTMLElement).closest("a");
      if (anchor?.href) {
        e.preventDefault();
        window.open(anchor.href, "_blank");
      }
    },
    [save]
  );

  return (
    <Box sx={{ position: "relative", flex: 1, minWidth: 0 }}>
      <Box
        component="div"
        ref={ref}
        contentEditable
        suppressContentEditableWarning
        data-placeholder={placeholder ?? "Add notes"}
        onInput={handleInput}
        onCompositionStart={() => {
          composing.current = true;
        }}
        onCompositionEnd={handleCompositionEnd}
        onBlur={handleBlur}
        onMouseUp={refreshPopover}
        onKeyUp={refreshPopover}
        onKeyDown={handleKeyDown}
        onPaste={handlePaste}
        onClick={handleClick}
        sx={editorSx}
      />

      {pop ? (
        <Box
          ref={popRef}
          onMouseDown={(e) => {
            // keep the editor selection when clicking the buttons
            if ((e.target as HTMLElement).tagName !== "INPUT") e.preventDefault();
          }}
          style={{
            top: pop.top,
            left: pop.left,
            transform: `translate(-50%, ${pop.below ? "0" : "-100%"})`,
          }}
          sx={popoverSx}
        >
          {linkMode ? (
            <Box
              component="input"
              autoFocus
              placeholder="Paste link, press Enter"
              value={linkUrl}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setLinkUrl(e.target.value)
              }
              onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
                // Both branches hand focus back to the editor, so the key's
                // default action has to be stopped here — otherwise Enter lands
                // in the editor and replaces the very text being linked.
                if (e.key === "Enter") {
                  e.preventDefault();
                  applyLink();
                }
                if (e.key === "Escape") {
                  e.preventDefault();
                  closeLink();
                }
              }}
              sx={linkInputSx}
            />
          ) : (
            <>
              <Box component="button" type="button" onMouseDown={boldSelection} sx={popBtnSx}>
                <FormatBoldIcon fontSize="small" />
              </Box>
              <Box component="button" type="button" onMouseDown={codeSelection} sx={popBtnSx}>
                <CodeIcon fontSize="small" />
              </Box>
              <Box component="button" type="button" onMouseDown={startLink} sx={popBtnSx}>
                <LinkIcon fontSize="small" />
              </Box>
            </>
          )}
        </Box>
      ) : null}
    </Box>
  );
};

const CODE_FONT = 'ui-monospace, "SF Mono", "JetBrains Mono", Menlo, Consolas, monospace';

const baseEditor = (theme: Theme, interactive = true) => ({
  fontSize: "13px",
  lineHeight: 1.4,
  cursor: interactive ? "text" : "default",
  outline: "none",
  overflowWrap: "anywhere" as const,
  "&:empty::before": {
    content: "attr(data-placeholder)",
    color: theme.palette.text.secondary,
    pointerEvents: "none",
  },
  "& a": {
    color: theme.palette.primary.main,
    textDecoration: "underline",
    cursor: "pointer",
  },
  "& ul, & ol": { margin: "3px 0", paddingLeft: "18px" },
  "& li": { marginBottom: "1px" },
  "& b, & strong": { fontWeight: 700 },

  // --- `inline code` and code blocks ---
  "& code, & pre": { fontFamily: CODE_FONT, fontSize: "12px" },
  "& code": {
    padding: "1px 4px",
    borderRadius: "4px",
    backgroundColor: theme.app.surface2,
  },
  "& pre": {
    margin: "4px 0",
    padding: "6px 8px",
    borderRadius: `${Math.min(theme.shape.borderRadius, 6)}px`,
    backgroundColor: theme.app.surface2,
    lineHeight: 1.45,
    whiteSpace: "pre-wrap" as const,
    tabSize: 2,
  },
  "& pre code": { padding: 0, backgroundColor: "transparent" },

  // --- "[]" checkboxes ---
  "& .rte-check": {
    display: "inline-block",
    position: "relative",
    width: "13px",
    height: "13px",
    marginRight: "7px",
    verticalAlign: "-2px",
    borderRadius: "3px",
    border: `1.6px solid ${theme.palette.text.disabled}`,
    cursor: interactive ? "pointer" : "default",
    userSelect: "none",
  },
  "& .rte-check[data-checked='true']": {
    backgroundColor: theme.palette.primary.main,
    borderColor: theme.palette.primary.main,
  },
  "& .rte-check[data-checked='true']::after": {
    content: '"✓"',
    position: "absolute",
    inset: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "9px",
    fontWeight: 800,
    lineHeight: 1,
    color: theme.palette.primary.contrastText,
  },
  // Strike the whole line once its checkbox is ticked. Only a checkbox with a
  // block of its own is matched here, which is why the editor keeps every
  // checkbox line wrapped (see wrapCheckboxLines).
  "& *:has(> .rte-check[data-checked='true'])": {
    textDecoration: "line-through",
    color: theme.palette.text.secondary,
  },
});

/**
 * The editor's own typography and checkbox rules, minus the editing affordances
 * — for read-only renders of a task's details elsewhere (the history view), so
 * checklists and links look the same there as they do in the editor.
 */
export const richTextViewSx: SxProps<Theme> = (theme) => baseEditor(theme, false);

const editorSx: SxProps<Theme> = (theme) => ({
  ...baseEditor(theme),
  minHeight: "26px",
  padding: "4px 8px",
  borderRadius: `${theme.shape.borderRadius}px`,
  border: `1px solid ${theme.palette.divider}`,
  "&:focus-within, &:focus": { borderColor: theme.palette.primary.main },
});

const popoverSx: SxProps<Theme> = (theme) => ({
  position: "fixed",
  zIndex: 1400,
  display: "flex",
  alignItems: "center",
  gap: "2px",
  padding: "3px",
  borderRadius: "8px",
  bgcolor: theme.palette.mode === "dark" ? "#000" : "#1c2126",
  boxShadow: "0 6px 20px rgba(0,0,0,.35)",
});

const popBtnSx: SxProps = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  border: 0,
  borderRadius: "6px",
  cursor: "pointer",
  background: "transparent",
  color: "#e6edf2",
  "&:hover": { background: "rgba(255,255,255,.14)" },
};

const linkInputSx: SxProps = {
  border: 0,
  outline: "none",
  background: "transparent",
  color: "#e6edf2",
  fontSize: "12.5px",
  padding: "3px 6px",
  width: 190,
  "&::placeholder": { color: "rgba(230,237,242,.5)" },
};

export default RichTextEditor;

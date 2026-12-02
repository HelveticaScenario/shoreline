/**
 * Inserts workspace asset paths dragged from the file explorer into the editor,
 * replacing an existing string literal at the drop point or inserting a new one.
 */
import type { editor } from 'monaco-editor';

/** Drag data type the file explorer sets to a file's `/`-rooted path. */
export const WORKSPACE_PATH_MIME = 'application/x-shoreline-workspace-path';

/** A string literal on one line: its quote and the columns of its contents. */
export interface StringLiteralSpan {
    quote: string;
    /** 1-based column of the first character after the opening quote. */
    contentStart: number;
    /** 1-based column of the closing quote, or one past the line's end. */
    contentEnd: number;
    closed: boolean;
}

const BEFORE_REGEX = new Set('(,=:[!&|?{};+-*%<>~^'.split(''));
const KEYWORD_BEFORE_REGEX =
    /\b(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)\s*$/;

function startsRegex(line: string, i: number): boolean {
    if (line[i + 1] === ' ' || line[i + 1] === undefined) return false;
    const before = line.slice(0, i).trimEnd();
    if (before === '' || KEYWORD_BEFORE_REGEX.test(before)) return true;
    const last = before[before.length - 1];
    if ((last === '+' || last === '-') && before[before.length - 2] === last) {
        return false;
    }
    return BEFORE_REGEX.has(last);
}

/**
 * The string literal whose contents hold `column` (1-based), or null.
 */
export function stringLiteralAt(
    line: string,
    column: number,
): StringLiteralSpan | null {
    let i = 0;
    while (i < line.length) {
        const ch = line[i];
        if (ch === '/' && line[i + 1] === '/') {
            return null;
        }
        if (ch === '*' && line[i + 1] === '/') {
            i += 2;
            continue;
        }
        if (ch === '/' && line[i + 1] === '*') {
            const end = line.indexOf('*/', i + 2);
            if (end === -1) return null;
            i = end + 2;
            continue;
        }
        if (ch === '/' && startsRegex(line, i)) {
            let j = i + 1;
            let inClass = false;
            while (j < line.length && (inClass || line[j] !== '/')) {
                if (line[j] === '[') inClass = true;
                else if (line[j] === ']') inClass = false;
                j += line[j] === '\\' ? 2 : 1;
            }
            i = j + 1;
            continue;
        }
        if (ch !== "'" && ch !== '"' && ch !== '`') {
            i++;
            continue;
        }
        let j = i + 1;
        while (j < line.length && line[j] !== ch) {
            j += line[j] === '\\' ? 2 : 1;
        }
        const closed = j < line.length;
        const span: StringLiteralSpan = {
            closed,
            contentEnd: Math.min(j, line.length) + 1,
            contentStart: i + 2,
            quote: ch,
        };
        if (column >= span.contentStart && column <= span.contentEnd) {
            return span;
        }
        i = j + 1;
    }
    return null;
}

/**
 * `path` as a JS string literal, in the first of `preferred`, the other plain
 * quote and a backtick that the path does not hold (`${` counts as holding a
 * backtick). Backslashes and line breaks are always escaped.
 */
export function quotePath(path: string, preferred: string): string {
    const holds = (q: string) =>
        path.includes(q) || (q === '`' && path.includes('${'));
    const order = [
        preferred,
        ...["'", '"', '`'].filter((q) => q !== preferred),
    ];
    const quote = order.find((q) => !holds(q)) ?? preferred;
    let body = path
        .replace(/\\/g, '\\\\')
        .replace(/\n/g, '\\n')
        .replace(/\r/g, '\\r')
        .replaceAll(quote, `\\${quote}`);
    if (quote === '`') {
        body = body.replace(/\$\{/g, '\\${');
    }
    return `${quote}${body}${quote}`;
}

/**
 * Lets a file dragged from the explorer drop into the editor: onto a string
 * literal it replaces the literal with the path, elsewhere it inserts the path
 * as a new literal. Either way `quotePath` quotes it, preferring `quote()`.
 */
export function installWorkspacePathDrop(
    editorInstance: editor.IStandaloneCodeEditor,
    quote: () => string,
): { dispose: () => void } {
    const node = editorInstance.getContainerDomNode();
    const carriesPath = (e: DragEvent) =>
        e.dataTransfer?.types.includes(WORKSPACE_PATH_MIME) ?? false;

    const onDragOver = (e: DragEvent) => {
        if (!carriesPath(e)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer!.dropEffect = 'copy';
    };
    const onDrop = (e: DragEvent) => {
        if (!carriesPath(e)) return;
        e.preventDefault();
        e.stopPropagation();
        const path = e.dataTransfer!.getData(WORKSPACE_PATH_MIME);
        const model = editorInstance.getModel();
        const position = editorInstance.getTargetAtClientPoint(
            e.clientX,
            e.clientY,
        )?.position;
        if (!path || !model || !position) return;

        const line = model.getLineContent(position.lineNumber);
        const found = stringLiteralAt(line, position.column);
        const span = found?.closed ? found : null;
        const range = span
            ? {
                  endColumn: span.contentEnd + 1,
                  endLineNumber: position.lineNumber,
                  startColumn: span.contentStart - 1,
                  startLineNumber: position.lineNumber,
              }
            : {
                  endColumn: position.column,
                  endLineNumber: position.lineNumber,
                  startColumn: position.column,
                  startLineNumber: position.lineNumber,
              };
        const text = quotePath(path, quote());
        editorInstance.focus();
        editorInstance.executeEdits('workspace-path-drop', [
            { forceMoveMarkers: true, range, text },
        ]);
        editorInstance.setPosition({
            column: range.startColumn + text.length,
            lineNumber: position.lineNumber,
        });
    };
    node.addEventListener('dragover', onDragOver, true);
    node.addEventListener('drop', onDrop, true);
    return {
        dispose: () => {
            node.removeEventListener('dragover', onDragOver, true);
            node.removeEventListener('drop', onDrop, true);
        },
    };
}

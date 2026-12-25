import type * as MonacoNamespace from 'monaco-editor';
import { tokens } from '../../design';
import type { Monaco } from '../../hooks/useCustomMonaco';

export const MONACO_THEME_ID = 'modular-dark';

const { bg, border, text, accent, syntax, editor } = tokens.color;
const stripHash = (hex: string) => hex.replace(/^#/, '');

const TRANSPARENT = editor.transparent;
const LINE_HIGHLIGHT = `${editor.lineHighlight}66`;

/**
 * Static Monaco theme data for Modular Dark. Both the editor and the
 * performance window resolve token and chrome colors from this definition.
 */
export const MONACO_THEME_DATA: MonacoNamespace.editor.IStandaloneThemeData = {
    base: 'vs-dark',
    colors: {
        'button.background': editor.buttonBg,
        'button.foreground': text.white,
        'button.hoverBackground': editor.buttonHover,
        descriptionForeground: text.secondary,
        disabledForeground: text.muted,
        // Force editor chrome transparent so the video backdrop shows through.
        'editor.background': TRANSPARENT,
        'editor.foreground': editor.foreground,
        'editor.inactiveSelectionBackground': editor.inactiveSelection,
        'editor.lineHighlightBackground': LINE_HIGHLIGHT,
        // Match the 1px line-highlight border to the fill so the current
        // row paints as a single soft tint over the transparent editor background.
        'editor.lineHighlightBorder': LINE_HIGHLIGHT,
        'editor.selectionBackground': editor.selection,
        'editorBracketMatch.background': editor.bracketMatchBg,
        'editorBracketMatch.border': editor.bracketMatchBorder,
        'editorCursor.foreground': editor.cursor,
        'editorGutter.background': TRANSPARENT,
        'editorHoverWidget.background': bg.secondary,
        'editorHoverWidget.border': border.subtle,
        'editorIndentGuide.activeBackground': border.default,
        'editorIndentGuide.background': border.subtle,
        'editorLineNumber.activeForeground': editor.lineNumberActive,
        'editorLineNumber.foreground': editor.lineNumber,
        'editorStickyScroll.background': TRANSPARENT,
        'editorStickyScrollHover.background': TRANSPARENT,
        'editorSuggestWidget.background': bg.secondary,
        'editorSuggestWidget.border': border.subtle,
        'editorSuggestWidget.foreground': text.primary,
        'editorSuggestWidget.selectedBackground': bg.active,
        'editorWhitespace.foreground': border.subtle,
        'editorWidget.background': bg.secondary,
        'editorWidget.border': border.subtle,
        focusBorder: accent.primary,
        foreground: text.primary,
        'input.background': bg.secondary,
        'input.border': border.default,
        'input.foreground': text.primary,
        'input.placeholderForeground': text.muted,
        'list.activeSelectionBackground': bg.active,
        'list.activeSelectionForeground': accent.primary,
        'list.focusBackground': bg.active,
        'list.hoverBackground': bg.hover,
        'minimap.background': TRANSPARENT,
        'scrollbar.shadow': TRANSPARENT,
        'scrollbarSlider.activeBackground': text.muted,
        'scrollbarSlider.background': border.default,
        'scrollbarSlider.hoverBackground': text.muted,
    },
    inherit: true,
    rules: [
        {
            fontStyle: 'italic',
            foreground: stripHash(syntax.comment),
            token: 'comment',
        },
        { foreground: stripHash(syntax.keyword), token: 'keyword' },
        { foreground: stripHash(syntax.keyword), token: 'storage type' },
        { foreground: stripHash(syntax.keyword), token: 'storage modifier' },
        { foreground: stripHash(syntax.string), token: 'string' },
        { foreground: stripHash(syntax.string), token: 'string quoted' },
        { foreground: stripHash(syntax.number), token: 'constant numeric' },
        { foreground: stripHash(syntax.number), token: 'constant language' },
        {
            foreground: stripHash(syntax.function),
            token: 'entity name function',
        },
        { foreground: stripHash(syntax.function), token: 'support function' },
        { foreground: stripHash(syntax.variable), token: 'variable' },
        { foreground: stripHash(syntax.variable), token: 'variable other' },
        { foreground: stripHash(syntax.type), token: 'entity name type' },
        { foreground: stripHash(syntax.type), token: 'support type' },
        { foreground: stripHash(syntax.punctuation), token: 'punctuation' },
        { foreground: stripHash(syntax.punctuation), token: 'meta brace' },
        { foreground: stripHash(syntax.constant), token: 'constant other' },
        {
            foreground: stripHash(syntax.constant),
            token: 'variable other constant',
        },
    ],
};

export function applyMonacoTheme(monaco: Pick<Monaco, 'editor'>) {
    monaco.editor.defineTheme(MONACO_THEME_ID, MONACO_THEME_DATA);
    monaco.editor.setTheme(MONACO_THEME_ID);
}

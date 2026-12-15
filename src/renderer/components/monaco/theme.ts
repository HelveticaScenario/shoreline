import type * as MonacoNamespace from 'monaco-editor';
import { tokens, withHexAlpha } from '../../design';
import type { Monaco } from '../../hooks/useCustomMonaco';

export const MONACO_THEME_ID = 'modular-dark';

const stripHash = (hex: string) => hex.replace(/^#/, '');

/**
 * The Monaco theme data for Modular Dark. Both the editor and the performance
 * window resolve token and chrome colors from this single definition.
 */
export function monacoThemeData(): MonacoNamespace.editor.IStandaloneThemeData {
    const { bg, border, text, accent, status, syntax, editor } = tokens.color;
    const lineHighlightAlpha = withHexAlpha(editor.lineHighlight, 0.4);

    const tokenScopes: ReadonlyArray<{
        scopes: readonly string[];
        foreground: string;
        fontStyle?: string;
    }> = [
        {
            fontStyle: 'italic',
            foreground: syntax.comment,
            scopes: ['comment'],
        },
        {
            foreground: syntax.keyword,
            scopes: ['keyword', 'storage.type', 'storage.modifier'],
        },
        {
            foreground: syntax.string,
            scopes: ['string', 'string.quoted'],
        },
        {
            foreground: syntax.number,
            scopes: ['constant.numeric', 'constant.language'],
        },
        {
            foreground: syntax.function,
            scopes: ['entity.name.function', 'support.function'],
        },
        {
            foreground: syntax.variable,
            scopes: ['variable', 'variable.other'],
        },
        {
            foreground: syntax.type,
            scopes: ['entity.name.type', 'support.type'],
        },
        {
            foreground: syntax.punctuation,
            scopes: ['punctuation', 'meta.brace'],
        },
        {
            foreground: syntax.constant,
            scopes: ['constant.other', 'variable.other.constant'],
        },
    ];

    const rules = tokenScopes.flatMap(({ scopes, foreground, fontStyle }) =>
        scopes.map((scope) => ({
            fontStyle,
            foreground: stripHash(foreground),
            token: scope.replace(/\./g, ' ').trim(),
        })),
    );

    return {
        base: 'vs-dark',
        colors: {
            'activityBar.background': bg.primary,
            'activityBar.foreground': text.primary,
            'button.background': accent.muted,
            'button.foreground': text.bright,
            'button.hoverBackground': accent.mutedHover,
            descriptionForeground: text.secondary,
            disabledForeground: text.muted,
            // Force editor chrome transparent so the video backdrop shows through.
            'editor.background': editor.transparent,
            'editor.foreground': editor.foreground,
            'editor.inactiveSelectionBackground': editor.inactiveSelection,
            'editor.lineHighlightBackground': lineHighlightAlpha,
            // Match the 1px line-highlight border to the fill so the current
            // row paints as a single soft tint over the transparent editor background.
            'editor.lineHighlightBorder': lineHighlightAlpha,
            'editor.selectionBackground': editor.selection,
            'editorBracketMatch.background': editor.bracketMatchBg,
            'editorBracketMatch.border': editor.bracketMatchBorder,
            'editorCursor.foreground': editor.cursor,
            'editorGutter.background': editor.transparent,
            'editorHoverWidget.background': bg.secondary,
            'editorHoverWidget.border': border.subtle,
            'editorIndentGuide.activeBackground': border.default,
            'editorIndentGuide.background': border.subtle,
            'editorLineNumber.activeForeground': editor.lineNumberActive,
            'editorLineNumber.foreground': editor.lineNumber,
            'editorStickyScroll.background': editor.transparent,
            'editorStickyScrollHover.background': editor.transparent,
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
            'minimap.background': editor.transparent,
            'scrollbar.shadow': editor.transparent,
            'scrollbarSlider.activeBackground': text.muted,
            'scrollbarSlider.background': border.default,
            'scrollbarSlider.hoverBackground': text.muted,
            'sideBar.background': bg.secondary,
            'sideBar.border': border.subtle,
            'sideBar.foreground': text.primary,
            'sideBarSectionHeader.background': bg.tertiary,
            'sideBarSectionHeader.foreground': text.secondary,
            'statusBar.background': bg.secondary,
            'statusBar.foreground': text.secondary,
            'tab.activeBackground': bg.primary,
            'tab.activeForeground': text.primary,
            'tab.border': border.subtle,
            'tab.inactiveBackground': bg.secondary,
            'tab.inactiveForeground': text.secondary,
            'terminal.ansiBlue': status.info,
            'terminal.ansiCyan': accent.secondary,
            'terminal.ansiGreen': status.success,
            'terminal.ansiMagenta': syntax.magenta,
            'terminal.ansiRed': status.error,
            'terminal.ansiYellow': status.warning,
        },
        inherit: true,
        rules,
    };
}

export function applyMonacoTheme(monaco: Pick<Monaco, 'editor'>) {
    monaco.editor.defineTheme(MONACO_THEME_ID, monacoThemeData());
    monaco.editor.setTheme(MONACO_THEME_ID);
}

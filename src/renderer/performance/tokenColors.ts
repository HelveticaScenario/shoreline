import { Color } from '@codingame/monaco-vscode-api/vscode/vs/base/common/color';
import {
    editorBracketHighlightingForeground1,
    editorBracketHighlightingForeground2,
    editorBracketHighlightingForeground3,
    editorBracketHighlightingForeground4,
    editorBracketHighlightingForeground5,
    editorBracketHighlightingForeground6,
    editorBracketHighlightingUnexpectedBracketForeground,
} from '@codingame/monaco-vscode-api/vscode/vs/editor/common/core/editorColorRegistry';
import { TokenMetadata } from '@codingame/monaco-vscode-api/vscode/vs/editor/common/encodedTokenAttributes';
import {
    TokenTheme,
    type ITokenThemeRule,
} from '@codingame/monaco-vscode-api/vscode/vs/editor/common/languages/supports/tokenization';
import * as builtinThemes from '@codingame/monaco-vscode-api/vscode/vs/editor/standalone/common/themes';
import { Registry } from '@codingame/monaco-vscode-api/vscode/vs/platform/registry/common/platform';
import {
    Extensions,
    type IColorRegistry,
} from '@codingame/monaco-vscode-api/vscode/vs/platform/theme/common/colorUtils';
import { ColorScheme } from '@codingame/monaco-vscode-api/vscode/vs/platform/theme/common/theme';
import type { IColorTheme } from '@codingame/monaco-vscode-api/vscode/vs/platform/theme/common/themeService';
import type * as MonacoNamespace from 'monaco-editor';
import { monacoThemeData } from '../components/monaco/theme';

/** How a token is drawn: its color and whether it is bold or italic. */
export interface TokenStyle {
    color: string;
    bold: boolean;
    italic: boolean;
}

/** Monaco's FontStyle bits. */
const ITALIC = 1;
const BOLD = 2;

const BRACKET_LEVEL_COLORS = [
    editorBracketHighlightingForeground1,
    editorBracketHighlightingForeground2,
    editorBracketHighlightingForeground3,
    editorBracketHighlightingForeground4,
    editorBracketHighlightingForeground5,
    editorBracketHighlightingForeground6,
];

/**
 * Resolves Monaco token types (`keyword.js`, `identifier.js`, ...) and
 * bracket pair levels to the colors the editor gives them. The token theme
 * and colors are built as Monaco's StandaloneTheme builds them, from the same
 * theme data as the editor.
 */
export class TokenColors {
    private readonly cache = new Map<string, TokenStyle>();
    private readonly tokenTheme: TokenTheme;
    private readonly colorMap: string[];
    private readonly brackets: string[];
    private readonly unexpectedBracket: string | undefined;

    constructor(
        data: MonacoNamespace.editor.IStandaloneThemeData = monacoThemeData(),
    ) {
        const base =
            data.base === 'vs' ? builtinThemes.vs : builtinThemes.vs_dark;
        const rules: ITokenThemeRule[] = [...base.rules];
        const foreground = data.colors['editor.foreground'];
        const background = data.colors['editor.background'];
        if (foreground || background) {
            rules.push({ background, foreground, token: '' });
        }
        rules.push(...data.rules);
        this.tokenTheme = TokenTheme.createFromRawTokenTheme(
            rules,
            base.encodedTokensColors ?? [],
        );
        this.colorMap = this.tokenTheme
            .getColorMap()
            .map((color) => color?.toString() ?? '');

        const registry = Registry.as<IColorRegistry>(
            Extensions.ColorContribution,
        );
        // The registry reads only a theme's type and colors.
        const colorTheme = {
            getColor: (id: string) => {
                const hex = data.colors[id];
                return hex
                    ? Color.fromHex(hex)
                    : registry.resolveDefaultColor(id, colorTheme);
            },
            type: data.base === 'vs' ? ColorScheme.LIGHT : ColorScheme.DARK,
        } as IColorTheme;
        this.brackets = BRACKET_LEVEL_COLORS.flatMap((id) => {
            const color = colorTheme.getColor(id);
            return color === undefined || color.isTransparent()
                ? []
                : [color.toString()];
        });
        this.unexpectedBracket = colorTheme
            .getColor(editorBracketHighlightingUnexpectedBracketForeground)
            ?.toString();
    }

    /** The style of a token of `type`. */
    style(type: string): TokenStyle {
        let style = this.cache.get(type);
        if (style === undefined) {
            const metadata = this.tokenTheme.match(0, type);
            const fontStyle = TokenMetadata.getFontStyle(metadata);
            style = {
                bold: (fontStyle & BOLD) !== 0,
                color: this.colorMap[TokenMetadata.getForeground(metadata)],
                italic: (fontStyle & ITALIC) !== 0,
            };
            this.cache.set(type, style);
        }
        return style;
    }

    /**
     * The color of a bracket at nesting `level`, or of an unmatched closing
     * bracket for null; undefined when the theme gives it none.
     */
    bracket(level: number | null): string | undefined {
        if (level === null) return this.unexpectedBracket;
        return this.brackets.length === 0
            ? undefined
            : this.brackets[level % this.brackets.length];
    }
}

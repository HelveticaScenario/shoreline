import { tokens } from './tokens';

/**
 * Every `:root` CSS custom property derived from `tokens`.
 *
 * `tokens.css` is generated from this map and checked in `tokens.test.ts`, so
 * CSS stylesheets and TypeScript renderers cannot drift apart.
 */
const CSS_TOKEN_SECTIONS: ReadonlyArray<{
    comment: string;
    entries: ReadonlyArray<readonly [string, string]>;
}> = [
    {
        comment: 'Typography',
        entries: [
            ['--font-mono', tokens.font.mono],
            ['--font-size', tokens.font.sizeBase],
            ['--line-height', String(tokens.font.lineHeight)],
            ['--text-2xs', tokens.font.size['2xs']],
            ['--text-xs', tokens.font.size.xs],
            ['--text-sm', tokens.font.size.sm],
            ['--text-md', tokens.font.size.md],
            ['--text-base', tokens.font.size.base],
            ['--text-lg', tokens.font.size.lg],
            ['--text-xl', tokens.font.size.xl],
            ['--text-2xl', tokens.font.size['2xl']],
            ['--text-3xl', tokens.font.size['3xl']],
        ],
    },
    {
        comment: 'Spacing (character rhythm & pixel scale)',
        entries: [
            ['--sp-half', tokens.space.ch.half],
            ['--sp-1', tokens.space.ch[1]],
            ['--sp-2', tokens.space.ch[2]],
            ['--space-1', tokens.space.px[1]],
            ['--space-2', tokens.space.px[2]],
            ['--space-3', tokens.space.px[3]],
            ['--space-4', tokens.space.px[4]],
            ['--space-5', tokens.space.px[5]],
            ['--space-6', tokens.space.px[6]],
        ],
    },
    {
        comment: 'Surfaces',
        entries: [
            ['--bg-canvas', tokens.color.bg.canvas],
            ['--bg-primary', tokens.color.bg.primary],
            ['--bg-secondary', tokens.color.bg.secondary],
            ['--bg-tertiary', tokens.color.bg.tertiary],
            ['--bg-hover', tokens.color.bg.hover],
            ['--bg-active', tokens.color.bg.active],
            ['--bg-surface', tokens.color.bg.surface],
        ],
    },
    {
        comment: 'Borders',
        entries: [
            ['--border-subtle', tokens.color.border.subtle],
            ['--border-default', tokens.color.border.default],
            ['--border-strong', tokens.color.border.strong],
        ],
    },
    {
        comment: 'Text',
        entries: [
            ['--text-primary', tokens.color.text.primary],
            ['--text-secondary', tokens.color.text.secondary],
            ['--text-muted', tokens.color.text.muted],
            ['--text-bright', tokens.color.text.bright],
            ['--text-inverse', tokens.color.text.inverse],
        ],
    },
    {
        comment: 'Accents',
        entries: [
            ['--accent-primary', tokens.color.accent.primary],
            ['--accent-secondary', tokens.color.accent.secondary],
            ['--accent-muted', tokens.color.accent.muted],
        ],
    },
    {
        comment: 'Semantic status',
        entries: [
            ['--color-success', tokens.color.status.success],
            ['--color-warning', tokens.color.status.warning],
            ['--color-error', tokens.color.status.error],
            ['--color-info', tokens.color.status.info],
        ],
    },
    {
        comment: 'Editor & overlays',
        entries: [
            ['--editor-active-seq-step', tokens.color.editor.activeSeqStep],
            ['--overlay-scrim', tokens.color.overlay.scrim],
        ],
    },
    {
        comment: 'Visualization accents',
        entries: [
            ['--viz-scope-trigger', tokens.color.viz.scopeTrigger],
            ['--viz-scope-lane-r', tokens.color.viz.scopeLanes[0]],
            ['--viz-meter-solo', tokens.color.viz.meter.solo],
        ],
    },
    {
        comment: 'Radii',
        entries: [
            ['--radius-none', tokens.radius.none],
            ['--radius-xs', tokens.radius.xs],
            ['--radius-sm', tokens.radius.sm],
            ['--radius-md', tokens.radius.md],
            ['--radius-lg', tokens.radius.lg],
            ['--radius-xl', tokens.radius.xl],
            ['--radius-pill', tokens.radius.pill],
            ['--radius-full', tokens.radius.full],
        ],
    },
    {
        comment: 'Elevation shadows',
        entries: [
            ['--shadow-md', tokens.shadow.md],
            ['--shadow-lg', tokens.shadow.lg],
        ],
    },
    {
        comment: 'Z-index layers',
        entries: [
            ['--z-backdrop', String(tokens.zIndex.backdrop)],
            ['--z-base', String(tokens.zIndex.base)],
            ['--z-raised', String(tokens.zIndex.raised)],
            ['--z-overlay', String(tokens.zIndex.overlay)],
            ['--z-sticky', String(tokens.zIndex.sticky)],
            ['--z-chrome', String(tokens.zIndex.chrome)],
            ['--z-chrome-bar', String(tokens.zIndex.chromeBar)],
            ['--z-sash', String(tokens.zIndex.sash)],
            ['--z-chrome-top', String(tokens.zIndex.chromeTop)],
            ['--z-popover', String(tokens.zIndex.popover)],
            ['--z-modal', String(tokens.zIndex.modal)],
            ['--z-modal-top', String(tokens.zIndex.modalTop)],
            ['--z-conflict', String(tokens.zIndex.conflict)],
            ['--z-toast', String(tokens.zIndex.toast)],
            ['--z-dialog-top', String(tokens.zIndex.dialogTop)],
        ],
    },
    {
        comment: 'Transitions',
        entries: [
            ['--transition-fast', tokens.transition.fast],
            ['--transition-normal', tokens.transition.normal],
        ],
    },
];

/** All `:root` CSS custom property names exported by `tokens.css`. */
export const DEFINED_CSS_TOKEN_NAMES: ReadonlySet<string> = new Set(
    CSS_TOKEN_SECTIONS.flatMap((section) =>
        section.entries.map(([name]) => name),
    ),
);

/** Deterministic `tokens.css` stylesheet generated from `tokens.ts`. */
export function renderTokensCss(): string {
    const blocks = CSS_TOKEN_SECTIONS.map(({ comment, entries }) => {
        const lines = entries.map(([name, value]) => `    ${name}: ${value};`);
        return `    /* ${comment} */\n${lines.join('\n')}`;
    });
    return [
        '/* Generated from src/renderer/design/tokens.ts via src/renderer/design/cssTokens.ts. */',
        '/* Do not edit by hand; update tokens.ts and run `pnpm generate-tokens`. */',
        ':root {',
        blocks.join('\n\n'),
        '}',
        '',
    ].join('\n');
}

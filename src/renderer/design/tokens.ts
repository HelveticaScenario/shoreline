import { CHALK_PALETTE, SESSION_HUES } from '../../shared/palette';

const primitives = {
    black: '#000000',
    gray950: '#0a0a0a',
    gray900: '#111111',
    gray875: '#141414',
    gray850: '#161616',
    gray800: '#1c1c1c',
    gray750: '#222222',
    gray725: '#262626',
    gray700: '#2c2c2c',
    gray600: '#3d3d3d',
    gray500: '#555555',
    gray450: '#808080',
    gray400: '#8f8f8f',
    gray300: '#b5b5b5',
    gray200: '#cccccc',
    gray150: '#d8d8d8',
    white: '#ffffff',

    teal900: '#1b3230',
    teal700: '#2d6b5f',
    teal600: '#3d7b6f',
    cyan300: '#5ce1e6',
    green400: '#52be8c',
    amber400: '#d4a855',
    blue900: '#1b2c3f',
    blue700: '#1f3f61',
    blue400: '#61afef',
    lavender400: '#a99cd9',

    crimson500: '#b8434e',
    crimsonInk: '#f2ecec',
} as const;

/**
 * Single source of truth for Shoreline's Phosphor Chalk design tokens.
 *
 * Dark, soft, and inviting: chromatic accents stay restrained (OKLCH
 * C ≈ 0.05–0.145, L ≈ 0.67–0.83) against pure achromatic dark grounds so
 * visualizations and UI chrome sit at balanced visual weight.
 *
 * CSS custom properties in `tokens.css` mirror these definitions and stay in
 * lockstep via `tokens.test.ts`.
 */
export const tokens = {
    color: {
        bg: {
            /** Pure black backing for video, performance output, and recessed cutouts. */
            canvas: primitives.black,
            primary: primitives.gray950,
            secondary: primitives.gray900,
            tertiary: primitives.gray850,
            hover: primitives.gray800,
            active: primitives.teal900,
            surface: primitives.gray725,
        },
        border: {
            subtle: primitives.gray750,
            default: primitives.gray700,
            strong: primitives.gray600,
        },
        text: {
            primary: primitives.gray200,
            secondary: primitives.gray400,
            tertiary: primitives.gray450,
            muted: primitives.gray500,
            meter: primitives.gray300,
            inverse: primitives.gray950,
            white: primitives.white,
        },
        accent: {
            primary: CHALK_PALETTE.teal,
            secondary: CHALK_PALETTE.sky,
            muted: 'rgba(78, 201, 176, 0.4)',
        },
        palette: CHALK_PALETTE,
        status: {
            success: primitives.green400,
            warning: CHALK_PALETTE.amber,
            error: CHALK_PALETTE.coral,
            info: CHALK_PALETTE.sky,
            dangerFill: primitives.crimson500,
            dangerInk: primitives.crimsonInk,
        },
        syntax: {
            comment: primitives.gray500,
            keyword: CHALK_PALETTE.teal,
            string: primitives.amber400,
            number: primitives.cyan300,
            function: primitives.blue400,
            variable: primitives.gray200,
            type: CHALK_PALETTE.teal,
            punctuation: primitives.gray400,
            constant: primitives.cyan300,
        },
        editor: {
            transparent: '#00000000',
            foreground: primitives.gray200,
            lineHighlight: primitives.gray900,
            selection: primitives.blue700,
            inactiveSelection: primitives.blue900,
            bracketMatchBg: '#2d6b5f44',
            bracketMatchBorder: CHALK_PALETTE.teal,
            buttonBg: primitives.teal700,
            buttonHover: primitives.teal600,
            cursor: SESSION_HUES.own,
            lineNumber: primitives.gray500,
            lineNumberActive: primitives.gray400,
            activeSeqStep: 'rgba(78, 201, 176, 0.25)',
        },
        session: {
            /** Your own unapplied edits in a multiplayer session. */
            accent: SESSION_HUES.own,
            /** Another peer's unapplied edits. */
            warning: SESSION_HUES.others,
            /** Unapplied edits of a peer who left. */
            orphaned: SESSION_HUES.left,
            /**
             * The code that plays until an edit does, by whose edit it is:
             * fainter than live code, and readable on the tint of its edit.
             */
            ghost: {
                self: '#5792cc',
                other: '#bd824b',
                orphaned: '#a3819d',
                unclaimed: '#8a8a8a',
            },
            ink: primitives.gray950,
            /** A peer whose own color is unknown. */
            fallbackPeer: primitives.gray400,
        },
        viz: {
            /** Trigger threshold line and trigger-mode amber accent on oscilloscopes. */
            scopeTrigger: CHALK_PALETTE.amber,
            /** Complementary tints for additional overlaid scope lanes (stereo R / poly). */
            scopeLanes: [
                CHALK_PALETTE.apricot,
                CHALK_PALETTE.mauve,
                CHALK_PALETTE.sky,
                CHALK_PALETTE.coral,
                CHALK_PALETTE.frost,
                CHALK_PALETTE.gold,
            ] as const,
            /** Per-section node colors in the inline EQ panel, indexed by band. */
            eqBands: [
                CHALK_PALETTE.apricot,
                CHALK_PALETTE.sky,
                CHALK_PALETTE.mauve,
                CHALK_PALETTE.sage,
                CHALK_PALETTE.coral,
                CHALK_PALETTE.gold,
                CHALK_PALETTE.teal,
                primitives.lavender400,
            ] as const,
            /**
             * One hue per voice for pianoroll `color: 'rainbow'`: alike in
             * lightness and chroma so no voice stands out over the dark ground.
             */
            pianorollRainbow: [
                'oklch(0.80 0.12 175)',
                'oklch(0.76 0.13 245)',
                'oklch(0.74 0.14 305)',
                'oklch(0.72 0.14 20)',
                'oklch(0.82 0.12 88)',
                'oklch(0.78 0.13 140)',
            ] as const,
            meter: {
                track: primitives.gray875,
                low: primitives.green400,
                mid: CHALK_PALETTE.amber,
                hot: CHALK_PALETTE.coral,
                peak: primitives.gray150,
                /** Shades of `hot` for clipping bars (45% black, 20% black, 55% white). */
                clipLow: '#7b2f35',
                clipMid: '#b3444e',
                clipPeak: '#f1b3b8',
            },
            /** Subtle frame and graticule strokes for inline video previews. */
            previewBorder: 'rgba(255, 255, 255, 0.15)',
            previewGraticule: 'rgba(255, 255, 255, 0.18)',
            /** Trace-tool preview stroke and XY beam colors. */
            traceOverlay: '#d68bb8',
            traceBeam: '#6bc992',
        },
    },
    font: {
        mono: "'Fira Code', 'SF Mono', 'Monaco', 'Inconsolata', monospace",
    },
    text: {
        xs: '11px',
        sm: '12px',
        md: '13px',
        base: '14px',
        lg: '16px',
        xl: '20px',
        /** A note within code, whose size the user sets. */
        inline: '0.85em',
    },
    leading: {
        none: '1',
        tight: '1.25',
        normal: '1.5',
        relaxed: '1.6',
    },
    space: {
        '0-5': '2px',
        '1': '4px',
        '1-5': '6px',
        '2': '8px',
        '2-5': '10px',
        '3': '12px',
        '4': '16px',
        '5': '20px',
        '6': '24px',
    },
    control: {
        sm: '22px',
        md: '28px',
        lg: '32px',
    },
    radius: {
        xs: '2px',
        sm: '3px',
        md: '4px',
        lg: '8px',
        pill: '999px',
    },
    elevation: {
        scrim: 'rgba(0, 0, 0, 0.55)',
        shadowPopover: '0 6px 24px rgba(0, 0, 0, 0.45)',
        shadowDialog: '0 12px 40px rgba(0, 0, 0, 0.55)',
    },
    z: {
        editorCover: '10',
        sash: '20',
        popover: '1000',
        toast: '1500',
        modal: '2000',
        dropdown: '3500',
        alert: '4000',
    },
    transition: {
        fast: '100ms ease',
    },
} as const;

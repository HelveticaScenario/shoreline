const palette = {
    black: '#000000',
    gray950: '#0a0a0a',
    gray900: '#111111',
    gray875: '#141414',
    gray850: '#161616',
    gray800: '#1a1a1a',
    gray750: '#222222',
    gray700: '#2a2a2a',
    gray500: '#555555',
    gray400: '#888888',
    gray200: '#cccccc',
    gray150: '#d8d8d8',
    white: '#ffffff',

    teal900: '#1f3a3a',
    teal700: '#2d6b5f',
    teal600: '#3d7b6f',
    teal400: '#4ec9b0',
    cyan300: '#5ce1e6',
    frost400: '#8fbcbb',

    green400: '#3fb27f',
    amber400: '#d4a855',
    amber350: '#e5b567',
    gold350: '#e5c07b',
    apricot400: '#f0a45d',
    red400: '#e05561',
    coral400: '#e06c75',
    mauve400: '#b48ead',
    blue400: '#61afef',
    blue600: '#007acc',
    sky350: '#6cb6ff',
} as const;

/**
 * Canonical Modular Dark design tokens for non-DOM surfaces (Monaco, Canvas 2D
 * renderers, Performance Window, video previews).
 *
 * Shoreline is dark, soft, and inviting: chroma stays restrained (OKLCH
 * C ≈ 0.05–0.14, L ≈ 0.67–0.82) so accents feel soft, matte, and luminous—like
 * tinted phosphor or chalk on slate—against pure achromatic dark grounds.
 *
 * Shared values (colors and `--font-mono`) are mirrored in `tokens.css` and
 * kept in lockstep by `tokens.test.ts`.
 */
export const tokens = {
    color: {
        bg: {
            /** Pure black backing for video, performance output, and recessed cutouts. */
            canvas: palette.black,
            primary: palette.gray950,
            secondary: palette.gray900,
            tertiary: palette.gray850,
            hover: palette.gray800,
            active: palette.teal900,
        },
        border: {
            subtle: palette.gray750,
            default: palette.gray700,
        },
        text: {
            primary: palette.gray200,
            secondary: palette.gray400,
            muted: palette.gray500,
            bright: palette.gray200,
            white: palette.white,
            inverse: palette.gray950,
        },
        accent: {
            primary: palette.teal400,
            secondary: palette.blue600,
            muted: 'rgba(78, 201, 176, 0.4)',
        },
        /**
         * Shared low-chroma accent hues tuned for dark grounds (tinted phosphor /
         * chalk on slate).
         */
        palette: {
            teal: palette.teal400,
            apricot: palette.apricot400,
            mauve: palette.mauve400,
            sky: palette.sky350,
            coral: palette.coral400,
            frost: palette.frost400,
            gold: palette.gold350,
            amber: palette.amber350,
        },
        status: {
            success: palette.green400,
            warning: palette.amber400,
            error: palette.red400,
            info: palette.blue400,
        },
        syntax: {
            comment: palette.gray500,
            keyword: palette.teal400,
            string: palette.amber400,
            number: palette.cyan300,
            function: palette.blue400,
            variable: palette.gray200,
            type: palette.teal400,
            punctuation: palette.gray400,
            constant: palette.cyan300,
        },
        editor: {
            foreground: palette.gray200,
            lineHighlight: palette.gray900,
            selection: palette.teal700,
            inactiveSelection: palette.teal900,
            bracketMatchBg: '#2d6b5f44',
            bracketMatchBorder: palette.teal400,
            buttonBg: palette.teal700,
            buttonHover: palette.teal600,
            cursor: palette.teal400,
            lineNumber: palette.gray500,
            lineNumberActive: palette.gray400,
            activeSeqStep: 'rgba(78, 201, 176, 0.25)',
        },
        session: {
            /** Your own unapplied edits in a multiplayer session. */
            accent: '#5ec2f2',
            /** Another peer's unapplied edits. */
            warning: '#f29d5e',
            /** Unapplied edits of a peer who left. */
            orphaned: '#b48ead',
            error: '#f26d6d',
            ink: '#0b0e14',
            fallbackPeer: '#7dd3fc',
        },
        viz: {
            /** Trigger threshold line and trigger-mode amber accent on oscilloscopes. */
            scopeTrigger: palette.amber350,
            /** Complementary tints for additional overlaid scope lanes (stereo R / poly). */
            scopeLanes: [
                palette.apricot400,
                palette.mauve400,
                palette.sky350,
                palette.coral400,
                palette.frost400,
                palette.gold350,
            ] as const,
            /** Per-section node colors in the inline EQ panel, indexed by band. */
            eqBands: [
                '#f0a04b',
                '#5fb3f0',
                '#d47fd8',
                '#9fd94f',
                '#f06a6a',
                '#e8d26a',
                '#6ae0c8',
                '#b49cf5',
            ] as const,
            /**
             * One hue per voice for pianoroll `color: 'rainbow'`: alike in
             * lightness and chroma so no voice stands out over the dark ground.
             */
            pianorollRainbow: [
                'oklch(0.80 0.12 175)',
                'oklch(0.76 0.13 245)',
                'oklch(0.74 0.15 305)',
                'oklch(0.72 0.16 20)',
                'oklch(0.85 0.13 88)',
                'oklch(0.78 0.14 140)',
            ] as const,
            meter: {
                track: palette.gray875,
                low: palette.green400,
                mid: palette.amber400,
                hot: palette.red400,
                peak: palette.gray150,
                /** Shades of `hot` for clipping bars (45% black, 20% black, 55% white). */
                clipLow: '#7b2f35',
                clipMid: '#b3444e',
                clipPeak: '#f1b3b8',
            },
            /** Subtle frame and graticule strokes for inline video previews. */
            previewBorder: 'rgba(255, 255, 255, 0.15)',
            previewGraticule: 'rgba(255, 255, 255, 0.18)',
            /** Trace-tool preview stroke and XY beam colors. */
            traceOverlay: '#ff5ab4',
            traceBeam: '#5aff8c',
        },
    },
    font: {
        mono: "'Fira Code', 'SF Mono', 'Monaco', 'Inconsolata', monospace",
    },
} as const;

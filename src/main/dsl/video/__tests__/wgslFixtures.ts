import type {
    VideoGraph,
    VideoNode,
    VideoPass,
} from '../../../../shared/video/videoGraph';

/** Identity transform: the ramp compiles to the bare frame coordinate. */
export const rampInputs = {
    zoom: { kind: 'const', value: 1 },
    rotate: { kind: 'const', value: 0 },
    shiftX: { kind: 'const', value: 0 },
    shiftY: { kind: 'const', value: 0 },
} as const;

/** A patch showing `output`, one of `nodes`. */
export const showing = (
    nodes: VideoNode[],
    output: string,
    patch: Partial<VideoGraph> = {},
): VideoGraph => ({
    tracks: [
        {
            key: 'pic',
            pass: {
                delays: [],
                label: 'track pic',
                nodes,
                output: { kind: 'node', id: output },
            },
            picture: 0,
            signals: {},
        },
    ],
    drawOrder: [0],
    main: { pass: null },
    delays: null,
    previews: [],
    histories: [],
    playheads: [],
    sounds: [],
    sampledSourceCount: 0,
    scopes: [],
    sources: [],
    uniforms: [],
    ...patch,
});

/** `graph` with its one track's pass changed by `patch`. */
export const withPass = (
    graph: VideoGraph,
    patch: Partial<VideoPass>,
): VideoGraph => ({
    ...graph,
    tracks: graph.tracks.map(({ pass, ...track }) => ({
        ...track,
        pass: { ...pass, ...patch },
    })),
});

export const stripes = showing(
    [
        { id: 'x', kind: 'ramp', inputs: rampInputs },
        {
            id: 'wave',
            kind: 'osc',
            inputs: {
                input: { kind: 'node', id: 'x' },
                freq: { kind: 'uniform', slot: 0 },
                phase: { kind: 'time' },
                offset: { kind: 'const', value: 0 },
            },
            params: { shape: 'triangle' },
        },
        {
            id: 'rgb',
            kind: 'solid',
            inputs: {
                r: { kind: 'node', id: 'wave' },
                g: { kind: 'const', value: 0.5 },
                b: { kind: 'const', value: 1 },
                a: { kind: 'const', value: 1 },
            },
        },
    ],
    'rgb',
    { uniforms: [{ kind: 'control', slot: 0, moduleId: 'knob', value: 3 }] },
);

export const slots = (n: number) =>
    Array.from({ length: n }, (_, slot) => ({
        kind: 'control' as const,
        slot,
        moduleId: `knob${slot}`,
        value: 0,
    }));

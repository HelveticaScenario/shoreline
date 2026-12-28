import { describe, expect, it } from 'vitest';
import type {
    VideoGraph,
    VideoNode,
} from '../../../../shared/video/videoGraph';
import { compileVideoGraph } from '../wgslCompiler';
import { rampInputs, showing, slots, stripes } from './wgslFixtures';

const screenOf = (graph: VideoGraph) => compileVideoGraph(graph).screen!;

describe('compileVideoGraph', () => {
    it('emits one fused fragment shader for the whole pass', () => {
        expect(screenOf(stripes).wgsl).toMatchInlineSnapshot(`
          "struct Uniforms {
              time: f32,
              resolution: vec2f,
              slots: array<vec4f, 1>,
          }

          @group(0) @binding(0) var<uniform> u: Uniforms;
          @group(0) @binding(1) var tex_sampler: sampler;

          fn video_transform(uv: vec2f, zoom: f32, rotate: f32, shift: vec2f) -> vec2f {
              let aspect = vec2f(u.resolution.x / u.resolution.y, 1.0);
              let z = select(-1.0, 1.0, zoom >= 0.0) * max(abs(zoom), 0.00001);
              let p = (uv - vec2f(0.5) - shift) * aspect / z;
              let a = rotate * 6.28318530718;
              let c = cos(a);
              let s = sin(a);
              return vec2f(c * p.x - s * p.y, s * p.x + c * p.y) / aspect + vec2f(0.5);
          }

          fn ramp_radius(q: vec2f) -> f32 {
              return length((q - vec2f(0.5)) * vec2f(u.resolution.x / u.resolution.y, 1.0));
          }

          fn ramp_angle(q: vec2f) -> f32 {
              let p = (q - vec2f(0.5)) * vec2f(u.resolution.x / u.resolution.y, 1.0);
              return atan2(p.y, p.x) / 6.28318530718 + 0.5;
          }

          fn video_luma(c: vec4f) -> f32 {
              return dot(c.rgb, vec3f(0.299, 0.587, 0.114));
          }

          fn osc_triangle(p: f32) -> f32 {
              return abs(2.0 * p - 1.0);
          }

          fn osc_triangle_split(x: f32, spread: f32) -> vec4f {
              return vec4f(osc_triangle(fract(x - spread)), osc_triangle(fract(x)), osc_triangle(fract(x + spread)), 1.0);
          }

          fn video_display(c: vec4f) -> vec4f {
              let clipped = clamp(c, vec4f(0.0), vec4f(1.0));
              return vec4f(clipped.rgb * clipped.a, 1.0);
          }

          @vertex
          fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
              let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
              return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
          }

          @fragment
          fn fs(@builtin(position) frag: vec4f) -> @location(0) vec4f {
              let uv = vec2f(frag.x / u.resolution.x, 1.0 - frag.y / u.resolution.y);
              let v0: vec4f = vec4f(vec3f(uv.x), 1.0);
              let v1: vec4f = vec4f(vec3f(osc_triangle(fract(video_luma(v0) * u.slots[0][0] + u.time))), 1.0);
              let v2: vec4f = vec4f(video_luma(v1), 0.5, 1.0, 1.0);
              return video_display(v2);
          }
          "
        `);
    });

    /** Scopes whose oscillator frequencies read the patch's `used` slots, in order. */
    const reading = (used: number[], count: number) =>
        showing(
            [
                { id: 'x', kind: 'ramp', inputs: rampInputs },
                ...used.map((slot, i): VideoNode => ({
                    id: `w${i}`,
                    kind: 'osc',
                    inputs: {
                        input: {
                            kind: 'node',
                            id: i === 0 ? 'x' : `w${i - 1}`,
                        },
                        freq: { kind: 'uniform', slot },
                        phase: { kind: 'const', value: 0 },
                        offset: { kind: 'const', value: 0 },
                    },
                })),
            ],
            `w${used.length - 1}`,
            { uniforms: slots(count) },
        );

    it('numbers its slots by first use and says which of the patch each reads', () => {
        const { slots: read, wgsl } = screenOf(reading([6, 2, 6], 9));
        expect(read).toEqual([6, 2]);
        expect(wgsl).toContain('slots: array<vec4f, 1>');
        expect(wgsl).toContain('video_luma(v0) * u.slots[0][0]');
        expect(wgsl).toContain('video_luma(v1) * u.slots[0][1]');
        expect(wgsl).toContain('video_luma(v2) * u.slots[0][0]');
    });

    it('addresses slots by vec4 row and component', () => {
        const { wgsl } = screenOf(reading([0, 1, 2, 3, 4, 5, 6], 7));
        expect(wgsl).toContain('slots: array<vec4f, 2>');
        expect(wgsl).toContain('video_luma(v6) * u.slots[1][2]');
    });

    it('writes the same shader wherever the patch keeps its slots', () => {
        expect(screenOf(reading([5, 3], 6)).wgsl).toBe(
            screenOf(reading([0, 1], 2)).wgsl,
        );
    });

    it('formats integer constants as WGSL floats', () => {
        expect(screenOf(stripes).wgsl).toContain(
            'vec4f(video_luma(v1), 0.5, 1.0, 1.0)',
        );
    });

    it('reads a node as its luma where a number is wanted, and whole where a color is', () => {
        const { wgsl } = screenOf(stripes);
        expect(wgsl).toContain('fn video_luma(c: vec4f) -> f32');
        expect(wgsl).toContain(
            'let v1: vec4f = vec4f(vec3f(osc_triangle(fract(video_luma(v0)',
        );
        expect(wgsl).toContain('return video_display(v2);');
    });

    it('gives a number to a color input as an opaque gray', () => {
        const graph = {
            ...stripes,
            screen: {
                ...stripes.screen!,
                nodes: [],
                output: { kind: 'const', value: 0.25 } as const,
            },
        };
        expect(screenOf(graph).wgsl).toContain(
            'return video_display(vec4f(vec3f(0.25), 1.0));',
        );
    });

    it('shows the output laid over black by its alpha', () => {
        const { wgsl } = screenOf(stripes);
        expect(wgsl).toContain('return vec4f(clipped.rgb * clipped.a, 1.0);');
        expect(wgsl).toContain('return video_display(v2);');
    });

    it.each([
        [
            'unknown module',
            { nodes: [{ id: 'a', kind: 'nope', inputs: {} }], output: 'a' },
            /unknown video module/,
        ],
        [
            'missing input',
            { nodes: [{ id: 'a', kind: 'osc', inputs: {} }], output: 'a' },
            /missing input "input"/,
        ],
        [
            'forward reference',
            {
                nodes: [
                    {
                        id: 'o',
                        kind: 'hue',
                        inputs: {
                            input: { kind: 'node', id: 'later' },
                            amount: { kind: 'const', value: 0 },
                        },
                    },
                    { id: 'later', kind: 'ramp', inputs: rampInputs },
                ],
                output: 'o',
            },
            /unknown or forward node "later"/,
        ],
        [
            'bad param',
            {
                nodes: [
                    {
                        id: 'x',
                        kind: 'ramp',
                        inputs: rampInputs,
                        params: { axis: 'z' },
                    },
                ],
                output: 'x',
            },
            /param "axis" must be one of/,
        ],
        [
            'output that is not a node',
            {
                nodes: [{ id: 'x', kind: 'ramp', inputs: rampInputs }],
                output: 'y',
            },
            /unknown or forward node "y"/,
        ],
        [
            'slot out of range',
            {
                nodes: [
                    { id: 'x', kind: 'ramp', inputs: rampInputs },
                    {
                        id: 'w',
                        kind: 'osc',
                        inputs: {
                            input: { kind: 'node', id: 'x' },
                            freq: { kind: 'uniform', slot: 3 },
                            phase: { kind: 'const', value: 0 },
                            offset: { kind: 'const', value: 0 },
                        },
                    },
                ],
                output: 'w',
            },
            /slot 3 is out of range/,
        ],
        [
            'non-finite constant',
            {
                nodes: [
                    { id: 'x', kind: 'ramp', inputs: rampInputs },
                    {
                        id: 'w',
                        kind: 'osc',
                        inputs: {
                            input: { kind: 'node', id: 'x' },
                            freq: { kind: 'const', value: Number.NaN },
                            phase: { kind: 'const', value: 0 },
                            offset: { kind: 'const', value: 0 },
                        },
                    },
                ],
                output: 'w',
            },
            /must be finite/,
        ],
        [
            'constant beyond the f32 range',
            {
                nodes: [
                    { id: 'x', kind: 'ramp', inputs: rampInputs },
                    {
                        id: 'w',
                        kind: 'osc',
                        inputs: {
                            input: { kind: 'node', id: 'x' },
                            freq: { kind: 'const', value: 1e39 },
                            phase: { kind: 'const', value: 0 },
                            offset: { kind: 'const', value: 0 },
                        },
                    },
                ],
                output: 'w',
            },
            /within the f32 range/,
        ],
    ])('rejects %s', (_name, { nodes, output }, message) => {
        expect(() =>
            compileVideoGraph(showing(nodes as VideoNode[], output)),
        ).toThrow(message);
    });
});

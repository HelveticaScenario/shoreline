import type {
    VideoInputKind,
    VideoResource,
} from '../../../../shared/video/videoGraph';

export interface VideoParamSpec {
    values: readonly string[];
    default: string;
}

/** Where the shader finds a node's resource. */
export interface BoundResource {
    /** WGSL name of the texture that holds it. */
    texture: string;
    /** The node's row, when the texture is the audio history. */
    row: number;
}

export interface VideoModuleDef {
    inputs: Record<string, VideoInputKind>;
    /** The kind of texture a node reads, which its `resource` names. */
    resource?: VideoResource['kind'];
    /**
     * Inputs evaluated at coordinates the module chooses rather than at the
     * pixel being drawn. `emit` receives such an input as the name of a
     * function from coordinates to the input's value, and calls it with the
     * coordinates to sample: `${args.input}(uv + offset)`. A warped input is
     * always `rgba`.
     */
    warped?: readonly string[];
    /**
     * What `emit` returns: an RGBA `vec4f`, or for `gray` an `f32` that is
     * shown as an opaque gray of that level.
     */
    output: 'rgba' | 'gray';
    /** Enumerated options; none when absent. */
    params?: Record<string, VideoParamSpec>;
    /**
     * WGSL function declarations the expression calls, one per entry. A
     * declaration shared by several modules is emitted once, so equal text
     * means the same function and distinct functions need distinct names.
     * A function of the resolved params picks the declarations those options
     * need.
     */
    helpers?:
        | readonly string[]
        | ((params: Record<string, string>) => readonly string[]);
    /**
     * WGSL expression for the module's value. `args` holds one WGSL
     * expression per input, `params` the resolved option per param, and
     * `resource` where the node's texture is bound, for modules that read one.
     */
    emit(
        args: Record<string, string>,
        params: Record<string, string>,
        resource: BoundResource,
    ): string;
}

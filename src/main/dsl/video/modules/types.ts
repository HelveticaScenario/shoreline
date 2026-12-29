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
    /*
     * The rest says what the module does with colors that are scaled by their
     * alpha (see `scaledColors.ts`). Unless it says otherwise, the alpha is taken
     * out of each, and the color it makes of them is scaled by its own. Colors that
     * it only moves (`warped`) stay as they are.
     */
    /**
     * Set where the module adds colors up or picks between them, which it does
     * with scaled colors as they are, so that each counts by its alpha. A color that
     * is not scaled is scaled first, unless a numbered picture is among the others.
     */
    combines?: boolean;
    /**
     * Set where the module can darken the color it draws: one that is drawn from a
     * numbered picture then covers less too, by as much as it lost of its light. So a
     * trail that a loop darkens ends in nothing rather than in black.
     */
    fades?: boolean;
    /**
     * Set where any scaled color covers less as the module darkens it, whatever it is
     * drawn from. Names the module whose form it has, for its function in the shader.
     */
    fadesAs?: string;
    /**
     * The helpers and the expression that replace the module's own where the
     * color it gives is scaled. Every color it is given is then scaled.
     */
    scaled?: {
        helpers: readonly string[];
        emit(args: Record<string, string>, resource: BoundResource): string;
        /** The input that is laid over the others, by the color the screen shows of it. */
        top?: string;
    };
}

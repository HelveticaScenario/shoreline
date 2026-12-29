/**
 * Float offsets into the shader's uniform buffer: `time`, then `resolution`
 * (a vec2), then the slot array that control-bound inputs read.
 */
export const UNIFORM_TIME_OFFSET = 0;
export const UNIFORM_RESOLUTION_OFFSET = 2;
export const UNIFORM_SLOTS_OFFSET = 4;

/**
 * Bindings of a pass's shader: the uniform buffer is 0, then the sampler that
 * holds a texture's border color beyond it, the sampler that repeats the texture
 * there, and one texture per resource the pass reads.
 */
export const SAMPLER_BINDING = 1;
export const REPEAT_SAMPLER_BINDING = 2;
export const FIRST_TEXTURE_BINDING = 3;

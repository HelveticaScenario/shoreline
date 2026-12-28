/// <reference types="@webgpu/types" />
import { create, globals } from 'webgpu';
import type { CompiledVideoShader } from '../../../../shared/video/videoGraph';
import { PipelineCache } from '../../../../renderer/video/PipelineCache';
import { requestVideoDevice } from '../../../../renderer/video/videoDevice';
import { VideoProgram } from '../../../../renderer/video/VideoProgram';

Object.assign(globalThis, globals);

/** Held for the life of the process: Dawn tears down its devices with it. */
const dawn = create([]);
let device: Promise<GPUDevice> | undefined;

/**
 * One Dawn device shared by every test, the WebGPU implementation Electron
 * uses. Headless Linux needs a software Vulkan driver such as Mesa's lavapipe.
 */
export function gpuDevice(): Promise<GPUDevice> {
    device ??= (async () => {
        const adapter = await dawn.requestAdapter();
        if (!adapter)
            throw new Error('no WebGPU adapter: install a Vulkan driver');
        const created = await requestVideoDevice(adapter);
        void created.lost.then(() => {
            device = undefined;
        });
        return created;
    })();
    return device;
}

/**
 * The errors WebGPU reports building `compiled` the way the renderer does:
 * why it rejected each pass or, when it rejected none, any validation, internal
 * or out-of-memory error from the bind group layouts and the uniform buffer.
 * Empty when the renderer would accept every pass.
 */
export async function shaderErrors(
    compiled: CompiledVideoShader,
): Promise<string[]> {
    const gpu = await gpuDevice();
    const scopes: GPUErrorFilter[] = [
        'validation',
        'internal',
        'out-of-memory',
    ];
    for (const filter of scopes) gpu.pushErrorScope(filter);
    const { errors } = await VideoProgram.build(
        gpu,
        new PipelineCache(gpu),
        'bgra8unorm',
        compiled,
    );
    const scoped = [];
    for (let k = scopes.length; k > 0; k--) {
        const error = await gpu.popErrorScope();
        if (error) scoped.push(error.message);
    }
    return errors.length > 0 ? [...errors] : scoped;
}

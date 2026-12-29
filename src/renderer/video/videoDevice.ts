/// <reference types="@webgpu/types" />
import { MAX_FRAME_DELAYS } from '../../shared/video/videoGraph';

/**
 * Bytes per pixel a pass writes when it stores as many frame delays as it can:
 * each is a half-float color of 8 bytes, and its picture takes 8 more, padding
 * included. The default limit is 32, which holds only three delays.
 */
const COLOR_BYTES_PER_SAMPLE = 8 + MAX_FRAME_DELAYS * 8;

/** A device with the limits the video shaders need, as far as `adapter` allows. */
export function requestVideoDevice(adapter: GPUAdapter): Promise<GPUDevice> {
    return adapter.requestDevice({
        requiredLimits: {
            maxColorAttachmentBytesPerSample: Math.min(
                adapter.limits.maxColorAttachmentBytesPerSample,
                COLOR_BYTES_PER_SAMPLE,
            ),
        },
    });
}

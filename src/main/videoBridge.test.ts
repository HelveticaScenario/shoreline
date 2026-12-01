import { describe, expect, it, vi } from 'vitest';
import type { CompiledVideoShader } from '../shared/video/videoGraph';

const shader = { hasOutput: true } as CompiledVideoShader;

async function freshBridge() {
    vi.resetModules();
    return await import('./videoBridge');
}

describe('isLiveVideoUpdate', () => {
    it('accepts CV updates only for the shader currently live on the engine', async () => {
        const bridge = await freshBridge();
        bridge.updateVideoShader(shader, 1);
        expect(bridge.isLiveVideoUpdate(1, 0)).toBe(false);
        expect(bridge.isLiveVideoUpdate(1, 1)).toBe(true);

        // A quantized update is queued; the older shader stays live until the engine applies update 2.
        bridge.updateVideoShader(shader, 2);
        expect(bridge.isLiveVideoUpdate(1, 1)).toBe(true);
        expect(bridge.isLiveVideoUpdate(2, 1)).toBe(false);

        // Once the engine applies update 2, stale update 1 frames are dropped.
        expect(bridge.isLiveVideoUpdate(1, 2)).toBe(false);
        expect(bridge.isLiveVideoUpdate(2, 2)).toBe(true);
    });

    it('drops CV updates once a null shader replaces the live one', async () => {
        const bridge = await freshBridge();
        bridge.updateVideoShader(shader, 1);
        expect(bridge.isLiveVideoUpdate(1, 1)).toBe(true);

        bridge.updateVideoShader(null, 2);
        expect(bridge.isLiveVideoUpdate(1, 2)).toBe(false);
    });

    it('tracks the latest shader when engine update numbering restarts', async () => {
        const bridge = await freshBridge();
        bridge.updateVideoShader(shader, 5);
        expect(bridge.isLiveVideoUpdate(5, 5)).toBe(true);

        bridge.updateVideoShader(shader, 6);
        // Engine restarted with applied < lastApplied.
        expect(bridge.isLiveVideoUpdate(5, 1)).toBe(false);
        expect(bridge.isLiveVideoUpdate(6, 1)).toBe(true);
    });
});

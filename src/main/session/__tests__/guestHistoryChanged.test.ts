import { describe, expect, it, vi } from 'vitest';
import {
    handleGuestHostMessage,
    type GuestMessageContext,
} from '../guestControlHandler';
import { ControlMessageSchema } from '../protocolSchemas';

function guest() {
    const onHistoryChanged = vi.fn();
    const ctx = {
        bridge: { onHistoryChanged },
        disposed: false,
        status: 'connected',
    } as unknown as GuestMessageContext;
    return { ctx, onHistoryChanged };
}

describe('a host’s history change on a guest', () => {
    it('reaches the bridge by the file’s normalized path', () => {
        const { ctx, onHistoryChanged } = guest();
        handleGuestHostMessage(
            ctx,
            ControlMessageSchema.parse({
                path: 'songs\\a.sl',
                type: 'historyChanged',
            }),
        );
        expect(onHistoryChanged).toHaveBeenCalledWith('songs/a.sl');
    });

    it('ignores a path that leaves the workspace', () => {
        const { ctx, onHistoryChanged } = guest();
        handleGuestHostMessage(ctx, {
            path: '../outside.sl',
            type: 'historyChanged',
        });
        expect(onHistoryChanged).not.toHaveBeenCalled();
    });
});

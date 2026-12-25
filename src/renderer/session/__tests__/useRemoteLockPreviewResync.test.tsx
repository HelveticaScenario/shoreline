// @vitest-environment jsdom

import { expect, test, vi } from 'vitest';
import { mount } from '../../__tests__/mount';
import { getSessionBridgeState } from '../sessionBridge';
import { useRemoteLockPreviewResync } from '../useRemoteLockPreviewResync';
import type { YjsModelBinding } from '../yjsModelBinding';

test("panels' previews settle when a peer leaves, not when one joins", () => {
    const settlePanelPreviews = vi.fn();
    const bindingRef = {
        current: { settlePanelPreviews } as unknown as YjsModelBinding,
    };
    const { snapshot } = getSessionBridgeState();
    function Session({ ids }: { ids: string[] }) {
        const peers = ids.map((id) => ({
            color: '#5ec2f2',
            id,
            name: id,
            role: 'guest' as const,
        }));
        useRemoteLockPreviewResync(true, { ...snapshot, peers }, bindingRef);
        return null;
    }
    mount(<Session ids={['ann']} />);
    mount(<Session ids={['ann', 'bob']} />);
    expect(settlePanelPreviews).not.toHaveBeenCalled();
    mount(<Session ids={['bob']} />);
    expect(settlePanelPreviews).toHaveBeenCalledOnce();
});

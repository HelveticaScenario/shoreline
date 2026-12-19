import { useEffect, useEffectEvent } from 'react';
import type { QueuedTrigger } from '@modular/core';
import { getBufferId } from '../app/buffers';
import type { usePatchRunner } from '../app/hooks/usePatchRunner';
import electronAPI from '../electronAPI';
import { registerCommand, unregisterCommand } from '../keybindings/commands';
import { activeSessionBufferPath } from '../session/sessionBridge';
import type { EditorBuffer } from '../types/editor';
import { getErrorMessage } from '../utils/errorUtils';
import {
    type AuditionHandlers,
    type AuditionTarget,
    registerAuditionHandlers,
} from './auditionActions';

type Runner = ReturnType<typeof usePatchRunner>;

/**
 * Auditions history nodes and returns to the buffer, for the History panel,
 * its preview, the transport chip and the command palette. Solo, a run
 * plays here; in a session it goes to the host like any run, so every peer
 * hears it.
 */
export function useAuditionActions({
    runner,
    buffers,
    activeBufferId,
}: {
    runner: Pick<
        Runner,
        'executeLocal' | 'liveText' | 'run' | 'runningBufferId' | 'tracked'
    >;
    buffers: readonly EditorBuffer[];
    activeBufferId: string | undefined;
}): void {
    const audition = async (
        { filePath, label, nodeId }: AuditionTarget,
        trigger: QueuedTrigger,
    ) => {
        const relPath = activeSessionBufferPath(filePath);
        if (relPath) {
            await electronAPI.session
                .playbackRun(relPath, trigger, undefined, {
                    kind: 'node',
                    label,
                    nodeId,
                })
                .catch((err: unknown) => {
                    throw new Error(
                        `Couldn't play ${label}: ${getErrorMessage(err, 'the host refused it')}`,
                    );
                });
            return;
        }
        const code = await electronAPI.history.source(filePath, nodeId);
        if (code === null) {
            throw new Error(`Couldn't play ${label}: it is gone from history`);
        }
        const buffer = buffers.find(
            (b) => b.kind === 'file' && b.filePath === filePath,
        );
        await runner.executeLocal({
            audition: { label, nodeId },
            bufferId: filePath,
            code,
            filePath,
            sourceId: buffer?.id ?? filePath,
            trigger,
        });
    };

    const back = async (trigger: QueuedTrigger) => {
        const relPath = activeSessionBufferPath(
            runner.runningBufferId ?? activeBufferId,
        );
        if (relPath) {
            await electronAPI.session.playbackRun(relPath, trigger, undefined, {
                kind: 'return',
            });
            return;
        }
        const point = await electronAPI.audition.returnPoint();
        const buffer = point && buffers.find((b) => b.id === point.sourceId);
        if (!point || !buffer) {
            await runner.run(trigger);
            return;
        }
        const bufferId = getBufferId(buffer);
        await runner.executeLocal({
            bufferId,
            code: point.source,
            editorSource: runner.liveText(bufferId),
            filePath: buffer.kind === 'file' ? buffer.filePath : undefined,
            sourceId: buffer.id,
            trigger,
        });
    };

    const onAudition = useEffectEvent(
        (target: AuditionTarget, trigger: QueuedTrigger) =>
            void runner.tracked(() => audition(target, trigger)),
    );
    const onBack = useEffectEvent(
        (trigger: QueuedTrigger) => void runner.tracked(() => back(trigger)),
    );

    useEffect(() => {
        const stable: AuditionHandlers = {
            audition: (target, trigger) => onAudition(target, trigger),
            back: (trigger) => onBack(trigger),
        };
        const unregister = registerAuditionHandlers(stable);
        registerCommand(
            'shoreline.auditionBack',
            () => stable.back('NextBar'),
            {
                category: 'Patch',
                label: 'Back to Buffer',
            },
        );
        return () => {
            unregister();
            unregisterCommand('shoreline.auditionBack');
        };
    }, []);
}

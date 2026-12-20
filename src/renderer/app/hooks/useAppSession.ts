import { useEffect, useEffectEvent, useState } from 'react';
import type { CodeStyle } from '@shoreline/lang';
import electronAPI from '../../electronAPI';
import {
    isInMultiplayerSession,
    toSessionBufferPath,
} from '../../session/sessionBridge';
import { useSession } from '../../session/useSession';
import type { EditorBuffer } from '../../types/editor';
import { applyRemoteControl } from '../remoteControlApply';
import { RemotePlaybackQueue } from '../remotePlaybackQueue';
import { updateTransport } from '../transportStore';
import type { useEditorBuffers } from './useEditorBuffers';
import type { useFileActions } from './useFileActions';
import type { PanelControllers } from './usePanelControllers';
import type { PatchErrors } from './usePatchErrors';
import type { usePatchRunner } from './usePatchRunner';

const setLink = (enabled: boolean) => {
    void electronAPI.synthesizer.enableLink(enabled);
    // The transport is only polled while playing, so show the change now.
    updateTransport((prev) => ({
        ...prev,
        linkEnabled: enabled,
        linkPeers: enabled ? prev.linkPeers : 0,
    }));
};

/**
 * The app's live session: peers' buffers, saves, renames, control edits
 * and playback reach the editor and the patch, joining settles dirty files
 * first, and Link stays off while in a session.
 */
export function useAppSession({
    activeBufferId,
    buffers,
    codeStyle,
    controllers: { eqController, keyframesController, mixer },
    errors,
    fileActions,
    files,
    patch,
    workspaceRoot,
}: {
    activeBufferId: string | undefined;
    buffers: EditorBuffer[];
    codeStyle: CodeStyle;
    controllers: PanelControllers;
    errors: PatchErrors;
    fileActions: ReturnType<typeof useFileActions>;
    files: ReturnType<typeof useEditorBuffers>;
    patch: ReturnType<typeof usePatchRunner>;
    workspaceRoot: string | null;
}) {
    const { patchUi } = patch;
    const [remotePlayback] = useState(() => new RemotePlaybackQueue());
    type PlaybackCommand = Parameters<typeof patch.applySessionPlayback>[0];
    const applyRemotePlayback = useEffectEvent((command: PlaybackCommand) => {
        if (isInMultiplayerSession()) {
            patch.applySessionPlayback(command);
        }
    });
    const session = useSession({
        activeBufferId,
        buffers,
        running: patch.running,
        onError: errors.show,
        onGuestSessionEnter: () => {
            remotePlayback.reset();
            files.enterGuestSession();
        },
        onGuestSessionLeave: () => {
            remotePlayback.reset();
            files.leaveGuestSession();
            void patch.stopLocal();
        },
        onRemoteBufferClosed: (bufferId) => {
            files.closeRemoteBuffer(bufferId);
        },
        onRemoteFileOpened: (absPath, content, savedContent, activate) => {
            files.openRemoteFile(absPath, content, savedContent, activate);
        },
        onRemoteUntitledOpened: (id, content, activate) => {
            files.openRemoteUntitled(id, content, activate);
        },
        onRemoteControlApply: (event) =>
            applyRemoteControl(event, {
                codeStyle,
                eq: eqController,
                keyframes: keyframesController,
                mixer,
                patchUi,
                setButtonValue: patch.setButtonValue,
                setModuleParam: electronAPI.synthesizer.setModuleParam,
                setSliderValue: patch.setSliderValue,
                shownBufferId: patch.shownBufferId,
            }),
        onRemoteFileSaved: (absPath, content) => {
            files.markRemoteFileSaved(absPath, content);
        },
        onRemotePathDeleted: (absPath) => {
            files.applyRemotePathDeleted(absPath);
        },
        onRemotePathRenamed: (oldAbsPath, newAbsPath) => {
            patch.renameRunningBuffer(oldAbsPath, newAbsPath);
            files.applyRemotePathRenamed(oldAbsPath, newAbsPath);
        },
        onRemotePlayback: (command) => {
            remotePlayback.push(
                () => openForPlayback(command),
                () => applyRemotePlayback(command),
            );
        },
        workspaceRoot,
    });
    const openForPlayback = useEffectEvent((command: PlaybackCommand) =>
        command.kind === 'run' &&
        (!activeBufferId || toSessionBufferPath(activeBufferId) === null)
            ? session.openSessionPath(command.bufferPath, true)
            : null,
    );
    const joinSession = async (options: Parameters<typeof session.join>[0]) => {
        if (!(await fileActions.settleDirtyFiles())) {
            return null;
        }
        return session.join(options);
    };
    const inSession = session.snapshot.status !== 'disconnected';
    useEffect(() => {
        if (!inSession) {
            return;
        }
        void electronAPI.synthesizer.enableLink(false);
        updateTransport((prev) =>
            prev.linkEnabled || prev.linkPeers > 0 || prev.linkPendingStart
                ? {
                      ...prev,
                      linkEnabled: false,
                      linkPeers: 0,
                      linkPendingStart: false,
                  }
                : prev,
        );
    }, [inSession]);
    /** Turns Link on or off, which a session keeps off. */
    const toggleLink = (enabled: boolean) => {
        if (!inSession) {
            setLink(enabled);
        }
    };
    return { inSession, joinSession, session, toggleLink };
}

import { dialog } from 'electron';
import type { FileTreeEntry } from '../shared/ipcTypes';

function fileTreeHasPath(
    entries: readonly FileTreeEntry[],
    targetRel: string,
): boolean {
    const normalized = targetRel.replace(/\\/g, '/').replace(/^\/+/, '');
    for (const entry of entries) {
        if (entry.path === normalized) {
            return true;
        }
        if (entry.children && fileTreeHasPath(entry.children, normalized)) {
            return true;
        }
    }
    return false;
}

/**
 * Whether a guest's save may go to the workspace-relative `rel`: true unless
 * the host's tree already holds it and the guest declines to replace it.
 */
export async function confirmHostOverwrite(
    hostTree: readonly FileTreeEntry[],
    rel: string,
): Promise<boolean> {
    if (!fileTreeHasPath(hostTree, rel)) {
        return true;
    }
    const confirm = await dialog.showMessageBox({
        buttons: ['Replace', 'Cancel'],
        cancelId: 1,
        defaultId: 1,
        detail: `${rel} already exists in the host workspace.`,
        message: 'Replace existing file on host?',
        type: 'warning',
    });
    return confirm.response === 0;
}

/** How Electron opens the message of every error a main process handler throws. */
const IPC_ERROR_PREFIX =
    /^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/;

/**
 * Rejects with the message the main process handler threw, for the catch of
 * an `ipcRenderer.invoke`: users read it as it is.
 */
export function rethrowInvokeError(error: unknown): never {
    throw new Error(
        (error instanceof Error ? error.message : String(error)).replace(
            IPC_ERROR_PREFIX,
            '',
        ),
        { cause: error },
    );
}

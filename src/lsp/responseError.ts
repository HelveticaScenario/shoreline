import { LSPErrorCodes, ResponseError } from 'vscode-languageserver-protocol';

/** Whether `error` answers a request with one of `codes`. */
export function hasCode(
    error: unknown,
    ...codes: number[]
): error is ResponseError {
    return error instanceof ResponseError && codes.includes(error.code);
}

/** Whether `error` says that the type checker is not ready. */
export function isNotReady(error: unknown): boolean {
    return hasCode(error, LSPErrorCodes.ServerCancelled);
}

/** The error of a request that `signal` stopped. */
export function stopped({ reason }: AbortSignal): ResponseError {
    return reason?.name === 'TimeoutError'
        ? new ResponseError(
              LSPErrorCodes.ServerCancelled,
              'The type checker took too long',
          )
        : new ResponseError(
              LSPErrorCodes.RequestCancelled,
              'Request cancelled',
          );
}

/** Settles as `promise` does, or rejects as soon as `signal` aborts. */
export function untilAborted<T>(
    promise: Promise<T>,
    signal: AbortSignal | undefined,
): Promise<T> {
    if (!signal) {
        return promise;
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(stopped(signal));
        promise
            .then(resolve, reject)
            .finally(() => signal.removeEventListener('abort', onAbort));
        if (signal.aborted) {
            onAbort();
        } else {
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
}

/** A result that callers wait for. Nothing need be waiting when it fails. */
export function pendingResult<T = void>(): PromiseWithResolvers<T> {
    const result = Promise.withResolvers<T>();
    result.promise.catch(() => {});
    return result;
}

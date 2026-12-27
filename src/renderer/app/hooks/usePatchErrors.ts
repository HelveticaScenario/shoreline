import { useState } from 'react';
import type { ValidationError } from '@modular/core';
import type { DSLExecuteResult } from '../../../shared/ipcTypes';
import { transformErrorsWithSourceLocations } from '../validationErrorLocations';

/** What the banner offers to do about its message. */
export interface ErrorAction {
    readonly label: string;
    readonly run: () => void;
}

export interface PatchErrors {
    error: string | null;
    action: ErrorAction | null;
    validationErrors: ValidationError[] | null;
    /** Show an error message, keeping any validation errors listed. */
    show: (message: string) => void;
    /** Show an error message in place of everything else, and maybe what to
     *  do about it. */
    fail: (message: string, action?: ErrorAction) => void;
    /** Show why a patch run failed, with each validation error at its
     *  source line. */
    showFailure: (result: DSLExecuteResult) => void;
    clear: () => void;
}

const NOTHING = { action: null, error: null, validationErrors: null };

/** The error banner's state: one message, and a failed patch's validation
 *  errors when it has them. */
export function usePatchErrors(): PatchErrors {
    const [state, setState] = useState<{
        action: ErrorAction | null;
        error: string | null;
        validationErrors: ValidationError[] | null;
    }>(NOTHING);

    const show = (message: string) =>
        setState((prev) => ({ ...prev, action: null, error: message }));

    const fail = (message: string, action?: ErrorAction) =>
        setState({
            action: action ?? null,
            error: message,
            validationErrors: null,
        });

    const showFailure = (result: DSLExecuteResult) => {
        if (result.errorMessage) {
            fail(result.errorMessage);
        } else if (result.errors && result.errors.length > 0) {
            setState({
                action: null,
                error:
                    result.errors.map((e) => e.message).join('\n') ||
                    'Failed to apply patch.',
                validationErrors: transformErrorsWithSourceLocations(
                    result.errors.flatMap((e) => e.errors || []),
                    result.sourceLocationMap,
                ),
            });
        }
    };

    const clear = () => setState(NOTHING);

    return { ...state, clear, fail, show, showFailure };
}

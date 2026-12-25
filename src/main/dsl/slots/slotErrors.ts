import type { ValidationError } from '@modular/core';

export function validationMessage(error: ValidationError): string {
    return `${error.field}: ${error.message}`;
}

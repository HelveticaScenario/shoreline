import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant =
    | 'primary'
    | 'primary-soft'
    | 'secondary'
    | 'warning'
    | 'danger'
    | 'danger-solid'
    | 'ghost';

export type ButtonSize = 'xs' | 'sm' | 'md';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    variant?: ButtonVariant;
    size?: ButtonSize;
    fullWidth?: boolean;
}

export function Button({
    variant = 'secondary',
    size = 'md',
    fullWidth = false,
    className,
    type = 'button',
    ...rest
}: ButtonProps) {
    const classes = [
        'ui-btn',
        `ui-btn--${variant}`,
        size !== 'md' ? `ui-btn--${size}` : '',
        fullWidth ? 'ui-btn--full' : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');
    return <button type={type} className={classes} {...rest} />;
}

export interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
    tone?: 'ghost' | 'bordered' | 'danger';
    children: ReactNode;
}

export function IconButton({
    tone = 'ghost',
    className,
    type = 'button',
    ...rest
}: IconButtonProps) {
    const classes = [
        'ui-icon-btn',
        tone !== 'ghost' ? `ui-icon-btn--${tone}` : '',
        className ?? '',
    ]
        .filter(Boolean)
        .join(' ');
    return <button type={type} className={classes} {...rest} />;
}

export const suppressBtn = (e: Event) => {
    e.stopPropagation();
    e.preventDefault();
};

export const stopOnly = (e: Event) => {
    e.stopPropagation();
};

export function setText(el: HTMLElement, text: string): void {
    if (el.textContent !== text) {
        el.textContent = text;
    }
}

export function setData(el: HTMLElement, key: string, value: string): void {
    if (el.dataset[key] !== value) {
        el.dataset[key] = value;
    }
}

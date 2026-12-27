import './overflowWidgets.css';

let host: HTMLElement | null = null;

/**
 * Where every editor draws its suggestions, hovers and other floating
 * widgets: on the page's body, clear of what surrounds the editor. A
 * reference card is placed by a transform, which would make the card their
 * frame and clip them to it, and a panel group takes any press on its
 * divider, even through a widget, when the widget is inside the group.
 */
export function overflowWidgetsHost(): HTMLElement {
    if (!host) {
        host = document.createElement('div');
        // Monaco's widget styles apply within a `.monaco-editor`.
        host.className = 'monaco-editor editor-overflow-widgets';
        document.body.append(host);
    }
    return host;
}

/** What the tests of the video mixer read and press. */

import type { ElectronApplication, Page } from 'playwright';

export const strip = (window: Page, key: string) =>
    window.locator(`.video-strip[data-video-key="${key}"]`);

export const button = (window: Page, name: string) =>
    window.getByRole('button', { exact: true, name });

export const editorValue = (window: Page) =>
    window.evaluate(() => window.__TEST_API__!.getEditorValue());

export const fader = (window: Page, name: string) =>
    window.getByRole('slider', { exact: true, name: `${name}: Opacity` });

/** The red, green and blue at the middle of the picture, each 0 or 1. */
export async function colorOf(electronApp: ElectronApplication, window: Page) {
    const box = (await window.locator('canvas.video-backdrop').boundingBox())!;
    const png = await window.screenshot({
        clip: {
            height: 4,
            width: 4,
            x: Math.round(box.x + box.width / 2),
            y: Math.round(box.y + box.height / 2),
        },
    });
    return electronApp.evaluate(({ nativeImage }, base64) => {
        const image = nativeImage.createFromBuffer(
            Buffer.from(base64, 'base64'),
        );
        const [blue, green, red] = image.toBitmap();
        return [red, green, blue].map((level) => Math.round(level / 255));
    }, png.toString('base64'));
}

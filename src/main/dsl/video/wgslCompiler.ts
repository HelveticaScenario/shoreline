import type {
    CompiledVideoShader,
    VideoGraph,
} from '../../../shared/video/videoGraph';
import { compilePass } from './compilePass';
import { scaledColors } from './scaledColors';

/** Compiles each pass of a video graph to a shader of its own. */
export function compileVideoGraph(graph: VideoGraph): CompiledVideoShader {
    const { delays, main, previews, tracks, ...shared } = graph;
    const colors = scaledColors(graph);
    return {
        ...shared,
        delays: delays && compilePass(graph, delays, 'apart', colors),
        main: {
            ...main,
            pass: main.pass && compilePass(graph, main.pass, 'scaled', colors),
        },
        previews: previews.map(({ cv, pass }) => ({
            pass: compilePass(graph, pass, 'apart', colors),
            ...(cv !== undefined && { cv }),
        })),
        tracks: tracks.map(({ pass, ...track }) => ({
            ...track,
            pass: compilePass(graph, pass, 'scaled', colors),
        })),
    };
}

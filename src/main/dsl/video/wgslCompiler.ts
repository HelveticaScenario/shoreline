import type {
    CompiledVideoShader,
    VideoGraph,
} from '../../../shared/video/videoGraph';
import { compilePass } from './compilePass';

/** Compiles each pass of a video graph to a shader of its own. */
export function compileVideoGraph(graph: VideoGraph): CompiledVideoShader {
    const { delays, previews, screen, ...shared } = graph;
    return {
        ...shared,
        delays: delays && compilePass(graph, delays, 'clip'),
        previews: previews.map(({ cv, pass }) => ({
            pass: compilePass(graph, pass, 'clip'),
            ...(cv !== undefined && { cv }),
        })),
        screen: screen && compilePass(graph, screen, 'display'),
    };
}

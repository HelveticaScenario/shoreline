import { z } from 'zod';
import {
    MAX_TEMPO,
    MIN_TEMPO,
    type RemoteCursorState,
    type SemanticControlIntent,
    type SessionControlApplyEvent,
    type TempoControl,
} from '../../shared/sessionTypes';
import {
    VIDEO_BLENDS,
    VIDEO_LEVEL_RANGES,
    VIDEO_LEVELS,
} from '../../shared/video/videoMix';
import { normalizeRelativePath } from './hostWorkspaceFs';

/** Maximum UTF-8 byte size for a single JSON control message (4 MiB). */
export const MAX_CONTROL_MESSAGE_BYTES = 4 * 1024 * 1024;

const RelPosSchema = z
    .array(z.number().int().min(0).max(255))
    .max(512)
    .optional();

const RemoteSelectionRangeSchema = z.object({
    endColumn: z.number().int().min(1),
    endLineNumber: z.number().int().min(1),
    startColumn: z.number().int().min(1),
    startLineNumber: z.number().int().min(1),
});

export const RemoteCursorStateSchema: z.ZodType<RemoteCursorState> = z.object({
    column: z.number().int().min(1),
    filePath: z.string().min(1),
    lineNumber: z.number().int().min(1),
    relPos: RelPosSchema,
    selection: RemoteSelectionRangeSchema.optional(),
    selectionEndRelPos: RelPosSchema,
    selectionStartRelPos: RelPosSchema,
});

const GroupPathSchema = z.array(z.string().max(128)).max(16);
const NonNegIntSchema = z.number().int().min(0).max(10_000);
const AnchorOffsetSchema = z
    .number()
    .int()
    .min(0)
    .max(MAX_CONTROL_MESSAGE_BYTES);

const MixerActionSchema = z.discriminatedUnion('type', [
    z.object({
        fromTrack: z.boolean().optional(),
        type: z.literal('gain'),
        value: z.number().finite().min(0).max(10).nullable(),
    }),
    z.object({
        fromTrack: z.boolean().optional(),
        type: z.literal('pan'),
        value: z.number().finite().min(-5).max(5).nullable(),
    }),
    z.object({
        prop: z.enum(['mute', 'solo']),
        type: z.literal('state'),
        value: z.boolean(),
    }),
    z.object({
        fromTrack: z.boolean().optional(),
        target: z.string().min(1).max(128),
        type: z.literal('send'),
        value: z.number().finite().min(0).max(5),
    }),
    z.object({
        fromTrack: z.boolean().optional(),
        target: z.string().min(1).max(128),
        type: z.literal('removeSend'),
    }),
    z
        .object({
            fromTrack: z.boolean().optional(),
            level: z.enum(VIDEO_LEVELS),
            type: z.literal('video'),
            value: z.number().finite().nullable(),
        })
        .refine(({ level, value }) => {
            const { max, min } = VIDEO_LEVEL_RANGES[level];
            return value === null || (min <= value && value <= max);
        }),
    z.object({
        fromTrack: z.boolean().optional(),
        type: z.literal('blend'),
        value: z.enum(VIDEO_BLENDS).nullable(),
    }),
]);

const CableSignalSchema = z
    .object({
        lane: z.number().int().min(0).max(64).optional(),
        module: z.string().min(1).max(128),
        port: z.string().min(1).max(64),
        type: z.literal('cable'),
    })
    .strict();

const SignalParamAtomSchema = z.union([
    z.number().finite(),
    z.string().max(64),
    z.null(),
    CableSignalSchema,
]);

const PolySignalParamSchema = z.union([
    SignalParamAtomSchema,
    z.array(SignalParamAtomSchema).max(64),
]);

const EqSectionSchema = z
    .object({
        freq: PolySignalParamSchema,
        gain: PolySignalParamSchema.optional(),
        q: PolySignalParamSchema.optional(),
        type: z.string().max(32).optional(),
    })
    .strict();

const EqSectionListSchema = z.array(EqSectionSchema).max(64);

const EqInlineParamsSchema = z
    .object({
        sections: z.union([
            EqSectionListSchema,
            z.array(EqSectionListSchema).max(64),
        ]),
    })
    .strict();

const KeyframeCurveSchema = z.union([
    z.null(),
    SignalParamAtomSchema,
    z.tuple([PolySignalParamSchema]),
    z.tuple([PolySignalParamSchema, PolySignalParamSchema]),
    z.tuple([
        PolySignalParamSchema,
        PolySignalParamSchema,
        PolySignalParamSchema,
        PolySignalParamSchema,
    ]),
]);

const KeyframeEntrySchema = z.union([
    PolySignalParamSchema,
    z
        .tuple([PolySignalParamSchema])
        .or(z.tuple([PolySignalParamSchema, z.number().finite().nullable()]))
        .or(
            z.tuple([
                PolySignalParamSchema,
                z.number().finite().nullable(),
                KeyframeCurveSchema,
            ]),
        ),
]);

const KeyframesInlineParamsSchema = z
    .object({
        keyframes: z.array(KeyframeEntrySchema).max(512),
        wrap: z.boolean().optional(),
    })
    .strict();

const FieldValueSchema = z.object({
    quoted: z.boolean().optional(),
    text: z.string().max(64),
});
const EqFieldSchema = z.enum(['type', 'freq', 'gain', 'q']);

const EqOpSchema = z.discriminatedUnion('kind', [
    z.object({
        field: EqFieldSchema,
        index: NonNegIntSchema,
        kind: z.literal('set'),
        value: FieldValueSchema,
    }),
    z.object({
        fields: z.object({
            freq: FieldValueSchema.optional(),
            gain: FieldValueSchema.optional(),
            q: FieldValueSchema.optional(),
            type: FieldValueSchema.optional(),
        }),
        kind: z.literal('add'),
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('remove'),
    }),
]);

const EqLaneOpSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('split') }),
    z.object({ from: NonNegIntSchema, kind: z.literal('addLane') }),
    z.object({ index: NonNegIntSchema, kind: z.literal('removeLane') }),
]);

const KeyframeStructuralOpSchema = z.discriminatedUnion('kind', [
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('value'),
        lane: NonNegIntSchema,
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('position'),
        position: z.string().max(64),
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('curve'),
        numbers: z.array(z.string().max(64)).max(4).nullable(),
    }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('add'),
        position: z.string().max(64).nullable(),
        value: z.string().max(64),
    }),
    z.object({ index: NonNegIntSchema, kind: z.literal('remove') }),
    z.object({
        index: NonNegIntSchema,
        kind: z.literal('split'),
        lanes: z.number().int().min(2).max(64),
    }),
    z.object({
        entries: z
            .array(
                z.union([
                    z.object({
                        keep: NonNegIntSchema,
                        position: z.string().max(64),
                    }),
                    z.object({
                        keep: z.undefined().optional(),
                        text: z.string().max(256),
                    }),
                ]),
            )
            .max(512),
        kind: z.literal('rewrite'),
    }),
    z.object({ kind: z.literal('wrap'), wrap: z.boolean() }),
]);

const KeyframesOpSchema = z.discriminatedUnion('kind', [
    z.object({
        field: z.enum(['value', 'position']),
        index: NonNegIntSchema,
        kind: z.literal('setLiteral'),
        lane: NonNegIntSchema.optional(),
        text: z.string().max(64),
    }),
    z.object({
        kind: z.literal('structural'),
        op: KeyframeStructuralOpSchema,
    }),
]);

const EqIntentSchema = z.object({
    anchorOffset: AnchorOffsetSchema.optional(),
    anchorRelPos: RelPosSchema,
    bufferPath: z.string().min(1).max(1024),
    kind: z.literal('eq'),
    laneOp: z
        .object({ listCount: NonNegIntSchema, op: EqLaneOpSchema })
        .optional(),
    ops: z.array(EqOpSchema).max(64),
    target: z.object({
        count: NonNegIntSchema,
        list: NonNegIntSchema.nullable(),
        listCount: NonNegIntSchema,
    }),
});

const KeyframesIntentSchema = z.object({
    anchorOffset: AnchorOffsetSchema.optional(),
    anchorRelPos: RelPosSchema,
    bufferPath: z.string().min(1).max(1024),
    expectedCount: NonNegIntSchema,
    kind: z.literal('keyframes'),
    ops: z.array(KeyframesOpSchema).max(64),
});

const TempoControlSchema = z.object({
    bufferPath: z.string().min(1).max(1024),
    kind: z.literal('tempo'),
    value: z.number().min(MIN_TEMPO).max(MAX_TEMPO),
}) satisfies z.ZodType<TempoControl>;

export const SessionControlApplySchema: z.ZodType<SessionControlApplyEvent> =
    z.discriminatedUnion('kind', [
        TempoControlSchema,
        z.object({
            bufferPath: z.string().min(1).max(1024),
            group: GroupPathSchema,
            kind: z.literal('slider'),
            label: z.string().min(1).max(128),
            live: z.boolean().optional(),
            value: z.number().finite(),
        }),
        z.object({
            bufferPath: z.string().min(1).max(1024),
            group: GroupPathSchema,
            kind: z.literal('button'),
            label: z.string().min(1).max(128),
            mode: z.enum(['toggle', 'gate']),
            pressed: z.boolean(),
        }),
        z.object({
            action: MixerActionSchema,
            bufferPath: z.string().min(1).max(1024),
            kind: z.literal('mixer'),
            live: z.boolean().optional(),
            main: z.boolean().optional(),
            trackKey: z.string().min(1).max(128),
        }),
        z
            .object({
                bufferPath: z.string().min(1).max(1024),
                kind: z.literal('inlinePanel'),
                live: z.boolean().optional(),
                panelIndex: NonNegIntSchema,
                panelKind: z.enum(['eq', 'keyframes']),
                params: z.union([
                    EqInlineParamsSchema,
                    KeyframesInlineParamsSchema,
                ]),
                previewIntent: z
                    .union([EqIntentSchema, KeyframesIntentSchema])
                    .optional(),
            })
            .superRefine((val, ctx) => {
                const ok =
                    val.panelKind === 'eq'
                        ? EqInlineParamsSchema.safeParse(val.params).success
                        : KeyframesInlineParamsSchema.safeParse(val.params)
                              .success;
                if (!ok) {
                    ctx.addIssue({
                        code: 'custom',
                        message: `Invalid inlinePanel params for ${val.panelKind}`,
                    });
                }
            }),
    ]);

const ScopeTriggerSourceSchema = z.union([
    z.enum(['L', 'R']),
    z.number().int().min(0).max(64),
    z.tuple([z.number().int().min(0).max(64), z.enum(['L', 'R'])]),
]);

const ScopeConfigPatchSchema = z.object({
    height: z.number().finite().min(32).max(2000).optional(),
    range: z.tuple([z.number().finite(), z.number().finite()]).optional(),
    timebase: z
        .union([z.enum(['beat', 'bar']), z.number().finite().positive()])
        .optional(),
    trigger: z
        .union([
            z.boolean(),
            z.number().finite(),
            z.literal('single'),
            z.tuple([z.literal('single'), z.number().finite()]),
        ])
        .optional(),
    triggerSource: ScopeTriggerSourceSchema.nullable().optional(),
});

export const RpcControlCommitSchema: z.ZodType<SemanticControlIntent> =
    z.discriminatedUnion('kind', [
        TempoControlSchema,
        z.object({
            bufferPath: z.string().min(1).max(1024),
            codeOnly: z.boolean().optional(),
            group: GroupPathSchema,
            kind: z.literal('slider'),
            label: z.string().min(1).max(128),
            value: z.number().finite(),
        }),
        z.object({
            bufferPath: z.string().min(1).max(1024),
            codeOnly: z.boolean().optional(),
            group: GroupPathSchema,
            kind: z.literal('button'),
            label: z.string().min(1).max(128),
            pressed: z.boolean(),
        }),
        z.object({
            bufferPath: z.string().min(1).max(1024),
            collapsed: z.boolean(),
            group: GroupPathSchema,
            kind: z.literal('groupCollapse'),
            label: z.string().min(1).max(128),
        }),
        z.object({
            action: MixerActionSchema,
            bufferPath: z.string().min(1).max(1024),
            codeOnly: z.boolean().optional(),
            kind: z.literal('mixer'),
            main: z.boolean().optional(),
            trackKey: z.string().min(1).max(128),
        }),
        EqIntentSchema,
        KeyframesIntentSchema,
        z.object({
            anchorOffset: AnchorOffsetSchema.optional(),
            anchorRelPos: RelPosSchema,
            bufferPath: z.string().min(1).max(1024),
            kind: z.literal('scope'),
            patch: ScopeConfigPatchSchema,
        }),
    ]);

/** `event` with its buffer path normalized, or null when it fails validation. */
export function sanitizeControlApplyEvent(
    event: SessionControlApplyEvent,
): SessionControlApplyEvent | null {
    try {
        const bufferPath = normalizeRelativePath(event.bufferPath);
        const parsed = SessionControlApplySchema.safeParse({
            ...event,
            bufferPath,
        });
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

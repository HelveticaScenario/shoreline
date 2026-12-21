export interface PatchUpdateDiff {
    readonly addedSlots: readonly string[];
    readonly updatedSlots: readonly string[];
    readonly unchangedSlots: readonly string[];
    readonly removedSlots: readonly string[];
}

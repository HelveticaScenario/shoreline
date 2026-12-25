/// Starts the side a lane gains when its module widens to stereo from the
/// lane's left side, so the new side carries on instead of starting fresh.
/// Runs on the audio thread: an implementation copies into storage it
/// already holds and never allocates. State the sides must not share, such
/// as a random sequence, keeps its own. A hand-written implementation
/// names every field in a destructuring pattern, so a field added later
/// fails to compile until it is copied or kept.
pub trait SeedSide {
    fn seed_side(&mut self, left: &Self);
}

impl SeedSide for f32 {
    fn seed_side(&mut self, left: &Self) {
        *self = *left;
    }
}

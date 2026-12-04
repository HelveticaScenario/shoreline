// `napi-derive` writes type definitions to `NAPI_TYPE_DEF_TMP_FOLDER` as a
// side effect of macro expansion. Telling Cargo about `@napi-rs/cli`'s type
// def env vars ensures `modular_runtime` reruns when `target/napi-rs` is absent
// or relocated, without calling `napi_build::setup()` (which adds cdylib
// linker flags meant only for `crates/modular`).
fn main() {
    println!("cargo::rerun-if-env-changed=NAPI_TYPE_DEF_TMP_FOLDER");
    println!("cargo::rerun-if-env-changed=NAPI_FORCE_BUILD_MODULAR_RUNTIME");
}

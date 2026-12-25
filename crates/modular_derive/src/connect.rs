use proc_macro::TokenStream;
use proc_macro2::{Ident, Span, TokenStream as TokenStream2};
use quote::{quote, quote_spanned};
use syn::spanned::Spanned;
use syn::{Attribute, Data, DeriveInput, Fields, LitStr};

use crate::utils::{
    is_mono_signal_type, is_option_mono_signal_type, is_option_poly_signal_type,
    is_option_signal_type, is_poly_signal_type,
};

/// Parsed `#[default_connection(...)]` attribute data
struct DefaultConnectionAttr {
    module: Ident,
    port: String,
    lane: usize,
}

/// Parse `#[default_connection(module = ..., port = "...", lane = N)]`.
fn parse_default_connection_attr(attr: &Attribute) -> syn::Result<DefaultConnectionAttr> {
    let mut module: Option<Ident> = None;
    let mut port: Option<String> = None;
    let mut lane: Option<usize> = None;

    attr.parse_nested_meta(|meta| {
        if meta.path.is_ident("module") {
            let value: Ident = meta.value()?.parse()?;
            module = Some(value);
            Ok(())
        } else if meta.path.is_ident("port") {
            let value: LitStr = meta.value()?.parse()?;
            port = Some(value.value());
            Ok(())
        } else if meta.path.is_ident("lane") {
            let value: syn::LitInt = meta.value()?.parse()?;
            lane = Some(value.base10_parse()?);
            Ok(())
        } else {
            Err(meta.error("expected `module`, `port` or `lane`"))
        }
    })?;

    let module = module
        .ok_or_else(|| syn::Error::new(attr.span(), "missing `module` in default_connection"))?;
    let port =
        port.ok_or_else(|| syn::Error::new(attr.span(), "missing `port` in default_connection"))?;
    let lane =
        lane.ok_or_else(|| syn::Error::new(attr.span(), "missing `lane` in default_connection"))?;

    Ok(DefaultConnectionAttr { module, port, lane })
}

/// Per-struct-field codegen: emits `default_connection` defaulting plus
/// `apply_default_connections`, `connect`, `collect_cables`, and
/// `inject_index_ptr` calls. Used by struct-with-named-fields (variant fields
/// don't carry `default_connection`).
fn emit_field_named_struct(
    field: &syn::Field,
    default_stmts: &mut TokenStream2,
    apply_defaults_stmts: &mut TokenStream2,
    connect_stmts: &mut TokenStream2,
    collect_cables_stmts: &mut TokenStream2,
    inject_index_stmts: &mut TokenStream2,
    mark_glides_stmts: &mut TokenStream2,
) -> Result<(), syn::Error> {
    let Some(field_ident) = &field.ident else {
        return Ok(());
    };

    for attr in &field.attrs {
        if !attr.path().is_ident("default_connection") {
            continue;
        }
        let dc = parse_default_connection_attr(attr)?;
        let module = &dc.module;
        let port = &dc.port;
        let lane = dc.lane;
        let is_poly = is_poly_signal_type(&field.ty);
        let is_mono = is_mono_signal_type(&field.ty);
        let is_option_poly = is_option_poly_signal_type(&field.ty);
        let is_option_mono = is_option_mono_signal_type(&field.ty);
        let is_option_signal = is_option_signal_type(&field.ty);

        if is_poly || is_mono || is_option_poly || is_option_mono {
            let cable = quote! { ::modular_runtime::types::WellKnownModule::#module.to_cable(#lane, #port) };

            if is_option_poly {
                default_stmts.extend(quote_spanned! {field.span()=>
                    if self.#field_ident.is_none() {
                        self.#field_ident = Some(::modular_runtime::poly::PolySignal::poly(&[#cable]));
                    }
                });
            } else if is_option_mono {
                default_stmts.extend(quote_spanned! {field.span()=>
                    if self.#field_ident.is_none() {
                        self.#field_ident = Some(::modular_runtime::poly::LaneSum::from_poly(
                            ::modular_runtime::poly::PolySignal::poly(&[#cable]),
                        ));
                    }
                });
            } else {
                // Bare PolySignal/LaneSum fields are required — they
                // should not have #[default_connection] since the user
                // must always provide them.
                return Err(syn::Error::new(
                    field.span(),
                    "#[default_connection] is not supported on bare (required) signal fields. \
                     Use Option<PolySignal> or Option<LaneSum> instead.",
                ));
            }
        } else if is_option_signal {
            default_stmts.extend(quote_spanned! {field.span()=>
                if self.#field_ident.is_none() {
                    self.#field_ident = Some(::modular_runtime::types::WellKnownModule::#module.to_cable(#lane, #port));
                }
            });
        } else {
            // Bare Signal fields are required — they should not have
            // #[default_connection].
            return Err(syn::Error::new(
                field.span(),
                "#[default_connection] is not supported on bare (required) signal fields. \
                 Use Option<Signal> instead.",
            ));
        }
    }

    apply_defaults_stmts.extend(quote_spanned! {field.span()=>
        ::modular_runtime::types::Connect::apply_default_connections(&mut self.#field_ident);
    });
    connect_stmts.extend(quote_spanned! {field.span()=>
        ::modular_runtime::types::Connect::connect(&mut self.#field_ident, patch);
    });
    collect_cables_stmts.extend(quote_spanned! {field.span()=>
        ::modular_runtime::types::Connect::collect_cables(&self.#field_ident, sink);
    });
    inject_index_stmts.extend(quote_spanned! {field.span()=>
        ::modular_runtime::types::Connect::inject_index_ptr(&mut self.#field_ident, ptr);
    });
    mark_glides_stmts.extend(quote_spanned! {field.span()=>
        ::modular_runtime::types::Connect::mark_glides(
            &mut self.#field_ident,
            old.map(|o| &o.#field_ident),
            generation,
            ids,
        );
    });

    Ok(())
}

/// For one enum variant, build (defaults-arm, connect-arm, collect-arm,
/// inject-arm, mark-glides-arm) tokens. Bindings are named `field_<ident>`
/// for named fields and `field_<n>` for unnamed; the mark-glides arm binds the
/// same variant of `old` as `old_<binding>`.
fn emit_variant_arms(
    enum_name: &Ident,
    variant: &syn::Variant,
) -> Result<
    (
        TokenStream2,
        TokenStream2,
        TokenStream2,
        TokenStream2,
        TokenStream2,
    ),
    syn::Error,
> {
    // Reject `#[default_connection]` on enum variants — it's struct-only.
    for field in variant.fields.iter() {
        for attr in &field.attrs {
            if attr.path().is_ident("default_connection") {
                return Err(syn::Error::new(
                    attr.span(),
                    "#[default_connection] is only supported on struct fields, not enum variants",
                ));
            }
        }
    }

    let var_name = &variant.ident;
    match &variant.fields {
        Fields::Unit => {
            let pat = quote! { #enum_name::#var_name };
            Ok((
                quote! { #pat => {} },
                quote! { #pat => {} },
                quote! { #pat => {} },
                quote! { #pat => {} },
                quote! { #pat => {} },
            ))
        }
        Fields::Named(fields) => {
            let mut binds = Vec::new();
            let mut defaults_calls = TokenStream2::new();
            let mut connect_calls = TokenStream2::new();
            let mut collect_calls = TokenStream2::new();
            let mut inject_calls = TokenStream2::new();
            for f in fields.named.iter() {
                let ident = f.ident.clone().expect("named field");
                binds.push(ident.clone());
                defaults_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::apply_default_connections(#ident);
                });
                connect_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::connect(#ident, patch);
                });
                collect_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::collect_cables(#ident, sink);
                });
                inject_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::inject_index_ptr(#ident, ptr);
                });
            }
            let pat = quote! { #enum_name::#var_name { #(#binds),* } };
            let old_binds: Vec<Ident> = binds
                .iter()
                .map(|b| Ident::new(&format!("old_{}", b), Span::call_site()))
                .collect();
            let old_pat = quote! { #enum_name::#var_name { #(#binds: #old_binds),* } };
            let mark_arm = mark_glides_arm(&pat, &old_pat, &binds, &old_binds);
            Ok((
                quote! { #pat => { #defaults_calls } },
                quote! { #pat => { #connect_calls } },
                quote! { #pat => { #collect_calls } },
                quote! { #pat => { #inject_calls } },
                mark_arm,
            ))
        }
        Fields::Unnamed(fields) => {
            let mut binds = Vec::new();
            let mut defaults_calls = TokenStream2::new();
            let mut connect_calls = TokenStream2::new();
            let mut collect_calls = TokenStream2::new();
            let mut inject_calls = TokenStream2::new();
            for (i, f) in fields.unnamed.iter().enumerate() {
                let ident = Ident::new(&format!("field_{}", i), Span::call_site());
                binds.push(ident.clone());
                defaults_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::apply_default_connections(#ident);
                });
                connect_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::connect(#ident, patch);
                });
                collect_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::collect_cables(#ident, sink);
                });
                inject_calls.extend(quote_spanned! {f.span()=>
                    ::modular_runtime::types::Connect::inject_index_ptr(#ident, ptr);
                });
            }
            let pat = quote! { #enum_name::#var_name(#(#binds),*) };
            let old_binds: Vec<Ident> = binds
                .iter()
                .map(|b| Ident::new(&format!("old_{}", b), Span::call_site()))
                .collect();
            let old_pat = quote! { #enum_name::#var_name(#(#old_binds),*) };
            let mark_arm = mark_glides_arm(&pat, &old_pat, &binds, &old_binds);
            Ok((
                quote! { #pat => { #defaults_calls } },
                quote! { #pat => { #connect_calls } },
                quote! { #pat => { #collect_calls } },
                quote! { #pat => { #inject_calls } },
                mark_arm,
            ))
        }
    }
}

/// A variant's `mark_glides` arm: its fields pair with the same variant's
/// fields in `old`, and with nothing when `old` is another variant.
fn mark_glides_arm(
    pat: &TokenStream2,
    old_pat: &TokenStream2,
    binds: &[Ident],
    old_binds: &[Ident],
) -> TokenStream2 {
    quote! {
        #pat => {
            if let Some(#old_pat) = old {
                #(::modular_runtime::types::Connect::mark_glides(#binds, Some(#old_binds), generation, ids);)*
            } else {
                #(::modular_runtime::types::Connect::mark_glides(#binds, None, generation, ids);)*
            }
        }
    }
}

pub(crate) fn impl_connect_macro(ast: &DeriveInput) -> TokenStream {
    let name = &ast.ident;

    let (
        apply_defaults_body,
        connect_body,
        collect_cables_body,
        inject_index_body,
        mark_glides_body,
    ) = match &ast.data {
        Data::Struct(data) => match &data.fields {
            Fields::Named(fields) => {
                let mut default_stmts = TokenStream2::new();
                let mut apply_defaults_stmts = TokenStream2::new();
                let mut connect_stmts = TokenStream2::new();
                let mut collect_cables_stmts = TokenStream2::new();
                let mut inject_index_stmts = TokenStream2::new();
                let mut mark_glides_stmts = TokenStream2::new();

                for field in fields.named.iter() {
                    if let Err(e) = emit_field_named_struct(
                        field,
                        &mut default_stmts,
                        &mut apply_defaults_stmts,
                        &mut connect_stmts,
                        &mut collect_cables_stmts,
                        &mut inject_index_stmts,
                        &mut mark_glides_stmts,
                    ) {
                        return e.to_compile_error().into();
                    }
                }

                // Own-field `#[default_connection]` fills run before the
                // per-field recursion into nested `Connect` values.
                default_stmts.extend(apply_defaults_stmts);
                (
                    default_stmts,
                    connect_stmts,
                    collect_cables_stmts,
                    inject_index_stmts,
                    mark_glides_stmts,
                )
            }
            Fields::Unnamed(_) | Fields::Unit => {
                return syn::Error::new(
                    ast.span(),
                    "#[derive(Connect)] on a struct requires named fields",
                )
                .to_compile_error()
                .into();
            }
        },
        Data::Enum(data) => {
            let mut defaults_arms = TokenStream2::new();
            let mut connect_arms = TokenStream2::new();
            let mut collect_arms = TokenStream2::new();
            let mut inject_arms = TokenStream2::new();
            let mut mark_arms = TokenStream2::new();
            for variant in data.variants.iter() {
                match emit_variant_arms(name, variant) {
                    Ok((d_arm, c_arm, cc_arm, ii_arm, m_arm)) => {
                        defaults_arms.extend(d_arm);
                        defaults_arms.extend(quote! { , });
                        connect_arms.extend(c_arm);
                        connect_arms.extend(quote! { , });
                        collect_arms.extend(cc_arm);
                        collect_arms.extend(quote! { , });
                        inject_arms.extend(ii_arm);
                        inject_arms.extend(quote! { , });
                        mark_arms.extend(m_arm);
                        mark_arms.extend(quote! { , });
                    }
                    Err(e) => return e.to_compile_error().into(),
                }
            }
            (
                quote! { match self { #defaults_arms } },
                quote! { match self { #connect_arms } },
                quote! { match self { #collect_arms } },
                quote! { match self { #inject_arms } },
                quote! { match self { #mark_arms } },
            )
        }
        Data::Union(_) => {
            return syn::Error::new(ast.span(), "#[derive(Connect)] does not support unions")
                .to_compile_error()
                .into();
        }
    };

    // These walk the same fields as their siblings, so they are those bodies
    // with the method (and argument) renamed.
    let collect_lane_cables_body = rename_idents(
        collect_cables_body.clone(),
        &[("collect_cables", "collect_lane_cables")],
    );
    let find_stereo_file_body = rename_idents(
        collect_cables_body.clone(),
        &[("collect_cables", "find_stereo_file"), ("sink", "found")],
    );
    let expand_lanes_body = rename_idents(
        inject_index_body.clone(),
        &[("inject_index_ptr", "expand_lanes"), ("ptr", "expansion")],
    );

    let generated = quote! {
        impl ::modular_runtime::types::Connect for #name {
            fn apply_default_connections(&mut self) {
                #apply_defaults_body
            }
            fn connect(&mut self, patch: &::modular_runtime::Patch) {
                #connect_body
            }
            fn collect_cables(&self, sink: &mut Vec<::modular_runtime::types::CableSource>) {
                #collect_cables_body
            }
            fn inject_index_ptr(&mut self, ptr: *const std::cell::Cell<usize>) {
                #inject_index_body
            }
            fn collect_lane_cables(&self, sink: &mut Vec<::modular_runtime::types::CableSource>) {
                #collect_lane_cables_body
            }
            fn expand_lanes(&mut self, expansion: &::modular_runtime::types::LaneExpansion) {
                #expand_lanes_body
            }
            fn find_stereo_file(&self, found: &mut bool) {
                #find_stereo_file_body
            }
            #[allow(unused_variables)]
            fn mark_glides(
                &mut self,
                old: Option<&Self>,
                generation: u64,
                ids: &dyn ::modular_runtime::types::PreviousIds,
            ) {
                #mark_glides_body
            }
        }
    };

    generated.into()
}

/// `tokens` with every identifier named in `renames` replaced, inside groups too.
fn rename_idents(tokens: TokenStream2, renames: &[(&str, &str)]) -> TokenStream2 {
    use proc_macro2::{Group, TokenTree};
    tokens
        .into_iter()
        .map(|tree| match tree {
            TokenTree::Ident(ident) => match renames.iter().find(|(from, _)| ident == from) {
                Some((_, to)) => TokenTree::Ident(Ident::new(to, ident.span())),
                None => TokenTree::Ident(ident),
            },
            TokenTree::Group(group) => {
                let mut renamed =
                    Group::new(group.delimiter(), rename_idents(group.stream(), renames));
                renamed.set_span(group.span());
                TokenTree::Group(renamed)
            }
            other => other,
        })
        .collect()
}

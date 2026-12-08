"""Bazel helpers for the Rust server crates (Chapter 5, S-06)."""

load("@rules_cc//cc/common:cc_info.bzl", "CcInfo")
load("@rules_rust//rust:defs.bzl", "rust_binary")

def _static_libs_dir_impl(ctx):
    out = ctx.actions.declare_directory(ctx.label.name)
    libs = []
    for dep in ctx.attr.deps:
        for linker_input in dep[CcInfo].linking_context.linker_inputs.to_list():
            for library in linker_input.libraries:
                archive = library.static_library or library.pic_static_library
                if archive:
                    libs.append(archive)
    ctx.actions.run_shell(
        inputs = libs,
        outputs = [out],
        command = 'out="$1" && shift && mkdir -p "$out" && for f in "$@"; do cp "$f" "$out/"; done',
        arguments = [out.path] + [lib.path for lib in libs],
        mnemonic = "CollectStaticLibs",
        progress_message = "Collecting the static libraries of %{label}",
    )
    return [DefaultInfo(files = depset([out]))]

static_libs_dir = rule(
    implementation = _static_libs_dir_impl,
    doc = "The static archives (.a) of C/C++ targets and their dependencies, in one directory, for `-Lnative=<dir> -lstatic=<name>`.",
    attrs = {"deps": attr.label_list(providers = [CcInfo])},
)

# What every linux binary in an image is linked with. zig's start files and
# libunwind come from zig's own cache outside Bazel (/var/tmp/zig-cache), and
# their debug information names the temporary directory zig compiled them in;
# C objects compiled by a crate's build script record the build sandbox's
# absolute path. Neither survives the strip, so two builds in empty output
# bases give the same binary (tools/rust-determinism.sh). Panics still name
# their source location: rustc embeds those as strings, not as debug info.
IMAGE_RUSTC_FLAGS = select({
    "@platforms//os:linux": ["-Cstrip=symbols"],
    "//conditions:default": [],
})

def rust_image_binary(name, rustc_flags = [], **kwargs):
    """A rust_binary for a linux arm64 image, stripped as IMAGE_RUSTC_FLAGS says.

    Args:
        name: the binary's name.
        rustc_flags: further rustc flags.
        **kwargs: passed to rust_binary.
    """
    rust_binary(
        name = name,
        rustc_flags = rustc_flags + IMAGE_RUSTC_FLAGS,
        **kwargs
    )

def _linux_arm64_release_transition_impl(_settings, _attr):
    return {
        "//command_line_option:compilation_mode": "opt",
        "//command_line_option:platforms": str(Label("//platforms:linux_arm64")),
    }

_linux_arm64_release_transition = transition(
    implementation = _linux_arm64_release_transition_impl,
    inputs = [],
    outputs = [
        "//command_line_option:compilation_mode",
        "//command_line_option:platforms",
    ],
)

def _linux_arm64_release_impl(ctx):
    return [DefaultInfo(files = depset(ctx.files.srcs))]

linux_arm64_release = rule(
    implementation = _linux_arm64_release_impl,
    doc = "Its sources built for //platforms:linux_arm64 in `opt` mode (a release build: every crate at opt-level 3, the C libraries at -O2), as a server binary ships.",
    attrs = {"srcs": attr.label_list(cfg = _linux_arm64_release_transition)},
)

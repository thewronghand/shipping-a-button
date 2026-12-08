"""Bazel helpers for the Rust server crates (Chapter 5, S-06)."""

load("@rules_cc//cc/common:cc_info.bzl", "CcInfo")
load("@rules_rust//rust:defs.bzl", "rust_binary")

def duplicate_archive_names(paths):
    """The file names that more than one of these distinct paths share.

    Args:
        paths: archive paths.

    Returns:
        The repeated file names, sorted.
    """
    seen = {}
    repeated = {}
    for path in paths:
        name = path.rsplit("/", 1)[-1]
        if name in seen and seen[name] != path:
            repeated[name] = True
        seen[name] = path
    return sorted(repeated.keys())

def _static_libs_dir_impl(ctx):
    out = ctx.actions.declare_directory(ctx.label.name)
    libs = {}
    for dep in ctx.attr.deps:
        for linker_input in dep[CcInfo].linking_context.linker_inputs.to_list():
            for library in linker_input.libraries:
                archive = library.static_library or library.pic_static_library
                if archive:
                    libs[archive.path] = archive
    libs = libs.values()

    # One directory holds them by file name: a second archive of the same
    # name would silently replace the first.
    repeated = duplicate_archive_names([lib.path for lib in libs])
    if repeated:
        fail("static_libs_dir: archives share a file name: " + ", ".join(repeated))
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

def _release_transition_impl(_settings, _attr):
    return {"//command_line_option:compilation_mode": "opt"}

_release_transition = transition(
    implementation = _release_transition_impl,
    inputs = [],
    outputs = ["//command_line_option:compilation_mode"],
)

def _release_impl(ctx):
    return [DefaultInfo(files = depset(ctx.files.srcs))]

release = rule(
    implementation = _release_impl,
    doc = "Its sources built in `opt` mode on their own platforms (the Worker's Wasm: rust_wasm_bindgen moves it to wasm32), as a release ships.",
    attrs = {"srcs": attr.label_list(cfg = _release_transition)},
)

def _static_libs_dir_refusal_test_impl(ctx):
    # A transitioned attribute is a list of one.
    target = ctx.attr.target[0]
    causes = target[AnalysisFailureInfo].causes.to_list() if AnalysisFailureInfo in target else []
    refused = [cause for cause in causes if "archives share a file name" in cause.message]
    return [AnalysisTestResultInfo(
        success = len(refused) > 0,
        message = "refused" if refused else "%s accepted archives that share a file name" % target.label,
    )]

static_libs_dir_refusal_test = rule(
    implementation = _static_libs_dir_refusal_test_impl,
    doc = "Passes when `target`, a static_libs_dir, fails analysis because two of its archives share a file name.",
    attrs = {"target": attr.label(cfg = analysis_test_transition(settings = {"//command_line_option:allow_analysis_failures": "True"}))},
    test = True,
    analysis_test = True,
)

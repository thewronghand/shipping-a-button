"""A Next app's deployable tree (Chapter 4, S-05).

The same /app/services tree the Chapter 3 Dockerfile's next-app stage builds:
Next's standalone output (hoisted), `.next/static`, the kernel as a workspace
directory linked from node_modules/@acme/kernel, the front server's sources,
and packages the image needs beyond what Next traced.
"""

load("@aspect_rules_js//js:defs.bzl", "js_info_files")
load("@bazel_lib//lib:copy_to_bin.bzl", "copy_to_bin")
load("//tools:defs.bzl", "FINDER_FILES", "KAFKAJS", "LINUX_ARM64_NATIVES", "MACOS_ARM64")

def _next_build_impl(ctx):
    node = ctx.toolchains["@rules_nodejs//nodejs:toolchain_type"].nodeinfo.node
    dot_next = ctx.actions.declare_directory(".next")
    next_env = ctx.actions.declare_file("next-env.d.ts")
    inputs = depset(transitive = [src[DefaultInfo].files for src in ctx.attr.srcs])
    args = ctx.actions.args()
    args.add(node.path)
    args.add(ctx.bin_dir.path + "/" + ctx.label.package)
    args.add(dot_next.path)
    args.add(next_env.path)

    # Directories and symlinks as themselves: tools/next-build.sh copies the
    # rules_js package directories whole and makes the links again.
    listed = ctx.actions.args()
    listed.add_all(inputs, expand_directories = False)
    listed.use_param_file("%s", use_always = True)
    listed.set_param_file_format("multiline")
    ctx.actions.run(
        executable = ctx.executable._script,
        arguments = [args, listed],
        inputs = inputs,
        tools = [node],
        outputs = [dot_next, next_env],
        env = ctx.attr.env,
        mnemonic = "NextBuild",
        progress_message = "next build %{label}",
        # Turbopack, Next 16's default bundler and Chapter 3's, refuses the
        # rules_js node_modules inside a Bazel sandbox ("Invalid symlink: the
        # symlink target leaves the filesystem root"); webpack would build
        # sandboxed but is a different bundler from the images Chapter 3
        # shipped. So this one action runs unsandboxed (Chapter 4 D4), in a
        # directory of its declared inputs (tools/next-build.sh).
        execution_requirements = {"no-sandbox": "1"},
    )
    outputs = [next_env, dot_next]
    return [DefaultInfo(files = depset(outputs), runfiles = ctx.runfiles(files = outputs))]

_next_build = rule(
    implementation = _next_build_impl,
    attrs = {
        "env": attr.string_dict(doc = "The environment of next build."),
        "srcs": attr.label_list(allow_files = True, doc = "Every input of next build, in the output tree."),
        "_script": attr.label(
            default = "//tools:next-build.sh",
            executable = True,
            allow_single_file = True,
            cfg = "exec",
        ),
    },
    toolchains = ["@rules_nodejs//nodejs:toolchain_type"],
)

def _next_app_tree_impl(ctx):
    dot_next = [f for f in ctx.files.next_build if f.basename == ".next"]
    if len(dot_next) != 1:
        fail("next_build must provide exactly one .next directory")
    out = ctx.actions.declare_directory(ctx.label.name)
    args = ctx.actions.args()
    args.add(out.path)
    args.add(ctx.attr.app)
    args.add(dot_next[0].path)
    args.add("--")
    args.add_all(ctx.files.kernel)
    args.add("--")
    args.add_all(ctx.files.srcs)
    args.add("--")
    args.add_all(ctx.files.packages, expand_directories = False)
    ctx.actions.run(
        executable = ctx.executable._script,
        arguments = [args],
        inputs = dot_next + ctx.files.kernel + ctx.files.srcs + ctx.files.packages,
        outputs = [out],
        env = {
            "DEPLOY_ROOT": ctx.attr.deploy_root,
            "DROP": " ".join(ctx.attr.drop),
        },
        mnemonic = "NextAppTree",
        progress_message = "Laying out the %{label} tree",
    )
    return [DefaultInfo(files = depset([out]))]

_next_app_tree = rule(
    implementation = _next_app_tree_impl,
    attrs = {
        "app": attr.string(mandatory = True, doc = "Workspace directory name under services/."),
        "deploy_root": attr.string(default = "/app/services", doc = "Where the tree is deployed in the image."),
        "drop": attr.string_list(doc = "Traced packages to remove: the build host's native variants."),
        "kernel": attr.label(mandatory = True, doc = "services/kernel files the image carries."),
        "next_build": attr.label(mandatory = True, doc = "The workspace's next build; its `.next` directory is used."),
        "packages": attr.label_list(allow_files = True, doc = "rules_js package store directories added at node_modules/<name>."),
        "srcs": attr.label_list(allow_files = True, doc = "The front server's src/ files."),
        "_script": attr.label(
            default = "//tools:next-app-tree.sh",
            executable = True,
            allow_single_file = True,
            cfg = "exec",
        ),
    },
)

def next_app(app, deps):
    """`next build` of one workspace and its image tree.

    Defines :next_build (the workspace's `.next` and `next-env.d.ts`, as
    `bun run --cwd <app> build` writes them) and :app_tree (/app/services of
    the image).

    Args:
        app: the workspace directory name under services/.
        deps: linked packages next build reads besides next, react,
            react-dom, their types, TypeScript and @types/node.
    """

    srcs = [
        "next.config.ts",
        "package.json",
        "tsconfig.json",
        ":node_modules/@types/react",
        ":node_modules/@types/react-dom",
        ":node_modules/next",
        ":node_modules/react",
        ":node_modules/react-dom",
        "//services:node_modules/@types/node",
        "//services:node_modules/typescript",
        "//services:workspace_root",
    ] + deps + native.glob(["app/**"], exclude = FINDER_FILES) + native.glob(["src/**"], exclude = ["src/**/*.test.ts"] + FINDER_FILES)

    # S-05 deterministic build: the digest tools/next-build-pins.ts pins
    # next build's random values from. Besides the sources it covers the
    # third-party versions (pnpm-lock.yaml), the Node binary that runs
    # next build, the preload, this script and what lays out next build's
    # directory (review r2 nit 3): this file, tools/next-build.sh, and
    # MODULE.bazel for the rules_js version and its npm settings. rules_js's
    # patch is not an input: it changes the fs patch of js_binary's launcher,
    # and tools/next-build.sh runs Node itself (review r3 nit 4). Any
    # MODULE.bazel change thus gives the Next apps new values too.
    native.genrule(
        name = "next_build_inputs",
        srcs = srcs + [
            "//:MODULE.bazel",
            "//services:pnpm-lock.yaml",
            "//tools:next-build.sh",
            "//tools:next-build-pins.ts",
            "//tools:next_app.bzl",
        ],
        outs = ["next-build-inputs.sha256"],
        visibility = ["//tools:__pkg__"],
        cmd = "$(execpath //tools:next-build-inputs.sh) $@ $(NODE_PATH) $(execpath //tools:next-build-inputs.sh) $(SRCS)",
        toolchains = ["@nodejs_toolchains//:resolved_toolchain"],
        tools = [
            "//tools:next-build-inputs.sh",
            "@nodejs_toolchains//:resolved_toolchain",
        ],
    )

    # The Next keys, keyed by this machine's secret (tools/next_build_secret.bzl):
    # the secret is an input of this action only, never copied to the output tree.
    native.genrule(
        name = "next_build_keys",
        srcs = [
            ":next_build_inputs",
            "@next_build_secret//:secret",
        ],
        outs = ["next-build-keys.json"],
        visibility = ["//tools:__pkg__"],
        cmd = "$(NODE_PATH) $(execpath //tools:next-build-keys.ts) $(execpath @next_build_secret//:secret) $(execpath :next_build_inputs) $@",
        toolchains = ["@nodejs_toolchains//:resolved_toolchain"],
        tools = [
            "//tools:next-build-keys.ts",
            "@nodejs_toolchains//:resolved_toolchain",
        ],
    )

    # Every input of next build, as js_run_binary gathers them: the sources
    # copied to the output tree, and the files of the linked packages and
    # their package store entries.
    build_srcs = srcs + [
        ":next_build_inputs",
        ":next_build_keys",
        "//tools:next_build_pins",
    ]
    copy_to_bin(
        name = "next_build_srcs",
        srcs = build_srcs,
        tags = ["manual"],
    )
    js_info_files(
        name = "next_build_js_info_files",
        srcs = build_srcs,
        tags = ["manual"],
    )
    _next_build(
        name = "next_build",
        srcs = [
            ":next_build_js_info_files",
            ":next_build_srcs",
        ],
        env = {
            "NEXT_TELEMETRY_DISABLED": "1",
            # Both paths are relative to the workspace's directory in the
            # output tree, where next build runs.
            "ACME_NEXT_INPUTS_FILE": "next-build-inputs.sha256",
            "ACME_NEXT_KEYS_FILE": "next-build-keys.json",
            "NODE_OPTIONS": "--import=" + "../" * len(native.package_name().split("/")) + "tools/next-build-pins.ts",
        },
        exec_compatible_with = MACOS_ARM64,
        visibility = [
            "//services:__subpackages__",
            "//tools:__pkg__",
        ],
    )

    _next_app_tree(
        name = "app_tree",
        app = app,
        # next build runs on the build host (macOS), so standalone traced
        # sharp's darwin binaries. The images are linux arm64; Chapter 3's
        # Bun install inside the image had both the glibc and musl builds.
        drop = [
            "@img/sharp-darwin-arm64",
            "@img/sharp-libvips-darwin-arm64",
        ],
        kernel = "//services/kernel:pkg",
        next_build = ":next_build",
        packages = LINUX_ARM64_NATIVES + [KAFKAJS],
        srcs = native.glob(["src/**/*.ts"], exclude = ["src/**/*.test.ts"]),
        visibility = ["//visibility:public"],
    )

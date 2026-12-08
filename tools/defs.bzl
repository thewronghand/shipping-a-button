"""Shared Bazel helpers for the Node workspaces (Chapter 4, S-05)."""

load("@aspect_rules_js//js:defs.bzl", "js_test")

# Everything the lint gate covers (services/eslint.config.js `files`). Glob it
# with allow_empty: most workspaces have only some of these extensions.
LINTABLE = ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts", "**/*.js", "**/*.jsx", "**/*.mjs", "**/*.cjs"]

# Local build outputs a working copy may hold; never sources.
LOCAL_OUTPUTS = [".next/**", "dist/**", "storybook-static/**", "next-env.d.ts"]

# The only build host (review r2 minor 2): macOS on arm64. Actions that run a
# darwin arm64 binary (button-worker's Bun, shellcheck) or depend on the host
# (next build, whose traced sharp natives the Next trees swap for linux arm64
# ones by their darwin arm64 names) require it, so on any other host they find
# no execution platform instead of running the wrong binary. infra/up.sh also
# checks `uname -sm`.
MACOS_ARM64 = [
    "@platforms//os:macos",
    "@platforms//cpu:aarch64",
]

# Files the macOS Finder leaves in a working copy (Chapter 3's .dockerignore
# kept them out of the images); never sources.
FINDER_FILES = ["**/.DS_Store"]

# What a workspace contributes to the Node images' /app/services (Chapter 3's
# `COPY services` with .dockerignore): everything but tests, build files and
# local outputs.
IMAGE_EXCLUDE = LOCAL_OUTPUTS + FINDER_FILES + [
    "BUILD.bazel",
    "src/*.test.ts",
    "tsconfig.tsbuildinfo",
]

# rules_js package store directories the Next images add to what standalone
# traced. Labels carry the locked version (and kafkajs its patch hash), so a
# lockfile change that moves them fails the build here.
# kafkajs: portal-next's event publisher (the kernel's dependency), patched.
KAFKAJS = "//services:.aspect_rules_js/node_modules/kafkajs@2.2.4_780464529/dir"

# sharp's linux arm64 binaries (glibc and musl), in place of the build host's.
LINUX_ARM64_NATIVES = [
    "//services:.aspect_rules_js/node_modules/@img+sharp-linux-arm64@0.35.6/dir",
    "//services:.aspect_rules_js/node_modules/@img+sharp-linuxmusl-arm64@0.35.6/dir",
    "//services:.aspect_rules_js/node_modules/@img+sharp-libvips-linux-arm64@1.3.5/dir",
    "//services:.aspect_rules_js/node_modules/@img+sharp-libvips-linuxmusl-arm64@1.3.5/dir",
]

# workerd's linux arm64 package (button-worker's image carries its binary) and
# the darwin arm64 one (//tools:button-worker runs the Worker on it).
WORKERD_LINUX_ARM64 = "//services:.aspect_rules_js/node_modules/@cloudflare+workerd-linux-arm64@1.20261202.1/dir"
WORKERD_DARWIN_ARM64 = "//services:.aspect_rules_js/node_modules/@cloudflare+workerd-darwin-arm64@1.20261202.1/dir"

def node_tests(name, srcs, data = [], **kwargs):
    """One js_test per test file, each run as `node --test <file>` (C-02).

    Args:
        name: name of the test_suite that groups them.
        srcs: the *.test.ts files.
        data: what the tests read or import at run time.
        **kwargs: passed to every js_test.
    """
    tests = []
    for src in srcs:
        test_name = src.removesuffix(".test.ts").replace("/", "_")
        js_test(
            name = test_name,
            entry_point = src,
            node_options = ["--test"],
            data = data,
            **kwargs
        )
        tests.append(test_name)
    native.test_suite(name = name, tests = tests)

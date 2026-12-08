"""Shared Bazel helpers for the Node workspaces (Chapter 4, S-05)."""

load("@aspect_rules_js//js:defs.bzl", "js_test")

# Everything the lint gate covers (services/eslint.config.js `files`). Glob it
# with allow_empty: most workspaces have only some of these extensions.
LINTABLE = ["**/*.ts", "**/*.tsx", "**/*.mts", "**/*.cts", "**/*.js", "**/*.jsx", "**/*.mjs", "**/*.cjs"]

# Local build outputs a working copy may hold; never sources.
LOCAL_OUTPUTS = [".next/**", "dist/**", "storybook-static/**", "next-env.d.ts"]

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

"""This machine's secret for the Next keys (Chapter 4, S-05; review r1 major 3).

next build's preview (draft mode) keys and server actions key are pinned so
that two builds give the same bytes (tools/next-build-pins.ts). Derived from
the build inputs alone, anyone with the public repository could compute them.
tools/next-build-keys.ts derives them with HMAC-SHA256 keyed by this secret,
so the same inputs give the same keys on this machine and no one else can
compute them.

The secret is 32 random bytes in hex at
$XDG_CONFIG_HOME/shipping-a-button/next-build-secret (default ~/.config),
outside the repository and every Bazel output base. The first fetch of this
repository writes it (mode 0600) if it is missing; a file that group or others
may read fails the fetch. The repository only links to it, and Bazel watches
it: a new secret re-runs the key derivation and next build.
"""

def _next_build_secret_impl(rctx):
    config = rctx.getenv("XDG_CONFIG_HOME") or (rctx.getenv("HOME", "") + "/.config")
    if not config.startswith("/"):
        fail("next_build_secret: set HOME or XDG_CONFIG_HOME to an absolute path")
    secret = rctx.path(config + "/shipping-a-button/next-build-secret")
    if not secret.exists:
        result = rctx.execute([
            "/bin/sh",
            "-c",
            'umask 077 && mkdir -p "$(dirname "$1")" && od -An -tx1 -N32 /dev/urandom | tr -d " \\n" > "$1.new" && mv "$1.new" "$1"',
            "sh",
            str(secret),
        ])
        if result.return_code != 0:
            fail("next_build_secret: could not write %s: %s" % (secret, result.stderr))
    result = rctx.execute([
        "perl",
        "-e",
        "my @s = stat $ARGV[0] or exit 2; exit(($s[2] & 077) ? 1 : 0)",
        str(secret),
    ])
    if result.return_code != 0:
        fail("next_build_secret: %s must be readable by its owner only (chmod 600)" % secret)
    rctx.watch(secret)
    rctx.symlink(secret, "secret")
    rctx.file("BUILD.bazel", 'exports_files(["secret"])\n')

next_build_secret = repository_rule(
    implementation = _next_build_secret_impl,
    local = True,
    doc = "Links this machine's Next key secret, writing it on first use.",
)

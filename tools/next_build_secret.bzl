"""This machine's secret for the Next keys (Chapter 4, S-05; review r1 major 3).

next build's preview (draft mode) keys and server actions key are pinned so
that two builds give the same bytes (tools/next-build-pins.ts). Derived from
the build inputs alone, anyone with the public repository could compute them.
tools/next-build-keys.ts derives them with HMAC-SHA256 keyed by this secret,
so the same inputs give the same keys on this machine and no one else can
compute them.

The secret is 32 random bytes in hex at
$XDG_CONFIG_HOME/shipping-a-button/next-build-secret (default ~/.config),
outside the repository and every Bazel output base, or at the absolute path
in SAB_NEXT_BUILD_SECRET (`--repo_env=SAB_NEXT_BUILD_SECRET=<path>`, e.g. in
.bazelrc.user). The first fetch of this repository writes the default one
(mode 0600) if it is missing, and says where (review r2 minor 3): the
portal-next and api-edge images carry keys derived from it, so a lost secret,
or a HOME that moved, changes their digests. SAB_NEXT_BUILD_SECRET names a
kept secret, so a path there that does not exist fails the fetch instead of
writing new keys (review r3 nit 3). A file that group or others may read
fails the fetch.
The repository only links to it, and Bazel watches it: a new secret re-runs
the key derivation and next build.
"""

def _next_build_secret_impl(rctx):
    override = rctx.getenv("SAB_NEXT_BUILD_SECRET")
    if override:
        if not override.startswith("/"):
            fail("next_build_secret: SAB_NEXT_BUILD_SECRET must be an absolute path, not %s" % override)
        secret = rctx.path(override)
        if not secret.exists:
            fail(("next_build_secret: SAB_NEXT_BUILD_SECRET names %s, which does not exist. " +
                  "It is for a kept secret; to write a new one, leave it unset.") % override)
    else:
        config = rctx.getenv("XDG_CONFIG_HOME") or (rctx.getenv("HOME", "") + "/.config")
        if not config.startswith("/"):
            fail("next_build_secret: set HOME or XDG_CONFIG_HOME to an absolute path")
        secret = rctx.path(config + "/shipping-a-button/next-build-secret")
    if not secret.exists:
        # A temporary file of its own beside the secret, linked in place only
        # if no other build wrote the secret meanwhile; any other failure of
        # the link is reported.
        result = rctx.execute([
            "/bin/sh",
            "-c",
            "\n".join([
                'umask 077 && mkdir -p "$(dirname "$1")" && new=$(mktemp "$1.XXXXXX") || exit 1',
                'od -An -tx1 -N32 /dev/urandom | tr -d " \\n" > "$new" &&',
                '  [ "$(tr -d "0-9a-f" < "$new")" = "" ] && [ "$(wc -c < "$new" | tr -d " ")" = 64 ] &&',
                '  { err=$(ln "$new" "$1" 2>&1) || [ -e "$1" ] || { echo "$err" >&2; false; }; }',
                'status=$?',
                'rm -f "$new"',
                'exit $status',
            ]),
            "sh",
            str(secret),
        ])
        if result.return_code != 0:
            fail("next_build_secret: could not write %s: %s" % (secret, result.stderr))

        # buildifier: disable=print
        print(("next_build_secret: wrote a new secret to %s. The portal-next and api-edge " +
               "images carry Next keys derived from it: back it up (or point " +
               "--repo_env=SAB_NEXT_BUILD_SECRET at a kept copy), or a later build without " +
               "it gets new keys and new image digests.") % secret)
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

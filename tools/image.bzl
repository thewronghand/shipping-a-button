"""Container image layers and images (Chapter 4, S-05).

Bazel builds the nine images that services/Dockerfile built through Chapter 3.
Each image is its pinned base plus layers split so that a source change does
not rebuild a dependency layer: dependencies (node_modules, Debian packages,
workerd) apart from the application's own files.
"""

load("@aspect_rules_js//js:providers.bzl", "JsInfo")
load("@rules_oci//oci:defs.bzl", "oci_image", "oci_load")
load("//tools:rust.bzl", "linux_arm64_release")

_TAR_TOOLCHAIN = "@tar.bzl//tar/toolchain:type"
_ZSTD_TOOLCHAIN = "@bazel_lib//lib:zstd_toolchain_type"

# The tag every image is loaded under, one per chapter (Chapter 5: chapter-5;
# a new tag makes every Deployment and the Knative revision change).
TAG = "chapter-5"

def _npm_package_dirs(deps):
    """rules_js package store directories (…/.aspect_rules_js/<key>/node_modules/<name>)."""
    dirs = {}
    for dep in deps:
        for f in dep[JsInfo].npm_sources.to_list():
            if not f.is_directory or "/.aspect_rules_js/" not in f.path:
                continue
            key = f.path.split("/.aspect_rules_js/")[1].split("/")[0]

            # First-party workspaces are links in the image, not copies.
            if key.startswith("@acme+"):
                continue
            dirs[f.path] = f
    return [dirs[path] for path in sorted(dirs)]

def _image_layer_impl(ctx):
    ops = []
    inputs = []
    for f in ctx.files.files:
        path = f.short_path
        if not path.startswith(ctx.attr.files_strip):
            fail("%s is not under %s" % (path, ctx.attr.files_strip))
        ops.append(["file", ctx.attr.files_dest + "/" + path.removeprefix(ctx.attr.files_strip).lstrip("/"), f.path])
        inputs.append(f)
    for label, dest in ctx.attr.file_map.items():
        f = label.files.to_list()
        if len(f) != 1:
            fail("%s must be one file" % label)
        ops.append(["file", dest, f[0].path])
        inputs.append(f[0])
    if ctx.attr.tree:
        tree = ctx.file.tree
        ops.append(["tree", ctx.attr.tree_dest, tree.path] + ctx.attr.tree_filter)
        inputs.append(tree)
    for d in _npm_package_dirs(ctx.attr.npm):
        ops.append(["package", ctx.attr.npm_dest, d.path])
        inputs.append(d)
    for deb in ctx.files.debs:
        ops.append(["deb", deb.path])
        inputs.append(deb)
    for table in ctx.files.link_tables:
        ops.append(["links", table.path])
        inputs.append(table)
    for dest, target in ctx.attr.links.items():
        ops.append(["link", dest, target])
    for dest in ctx.attr.dirs:
        ops.append(["dir", dest])
    if ctx.file.base_dirs:
        ops.append(["base", ctx.file.base_dirs.path])
        inputs.append(ctx.file.base_dirs)
    for dest, attrs in ctx.attr.attrs.items():
        ops.append(["attr", dest] + attrs.split(" "))

    ops_file = ctx.actions.declare_file(ctx.label.name + ".ops")
    ctx.actions.write(ops_file, "".join(["\t".join(op) + "\n" for op in ops]))
    out = ctx.actions.declare_file(ctx.label.name + ".tar.gz")
    tar = ctx.toolchains[_TAR_TOOLCHAIN].tarinfo
    zstd = ctx.toolchains[_ZSTD_TOOLCHAIN].zstdinfo
    ctx.actions.run(
        executable = ctx.executable._script,
        arguments = [tar.binary.path, zstd.binary.path, out.path, ops_file.path, "1" if ctx.attr.preserve_modes else "0"],
        inputs = inputs + [ops_file],
        tools = [tar.binary, zstd.binary],
        outputs = [out],
        env = tar.default_env,
        mnemonic = "ImageLayer",
        progress_message = "Writing image layer %{label}",
    )
    return [DefaultInfo(files = depset([out]))]

image_layer = rule(
    implementation = _image_layer_impl,
    doc = "One image layer: a gzip-compressed tar whose entries are owned by root, dated 2000-01-01 and sorted.",
    attrs = {
        "attrs": attr.string_dict(doc = "Path to `MODE UID GID` for entries that are not root's 0644 files and 0755 directories."),
        "base_dirs": attr.label(allow_single_file = True, doc = "`bsdtar -t` listing of the image below; directories in it are left out."),
        "debs": attr.label_list(allow_files = [".deb"], doc = "Debian packages whose files the layer holds (dpkg never runs)."),
        "dirs": attr.string_list(doc = "Empty directories."),
        "file_map": attr.label_keyed_string_dict(allow_files = True, doc = "Single files to their paths."),
        "files": attr.label_list(allow_files = True, doc = "Files placed at files_dest + their path below files_strip."),
        "files_dest": attr.string(),
        "files_strip": attr.string(doc = "Prefix of the files' workspace paths to remove."),
        "link_tables": attr.label_list(allow_files = True, doc = "Files of `PATH<TAB>TARGET` symbolic links."),
        "links": attr.string_dict(doc = "Symbolic links: path to target."),
        "npm": attr.label_list(providers = [JsInfo], doc = "Their npm dependencies, hoisted into npm_dest (Bun's layout)."),
        "npm_dest": attr.string(),
        "preserve_modes": attr.bool(doc = "Keep the copied modes (Debian packages) instead of 0644/0755."),
        "tree": attr.label(allow_single_file = True, doc = "A directory output copied to tree_dest."),
        "tree_dest": attr.string(),
        "tree_filter": attr.string_list(doc = "+PATH keeps only these entries; -PATH drops these entries (paths below the tree)."),
        "_script": attr.label(
            default = "//tools:image-layer.sh",
            executable = True,
            allow_single_file = True,
            cfg = "exec",
        ),
    },
    toolchains = [_TAR_TOOLCHAIN, _ZSTD_TOOLCHAIN],
)

def acme_image(name, image, layers, **kwargs):
    """oci_image `name` and oci_load `name + "_load"` tagged acme/<image>:<TAG>.

    Args:
        name: the oci_image target.
        image: the image's name under acme/.
        layers: image_layer targets, bottom first.
        **kwargs: oci_image attributes (base, env, workdir, user, cmd, exposed_ports).
    """
    oci_image(
        name = name,
        tars = layers,
        visibility = ["//visibility:public"],
        **kwargs
    )
    oci_load(
        name = name + "_load",
        image = ":" + name,
        repo_tags = ["acme/%s:%s" % (image, TAG)],
        visibility = ["//visibility:public"],
    )


def rust_service_image(service, extra_layers = []):
    """A Rust service's image (Chapter 5, S-06): the pinned Debian base and the binary.

    The binary links its crates and C libraries (librdkafka, ring) statically
    and takes glibc from the base, so there is no dependency layer to split
    off: one layer holds the stripped linux arm64 release binary.

    Args:
        service: the binary target in this package, and the image's name.
        extra_layers: layers above the binary's (ingest's data).
    """
    linux_arm64_release(
        name = service + "_linux_arm64",
        srcs = [":" + service],
    )
    binary = "/usr/local/bin/" + service
    image_layer(
        name = "app_layer",
        attrs = {binary: "0755 0 0"},
        file_map = {":" + service + "_linux_arm64": binary},
    )
    acme_image(
        name = "image",
        image = service,
        base = "@debian_slim_linux_arm64_v8",
        layers = [":app_layer"] + extra_layers,
        # Unprivileged, as the Node images' `node` user was.
        user = "65532:65532",
        exposed_ports = ["8080/tcp", "8081/tcp"],
        cmd = [binary],
    )

def node_service_image(service, extra_layers = []):
    """A Node service's image, as Chapter 3's runtime stage built it.

    Args:
        service: the workspace directory name under services/.
        extra_layers: layers above the shared ones (ingest's data).
    """
    acme_image(
        name = "image",
        image = service,
        base = "@node_slim_linux_arm64_v8",
        layers = [
            "//services:runtime_node_modules_layer",
            "//services:runtime_sources_layer",
        ] + extra_layers,
        env = {
            "NODE_ENV": "production",
            "NODE_OPTIONS": "--max-old-space-size=160",
        },
        workdir = "/app/services/" + service,
        user = "node",
        exposed_ports = ["8080/tcp", "8081/tcp"],
        cmd = ["node", "src/main.ts"],
    )

def next_app_image(app):
    """A Next app's image, as Chapter 3's next-app stage built it.

    Args:
        app: the workspace directory name under services/.
    """
    image_layer(
        name = "node_modules_layer",
        tree = ":app_tree",
        tree_dest = "/app/services",
        # The kernel link is made here: the sandbox shows it as a directory.
        tree_filter = ["+node_modules", "-node_modules/@acme/kernel"],
        links = {"/app/services/node_modules/@acme/kernel": "../../kernel"},
    )
    image_layer(
        name = "app_layer",
        tree = ":app_tree",
        tree_dest = "/app/services",
        tree_filter = ["-node_modules"],
    )
    acme_image(
        name = "image",
        image = app,
        base = "@node_slim_linux_arm64_v8",
        layers = [
            ":node_modules_layer",
            ":app_layer",
        ],
        env = {
            "NODE_ENV": "production",
            "NEXT_TELEMETRY_DISABLED": "1",
            "NODE_OPTIONS": "--max-old-space-size=192",
        },
        workdir = "/app/services/" + app,
        user = "node",
        exposed_ports = ["8080/tcp", "8081/tcp"],
        cmd = ["node", "src/server.ts"],
    )

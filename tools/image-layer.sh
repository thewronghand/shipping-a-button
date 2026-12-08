#!/usr/bin/env bash
# Chapter 4 (S-05): writes one image layer (a gzip-compressed tar) from Bazel
# outputs, for //tools:image.bzl's image_layer. Every entry is owned by 0:0
# and dated 2000-01-01, and entries are sorted by path, so the same inputs
# give the same tar. The pinned zstd compresses it in gzip format at a fixed
# level; its gzip header holds no file name and a zero time, so the same tar
# gives the same bytes.
#
#   image-layer.sh BSDTAR ZSTD OUT.tar.gz OPS PRESERVE_MODES
#
# OPS is a tab-separated file, one operation per line:
#   file    DEST SRC              copy a file
#   tree    DEST SRC [-|+]PATH... copy a directory's contents (following
#                                 links); +PATH keeps only these entries,
#                                 -PATH drops these entries
#   package DIR STORE_DIR         an npm package from rules_js's store
#                                 (…/.aspect_rules_js/<key>/node_modules/<name>)
#                                 at DIR/<name>; two of one name fail
#   link    DEST TARGET           a symbolic link
#   links   TABLE                 links from a file of `DEST<TAB>TARGET` lines
#   dir     DEST                  an (empty) directory
#   deb     DEB                   a Debian package's files, filtered as the
#                                 slim Debian base's dpkg path-exclude rules
#                                 filter them; dpkg itself never runs
#   attr    DEST MODE UID GID     owner and mode of one entry
#   base    LIST                  directories the image below already has
#                                 (`bsdtar -t` names); the layer leaves them
#                                 out, as dpkg leaves an existing directory
#                                 as it is
#
# PRESERVE_MODES=0 makes directories 0755 and files 0644 (Bazel outputs are
# all read-only and executable; `attr` marks a real executable); 1 keeps the
# modes as copied (Debian packages).
set -euo pipefail

bsdtar=$1 zstd=$2 out=$3 ops=$4 preserve=$5
stage=$(mktemp -d "${TMPDIR:-/tmp}/image-layer.XXXXXX")
trap 'chmod -R u+w "$stage" 2>/dev/null; rm -rf "$stage"' EXIT
root=$stage/root
mkdir "$root"
attrs=$stage/attrs
existing=$stage/existing
: > "$attrs"
: > "$existing"

parent() { mkdir -p "$(dirname "$root$1")"; }

# /etc/dpkg/dpkg.cfg.d/docker of the debian:bookworm-slim base, pattern for
# pattern: its kde path-exclude is already covered by /usr/share/doc/*.
# shellcheck disable=SC2221,SC2222
deb_filtered() {
  case $1 in
    /usr/share/doc/*/copyright | /usr/share/doc/kde/HTML/C/* | /usr/share/gnome/help/*/C/* \
      | /usr/share/locale/all_languages | /usr/share/locale/currency/* | /usr/share/locale/l10n/* \
      | /usr/share/locale/languages | /usr/share/locale/locale.alias | /usr/share/omf/*/*-C.emf) return 1 ;;
    /usr/share/doc/* | /usr/share/doc/kde/HTML/*/* | /usr/share/gnome/help/*/* | /usr/share/info/* \
      | /usr/share/linda/* | /usr/share/lintian/overrides/* | /usr/share/locale/* | /usr/share/man/* \
      | /usr/share/omf/*/*-*.emf) return 0 ;;
  esac
  return 1
}

while IFS=$'\t' read -r op a b rest; do
  case $op in
    file)
      parent "$a"
      cp "$b" "$root$a"
      chmod u+w "$root$a"
      ;;
    tree)
      mkdir -p "$root$a"
      keep=() drop=()
      if [ -n "${rest:-}" ]; then
        IFS=$'\t' read -r -a filters <<< "$rest"
        for filter in "${filters[@]}"; do
          case $filter in
            +*) keep+=("${filter#+}") ;;
            -*) drop+=("${filter#-}") ;;
          esac
        done
      fi
      if [ ${#keep[@]} -gt 0 ]; then
        for name in "${keep[@]}"; do
          mkdir -p "$(dirname "$root$a/$name")"
          cp -RL "$b/$name" "$root$a/$name"
        done
      else
        cp -RL "$b/." "$root$a"
      fi
      chmod -R u+w "$root$a"
      for name in ${drop[@]+"${drop[@]}"}; do
        [ -e "$root$a/$name" ] || { echo "image-layer: $a/$name to drop is missing" >&2; exit 1; }
        chmod -R u+w "$root$a/$name"
        rm -rf "${root:?}$a/$name"
      done
      ;;
    package)
      name=${b##*/.aspect_rules_js/}
      name=${name#*/node_modules/}
      if [ -e "$root$a/$name" ]; then
        echo "image-layer: npm package $name appears twice" >&2
        exit 1
      fi
      parent "$a/$name"
      cp -RL "$b" "$root$a/$name"
      chmod -R u+w "$root$a/$name"
      ;;
    link)
      parent "$a"
      ln -s "$b" "$root$a"
      ;;
    links)
      while IFS=$'\t' read -r dest target; do
        parent "$dest"
        ln -s "$target" "$root$dest"
      done < "$a"
      ;;
    dir)
      mkdir -p "$root$a"
      ;;
    deb)
      data=$stage/deb
      mkdir "$data"
      "$bsdtar" -xOf "$a" 'data.tar.*' | "$bsdtar" -xpf - -C "$data"
      (cd "$data" && find . ! -type d | LC_ALL=C sort) | while read -r path; do
        if deb_filtered "${path#.}"; then rm -f "$data/$path"; fi
      done
      # Directories stay, as dpkg creates them whatever the filter says.
      (cd "$data" && find . -mindepth 1 -type d) | while read -r path; do
        mkdir -p "$root/$path"
      done
      (cd "$data" && find . ! -type d) | while read -r path; do
        if [ -e "$root/$path" ] || [ -L "$root/$path" ]; then
          echo "image-layer: ${path#.} comes from two packages" >&2
          exit 1
        fi
        cp -Pp "$data/$path" "$root/$path"
      done
      # Directory modes last: some are not writable by their owner.
      # Perl's lstat, not stat(1): its flags differ between BSD and GNU.
      (cd "$data" && find . -mindepth 1 -type d) | while read -r path; do
        chmod "$(perl -e 'printf "%04o", (lstat $ARGV[0])[2] & 07777' "$data/$path")" "$root/$path"
      done
      chmod -R u+w "$data"
      rm -rf "$data"
      ;;
    base)
      sed -n 's|^\./||; s|/$||p' "$a" | sed 's|^|./|' >> "$existing"
      ;;
    attr)
      printf '%s\t%s\n' ".$a" "$b ${rest//$'\t'/ }" >> "$attrs"
      ;;
    '') ;;
    *)
      echo "image-layer: unknown operation $op" >&2
      exit 1
      ;;
  esac
done < "$ops"

{
  echo '#mtree'
  "$bsdtar" -cf - --format=mtree --options='!all,type,mode,link,!use-set' -C "$root" . \
    | sed 1d | grep -v '^\. ' | LC_ALL=C sort \
    | ROOT=$root PRESERVE=$preserve ATTRS=$attrs EXISTING=$existing perl -e '
        my (%attr, %existing);
        open(my $fh, "<", $ENV{ATTRS}) or die;
        while (<$fh>) { chomp; my ($p, $v) = split /\t/; $attr{$p} = $v; }
        open($fh, "<", $ENV{EXISTING}) or die;
        while (<$fh>) { chomp; $existing{$_} = 1; }
        while (my $line = <STDIN>) {
          chomp $line;
          my ($path) = split / /, $line;
          my ($type) = $line =~ / type=(\S+)/;
          my ($mode) = $line =~ / mode=(\S+)/;
          next if $type eq "dir" && $existing{$path};
          my ($uid, $gid) = (0, 0);
          if ($type eq "link") { $mode = "0777" }
          elsif ($ENV{PRESERVE} ne "1") {
            $mode = $type eq "dir" ? "0755" : "0644";
          }
          if (exists $attr{$path}) { ($mode, $uid, $gid) = split / /, delete $attr{$path} }
          my $out = "$path type=$type mode=$mode uid=$uid gid=$gid time=946684800";
          if ($type eq "link") { my ($l) = $line =~ / link=(\S+)/; $out .= " link=$l" }
          if ($type eq "file") { $out .= " contents=$ENV{ROOT}/" . substr($path, 2) }
          print "$out\n";
        }
        die "image-layer: attr for a missing entry: " . join(" ", keys %attr) . "\n" if %attr;
      '
} > "$stage/spec"
"$bsdtar" -cf - "@$stage/spec" | "$zstd" --quiet --format=gzip -6 --stdout > "$out"

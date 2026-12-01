#!/usr/bin/env bash
set -eu -o pipefail

case "$(uname -m)" in
  x86_64) asset=lean-4.35.0-linux.tar.zst; digest=7289597a44543246c9227b8cae501767e095ce17f6d448b95fc4a8dc97268f6d ;;
  aarch64) asset=lean-4.35.0-linux_aarch64.tar.zst; digest=c8f0f8a3920e839718b1343e6781fd80a3e9b1024fbcd7078eb30f54e806b028 ;;
  *) echo "Supported runner architectures: x86_64, aarch64" >&2; exit 2 ;;
esac
workdir=$(mktemp -d)
trap 'rm -rf -- "$workdir"' EXIT
curl --fail --silent --show-error --location --proto '=https' --retry 3   "https://github.com/leanprover/lean4/releases/download/v4.35.0/$asset" -o "$workdir/toolchain.tar.zst"
printf '%s  %s\n' "$digest" "$workdir/toolchain.tar.zst" | sha256sum --check
target="${LEMMAFIELD_LEAN:-/opt/lemmafield/lean-4.35.0}"
if [[ -e "$target" ]]; then
  echo "Choose an empty LEMMAFIELD_LEAN installation path" >&2
  exit 2
fi
mkdir -p "$target"
tar --extract --zstd --strip-components=1 --file="$workdir/toolchain.tar.zst" --directory="$target"
"$target/bin/lean" --version

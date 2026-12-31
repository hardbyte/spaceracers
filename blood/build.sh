#!/bin/sh
set -eu

if [ "$#" -ne 2 ]; then
    echo "Usage: $0 SOURCE.blood OUTPUT.wasm" >&2
    exit 2
fi

if [ -n "${BLOOD_BIN:-}" ]; then
    compiler=$(command -v "$BLOOD_BIN") || {
        echo "Blood compiler not found: $BLOOD_BIN" >&2
        exit 1
    }
elif command -v blood >/dev/null 2>&1; then
    compiler=$(command -v blood)
elif [ -x "${HOME:-}/.blood/bin/blood" ]; then
    compiler="$HOME/.blood/bin/blood"
else
    echo "Blood compiler not found. Set BLOOD_BIN to its executable." >&2
    exit 1
fi
case "$compiler" in
    /*) ;;
    *) compiler="$PWD/$compiler" ;;
esac

if [ -z "${BLOOD_WASM_LD:-}" ]; then
    if command -v wasm-ld >/dev/null 2>&1; then
        BLOOD_WASM_LD=$(command -v wasm-ld)
    elif command -v rustc >/dev/null 2>&1; then
        rust_sysroot=$(rustc --print sysroot)
        rust_host=$(rustc --version --verbose | sed -n 's/^host: //p')
        BLOOD_WASM_LD="$rust_sysroot/lib/rustlib/$rust_host/bin/gcc-ld/wasm-ld"
    fi
fi
if [ -z "${BLOOD_WASM_LD:-}" ] || [ ! -x "$BLOOD_WASM_LD" ]; then
    echo "Wasm linker not found. Set BLOOD_WASM_LD to a wasm-ld executable." >&2
    exit 1
fi
case "$BLOOD_WASM_LD" in
    /*) ;;
    *) BLOOD_WASM_LD="$PWD/$BLOOD_WASM_LD" ;;
esac
export BLOOD_WASM_LD

case "$1" in
    /*) source=$1 ;;
    *) source="$PWD/$1" ;;
esac
case "$2" in
    /*) output=$2 ;;
    *) output="$PWD/$2" ;;
esac

sdk=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
build_dir=$(mktemp -d "${TMPDIR:-/tmp}/spaceracers-blood.XXXXXX")
trap 'rm -rf -- "$build_dir"' EXIT
trap 'exit 1' HUP INT TERM

cp "$sdk/template/package.blood" "$build_dir/package.blood"
cp "$source" "$build_dir/captain.blood"
(
    cd "$build_dir"
    "$compiler" build captain --target wasm32-unknown-unknown --emit cdylib --release -o captain.wasm
)
cp "$build_dir/captain.wasm" "$output"

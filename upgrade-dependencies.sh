#!/bin/bash

set -euo pipefail

SCRIPT_DIR="$(cd -P -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
cd "${SCRIPT_DIR}"

[[ " $@ " =~ ' -c ' ]] && rm -rf ./node_modules ./pnpm-lock.yaml

# TODO: uncomment after migrated to v5
# pnpm upgrade -L

# TODO: remove it later
pnpm upgrade -L '!hono'
pnpm upgrade hono

./modify-files-permissions.sh

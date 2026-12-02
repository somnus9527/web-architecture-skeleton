#!/usr/bin/env bash
#
# 构建不可变前端制品。默认执行门禁、类型检查、lint、测试和项目构建，
# 渲染 nginx 交接配置，并把打包节点可见的运行时环境变量固化进制品。
#
# 用法：
#   bash scripts/build.sh [--env prod|test|dev] [--artifact path.tar.gz]
#                         [--release-id <id>] [--release-config <path>]
#                         [--include-secret-keys] [--skip-checks]
#
set -Eeuo pipefail
umask 022

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

ENV_NAME=prod
OUT_DIR=dist
ARTIFACT=""
RELEASE_ID=""
RELEASE_CONFIG="${RELEASE_CONFIG:-config/deploy/release.json}"
SKIP_CHECKS=false
INCLUDE_SECRET_KEYS=false

usage() {
  cat <<'USAGE'
Usage: bash scripts/build.sh [options]

Options:
  --env <prod|test|dev>       Build environment (default: prod)
  --artifact <path>           Tarball path (default: <variant>-<release-id>.tar.gz)
  --release-id <id>           Release id embedded in build metadata
  --release-config <path>     发布配置（默认 config/deploy/release.json）
  --include-secret-keys       把 runtime-env.keys 里的 secret 类变量也写进制品
  --skip-checks               Skip gates/security/typecheck/lint/test
  -h, --help                  Show this help

The script does not run pnpm install; CI must install dependencies first.
`--out` 不再支持：Vite 固定输出 dist，避免产物路径与配置漂移。
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --env) ENV_NAME="${2:?--env requires a value}"; shift 2 ;;
    --artifact) ARTIFACT="${2:?--artifact requires a value}"; shift 2 ;;
    --release-id) RELEASE_ID="${2:?--release-id requires a value}"; shift 2 ;;
    --release-config) RELEASE_CONFIG="${2:?--release-config requires a value}"; shift 2 ;;
    --include-secret-keys) INCLUDE_SECRET_KEYS=true; shift ;;
    --out) echo "--out is no longer supported: Vite always writes dist/" >&2; exit 1 ;;
    --skip-checks) SKIP_CHECKS=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

case "$ENV_NAME" in
  prod|test|dev) ;;
  *) echo "--env must be prod, test or dev" >&2; exit 1 ;;
esac

if [[ ! -f "$RELEASE_CONFIG" ]]; then
  echo "Missing release config: $RELEASE_CONFIG" >&2
  exit 1
fi

read_config_field() {
  node -e '
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(String(config[process.argv[2]] ?? ""));
  ' "$RELEASE_CONFIG" "$1"
}

VARIANT="$(read_config_field variant)"
PROJECT_ID="$(read_config_field projectId)"
ENTRY_NAME="$(read_config_field entryName)"
APP_ROOT="$(read_config_field appRoot)"
RELEASE_MODEL="$(read_config_field releaseModel)"

case "$VARIANT" in
  spa|ssr) ;;
  *) echo "Unsupported variant: ${VARIANT:-<missing>}" >&2; exit 1 ;;
esac
[[ -n "$PROJECT_ID" && -n "$ENTRY_NAME" && -n "$APP_ROOT" ]] || {
  echo "release.json must declare projectId, entryName and appRoot" >&2
  exit 1
}

if [[ -f .agents/architecture-source.json ]]; then
  SOURCE_VARIANT="$(node -e "const fs=require('node:fs');const v=JSON.parse(fs.readFileSync('.agents/architecture-source.json','utf8'));process.stdout.write(v.variant||v.architecture||'')")"
  if [[ -n "$SOURCE_VARIANT" && "$SOURCE_VARIANT" != "$VARIANT" ]]; then
    echo "release.json variant ($VARIANT) does not match .agents/architecture-source.json ($SOURCE_VARIANT)" >&2
    exit 1
  fi
fi

# 配置本身先校验一遍（字段、槽位、appRoot 与 webRoot 的关系）。
node scripts/render-nginx.mjs --config "$RELEASE_CONFIG" --check >/dev/null

GIT_SHA="$(git rev-parse --short=12 HEAD 2>/dev/null || echo no-git)"
BUILD_TIME="$(date -u +%Y%m%d%H%M%S)"
RELEASE_ID="${RELEASE_ID:-${ENV_NAME}-${GIT_SHA}-${BUILD_TIME}}"
ARTIFACT="${ARTIFACT:-${ROOT_DIR}/output/${VARIANT}-${RELEASE_ID}.tar.gz}"

if [[ "$SKIP_CHECKS" != "true" ]]; then
  pnpm check:gates
  pnpm check:security
  pnpm typecheck
  pnpm lint
  pnpm test
fi

# 让构建脚本生成的 version.json / release id 与制品元数据使用同一个值。
export VITE_DEPLOYMENT_VERSION="$RELEASE_ID"
export NEXT_DEPLOYMENT_ID="$RELEASE_ID"

if [[ "$VARIANT" == "spa" ]]; then
  pnpm "build:${ENV_NAME}"
else
  pnpm "build:dist:${ENV_NAME}"
fi

DIST_DIR=dist
mkdir -p "$DIST_DIR"

# 渲染交接用 nginx 配置；同一份模板也供本地 Docker 冒烟使用。
node scripts/render-nginx.mjs --config "$RELEASE_CONFIG" --out "$DIST_DIR/.deploy/nginx"
NGINX_CONF="$DIST_DIR/.deploy/nginx/${ENTRY_NAME}.conf"
[[ -f "$NGINX_CONF" ]] || { echo "Missing rendered nginx config: $NGINX_CONF" >&2; exit 1; }

# 部署脚本与发布配置随制品走：云效主机部署只下发制品、不 checkout 仓库，
# 没有这两份文件就无法在服务器上执行 deploy.sh。.deploy/ 是 dot 目录，不会被入口软链公网暴露。
mkdir -p "$DIST_DIR/.deploy"
cp scripts/deploy.sh "$DIST_DIR/.deploy/deploy.sh"
cp "$RELEASE_CONFIG" "$DIST_DIR/.deploy/release.json"
chmod +x "$DIST_DIR/.deploy/deploy.sh"

# 收集运行时环境变量；SPA 的 keys 文件只有注释时不会生成 .runtime-env。
RUNTIME_ENV_KEYS=""
if [[ -f config/deploy/runtime-env.keys ]]; then
  COLLECT_ARGS=(--keys config/deploy/runtime-env.keys --out "$DIST_DIR/.runtime-env")
  if [[ -f "config/env/.env.${ENV_NAME}" ]]; then
    COLLECT_ARGS+=(--env-file "config/env/.env.${ENV_NAME}")
  fi
  [[ "$INCLUDE_SECRET_KEYS" == "true" ]] && COLLECT_ARGS+=(--include-secret-keys)
  RUNTIME_ENV_KEYS="$(node scripts/collect-runtime-env.mjs "${COLLECT_ARGS[@]}")"
fi

verify_spa_assets() {
  [[ -f "$DIST_DIR/index.html" ]] || { echo "Missing dist/index.html" >&2; return 1; }
  [[ -f "$DIST_DIR/version.json" ]] || { echo "Missing dist/version.json" >&2; return 1; }
  [[ -d "$DIST_DIR/assets" && -n "$(ls -A "$DIST_DIR/assets" 2>/dev/null)" ]] || {
    echo "Missing dist/assets content" >&2
    return 1
  }

  if [[ -d public ]]; then
    local file relative
    while IFS= read -r -d '' file; do
      relative="${file#public/}"
      [[ -f "$DIST_DIR/$relative" ]] || {
        echo "public asset missing from dist: $relative" >&2
        return 1
      }
    done < <(find public -type f -print0)
  fi

  local maps
  maps="$(find "$DIST_DIR" -name '*.map' -print -quit)"
  if [[ -n "$maps" ]]; then
    echo "Sourcemap must not ship in dist: $maps" >&2
    return 1
  fi
}

verify_ssr_assets() {
  # 入口位置取决于 outputFileTracingRoot：单应用在包根，monorepo 在 apps/<name> 下。
  # 一律按产物实际布局推导，避免在 bash 里重复实现一份判定逻辑。
  local entry app_relative_dir app_dir
  entry="$(node scripts/standalone-layout.mjs --field entryRelativePath)"
  app_relative_dir="$(node scripts/standalone-layout.mjs --field appRelativeDir)"
  app_dir="$DIST_DIR"
  if [[ "$app_relative_dir" != "." ]]; then
    app_dir="$DIST_DIR/$app_relative_dir"
  fi

  [[ -f "$DIST_DIR/$entry" ]] || { echo "Missing dist/$entry" >&2; return 1; }
  [[ -f "$DIST_DIR/.app-entry" ]] || { echo "Missing dist/.app-entry" >&2; return 1; }
  [[ "$(cat "$DIST_DIR/.app-entry")" == "$entry" ]] || { echo "dist/.app-entry 与产物入口不一致" >&2; return 1; }
  [[ -f "$DIST_DIR/ecosystem.config.cjs" ]] || { echo "Missing dist/ecosystem.config.cjs" >&2; return 1; }
  [[ -d "$app_dir/.next" ]] || { echo "Missing ${app_dir#"$DIST_DIR/"}/.next" >&2; return 1; }
  [[ -d "$app_dir/.next/static" ]] || { echo "Missing ${app_dir#"$DIST_DIR/"}/.next/static (静态资源未复制)" >&2; return 1; }
  if [[ -d public ]]; then
    [[ -d "$app_dir/public" ]] || { echo "Missing ${app_dir#"$DIST_DIR/"}/public (静态资源未复制)" >&2; return 1; }
  fi
}

if [[ "$VARIANT" == "spa" ]]; then
  verify_spa_assets
else
  verify_ssr_assets
fi

BUILT_AT="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
node -e '
  const fs = require("node:fs");
  const [out, releaseId, variant, env, projectId, entryName, appRoot, releaseModel, gitSha, builtAt, runtimeKeys] = process.argv.slice(1);
  const payload = {
    releaseId,
    variant,
    env,
    projectId,
    entryName,
    appRoot,
    releaseModel,
    gitSha,
    builtAt,
    runtimeEnvKeys: runtimeKeys ? runtimeKeys.split(",") : [],
  };
  fs.writeFileSync(out, `${JSON.stringify(payload, null, 2)}\n`);
' "$DIST_DIR/build-meta.json" "$RELEASE_ID" "$VARIANT" "$ENV_NAME" "$PROJECT_ID" "$ENTRY_NAME" "$APP_ROOT" "$RELEASE_MODEL" "$GIT_SHA" "$BUILT_AT" "$RUNTIME_ENV_KEYS"

if command -v sha256sum >/dev/null 2>&1; then
  HASH_CMD=(sha256sum)
else
  HASH_CMD=(shasum -a 256)
fi

(
  cd "$DIST_DIR"
  find . -type f ! -name SHA256SUMS ! -name .runtime-env -exec "${HASH_CMD[@]}" {} + | sort -k2 > SHA256SUMS
)

mkdir -p "$(dirname -- "$ARTIFACT")"
tar -czf "$ARTIFACT" -C "$DIST_DIR" .

echo "Built ${VARIANT} ${RELEASE_ID}"
echo "  output:   ${DIST_DIR}/"
echo "  nginx:    ${NGINX_CONF}"
echo "  artifact: ${ARTIFACT}"
if [[ -n "$RUNTIME_ENV_KEYS" ]]; then
  echo "  runtime-env keys: ${RUNTIME_ENV_KEYS}"
fi

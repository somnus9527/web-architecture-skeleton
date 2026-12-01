#!/usr/bin/env bash
#
# 软链发布/回滚。制品由 scripts/build.sh 生成，本脚本只负责部署。
#
# 固定槽位模型：
#   webRoot/<entryName>  ->  appRoot/current  ->  appRoot/releases/<releaseId>
# 发布只切 current，entryName 槽位和 nginx 配置保持静态；appRoot 不在 web root 内。
#
# 用法：
#   bash scripts/deploy.sh release --artifact <app>-<release>.tar.gz [--release-id <id>] [options]
#   bash scripts/deploy.sh rollback [--to <id>] [options]
#
set -Eeuo pipefail
umask 022

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd -- "$SCRIPT_DIR/.." && pwd)"
cd "$ROOT_DIR"

COMMAND="${1:-}"
if [[ -n "$COMMAND" ]]; then shift; fi

RELEASE_CONFIG="${RELEASE_CONFIG:-config/deploy/release.json}"
APP_ROOT="${APP_ROOT:-}"
WEB_ROOT="${WEB_ROOT:-}"
ENTRY_NAME="${ENTRY_NAME:-}"
ARTIFACT=""
RELEASE_ID=""
TARGET_RELEASE=""
HEALTH_URL="${HEALTH_URL:-}"
NO_RELOAD=false
NO_ENTRY_LINK=false
SKIP_VERIFY=false
HEALTH_ATTEMPTS="${HEALTH_ATTEMPTS:-20}"
HEALTH_INTERVAL="${HEALTH_INTERVAL:-1}"
CDN_PURGE_CMD="${CDN_PURGE_CMD:-}"
DEPLOY_ENV_FILE="${DEPLOY_ENV_FILE:-}"

usage() {
  cat <<'USAGE'
Usage:
  bash scripts/deploy.sh release --artifact <tar.gz|dir> [--release-id <id>] [options]
  bash scripts/deploy.sh rollback [--to <id>] [options]

Options:
  --release-config <path> 发布配置（默认 config/deploy/release.json）
  --app-root <dir>        覆盖配置里的 appRoot（releases/、shared/、锁文件）
  --web-root <dir>        覆盖配置里的 webRoot（入口软链所在目录）
  --entry-name <name>     部署实例键，默认取配置 entryName
  --artifact <path>       release 所需的制品（tar.gz 或目录）
  --release-id <id>       发布 ID；省略时从制品 build-meta.json 读取
  --to <id>               rollback 目标；默认取 release 日志里的上一版
  --health-url <url>      HTTP 健康检查；空则跳过
  --env-file <path>       部署期追加的环境变量文件（默认 shared/env/deploy.env）
  --no-reload             不执行 nginx reload / pm2 startOrReload
  --no-entry-link         不创建/校验入口软链（由运维手工维护时使用）
  --skip-verify           跳过 SHA256SUMS 校验
  -h, --help              显示帮助

Environment:
  CDN_PURGE_CMD           发布/回滚后执行的刷新命令，接收 RELEASE_ID、APP_ROOT、HEALTH_URL。
  DEPLOY_ENV_FILE         同 --env-file；只对 SSR（PM2）生效。
USAGE
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --release-config) RELEASE_CONFIG="${2:?$1 requires a value}"; shift 2 ;;
    --app-root|--release-root) APP_ROOT="${2:?$1 requires a value}"; shift 2 ;;
    --web-root) WEB_ROOT="${2:?$1 requires a value}"; shift 2 ;;
    --entry-name) ENTRY_NAME="${2:?$1 requires a value}"; shift 2 ;;
    --artifact) ARTIFACT="${2:?--artifact requires a value}"; shift 2 ;;
    --release-id) RELEASE_ID="${2:?--release-id requires a value}"; shift 2 ;;
    --to) TARGET_RELEASE="${2:?--to requires a value}"; shift 2 ;;
    --health-url) HEALTH_URL="${2:?--health-url requires a value}"; shift 2 ;;
    --env-file) DEPLOY_ENV_FILE="${2:?--env-file requires a value}"; shift 2 ;;
    --no-reload) NO_RELOAD=true; shift ;;
    --no-entry-link) NO_ENTRY_LINK=true; shift ;;
    --skip-verify) SKIP_VERIFY=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
  esac
done

if [[ "$COMMAND" == "-h" || "$COMMAND" == "--help" ]]; then
  usage
  exit 0
fi

# 兼容旧发布包：在解压后的 SSR 目录里直接执行 `bash deploy.sh`。
# 新流程应使用 `deploy.sh release --artifact ...`。
legacy_pm2_deploy() {
  local project_id="${PROJECT_ID:-ssr-app}"
  local app_name="${PM2_APP_NAME:-${project_id}-web}"
  local log_dir="${PM2_LOG_DIRECTORY:-/data/logs/${app_name}}"
  local health_url="${PM2_HEALTHCHECK_URL:-${HEALTH_URL:-http://127.0.0.1:${PORT:-3001}/${project_id}-api/health}}"
  local attempts="${PM2_HEALTHCHECK_ATTEMPTS:-20}"
  local interval="${PM2_HEALTHCHECK_INTERVAL_SECONDS:-1}"

  mkdir -p "$log_dir"
  pm2 startOrReload ecosystem.config.cjs --update-env

  local attempt
  for ((attempt = 1; attempt <= attempts; attempt += 1)); do
    if curl --fail --silent --show-error --max-time 3 --output /dev/null "$health_url"; then
      [[ "${PM2_SAVE_AFTER_HEALTH:-true}" == "true" ]] && pm2 save
      echo "Legacy PM2 deploy health check passed: $health_url"
      return 0
    fi
    if ((attempt < attempts)); then sleep "$interval"; fi
  done

  echo "Legacy PM2 deploy health check failed: $health_url" >&2
  return 1
}

if [[ -z "$COMMAND" && -z "$APP_ROOT" && -f "$SCRIPT_DIR/server.js" && -f "$SCRIPT_DIR/ecosystem.config.cjs" ]]; then
  cd "$SCRIPT_DIR"
  legacy_pm2_deploy
  exit $?
fi

case "$COMMAND" in
  release|rollback) ;;
  *) echo "Usage: bash scripts/deploy.sh <release|rollback> ..." >&2; usage >&2; exit 1 ;;
esac

read_release_config() {
  local config_path="$1"
  [[ -f "$config_path" ]] || return 1

  local key value
  while IFS='=' read -r key value; do
    [[ -n "$key" ]] || continue
    case "$key" in
      variant|projectId|entryName|appRoot|webRoot|releaseModel|basePath|bffPrefix|apiUpstream|apiUpstreamPath|appUpstream|publicHost)
        printf -v "CFG_${key}" '%s' "$value" ;;
    esac
  done < <(node -e '
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    const keys = ["variant", "projectId", "entryName", "appRoot", "webRoot", "releaseModel", "basePath", "bffPrefix", "apiUpstream", "apiUpstreamPath", "appUpstream", "publicHost"];
    for (const key of keys) {
      const value = config[key];
      if (value !== undefined && value !== null && value !== "") process.stdout.write(`${key}=${value}\n`);
    }
  ' "$config_path")

  [[ -n "${CFG_variant:-}" ]]
}

CFG_variant=""
CFG_projectId=""
CFG_entryName=""
CFG_appRoot=""
CFG_webRoot=""
CFG_releaseModel=""
CFG_basePath=""
CFG_bffPrefix=""
CFG_apiUpstream=""
CFG_appUpstream=""
CFG_publicHost=""

if [[ -f "$RELEASE_CONFIG" ]]; then
  if ! read_release_config "$RELEASE_CONFIG"; then
    echo "Cannot parse release config: $RELEASE_CONFIG" >&2
    exit 1
  fi
else
  # 兼容没有 release.json 的历史项目：沿用 .agents/architecture-source.json 判定变体。
  if [[ -f .agents/architecture-source.json ]]; then
    CFG_variant="$(node -e "const fs=require('node:fs');const v=JSON.parse(fs.readFileSync('.agents/architecture-source.json','utf8'));process.stdout.write(v.variant||v.architecture||'')")"
  fi
  [[ -n "$CFG_variant" ]] || { echo "Cannot load $RELEASE_CONFIG or .agents/architecture-source.json" >&2; exit 1; }
fi

VARIANT="$CFG_variant"
if [[ -f .agents/architecture-source.json ]]; then
  SOURCE_VARIANT="$(node -e "const fs=require('node:fs');const v=JSON.parse(fs.readFileSync('.agents/architecture-source.json','utf8'));process.stdout.write(v.variant||v.architecture||'')")"
  if [[ -n "$SOURCE_VARIANT" && "$SOURCE_VARIANT" != "$VARIANT" ]]; then
    echo "release.json variant ($VARIANT) does not match .agents/architecture-source.json ($SOURCE_VARIANT)" >&2
    exit 1
  fi
fi
PROJECT_ID="${CFG_projectId:-${VARIANT}-app}"
ENTRY_NAME="${ENTRY_NAME:-${CFG_entryName:-$PROJECT_ID}}"
RELEASE_MODEL="${CFG_releaseModel:-symlink}"
WEB_ROOT="${WEB_ROOT:-${CFG_webRoot:-}}"
if [[ "$VARIANT" == "spa" && -z "$WEB_ROOT" ]]; then
  WEB_ROOT=/var/www
fi
APP_ROOT="${APP_ROOT:-${CFG_appRoot:-}}"

case "$VARIANT" in
  spa|ssr) ;;
  *) echo "Unsupported variant: ${VARIANT:-<missing>}" >&2; exit 1 ;;
esac

if [[ ! "$ENTRY_NAME" =~ ^[a-z0-9]+(-[a-z0-9]+)*$ ]]; then
  echo "entryName must be kebab-case: $ENTRY_NAME" >&2
  exit 1
fi

if [[ "$RELEASE_MODEL" != "symlink" ]]; then
  echo "releaseModel must be symlink (flat is not implemented yet): $RELEASE_MODEL" >&2
  exit 1
fi

if [[ -z "$APP_ROOT" ]]; then
  echo "--app-root is required when release.json has no appRoot" >&2
  exit 1
fi
if [[ "$APP_ROOT" != /* ]]; then
  echo "appRoot must be an absolute path: $APP_ROOT" >&2
  exit 1
fi
if [[ "$VARIANT" == "spa" ]]; then
  if [[ "$WEB_ROOT" != /* ]]; then
    echo "webRoot must be an absolute path: $WEB_ROOT" >&2
    exit 1
  fi
  if [[ "$APP_ROOT" == "$WEB_ROOT" || "$APP_ROOT" == "$WEB_ROOT"/* ]]; then
    echo "appRoot must not be inside webRoot: appRoot=$APP_ROOT webRoot=$WEB_ROOT" >&2
    exit 1
  fi
fi

mkdir -p "$APP_ROOT"
APP_ROOT="$(node -e "const fs=require('node:fs');console.log(fs.realpathSync(process.argv[1]))" "$APP_ROOT")"
mkdir -p "$APP_ROOT/releases" "$APP_ROOT/shared"

if command -v sha256sum >/dev/null 2>&1; then
  HASH_CMD=(sha256sum)
else
  HASH_CMD=(shasum -a 256)
fi

# 把键名并入 PM2_ENV_ALLOWLIST，重复键只保留一次。
# 白名单只放行显式声明的键，不展开 process.env，避免部署机上的无关凭证被带进应用进程。
append_pm2_allowlist() {
  local incoming="$1"
  local key merged="${PM2_ENV_ALLOWLIST:-}"
  local IFS=','

  for key in $incoming; do
    [[ -z "$key" ]] && continue
    case ",${merged}," in
      *",${key},"*) ;;
      *) merged="${merged:+$merged,}$key" ;;
    esac
  done

  export PM2_ENV_ALLOWLIST="$merged"
}

# 读取制品内的 .runtime-env：先导出到部署进程，再移到 shared/env/<release-id>.env。
# 该文件永远不留在 release 目录里，避免通过入口软链被公网读到。
load_runtime_env() {
  local release_dir="$1"
  local release_key="${RELEASE_ID:-$(basename "$release_dir")}"
  local source_file="$release_dir/.runtime-env"
  local saved_file="$APP_ROOT/shared/env/${release_key}.env"

  if [[ ! -f "$source_file" && -f "$saved_file" ]]; then
    source_file="$saved_file"
  fi
  [[ -f "$source_file" ]] || return 0

  local line key keys=""
  while IFS= read -r line; do
    [[ -z "$line" || "$line" == \#* ]] && continue
    key="${line%%=*}"
    if [[ ! "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]]; then
      echo "Ignoring invalid runtime env line in ${source_file}" >&2
      continue
    fi
    export "$line"
    keys="${keys:+$keys,}$key"
  done < "$source_file"

  append_pm2_allowlist "$keys"

  if [[ -f "$release_dir/.runtime-env" ]]; then
    mkdir -p "$APP_ROOT/shared/env"
    chmod 600 "$release_dir/.runtime-env" 2>/dev/null || true
    mv "$release_dir/.runtime-env" "$saved_file"
    chmod 600 "$saved_file" 2>/dev/null || true
  fi
}

# 读取部署期追加的环境变量文件，导出并并入 PM2 白名单。
#
# 用途：某些键只在部署机上存在（流水线拿不到），构建期无法写进制品；白名单只放行显式声明的键，
# 所以这些键必须显式列出。缺省读 shared/env/deploy.env，也可以用 --env-file 指定。
# 与 .runtime-env 的区别：那个随制品走并在部署后移入 shared/env；这个只存在于部署机，不进制品。
load_deploy_env_file() {
  local file="${DEPLOY_ENV_FILE:-$APP_ROOT/shared/env/deploy.env}"

  if [[ -z "${DEPLOY_ENV_FILE:-}" && ! -f "$file" ]]; then
    return 0
  fi
  if [[ ! -f "$file" ]]; then
    echo "deploy env file not found: $file" >&2
    return 1
  fi

  local line key keys=""
  while IFS= read -r line || [[ -n "$line" ]]; do
    line="${line%$'\r'}"
    [[ -z "$line" || "$line" == \#* ]] && continue
    if [[ "$line" != *=* ]]; then
      echo "Invalid deploy env line (missing '='): ${file}" >&2
      return 1
    fi
    key="${line%%=*}"
    if [[ ! "$key" =~ ^[A-Z_][A-Z0-9_]*$ ]]; then
      echo "Invalid deploy env key: ${key}（${file}）" >&2
      return 1
    fi
    export "$line"
    keys="${keys:+$keys,}$key"
  done < "$file"

  append_pm2_allowlist "$keys"
  [[ -n "$keys" ]] && echo "Loaded deploy-time env keys from ${file}: ${keys}"

  return 0
}

# 部署期追加键必须在任何发布动作之前校验并导出：文件不合法就立刻失败，不留下半成品 release。
# SPA 不走 PM2，白名单对它没有意义，因此只在 SSR 生效。
if [[ "$VARIANT" == "ssr" ]]; then
  load_deploy_env_file
elif [[ -n "$DEPLOY_ENV_FILE" ]]; then
  echo "WARN: --env-file is ignored for ${VARIANT} deployments (no PM2)" >&2
fi

# 跨平台解析软链目标；readlink -f 在 BSD/macOS 不可用。
resolve_link() {
  node -e "const fs=require('node:fs');console.log(fs.realpathSync(process.argv[1]))" "$1"
}

# 解析软链的绝对目标，即使目标暂时不存在也返回（用于判定槽位归属）。
link_target_absolute() {
  node -e '
    const fs = require("node:fs");
    const path = require("node:path");
    const link = process.argv[1];
    process.stdout.write(path.resolve(path.dirname(link), fs.readlinkSync(link)));
  ' "$1"
}

atomic_link() {
  local target="$1" link="$2" tmp="$3"
  rm -f "$tmp"
  ln -s "$target" "$tmp"
  if mv -Tf "$tmp" "$link" 2>/dev/null; then
    return 0
  fi
  # BSD mv 没有 -T；回退到 ln -sfn（非严格原子，但等效可用）。
  rm -f "$tmp"
  ln -sfn "$target" "$link"
}

# 发布根身份：防止把 B 项目部署进 A 项目的目录。
ensure_identity() {
  local identity_file="$APP_ROOT/.app-identity"
  local expected actual
  expected="$(printf 'projectId=%s\nentryName=%s\nwebRoot=%s\nappRoot=%s' "$PROJECT_ID" "$ENTRY_NAME" "$WEB_ROOT" "$APP_ROOT")"

  if [[ -f "$identity_file" ]]; then
    actual="$(cat "$identity_file")"
    if [[ "$actual" != "$expected" ]]; then
      echo "Deployment root identity mismatch: $APP_ROOT" >&2
      printf '  expected:\n%s\n  actual:\n%s\n' "$expected" "$actual" >&2
      exit 1
    fi
  else
    printf '%s' "$expected" > "$identity_file"
  fi
}

ENTRY_LINK=""
if [[ "$VARIANT" == "spa" && "$NO_ENTRY_LINK" != "true" ]]; then
  ENTRY_LINK="$WEB_ROOT/$ENTRY_NAME"
fi

# 槽位归属校验：入口软链必须指向自己的 appRoot；不是软链或指向别处都拒绝，绝不删除。
check_entry_link() {
  [[ -z "$ENTRY_LINK" ]] && return 0

  if [[ -L "$ENTRY_LINK" ]]; then
    local target
    target="$(link_target_absolute "$ENTRY_LINK")"
    target="$(node -e '
      const fs = require("node:fs");
      try { process.stdout.write(fs.realpathSync(process.argv[1])); }
      catch { process.stdout.write(process.argv[1]); }
    ' "$target")"
    case "$target" in
      "$APP_ROOT"/*) return 0 ;;
      *)
        echo "Entry link $ENTRY_LINK points to another app: $target" >&2
        echo "Refusing to switch it. Remove it manually if it is stale." >&2
        exit 1
        ;;
    esac
  elif [[ -e "$ENTRY_LINK" ]]; then
    echo "Entry link path exists and is not a symlink: $ENTRY_LINK" >&2
    exit 1
  fi
}

ensure_entry_link() {
  [[ -z "$ENTRY_LINK" ]] && return 0
  [[ -L "$ENTRY_LINK" ]] && return 0

  mkdir -p "$WEB_ROOT"
  local web_root_real target
  web_root_real="$(node -e 'const fs=require("node:fs");process.stdout.write(fs.realpathSync(process.argv[1]))' "$WEB_ROOT")"
  target="$(node -e '
    const path = require("node:path");
    process.stdout.write(path.relative(process.argv[1], process.argv[2]));
  ' "$web_root_real" "$APP_ROOT/current")"
  ln -s "$target" "$ENTRY_LINK"
  echo "Created entry link: $ENTRY_LINK -> $target"
}

verify_checksums() {
  local dir="$1"
  [[ "$SKIP_VERIFY" == "true" ]] && return 0
  [[ -f "$dir/SHA256SUMS" ]] || { echo "Missing SHA256SUMS in $dir" >&2; return 1; }
  (cd "$dir" && "${HASH_CMD[@]}" -c SHA256SUMS >/dev/null)
}

# 读取制品内的 build-meta.json；没有则返回空，由调用方决定是否失败。
artifact_meta() {
  if [[ -d "$ARTIFACT" ]]; then
    cat "$ARTIFACT/build-meta.json" 2>/dev/null || true
    return 0
  fi

  local entry
  entry="$(tar -tzf "$ARTIFACT" 2>/dev/null | grep -m1 -E '(^|/)build-meta\.json$' || true)"
  [[ -n "$entry" ]] || return 0
  tar -xOzf "$ARTIFACT" "$entry" 2>/dev/null || true
}

# 从 stdin 的 JSON 里取一个顶层字段；解析失败返回空。
json_field() {
  node -e '
    let body = "";
    process.stdin.on("data", (chunk) => { body += chunk; });
    process.stdin.on("end", () => {
      try { process.stdout.write(String(JSON.parse(body)[process.argv[1]] ?? "")); } catch { /* 非 JSON 时保持空 */ }
    });
  ' "$1"
}

# 解包到临时目录，校验通过后再原子改名为 release 目录，避免留下半成品。
stage_release() {
  local staging="$APP_ROOT/.incoming-$RELEASE_ID"
  rm -rf "$staging"
  mkdir -p "$staging"

  if [[ -d "$ARTIFACT" ]]; then
    cp -a "$ARTIFACT/." "$staging/"
  else
    tar -xzf "$ARTIFACT" -C "$staging"
  fi

  verify_checksums "$staging"
  mv "$staging" "$RELEASE_DIR"
}

health_check() {
  if [[ -z "$HEALTH_URL" ]]; then
    echo "WARN: --health-url not set; skipping HTTP health check" >&2
    return 0
  fi
  command -v curl >/dev/null 2>&1 || { echo "curl is required for health check" >&2; return 1; }

  local attempt body received
  for ((attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt += 1)); do
    if body="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null && printf '\n')"; then
      if [[ -n "$RELEASE_ID" ]]; then
        received="$(printf '%s' "$body" | json_field releaseId)"
        if [[ -n "$received" && "$received" != "$RELEASE_ID" ]]; then
          echo "Health check releaseId mismatch: expected $RELEASE_ID, got $received" >&2
          if ((attempt < HEALTH_ATTEMPTS)); then sleep "$HEALTH_INTERVAL"; fi
          continue
        fi
      fi
      return 0
    fi
    if ((attempt < HEALTH_ATTEMPTS)); then sleep "$HEALTH_INTERVAL"; fi
  done

  return 1
}

reload_app() {
  local release_dir="$1"
  [[ "$NO_RELOAD" == "true" ]] && return 0

  if [[ "$VARIANT" == "ssr" ]]; then
    echo "PM2 env allowlist: ${PM2_ENV_ALLOWLIST:-<empty>}"
    (cd "$release_dir" && PROJECT_ID="$ENTRY_NAME" pm2 startOrReload ecosystem.config.cjs --update-env)
  else
    nginx -t
    nginx -s reload
  fi
}

# CDN 刷新必须指向版本端点；失败时返回非 0，让流水线重试或人工处理。
purge_cdn() {
  local release_id="$1"
  [[ -z "$CDN_PURGE_CMD" ]] && return 0

  echo "Purging CDN cache for release $release_id"
  if ! RELEASE_ID="$release_id" APP_ROOT="$APP_ROOT" HEALTH_URL="$HEALTH_URL" bash -c "$CDN_PURGE_CMD"; then
    echo "CDN purge failed; version endpoint may stay stale" >&2
    return 1
  fi
}

RELEASES_LOG="$APP_ROOT/shared/releases.log"
record_release() {
  mkdir -p "$(dirname "$RELEASES_LOG")"
  if ! grep -qxF "$RELEASE_ID" "$RELEASES_LOG" 2>/dev/null; then
    printf '%s\n' "$RELEASE_ID" >> "$RELEASES_LOG"
  fi
}

# 按发布顺序取 current 之前最近的一版；比单个 previous 链接更抗“历史制品重放”。
previous_from_log() {
  local current_id="$1"
  [[ -f "$RELEASES_LOG" ]] || return 1

  local line previous="" found=false
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ "$line" == "$current_id" ]]; then
      found=true
      break
    fi
    previous="$line"
  done < "$RELEASES_LOG"

  [[ "$found" == "true" && -n "$previous" ]] || return 1
  printf '%s' "$previous"
}

# 防并发发布：优先 flock，没有则用 mkdir 锁。
if command -v flock >/dev/null 2>&1; then
  exec 9>"$APP_ROOT/.deploy.lock"
  flock -n 9 || { echo "another deploy is running" >&2; exit 1; }
else
  LOCK_DIR="$APP_ROOT/.deploy.lock"
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    echo "another deploy is running (remove $LOCK_DIR if stale)" >&2
    exit 1
  fi
  trap 'rmdir "$LOCK_DIR" 2>/dev/null || true' EXIT
fi

CURRENT_LINK="$APP_ROOT/current"
PREVIOUS_LINK="$APP_ROOT/previous"

if [[ "$COMMAND" == "release" ]]; then
  [[ -n "$ARTIFACT" || -n "$RELEASE_ID" ]] || {
    echo "--artifact or --release-id is required for release" >&2
    exit 1
  }

  ensure_identity
  check_entry_link

  artifact_meta_json=""
  if [[ -n "$ARTIFACT" && -e "$ARTIFACT" ]]; then
    artifact_meta_json="$(artifact_meta)"
    if [[ -n "$artifact_meta_json" ]]; then
      artifact_project="$(printf '%s' "$artifact_meta_json" | json_field projectId)"
      artifact_entry="$(printf '%s' "$artifact_meta_json" | json_field entryName)"
      if [[ -n "$artifact_project" && "$artifact_project" != "$PROJECT_ID" ]]; then
        echo "Artifact belongs to another project: $artifact_project (expected $PROJECT_ID)" >&2
        exit 1
      fi
      if [[ -n "$artifact_entry" && "$artifact_entry" != "$ENTRY_NAME" ]]; then
        echo "Artifact belongs to another entry: $artifact_entry (expected $ENTRY_NAME)" >&2
        exit 1
      fi
    fi

    if [[ -z "$RELEASE_ID" ]]; then
      RELEASE_ID="$(printf '%s' "$artifact_meta_json" | json_field releaseId)"
    fi
  fi

  [[ -n "$RELEASE_ID" ]] || { echo "--release-id is required when the artifact has no build-meta.json" >&2; exit 1; }

  RELEASE_DIR="$APP_ROOT/releases/$RELEASE_ID"
  if [[ -e "$RELEASE_DIR" ]]; then
    # 云效回滚会重新执行历史部署脚本；同一 release-id 可能已存在。
    echo "Release $RELEASE_ID already exists; verifying and reusing it"
    verify_checksums "$RELEASE_DIR"
  else
    [[ -e "$ARTIFACT" ]] || { echo "artifact not found: $ARTIFACT" >&2; exit 1; }
    stage_release
  fi

  if [[ "$VARIANT" == "spa" ]]; then
    [[ -f "$RELEASE_DIR/index.html" ]] || { echo "Missing index.html in $RELEASE_DIR" >&2; exit 1; }
    [[ -f "$RELEASE_DIR/version.json" ]] || { echo "Missing version.json in $RELEASE_DIR" >&2; exit 1; }
  fi

  load_runtime_env "$RELEASE_DIR"

  CURRENT_BEFORE=""
  if [[ -L "$CURRENT_LINK" ]]; then
    CURRENT_BEFORE="$(resolve_link "$CURRENT_LINK" 2>/dev/null || true)"
  fi

  atomic_link "releases/$RELEASE_ID" "$CURRENT_LINK" "$APP_ROOT/.current.tmp"
  ensure_entry_link

  # SSR 要先启动新进程再探活；SPA 切软链后 Nginx 已能读到新文件。
  if [[ "$VARIANT" == "ssr" ]]; then
    reload_app "$RELEASE_DIR"
  fi

  if ! health_check; then
    echo "health check failed; rolling back" >&2
    if [[ -n "$CURRENT_BEFORE" ]]; then
      atomic_link "releases/$(basename "$CURRENT_BEFORE")" "$CURRENT_LINK" "$APP_ROOT/.current.tmp"
      reload_app "$CURRENT_BEFORE"
    else
      rm -f "$CURRENT_LINK"
    fi
    exit 1
  fi

  if [[ "$VARIANT" == "spa" ]]; then
    reload_app "$RELEASE_DIR"
  fi

  if [[ -n "$CURRENT_BEFORE" && "$(basename "$CURRENT_BEFORE")" != "$RELEASE_ID" ]]; then
    atomic_link "releases/$(basename "$CURRENT_BEFORE")" "$PREVIOUS_LINK" "$APP_ROOT/.previous.tmp"
  fi

  record_release

  if ! purge_cdn "$RELEASE_ID"; then
    exit 1
  fi

  echo "Released $RELEASE_ID to $CURRENT_LINK"
  exit 0
fi

# rollback
ensure_identity
check_entry_link

CURRENT_ID=""
if [[ -L "$CURRENT_LINK" ]]; then
  CURRENT_ID="$(basename "$(resolve_link "$CURRENT_LINK")")"
fi

if [[ -n "$TARGET_RELEASE" ]]; then
  TARGET_DIR="$APP_ROOT/releases/$TARGET_RELEASE"
elif [[ -n "$CURRENT_ID" && -f "$RELEASES_LOG" ]] && grep -qxF "$CURRENT_ID" "$RELEASES_LOG"; then
  # 当前版本在发布日志里：只用日志里它之前的一版，避免 previous 被“历史制品重放”反转后往前滚。
  if ! TARGET_RELEASE="$(previous_from_log "$CURRENT_ID")"; then
    echo "no earlier release than $CURRENT_ID in $RELEASES_LOG; pass --to <id>" >&2
    exit 1
  fi
  TARGET_DIR="$APP_ROOT/releases/$TARGET_RELEASE"
elif [[ -L "$PREVIOUS_LINK" ]]; then
  TARGET_DIR="$(resolve_link "$PREVIOUS_LINK")"
  TARGET_RELEASE="$(basename "$TARGET_DIR")"
else
  echo "no previous release; pass --to <id>" >&2
  exit 1
fi
[[ -d "$TARGET_DIR" ]] || { echo "release not found: $TARGET_DIR" >&2; exit 1; }

RELEASE_ID="$TARGET_RELEASE"
load_runtime_env "$TARGET_DIR"

CURRENT_BEFORE=""
if [[ -L "$CURRENT_LINK" ]]; then
  CURRENT_BEFORE="$(resolve_link "$CURRENT_LINK" 2>/dev/null || true)"
fi

atomic_link "releases/$TARGET_RELEASE" "$CURRENT_LINK" "$APP_ROOT/.current.tmp"
ensure_entry_link
if [[ "$VARIANT" == "ssr" ]]; then
  reload_app "$TARGET_DIR"
fi

if ! health_check; then
  echo "rollback health check failed" >&2
  if [[ -n "$CURRENT_BEFORE" ]]; then
    atomic_link "releases/$(basename "$CURRENT_BEFORE")" "$CURRENT_LINK" "$APP_ROOT/.current.tmp"
    reload_app "$CURRENT_BEFORE"
  fi
  exit 1
fi

if [[ "$VARIANT" == "spa" ]]; then
  reload_app "$TARGET_DIR"
fi

if [[ -n "$CURRENT_BEFORE" ]]; then
  atomic_link "releases/$(basename "$CURRENT_BEFORE")" "$PREVIOUS_LINK" "$APP_ROOT/.previous.tmp"
fi

if ! purge_cdn "$TARGET_RELEASE"; then
  exit 1
fi

echo "Rolled back to $TARGET_RELEASE"

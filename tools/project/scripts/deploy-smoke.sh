#!/usr/bin/env bash
#
# 本地 Docker 部署冒烟：真实 nginx + deploy.sh + compose 拓扑，覆盖独立 SPA/SSR 与 monorepo。
#
# - 应用集合从 release 配置推导：根 config/deploy/release.json 或 apps/*/config/deploy/release.json
# - compose 由 scripts/render-compose.mjs 生成：edge + deployer + 每个 SSR 一个 app-<entry>
# - 部署文件走 named volume，不 bind mount 宿主机目录；脚本/制品用 docker compose cp 复制进容器
#
# 用法：
#   bash scripts/deploy-smoke.sh
#   PORT=18080 KEEP=1 bash scripts/deploy-smoke.sh
#
set -Eeuo pipefail
export COPYFILE_DISABLE=1

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SMOKE_DIR="${SMOKE_DIR:-$ROOT_DIR/output/deploy-smoke}"
PORT="${PORT:-18080}"
COMPOSE_PROJECT="${COMPOSE_PROJECT:-deploy-smoke-$$}"
NGINX_IMAGE="${NGINX_IMAGE:-nginx:1.27-alpine}"
NODE_IMAGE="${NODE_IMAGE:-node:24-bookworm-slim}"

case "${KEEP:-false}" in
  1|true|yes) KEEP=true ;;
  *) KEEP=false ;;
esac

failures=0
pass() { printf '  ok   %s\n' "$1"; }
fail() { printf '  FAIL %s\n' "$1" >&2; failures=$((failures + 1)); }

COMPOSE=(docker compose -f "$SMOKE_DIR/compose.yml" -p "$COMPOSE_PROJECT")

cleanup() {
  if [[ "$KEEP" == "true" ]]; then
    echo
    echo "已保留现场（KEEP=1）："
    echo "  目录    $SMOKE_DIR"
    echo "  项目    $COMPOSE_PROJECT"
    echo "  compose ${COMPOSE[*]}"
    echo "  查看    ${COMPOSE[*]} ps; ${COMPOSE[*]} exec deployer sh"
    echo "  清理    ${COMPOSE[*]} down -v --remove-orphans; rm -rf $SMOKE_DIR"
    return 0
  fi

  if [[ "$failures" -eq 0 ]]; then
    "${COMPOSE[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$SMOKE_DIR"
  else
    "${COMPOSE[@]}" down --remove-orphans >/dev/null 2>&1 || true
    echo "冒烟失败，保留现场：$SMOKE_DIR" >&2
  fi
}
trap cleanup EXIT

command -v docker >/dev/null 2>&1 || { echo "docker 不可用，跳过部署冒烟" >&2; exit 0; }
docker compose version >/dev/null 2>&1 || { echo "docker compose 不可用，跳过部署冒烟" >&2; exit 0; }
command -v curl >/dev/null 2>&1 || { echo "curl 不可用，跳过部署冒烟" >&2; exit 0; }

# 1. 发现应用
APP_DIRS=()
if [[ -f config/deploy/release.json ]]; then
  APP_DIRS=(".")
else
  for directory in apps/*/; do
    [[ -d "$directory" ]] || continue
    [[ -f "${directory}config/deploy/release.json" ]] || continue
    APP_DIRS+=("${directory%/}")
  done
fi
[[ "${#APP_DIRS[@]}" -gt 0 ]] || { echo "没有找到 release 配置" >&2; exit 1; }

app_field() {
  node -e '
    const fs = require("node:fs");
    const config = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    process.stdout.write(String(config[process.argv[2]] ?? ""));
  ' "$1/config/deploy/release.json" "$2"
}

COMPOSE_TOOL="$ROOT_DIR/scripts/render-compose.mjs"
if [[ ! -f "$COMPOSE_TOOL" ]]; then
  COMPOSE_TOOL="${APP_DIRS[0]}/scripts/render-compose.mjs"
fi
RENDER_TOOL="$ROOT_DIR/scripts/render-nginx.mjs"
if [[ ! -f "$RENDER_TOOL" ]]; then
  RENDER_TOOL="${APP_DIRS[0]}/scripts/render-nginx.mjs"
fi

rm -rf "$SMOKE_DIR"
mkdir -p "$SMOKE_DIR/configs" "$SMOKE_DIR/artifacts" "$SMOKE_DIR/nginx"

if command -v sha256sum >/dev/null 2>&1; then
  HASH_CMD=(sha256sum)
else
  HASH_CMD=(shasum -a 256)
fi

# 2. 生成容器内运行配置：webRoot=/var/www、appRoot=/srv/<entry>、按类型给 host/upstream
RENDER_CONFIGS=()
TEMPLATES=()
HOSTS=()
for app_dir in "${APP_DIRS[@]}"; do
  entry="$(app_field "$app_dir" entryName)"
  variant="$(app_field "$app_dir" variant)"
  RENDER_CONFIG="$SMOKE_DIR/configs/$entry.json"
  node - "$app_dir/config/deploy/release.json" "$RENDER_CONFIG" <<'NODE'
const fs = require('node:fs');
const [source, target] = process.argv.slice(2);
const config = JSON.parse(fs.readFileSync(source, 'utf8'));
const render = { ...config, appRoot: `/srv/${config.entryName}`, webRoot: '/var/www' };
if (config.variant === 'ssr') {
  render.appUpstream = `http://app-${config.entryName}:3001`;
  render.publicHost = `${config.entryName}.ssr.test`;
} else {
  render.apiUpstream = '';
  render.publicHost = 'web.test';
}
fs.writeFileSync(target, `${JSON.stringify(render, null, 2)}\n`);
NODE
  RENDER_CONFIGS+=("$RENDER_CONFIG")
  TEMPLATES+=("$app_dir/docs/deployment/nginx.example.conf")
  HOSTS+=("$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).publicHost)' "$RENDER_CONFIG")")
done

CONFIG_LIST="$(IFS=,; echo "${RENDER_CONFIGS[*]}")"
TEMPLATE_LIST="$(IFS=,; echo "${TEMPLATES[*]}")"
node "$RENDER_TOOL" --configs "$CONFIG_LIST" --templates "$TEMPLATE_LIST" --out "$SMOKE_DIR/nginx/default.conf"

# 3. 生成 compose
node "$COMPOSE_TOOL" \
  --root "$ROOT_DIR" \
  --out "$SMOKE_DIR/compose.yml" \
  --port "$PORT" \
  --nginx-image "$NGINX_IMAGE" \
  --node-image "$NODE_IMAGE"

# 4. 为每个应用造两版假制品
make_artifact() {
  local app_dir="$1" release_id="$2" output="$3"
  local entry variant bff
  entry="$(app_field "$app_dir" entryName)"
  variant="$(app_field "$app_dir" variant)"
  bff="$(app_field "$app_dir" bffPrefix)"
  local staging="$SMOKE_DIR/artifacts/$entry-$release_id"
  rm -rf "$staging"
  mkdir -p "$staging/assets"

  printf '{"releaseId":"%s","variant":"%s","projectId":"%s","entryName":"%s"}\n' \
    "$release_id" "$variant" "$entry" "$entry" > "$staging/build-meta.json"

  if [[ "$variant" == "spa" ]]; then
    local base
    base="$(app_field "$app_dir" basePath)"
    printf '<html><body>%s-%s</body></html>\n' "$entry" "$release_id" > "$staging/index.html"
    printf '{"releaseId":"%s","basePath":"%s"}\n' "$release_id" "$base" > "$staging/version.json"
    printf 'console.log("%s")\n' "$release_id" > "$staging/assets/app.js"
  else
    printf 'APP_ENV=prod\n' > "$staging/.runtime-env"
    cat > "$staging/server.js" <<EOF
const http = require('node:http');
const releaseId = '${release_id}';
const prefix = '${bff}';
http.createServer((request, response) => {
  if (request.url === '/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<html><body>${entry}-' + releaseId + '</body></html>');
    return;
  }
  if (request.url === prefix + '/version') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ releaseId }));
    return;
  }
  if (request.url === prefix + '/health') {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"status":"ok"}');
    return;
  }
  response.writeHead(404);
  response.end();
}).listen(3001);
EOF
  fi

  (cd "$staging" && find . -type f ! -name SHA256SUMS ! -name .runtime-env -exec "${HASH_CMD[@]}" {} + | sort -k2 > SHA256SUMS)
  tar -czf "$output" -C "$staging" .
}

ARTIFACTS=()
RELEASE_IDS=()
for app_dir in "${APP_DIRS[@]}"; do
  entry="$(app_field "$app_dir" entryName)"
  artifact1="$SMOKE_DIR/artifacts/$entry-r1.tar.gz"
  artifact2="$SMOKE_DIR/artifacts/$entry-r2.tar.gz"
  make_artifact "$app_dir" "$entry-r1" "$artifact1"
  make_artifact "$app_dir" "$entry-r2" "$artifact2"
  ARTIFACTS+=("$artifact1|$artifact2")
  RELEASE_IDS+=("$entry-r2")
done

echo "1. 启动 edge + deployer（${#APP_DIRS[@]} 个应用）"
"${COMPOSE[@]}" up -d edge deployer >/dev/null

for attempt in $(seq 1 30); do
  "${COMPOSE[@]}" exec -T edge nginx -t >/dev/null 2>&1 && break
  [[ "$attempt" -eq 30 ]] && { echo 'edge 未就绪' >&2; exit 1; }
  sleep 0.5
done

# 5. 逐应用部署：复制脚本/制品/配置到 deployer，deploy.sh 写 named volume
deploy_app() {
  local app_dir="$1" entry="$2" artifact="$3" release_id="$4"
  "${COMPOSE[@]}" exec -T deployer mkdir -p "/workspace/$entry/config/deploy" "/workspace/$entry/scripts"
  "${COMPOSE[@]}" cp "$app_dir/scripts/." "deployer:/workspace/$entry/scripts/" >/dev/null
  "${COMPOSE[@]}" cp "$SMOKE_DIR/configs/$entry.json" "deployer:/workspace/$entry/config/deploy/release.json" >/dev/null
  "${COMPOSE[@]}" cp "$artifact" "deployer:/artifacts/$entry-$release_id.tar.gz" >/dev/null
  "${COMPOSE[@]}" exec -T deployer bash "/workspace/$entry/scripts/deploy.sh" release \
    --release-config "/workspace/$entry/config/deploy/release.json" \
    --artifact "/artifacts/$entry-$release_id.tar.gz" \
    --no-reload >/dev/null
}

echo '2. 部署 r1 与 r2'
for index in "${!APP_DIRS[@]}"; do
  app_dir="${APP_DIRS[$index]}"
  entry="$(app_field "$app_dir" entryName)"
  artifact1="${ARTIFACTS[$index]%%|*}"
  artifact2="${ARTIFACTS[$index]#*|}"
  deploy_app "$app_dir" "$entry" "$artifact1" r1
  deploy_app "$app_dir" "$entry" "$artifact2" r2
  pass "$entry 已部署 r1 -> r2"
done

echo '3. 启动 SSR 应用并加载 nginx 配置'
for app_dir in "${APP_DIRS[@]}"; do
  if [[ "$(app_field "$app_dir" variant)" == "ssr" ]]; then
    entry="$(app_field "$app_dir" entryName)"
    "${COMPOSE[@]}" up -d "app-$entry" >/dev/null
  fi
done

"${COMPOSE[@]}" cp "$SMOKE_DIR/nginx/default.conf" edge:/etc/nginx/conf.d/default.conf >/dev/null >/dev/null
"${COMPOSE[@]}" exec -T edge nginx -t >/dev/null
"${COMPOSE[@]}" exec -T edge nginx -s reload >/dev/null

FIRST_VARIANT="$(app_field "${APP_DIRS[0]}" variant)"
if [[ "$FIRST_VARIANT" == "spa" ]]; then
  WAIT_PATH="$(app_field "${APP_DIRS[0]}" basePath)"
else
  WAIT_PATH="/"
fi
for attempt in $(seq 1 30); do
  if curl -fsS -o /dev/null -H "Host: ${HOSTS[0]}" "http://127.0.0.1:${PORT}${WAIT_PATH}" 2>/dev/null; then
    break
  fi
  [[ "$attempt" -eq 30 ]] && { echo 'nginx 未就绪' >&2; exit 1; }
  sleep 0.5
done

status() { curl -s -o /dev/null -w '%{http_code}' -H "Host: $1" "http://127.0.0.1:${PORT}$2"; }
body() { curl -s -H "Host: $1" "http://127.0.0.1:${PORT}$2"; }
header() {
  curl -sI -H "Host: $1" "http://127.0.0.1:${PORT}$2" | tr -d '\r' \
    | awk -F': ' -v name="$3" 'tolower($1) == tolower(name) { print $2 }'
}
expect_status() {
  local label="$1" expected="$2" host="$3" path="$4" actual
  actual="$(status "$host" "$path")"
  [[ "$actual" == "$expected" ]] && pass "$label" || fail "$label（期望 $expected，实际 $actual）"
}

echo '4. 断言每个应用'
for index in "${!APP_DIRS[@]}"; do
  app_dir="${APP_DIRS[$index]}"
  entry="$(app_field "$app_dir" entryName)"
  variant="$(app_field "$app_dir" variant)"
  host="${HOSTS[$index]}"
  release_id="${RELEASE_IDS[$index]}"

  if [[ "$variant" == "spa" ]]; then
    base="$(app_field "$app_dir" basePath)"
    expect_status "$entry 入口 200" 200 "$host" "$base"
    [[ "$(body "$host" "${base}version.json")" == *"\"releaseId\":\"$release_id\""* ]] \
      && pass "$entry 版本为 $release_id" || fail "$entry 版本不是 $release_id"
    [[ "$(header "$host" "${base}version.json" Cache-Control)" == *no-store* ]] \
      && pass "$entry version no-store" || fail "$entry version 缺 no-store"
    expect_status "$entry history fallback 200" 200 "$host" "${base}workspace"
    [[ "$(body "$host" "${base}workspace")" == *"$entry-$release_id"* ]] \
      && pass "$entry fallback 返回入口" || fail "$entry fallback 未返回入口"
    expect_status "$entry 缺失 js 404" 404 "$host" "${base}assets/missing.js"
    expect_status "$entry build-meta 404" 404 "$host" "${base}build-meta.json"
    expect_status "$entry SHA256SUMS 404" 404 "$host" "${base}SHA256SUMS"
    expect_status "$entry .deploy 不可读" 403 "$host" "${base}.deploy/nginx/$entry.conf"
    expect_status "$entry 隐藏文件不可读" 403 "$host" "${base}.env"
  else
    bff="$(app_field "$app_dir" bffPrefix)"
    expect_status "$entry SSR 入口 200" 200 "$host" /
    [[ "$(body "$host" /)" == *"$entry-$release_id"* ]] && pass "$entry SSR 入口版本正确" || fail "$entry SSR 入口版本错误"
    expect_status "$entry SSR version 200" 200 "$host" "$bff/version"
    [[ "$(body "$host" "$bff/version")" == *"\"releaseId\":\"$release_id\""* ]] \
      && pass "$entry SSR version releaseId 正确" || fail "$entry SSR version releaseId 错误"
    [[ "$(header "$host" "$bff/version" Cache-Control)" == *no-store* ]] \
      && pass "$entry SSR version no-store" || fail "$entry SSR version 缺 no-store"
    expect_status "$entry SSR health 200" 200 "$host" "$bff/health"
  fi
done

echo '5. 项目隔离'
if [[ "${#APP_DIRS[@]}" -ge 2 ]]; then
  first_entry="$(app_field "${APP_DIRS[0]}" entryName)"
  second_entry="$(app_field "${APP_DIRS[1]}" entryName)"
  first_artifact="${ARTIFACTS[0]#*|}"
  second_dir="${APP_DIRS[1]}"
  "${COMPOSE[@]}" cp "$first_artifact" "deployer:/artifacts/cross-$first_entry.tar.gz" >/dev/null
  if "${COMPOSE[@]}" exec -T deployer bash "/workspace/$second_entry/scripts/deploy.sh" release \
    --release-config "/workspace/$second_entry/config/deploy/release.json" \
    --artifact "/artifacts/cross-$first_entry.tar.gz" --no-reload >/dev/null 2>&1; then
    fail '跨项目制品应被拒绝'
  else
    pass '跨项目制品被拒绝'
  fi
  second_host="$(node -e 'const fs=require("node:fs");process.stdout.write(JSON.parse(fs.readFileSync(process.argv[1],"utf8")).publicHost)' "$SMOKE_DIR/configs/$second_entry.json")"
  if [[ "$(app_field "$second_dir" variant)" == "spa" ]]; then
    second_path="$(app_field "$second_dir" basePath)"
  else
    second_path="$(app_field "$second_dir" bffPrefix)/version"
  fi
  expect_status "$second_entry 未被污染" 200 "$second_host" "$second_path"
else
  echo '  (单应用，跳过跨项目检查)'
fi

echo '6. 回滚到 r1'
for index in "${!APP_DIRS[@]}"; do
  app_dir="${APP_DIRS[$index]}"
  entry="$(app_field "$app_dir" entryName)"
  variant="$(app_field "$app_dir" variant)"
  host="${HOSTS[$index]}"
  "${COMPOSE[@]}" exec -T deployer bash "/workspace/$entry/scripts/deploy.sh" rollback \
    --release-config "/workspace/$entry/config/deploy/release.json" --no-reload >/dev/null
  if [[ "$variant" == "ssr" ]]; then
    "${COMPOSE[@]}" restart "app-$entry" >/dev/null
    for attempt in $(seq 1 30); do
      curl -fsS -o /dev/null -H "Host: $host" "http://127.0.0.1:${PORT}/" 2>/dev/null && break
      sleep 0.5
    done
  fi
  if [[ "$variant" == "spa" ]]; then
    base="$(app_field "$app_dir" basePath)"
    [[ "$(body "$host" "${base}version.json")" == *"\"releaseId\":\"$entry-r1\""* ]] \
      && pass "$entry 已回滚 r1" || fail "$entry 回滚后版本错误"
  else
    bff="$(app_field "$app_dir" bffPrefix)"
    [[ "$(body "$host" "$bff/version")" == *"\"releaseId\":\"$entry-r1\""* ]] \
      && pass "$entry 已回滚 r1" || fail "$entry 回滚后版本错误"
  fi
done

echo
if [[ "$failures" -gt 0 ]]; then
  echo "部署冒烟失败：${failures} 项" >&2
  exit 1
fi
echo "部署冒烟通过：${#APP_DIRS[@]} 个应用（SPA/SSR/monorepo），部署、隔离与回滚"

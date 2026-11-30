#!/usr/bin/env bash
#
# 本地 Docker 部署冒烟：用真实 nginx + 假制品验证固定槽位、回滚与公网暴露面。
# 不替代质量门禁，只用于发布链路回归；需要本机有 docker 与 curl。
# 制品和软链是复制进容器 /smoke 下的，不 bind mount 宿主机目录，和真实部署到服务器一致。
#
# 用法：
#   bash scripts/deploy-smoke.sh
#   SMOKE_DIR=output/smoke PORT=18080 bash scripts/deploy-smoke.sh
#   KEEP=1 SMOKE_DIR=output/smoke PORT=18080 bash scripts/deploy-smoke.sh   # 保留现场供人工检查
#
set -Eeuo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

SMOKE_DIR="${SMOKE_DIR:-$ROOT_DIR/output/deploy-smoke}"
PORT="${PORT:-18080}"
NGINX_IMAGE="${NGINX_IMAGE:-nginx:1.27-alpine}"
CONTAINER_NAME="deploy-smoke-$$"
BASE_CONFIG="${BASE_CONFIG:-config/deploy/release.json}"
case "${KEEP:-false}" in
  1|true|yes) KEEP=true ;;
  *) KEEP=false ;;
esac

failures=0
pass() { printf '  ok   %s\n' "$1"; }
fail() { printf '  FAIL %s\n' "$1" >&2; failures=$((failures + 1)); }

cleanup() {
  if [[ "$KEEP" == "true" ]]; then
    echo
    echo "已保留现场（KEEP=1）："
    echo "  目录      $SMOKE_DIR"
    echo "  容器      $CONTAINER_NAME"
    echo "  入口软链  $SMOKE_DIR/web/spa-app -> $(readlink "$SMOKE_DIR/web/spa-app" 2>/dev/null || echo '<missing>')"
    echo "  current   $SMOKE_DIR/app-a/current -> $(readlink "$SMOKE_DIR/app-a/current" 2>/dev/null || echo '<missing>')"
    echo "  nginx     $SMOKE_DIR/nginx/default.conf"
    echo "  容器内    /smoke/web、/smoke/app-a、/smoke/app-b"
    echo "  查看      docker exec -it $CONTAINER_NAME sh"
    echo "  清理      docker rm -f $CONTAINER_NAME; rm -rf $SMOKE_DIR"
    return 0
  fi

  docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  if [[ "$failures" -eq 0 ]]; then
    rm -rf "$SMOKE_DIR"
  else
    echo "冒烟失败，保留现场：$SMOKE_DIR" >&2
  fi
}
trap cleanup EXIT

command -v docker >/dev/null 2>&1 || { echo "docker 不可用，跳过部署冒烟" >&2; exit 0; }
command -v curl >/dev/null 2>&1 || { echo "curl 不可用，跳过部署冒烟" >&2; exit 0; }

docker image inspect "$NGINX_IMAGE" >/dev/null 2>&1 || docker pull "$NGINX_IMAGE" >/dev/null

if command -v sha256sum >/dev/null 2>&1; then
  HASH_CMD=(sha256sum)
else
  HASH_CMD=(shasum -a 256)
fi

rm -rf "$SMOKE_DIR"
mkdir -p "$SMOKE_DIR/web" "$SMOKE_DIR/artifacts" "$SMOKE_DIR/nginx"

# 生成两套配置：宿主机路径给 deploy.sh，容器内 /smoke 路径给 nginx 渲染。
node - "$BASE_CONFIG" "$SMOKE_DIR" <<'NODE'
const fs = require('node:fs');
const path = require('node:path');
const [basePath, smokeDir] = process.argv.slice(2);
const base = JSON.parse(fs.readFileSync(basePath, 'utf8'));

const projectA = {
  ...base,
  projectId: 'spa-app',
  entryName: 'spa-app',
  basePath: '/spa-app/',
  webRoot: path.join(smokeDir, 'web'),
  appRoot: path.join(smokeDir, 'app-a'),
  apiUpstream: '',
  publicHost: 'a.test',
};
const projectB = {
  ...base,
  projectId: 'b2b',
  appName: 'b2b-web',
  entryName: 'b2b',
  basePath: '/b2b/',
  webRoot: path.join(smokeDir, 'web'),
  appRoot: path.join(smokeDir, 'app-b'),
  apiUpstream: '',
  publicHost: 'b.test',
};

const write = (name, value) => fs.writeFileSync(path.join(smokeDir, name), `${JSON.stringify(value, null, 2)}\n`);
write('config-a.json', projectA);
write('config-b.json', projectB);
write('render-a.json', { ...projectA, webRoot: '/smoke/web', appRoot: '/smoke/app-a' });
write('render-b.json', { ...projectB, webRoot: '/smoke/web', appRoot: '/smoke/app-b' });
NODE

make_artifact() {
  local dir="$1" release_id="$2" project_id="$3" entry_name="$4" base_path="$5" body="$6"
  rm -rf "$dir"
  mkdir -p "$dir/assets" "$dir/.deploy/nginx"
  printf '<html><body>%s</body></html>\n' "$body" > "$dir/index.html"
  printf '{"releaseId":"%s","basePath":"%s"}\n' "$release_id" "$base_path" > "$dir/version.json"
  printf '{"releaseId":"%s","variant":"spa","projectId":"%s","entryName":"%s"}\n' \
    "$release_id" "$project_id" "$entry_name" > "$dir/build-meta.json"
  printf 'console.log("%s")\n' "$release_id" > "$dir/assets/app.js"
  printf '# rendered nginx config\n' > "$dir/.deploy/nginx/${entry_name}.conf"
  (cd "$dir" && "${HASH_CMD[@]}" index.html version.json build-meta.json assets/app.js | sort -k2 > SHA256SUMS)
}

make_artifact "$SMOKE_DIR/artifacts/a-r1" a-r1 spa-app spa-app /spa-app/ 'a-r1'
make_artifact "$SMOKE_DIR/artifacts/a-r2" a-r2 spa-app spa-app /spa-app/ 'a-r2'
make_artifact "$SMOKE_DIR/artifacts/b-b1" b-b1 b2b b2b /b2b/ 'b-b1'

tar_artifact() {
  local dir="$1"
  tar -czf "${dir}.tar.gz" -C "$dir" .
}
tar_artifact "$SMOKE_DIR/artifacts/a-r1"
tar_artifact "$SMOKE_DIR/artifacts/a-r2"
tar_artifact "$SMOKE_DIR/artifacts/b-b1"

deploy_a() {
  bash scripts/deploy.sh release \
    --release-config "$SMOKE_DIR/config-a.json" \
    --artifact "$SMOKE_DIR/artifacts/$1.tar.gz" \
    --no-reload >/dev/null
}
deploy_b() {
  bash scripts/deploy.sh release \
    --release-config "$SMOKE_DIR/config-b.json" \
    --artifact "$SMOKE_DIR/artifacts/$1.tar.gz" \
    --no-reload >/dev/null
}

echo '1. 部署两个项目到同一 webRoot'
deploy_a a-r1
deploy_a a-r2
deploy_b b-b1
pass 'A: r1 -> r2，B: b1'

echo '2. 渲染并启动真实 nginx'
node scripts/render-nginx.mjs --config "$SMOKE_DIR/render-a.json" --out "$SMOKE_DIR/nginx/a" >/dev/null
node scripts/render-nginx.mjs --config "$SMOKE_DIR/render-b.json" --out "$SMOKE_DIR/nginx/b" >/dev/null
cat "$SMOKE_DIR/nginx/a/spa-app.conf" "$SMOKE_DIR/nginx/b/b2b.conf" > "$SMOKE_DIR/nginx/default.conf"
chmod -R a+rX "$SMOKE_DIR"

# 不挂载宿主机目录：容器启动后把 web/app-a/app-b 和 nginx 配置复制进去。
sync_container() {
  docker exec "$CONTAINER_NAME" mkdir -p /smoke
  # 整个 smoke 根一起复制：入口软链指向 ../app-a/current，只有把 web 与 app 放在同一棵树里，
  # docker cp 才允许这种相对软链。
  docker cp "$SMOKE_DIR/." "$CONTAINER_NAME:/smoke/"
}

docker run -d --rm --name "$CONTAINER_NAME" \
  -p "127.0.0.1:${PORT}:80" \
  "$NGINX_IMAGE" >/dev/null

docker cp "$SMOKE_DIR/nginx/default.conf" "$CONTAINER_NAME:/etc/nginx/conf.d/default.conf"
sync_container
docker exec "$CONTAINER_NAME" nginx -t >/dev/null
docker exec "$CONTAINER_NAME" nginx -s reload >/dev/null

for attempt in $(seq 1 30); do
  if curl -fsS -o /dev/null -H 'Host: a.test' "http://127.0.0.1:${PORT}/spa-app/version.json" 2>/dev/null; then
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

echo '3. 入口、版本与缓存'
expect_status 'A 入口 200' 200 a.test /spa-app/
expect_status 'B 入口 200' 200 b.test /b2b/
[[ "$(body a.test /spa-app/version.json)" == *'"releaseId":"a-r2"'* ]] && pass 'A 版本为 r2' || fail 'A 版本不是 r2'
[[ "$(body b.test /b2b/version.json)" == *'"releaseId":"b-b1"'* ]] && pass 'B 版本为 b1' || fail 'B 版本不是 b1'
[[ "$(header a.test /spa-app/version.json Cache-Control)" == *no-store* ]] && pass 'version.json no-store' || fail 'version.json 缺 no-store'
expect_status 'history fallback 200' 200 a.test /spa-app/workspace
[[ "$(body a.test /spa-app/workspace)" == *'a-r2'* ]] && pass 'history fallback 返回入口' || fail 'history fallback 未返回入口'

echo '4. 缺资源与非公开文件'
expect_status '缺失 js 404' 404 a.test /spa-app/assets/missing.js
expect_status 'build-meta 404' 404 a.test /spa-app/build-meta.json
expect_status 'SHA256SUMS 404' 404 a.test /spa-app/SHA256SUMS
expect_status '.deploy 不可读' 403 a.test /spa-app/.deploy/nginx/spa-app.conf
expect_status '隐藏文件不可读' 403 a.test /spa-app/.env

echo '5. 项目隔离'
if bash scripts/deploy.sh release \
  --release-config "$SMOKE_DIR/config-b.json" \
  --artifact "$SMOKE_DIR/artifacts/a-r2.tar.gz" \
  --no-reload >/dev/null 2>&1; then
  fail '跨项目制品应被拒绝'
else
  pass '跨项目制品被拒绝'
fi
[[ "$(body b.test /b2b/version.json)" == *'"releaseId":"b-b1"'* ]] && pass 'B 未被 A 制品污染' || fail 'B 被 A 制品污染'

echo '6. 历史制品重放与回滚'
deploy_a a-r1
sync_container
[[ "$(body a.test /spa-app/version.json)" == *'"releaseId":"a-r1"'* ]] && pass '重放 r1 后 current 生效' || fail '重放 r1 未生效'
if bash scripts/deploy.sh rollback --release-config "$SMOKE_DIR/config-a.json" --no-reload >/dev/null 2>&1; then
  fail 'current 为最早版本时 rollback 应要求 --to'
else
  pass 'current 为最早版本时拒绝隐式 rollback'
fi
bash scripts/deploy.sh rollback --release-config "$SMOKE_DIR/config-a.json" --to a-r2 --no-reload >/dev/null
sync_container
[[ "$(body a.test /spa-app/version.json)" == *'"releaseId":"a-r2"'* ]] && pass '--to a-r2 回滚成功' || fail '--to a-r2 回滚失败'
[[ "$(body b.test /b2b/version.json)" == *'"releaseId":"b-b1"'* ]] && pass '回滚 A 不影响 B' || fail '回滚 A 影响 B'

echo
if [[ "$failures" -gt 0 ]]; then
  echo "部署冒烟失败：${failures} 项" >&2
  exit 1
fi
echo '部署冒烟通过：入口、版本、缓存、404、隐藏文件、项目隔离、重放与回滚'

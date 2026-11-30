# 本地部署冒烟（Docker）

用真实 nginx + 假制品在本地跑一遍发布链路，替代没有云效环境时的回滚演练。它验证的是
`deploy.sh`、入口软链、nginx 配置和公网暴露面，不替代 `pnpm quality:check`。

## 运行

```bash
# 需要 docker 与 curl
bash scripts/deploy-smoke.sh
PORT=18080 SMOKE_DIR=output/deploy-smoke bash scripts/deploy-smoke.sh
```

加 `KEEP=1` 会保留容器和现场，退出时打印目录、软链、nginx 配置和清理命令，便于人工检查：

```bash
KEEP=1 PORT=18088 bash scripts/deploy-smoke.sh
```

脚本会在 `output/deploy-smoke/` 下生成两个假项目（`spa-app`、`b2b`）、四份制品和渲染后的
nginx 配置，起一个 `nginx:alpine` 容器，逐项断言后清理；失败时保留现场。

## 覆盖范围

- 两个项目共用同一个 `webRoot`，入口槽位互不影响；
- 跨项目制品被拒绝，B 项目不会被 A 的制品污染；
- `version.json`、`index.html` 的 no-store 头；
- history fallback 返回入口；
- 缺失 `.js` 返回 404，不回落到 200 HTML；
- `build-meta.json`、`SHA256SUMS`、`.deploy/`、`.env` 等非公开文件不可读；
- 历史制品重放、`--to` 回滚，以及 current 为最早版本时拒绝隐式 rollback。

## 与真实部署一致

脚本不挂载宿主机目录：部署后的 `web/`、`app-a/`、`app-b/` 和 nginx 配置通过 `docker cp` 复制到容器
的 `/smoke/`，和“制品放到服务器目录、nginx 直接读服务器文件”一致。切换 `current` 后 nginx 在容器内
立即可见新版本，不需要 reload。

`KEEP=1` 时容器保留，可执行 `docker exec -it <容器> sh` 查看 `/smoke` 下的软链和 release。

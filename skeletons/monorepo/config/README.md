# config

workspace 根配置集中在这里；应用自己的配置放在 `apps/<app>/config/`。

## 目录

| 路径                 | 内容                                                                |
| -------------------- | ------------------------------------------------------------------- |
| `config/lint/`       | `commitlint.config.cjs`；共享 ESLint 基线仍在根 `eslint.config.mjs` |
| `config/typescript/` | `tsconfig.base.json`，应用通过 `extends` 继承                       |
| `config/policy/`     | 仓库卫生等策略 JSON                                                 |

## 必须留在根目录的文件

| 文件                                               | 原因                                                      |
| -------------------------------------------------- | --------------------------------------------------------- |
| `package.json`、`pnpm-workspace.yaml`              | pnpm workspace 约定                                       |
| `eslint.config.mjs`                                | 共享 ESLint 基线的导出入口（`config/lint/` 只是实现位置） |
| `.prettierrc.json`、`.prettierignore`              | Prettier 按被格式化文件向上查找，应用内格式化依赖它       |
| `.nvmrc`、`.editorconfig`、`.gitignore`、`.husky/` | 工具固定位置                                              |
| `README.md`、`AGENTS.md`                           | 项目文档                                                  |

## 新增配置的判定

1. 工具支持 `--config` / 显式路径，且漏传会硬失败 → 放 `config/<类别>/`，同时更新所有调用点。
2. 工具按文件向上查找、搬走会静默降级 → 留根，或只放一个极薄根入口。
3. 留根后同步更新本文件与 `scripts/check-config-layout.mjs`，避免下一个人不知道例外原因。

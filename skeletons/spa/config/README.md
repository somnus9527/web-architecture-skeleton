# config

项目配置集中在这里。根目录只保留工具硬编码或生态约定必须存在的入口文件。

## 目录

| 路径                 | 内容                                                       |
| -------------------- | ---------------------------------------------------------- |
| `config/env/`        | `.env.example`、`.env.mock`、`.env.<env>.example` 环境模板 |
| `config/lint/`       | `commitlint.config.cjs`                                    |
| `config/build/`      | `vite.config.ts`                                           |
| `config/deploy/`     | `release.json`（入口槽位、发布根、web root、upstream）     |
| `config/test/`       | `vitest.config.ts`、`playwright.config.ts`                 |
| `config/typescript/` | `tsconfig.app.json`、`tsconfig.node.json`                  |
| `config/policy/`     | 许可证、安全、SRI、仓库卫生等门禁策略 JSON                 |

## 必须留在根目录的文件

| 文件                                               | 原因                                                                  |
| -------------------------------------------------- | --------------------------------------------------------------------- |
| `package.json`、`pnpm-lock.yaml`                   | pnpm 约定，无法移动                                                   |
| `index.html`                                       | Vite 入口，必须在 `root` 下                                           |
| `tsconfig.json`                                    | TS 语言服务从源文件向上查找；这里只保留 `references` 入口             |
| `eslint.config.js`                                 | ESLint 与编辑器的配置发现入口（脚本显式传 `--config` 时用 `config/`） |
| `.prettierrc.json`、`.prettierignore`              | Prettier 按被格式化文件向上查找，搬走会让编辑器静默用默认值           |
| `.nvmrc`、`.editorconfig`、`.gitignore`、`.husky/` | 工具固定位置                                                          |
| `README.md`、`AGENTS.md`                           | 项目文档                                                              |
| `THIRD_PARTY_NOTICES.md`                           | 许可证声明，交付约定保留在根                                          |

## 新增配置的判定

1. 工具支持 `--config` / 显式路径，且漏传会硬失败 → 放 `config/<类别>/`，同时更新所有调用点。
2. 工具按文件向上查找、搬走会静默降级 → 留根，或只放一个极薄根入口。
3. 留根后同步更新本文件与 `scripts/verify-gates.mjs`，避免下一个人不知道例外原因。

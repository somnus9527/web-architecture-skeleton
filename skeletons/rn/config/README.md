# config

项目配置集中在这里。根目录只保留 Expo / Metro 等生态约定必须存在的入口文件。

## 目录

| 路径             | 内容                                  |
| ---------------- | ------------------------------------- |
| `config/env/`    | `.env.<environment>.example` 环境模板 |
| `config/test/`   | `jest.config.js`                      |
| `config/policy/` | 仓库卫生、门禁档位等策略 JSON         |

## 必须留在根目录的文件

| 文件                                                    | 原因                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml` | pnpm 约定，无法移动                                         |
| `app.json`、`eas.json`                                  | Expo / EAS 固定读取项目根                                   |
| `babel.config.js`                                       | Metro / Babel 固定读取项目根                                |
| `tsconfig.json`                                         | Expo CLI 会读写并补齐 include（typed routes）               |
| `eslint.config.mjs`                                     | ESLint 与编辑器的配置发现入口                               |
| `.prettierrc.json`、`.prettierignore`                   | Prettier 按被格式化文件向上查找，搬走会让编辑器静默用默认值 |
| `.nvmrc`、`.editorconfig`、`.gitignore`、`.husky/`      | 工具固定位置                                                |
| `README.md`、`AGENTS.md`                                | 项目文档                                                    |

## 新增配置的判定

1. 工具支持 `--config` / 显式路径，且漏传会硬失败 → 放 `config/<类别>/`，同时更新所有调用点。
2. 工具按文件向上查找、搬走会静默降级 → 留根，或只放一个极薄根入口。
3. 留根后同步更新本文件与 `scripts/check-config-layout.mjs`，避免下一个人不知道例外原因。

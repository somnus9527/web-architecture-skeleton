#!/usr/bin/env node
/**
 * 用 config/deploy/release.json 渲染 docs/deployment/nginx.example.conf。
 *
 * 模板只保留环境无关的结构与安全头；项目 ID、入口槽位、web root、API/应用 upstream
 * 和公开域名全部来自发布配置。渲染结果写入 dist/.deploy/nginx/<entry-name>.conf，
 * 作为交接物和本地部署冒烟的输入，不自动覆盖线上 nginx 配置。
 *
 * 用法：
 *   node scripts/render-nginx.mjs [--config config/deploy/release.json]
 *     [--template docs/deployment/nginx.example.conf] [--out dist/.deploy/nginx] [--check]
 *   node scripts/render-nginx.mjs --configs a.json,b.json --out dist/.deploy/nginx/default.conf
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import process from 'node:process';

const ROOT = process.cwd();
const DEFAULT_CONFIG = 'config/deploy/release.json';
const DEFAULT_OUT = 'dist/.deploy/nginx';
const DEFAULT_MULTI_OUT = 'dist/.deploy/nginx/default.conf';
const APP_START = '# <app-locations-start>';
const APP_END = '# <app-locations-end>';
const KEBAB_CASE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const PLACEHOLDER = /<([a-z][a-z0-9-]*)>/gu;

/**
 * 读取命令行参数；未知参数直接失败，避免静默使用默认值。
 *
 * @returns {{ config: string, template: string, out: string, check: boolean }} 渲染参数。
 */
function parseArguments() {
  const args = process.argv.slice(2);
  const options = { config: DEFAULT_CONFIG, configs: null, templates: null, template: null, out: null, check: false };

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--check') {
      options.check = true;
    } else if (
      argument === '--config' ||
      argument === '--configs' ||
      argument === '--template' ||
      argument === '--templates' ||
      argument === '--out'
    ) {
      const value = args[index + 1];
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} 需要一个值。`);
      }
      if (argument === '--configs' || argument === '--templates') {
        options[argument.slice(2)] = value
          .split(',')
          .map((item) => item.trim())
          .filter(Boolean);
      } else {
        options[argument.slice(2)] = value;
      }
      index += 1;
    } else {
      throw new Error(`未知参数: ${argument}`);
    }
  }

  if (options.configs && options.configs.length === 0) {
    throw new Error('--configs 至少需要一个配置。');
  }
  if (options.templates && options.templates.length !== (options.configs ?? [options.config]).length) {
    throw new Error('--templates 数量必须与配置数量一致。');
  }

  return options;
}

/**
 * 报告配置错误并以非零码退出。
 *
 * @param {string[]} errors - 错误列表。
 * @returns {void}
 */
function fail(errors) {
  process.stderr.write(`发布配置不合法：\n${errors.map((error) => `  - ${error}\n`).join('')}`);
  process.exit(1);
}

/**
 * 校验发布配置；所有部署脚本共享这份判定，避免三处各写一套。
 *
 * @param {Record<string, unknown>} config - release.json 内容。
 * @returns {string[]} 错误列表，空数组表示通过。
 */
function validateReleaseConfig(config) {
  const errors = [];

  if (config.schemaVersion !== 1) {
    errors.push('schemaVersion 必须为 1。');
  }
  if (config.variant !== 'spa' && config.variant !== 'ssr') {
    errors.push('variant 必须为 spa 或 ssr。');
  }
  for (const key of ['projectId', 'entryName']) {
    if (typeof config[key] !== 'string' || !KEBAB_CASE.test(config[key])) {
      errors.push(`${key} 必须是小写 kebab-case。`);
    }
  }
  if (config.releaseModel !== 'symlink') {
    errors.push('releaseModel 目前只支持 symlink（flat 尚未实现）。');
  }
  if (typeof config.appRoot !== 'string' || !isAbsolute(config.appRoot)) {
    errors.push('appRoot 必须是绝对路径。');
  }

  if (config.variant === 'spa') {
    if (typeof config.basePath !== 'string' || config.basePath.length === 0) {
      errors.push('basePath 必须是非空字符串：根路径写 "/"，子路径写 "/<entry-name>/"。');
    } else if (config.basePath !== '/') {
      if (!/^\/[a-z0-9]+(?:-[a-z0-9]+)*\/$/u.test(config.basePath)) {
        errors.push('basePath 必须是 "/" 或 "/<entry-name>/" 形式。');
      } else if (config.basePath !== `/${config.entryName}/`) {
        errors.push('basePath 的子路径首段必须与 entryName 一致。');
      }
    }
    if (typeof config.webRoot !== 'string' || !isAbsolute(config.webRoot)) {
      errors.push('webRoot 必须是绝对路径。');
    }
    if (typeof config.appRoot === 'string' && typeof config.webRoot === 'string') {
      const appRoot = resolve(config.appRoot);
      const webRoot = resolve(config.webRoot);
      if (appRoot === webRoot || appRoot.startsWith(`${webRoot}/`)) {
        errors.push('appRoot 不能位于 webRoot 内：release 目录不能进公网静态根。');
      }
    }
    if (config.apiUpstream !== null && config.apiUpstream !== undefined && config.apiUpstream !== '') {
      if (typeof config.apiUpstream !== 'string' || !/^https?:\/\//u.test(config.apiUpstream)) {
        errors.push('apiUpstream 必须是 http(s) URL 或留空。');
      }
      const upstreamPath = config.apiUpstreamPath;
      if (
        upstreamPath !== undefined &&
        upstreamPath !== null &&
        (typeof upstreamPath !== 'string' ||
          (upstreamPath !== '' && (!upstreamPath.startsWith('/') || upstreamPath.endsWith('/'))))
      ) {
        errors.push('apiUpstreamPath 必须是空串或 /<path> 形式（不以 / 结尾）。');
      }
    }
  }

  if (config.variant === 'ssr') {
    if (config.bffPrefix !== '/ssr-api') {
      errors.push('bffPrefix 固定为 /ssr-api：前缀是变体级契约，不随项目 ID 变化。');
    }
    if (typeof config.appUpstream !== 'string' || !/^https?:\/\//u.test(config.appUpstream)) {
      errors.push('appUpstream 必须是 http(s) URL。');
    }
  }

  if (typeof config.publicHost !== 'string' || config.publicHost.length === 0) {
    errors.push('publicHost 不能为空；它只写入注释，不写 server_name。');
  }

  return errors;
}

/**
 * 渲染模板：先按需移除 API 反代块，再替换占位符，最后清理标记并检查残留。
 *
 * @param {string} template - 模板内容。
 * @param {Record<string, string>} values - 占位符取值。
 * @returns {string} 渲染结果。
 */
function stripAppMarkers(text) {
  return text.replace(/^[ \t]*# <app-locations-(?:start|end)>[ \t]*\n/gmu, '');
}

/**
 * 从渲染结果中切出 server 头部、应用 location 片段和尾部安全头。
 *
 * @param {string} rendered - 单应用渲染结果。
 * @returns {{ head: string, fragment: string, tail: string }} 三段内容。
 */
function extractAppSections(rendered) {
  const start = rendered.indexOf(APP_START);
  const end = rendered.indexOf(APP_END);
  if (start < 0 || end < 0 || end < start) {
    throw new Error('nginx 模板缺少 app-locations 标记，无法合并多应用配置。');
  }

  const headEnd = rendered.lastIndexOf('\n', start) + 1;
  const startLineEnd = rendered.indexOf('\n', start) + 1;
  const endLineStart = rendered.lastIndexOf('\n', end) + 1;
  const endLineEnd = rendered.indexOf('\n', end) + 1;

  return {
    head: rendered.slice(0, headEnd),
    fragment: rendered.slice(startLineEnd, endLineStart),
    tail: rendered.slice(endLineEnd),
  };
}

/**
 * 把多个应用的配置合并成按 publicHost 分组的 server 块。
 *
 * 同一 host 只允许多个 SPA 应用（不同 basePath）；SSR 或混合应用必须使用不同 host。
 *
 * @param {Array<{ config: any, rendered: string }>} renderedApps - 单应用渲染结果。
 * @returns {string} 合并后的 nginx 配置。
 */
function renderMultiple(renderedApps) {
  const groups = new Map();
  for (const entry of renderedApps) {
    const host = entry.config.publicHost;
    if (!groups.has(host)) {
      groups.set(host, []);
    }
    groups.get(host).push(entry);
  }

  const blocks = [];
  for (const [host, entries] of groups) {
    if (entries.length === 1) {
      blocks.push(stripAppMarkers(entries[0].rendered));
      continue;
    }

    const variants = new Set(entries.map((entry) => entry.config.variant));
    if (variants.size !== 1 || !variants.has('spa')) {
      throw new Error(`同一 publicHost(${host}) 只允许多个 SPA 应用，SSR 或混合应用请使用独立 host。`);
    }

    const webRoots = new Set(entries.map((entry) => entry.config.webRoot));
    if (webRoots.size !== 1) {
      throw new Error(`同一 publicHost(${host}) 的 webRoot 必须一致：${[...webRoots].join(', ')}`);
    }

    const apiUpstreams = new Set(entries.map((entry) => entry.config.apiUpstream ?? ''));
    if (apiUpstreams.size !== 1) {
      throw new Error(`同一 publicHost(${host}) 的 apiUpstream 必须一致或全部留空。`);
    }

    const entryNames = new Set(entries.map((entry) => entry.config.entryName));
    if (entryNames.size !== entries.length) {
      throw new Error(`同一 publicHost(${host}) 的 entryName 必须唯一。`);
    }

    const basePaths = entries.map((entry) => entry.config.basePath ?? '/');
    if (new Set(basePaths).size !== basePaths.length) {
      throw new Error(`同一 publicHost(${host}) 的 basePath 必须唯一。`);
    }
    if (basePaths.includes('/') && entries.length > 1) {
      throw new Error(
        `同一 publicHost(${host}) 下根路径 basePath "/" 只能单独部署；多应用请使用 /<entry-name>/ 子路径。`,
      );
    }

    const sections = entries.map((entry) => extractAppSections(entry.rendered));
    blocks.push(`${sections[0].head}${sections.map((section) => section.fragment).join('')}${sections[0].tail}`);
  }

  return blocks.join('\n');
}

function renderTemplate(template, values) {
  let output = template;

  if (!values['api-upstream']) {
    output = output.replace(/[ \t]*# <api-proxy-start>[\s\S]*?# <api-proxy-end>[ \t]*\n?/u, '');
  }

  // 根路径部署（basePath=/）没有需要 308 的入口子路径，整段移除。
  if (values['base-prefix'] === '') {
    output = output.replace(/[ \t]*# <entry-redirect-start>[\s\S]*?# <entry-redirect-end>[ \t]*\n?/u, '');
  }

  // 空值也要替换：根路径的 base-prefix 就是空串，不能留下占位符。
  for (const [key, value] of Object.entries(values)) {
    output = output.replaceAll(`<${key}>`, value ?? '');
  }

  output = output.replace(/^[ \t]*# <api-proxy-(?:start|end)>[ \t]*\n/gmu, '');
  output = output.replace(/^[ \t]*# <entry-redirect-(?:start|end)>[ \t]*\n/gmu, '');

  const leftovers = [...new Set([...output.matchAll(PLACEHOLDER)].map((match) => match[0]))].filter(
    (placeholder) => placeholder !== '<app-locations-start>' && placeholder !== '<app-locations-end>',
  );
  if (leftovers.length > 0) {
    throw new Error(`渲染后仍有未替换占位符: ${leftovers.join(', ')}`);
  }

  return output;
}

/**
 * 读取并校验一个发布配置。
 *
 * @param {string} relativePath - 配置路径。
 * @returns {any} 配置。
 */
function loadConfig(relativePath) {
  const configPath = resolve(ROOT, relativePath);
  if (!existsSync(configPath)) {
    fail([`缺少发布配置: ${relativePath}`]);
  }
  let config;
  try {
    config = JSON.parse(readFileSync(configPath, 'utf8'));
  } catch (error) {
    fail([`无法解析 ${relativePath}: ${error.message}`]);
  }
  const errors = validateReleaseConfig(config);
  if (errors.length > 0) {
    fail(errors);
  }

  return config;
}

/**
 * 拼接 API 反代的 proxy_pass 目标。
 *
 * 浏览器侧统一走固定的 `/spa-api/`，后端仍按自己占用的 `/api/**` 提供服务，因此这里必须带 URI
 * 尾巴（`proxy_pass <upstream><path>/`）把前缀换掉；直接沿用原始 URI 会把 `/spa-api/x` 原样打给后端。
 *
 * @param {any} config - 发布配置。
 * @returns {string} proxy_pass 目标；未配置 upstream 时返回空串。
 */
function buildApiPass(config) {
  const upstream = (config.apiUpstream ?? '').replace(/\/+$/u, '');
  if (!upstream) {
    return '';
  }

  const upstreamPath = config.apiUpstreamPath ?? '/api';
  const normalizedPath = upstreamPath === '' ? '/' : `${upstreamPath.replace(/\/+$/u, '')}/`;

  return `${upstream}${normalizedPath}`;
}

/**
 * 生成模板占位符取值。
 *
 * @param {any} config - 发布配置。
 * @param {boolean} dropApi - 是否移除 API 反代块（多应用合并时只保留第一个）。
 * @returns {Record<string, string>} 占位符取值。
 */
function buildValues(config, dropApi = false) {
  const webRoot = config.webRoot ?? '';
  const trimmedWebRoot = webRoot.replace(/\/+$/u, '');
  const isSpa = config.variant === 'spa';
  const isRootDeploy = isSpa && (config.basePath ?? '/') === '/';

  return {
    'public-host': config.publicHost,
    'entry-name': config.entryName,
    'app-root': config.appRoot,
    'web-root': webRoot,
    // 子路径部署：location 前缀是 /<entry-name>；根路径部署：前缀为空，root 直接指向入口槽位。
    'base-prefix': isSpa && !isRootDeploy ? `/${config.entryName}` : '',
    'base-root': isRootDeploy ? `${trimmedWebRoot}/${config.entryName}` : webRoot,
    'api-upstream': dropApi ? '' : (config.apiUpstream ?? ''),
    'api-pass': dropApi ? '' : buildApiPass(config),
    'app-upstream': config.appUpstream ?? '',
    'bff-prefix': config.bffPrefix ?? '',
  };
}

/**
 * 执行渲染或仅校验。
 *
 * @returns {void}
 */
function main() {
  const options = parseArguments();
  const isMulti = Array.isArray(options.configs);
  const configPaths = isMulti ? options.configs : [options.config];
  const configs = configPaths.map((configPath) => loadConfig(configPath));

  /**
   * 每个配置默认使用自己项目内的模板：config/deploy/release.json 向上两级是项目根。
   *
   * @param {string} configPath - 配置路径。
   * @returns {string} 模板内容。
   */
  const readTemplateFor = (configPath, index) => {
    const templatePath = options.templates
      ? resolve(ROOT, options.templates[index])
      : options.template
        ? resolve(ROOT, options.template)
        : resolve(dirname(configPath), '../../docs/deployment/nginx.example.conf');
    if (!existsSync(templatePath)) {
      fail([`缺少 nginx 模板: ${templatePath}`]);
    }
    return readFileSync(templatePath, 'utf8');
  };

  let rendered;
  try {
    if (isMulti) {
      const renderedApps = configPaths.map((configPath, index) => ({
        config: configs[index],
        rendered: renderTemplate(
          readTemplateFor(resolve(ROOT, configPath), index),
          buildValues(configs[index], index > 0),
        ),
      }));
      rendered = renderMultiple(renderedApps);
    } else {
      const template = readTemplateFor(resolve(ROOT, configPaths[0]), 0);
      rendered = stripAppMarkers(renderTemplate(template, buildValues(configs[0])));
    }
  } catch (error) {
    fail([error.message]);
  }

  if (options.check) {
    process.stdout.write(
      `发布配置通过：${configs.map((config) => `${config.variant}:${config.entryName}`).join('、')}\n`,
    );
    return;
  }

  if (isMulti) {
    const outputPath = resolve(ROOT, options.out ?? DEFAULT_MULTI_OUT);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, rendered);
    process.stdout.write(`已渲染多应用 nginx 配置：${outputPath.slice(ROOT.length + 1)}\n`);
    return;
  }

  const outputPath = resolve(ROOT, options.out ?? DEFAULT_OUT, `${configs[0].entryName}.conf`);
  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, rendered);
  process.stdout.write(`已渲染 nginx 配置：${outputPath.slice(ROOT.length + 1)}\n`);
}

main();

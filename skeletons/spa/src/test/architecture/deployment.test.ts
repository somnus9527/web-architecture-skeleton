import { readFile } from 'node:fs/promises';
import path from 'node:path';

const ROOT_DIR = process.cwd();

async function readProjectFile(filePath: string): Promise<string> {
  return await readFile(path.join(ROOT_DIR, filePath), 'utf8');
}

describe('SPA deployment contract', () => {
  it('uses the normal Vite production build without secondary packaging', async () => {
    const packageJson = JSON.parse(await readProjectFile('package.json'));

    /* build:prod 负责 typecheck + 打包；打包拆到 build:bundle，避免 quality:check 里 typecheck 跑两遍。 */
    expect(packageJson.scripts['build:prod']).toContain('pnpm typecheck');
    expect(packageJson.scripts['build:bundle']).toContain('run-vite-with-env.mjs');
    expect(packageJson.scripts).not.toHaveProperty('build:dist:prod');
    expect(packageJson.scripts).not.toHaveProperty('start:prod');
  });

  it('supports release/rollback with a fixed slot and current symlink', async () => {
    const deployScript = await readProjectFile('scripts/deploy.sh');

    expect(deployScript).toContain('release|rollback');
    expect(deployScript).toContain('--app-root');
    expect(deployScript).toContain('--no-reload');
    expect(deployScript).toContain('nginx -t');
    expect(deployScript).toContain('nginx -s reload');
    expect(deployScript).not.toContain('NGINX_BIN');
    expect(deployScript).toContain('.app-identity');
    expect(deployScript).toContain('ENTRY_LINK');
    expect(deployScript).toContain('releases.log');
    expect(deployScript).toContain('load_runtime_env');
  });

  it('renders nginx config and collects runtime env during build', async () => {
    const buildScript = await readProjectFile('scripts/build.sh');

    expect(buildScript).toContain('render-nginx.mjs');
    expect(buildScript).toContain('collect-runtime-env.mjs');
    expect(buildScript).toContain('build-meta.json');
    expect(buildScript).toContain('.deploy/deploy.sh');
  });

  it('emits release metadata and preserves SPA history fallback', async () => {
    const viteConfig = await readProjectFile('config/build/vite.config.ts');
    const nginxConfig = await readProjectFile('docs/deployment/nginx.example.conf');

    expect(viteConfig).toContain("fileName: 'version.json'");
    expect(viteConfig).not.toContain('outDir');
    expect(nginxConfig).toContain('root <base-root>');
    expect(nginxConfig).toContain('try_files $uri $uri/ <base-prefix>/index.html');
    // /api/ 归后端服务占用，前端固定用 /spa-api/ 并重写回后端的 /api/**。
    expect(nginxConfig).toContain('location /spa-api/');
    expect(nginxConfig).toContain('proxy_pass <api-pass>');
    expect(nginxConfig).not.toContain('location /api/');
    expect(nginxConfig).toContain('Cache-Control "no-store, no-cache, must-revalidate');
    expect(nginxConfig).toContain('CDN-Cache-Control "no-store"');
    expect(nginxConfig).toContain('Cache-Control "public, max-age=31536000, immutable"');
    expect(nginxConfig).toContain('location ~ (^|/)\\.');
  });

  it('keeps the entry slot unique and outside the web root', async () => {
    const releaseConfig = JSON.parse(await readProjectFile('config/deploy/release.json'));

    expect(releaseConfig.releaseModel).toBe('symlink');
    // 默认根路径部署是 /；需要挂子路径时才是 /<entry-name>/，两种都必须被接受。
    expect(['/', `/${releaseConfig.entryName}/`]).toContain(releaseConfig.basePath);
    expect(releaseConfig.appRoot.startsWith(`${releaseConfig.webRoot}/`)).toBe(false);
  });
});

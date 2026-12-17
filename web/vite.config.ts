/// <reference types="vitest/config" />
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

import { allowDevDefaults, buildEnvProblems, buildEnvWarnings, devServerHost, siteUrlBase } from './src/lib/buildEnv';
import { buildHeaders, cspMode, cspModeProblem, hstsIncludeSubDomains } from './src/lib/csp';
import { applyRobots, indexable, robotsTxt, sitemapXml } from './src/lib/seo';

const port = Number(process.env.COO_WEB_PORT ?? 5175);
// This machine only, unless COO_WEB_HOST opts in (all, or a host to bind).
const host = devServerHost(process.env.COO_WEB_HOST);

/**
 * Writes dist/_headers (copied from public/) with the Content-Security-Policy
 * of the site and of the claim pages filled in from the same VITE_RPC_URL /
 * VITE_KEEPER_URL the app is built with (src/lib/csp.ts buildHeaders).
 * COO_CSP=report-only at build time relaxes it (see docs);
 * COO_HSTS_INCLUDE_SUBDOMAINS=true extends HSTS to every subdomain.
 * A build for a chain other than mainnet also sends X-Robots-Tag: noindex
 * on every page (src/lib/seo.ts).
 */
function securityHeaders(env: Record<string, string>): Plugin {
  let outDir = 'dist';
  return {
    name: 'coo-security-headers',
    apply: 'build',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const file = resolve(outDir, '_headers');
      const headers = applyRobots(buildHeaders(readFileSync(file, 'utf8'), {
        rpcUrl: env.VITE_RPC_URL || 'http://127.0.0.1:26657',
        keeperUrl: env.VITE_KEEPER_URL || 'http://127.0.0.1:8095',
        mode: cspMode(process.env.COO_CSP),
        includeSubDomains: hstsIncludeSubDomains(process.env.COO_HSTS_INCLUDE_SUBDOMAINS),
      }), indexable(env.VITE_CHAIN_ID));
      writeFileSync(file, headers);
    },
  };
}

/**
 * Writes dist/robots.txt, and dist/sitemap.xml on a mainnet build whose
 * VITE_SITE_ORIGIN is set (src/lib/seo.ts).
 */
function searchFiles(env: Record<string, string>): Plugin {
  let outDir = 'dist';
  return {
    name: 'coo-search-files',
    apply: 'build',
    configResolved(c) {
      outDir = resolve(c.root, c.build.outDir);
    },
    closeBundle() {
      const canIndex = indexable(env.VITE_CHAIN_ID);
      const origin = siteUrlBase({ VITE_SITE_ORIGIN: env.VITE_SITE_ORIGIN });
      writeFileSync(resolve(outDir, 'robots.txt'), robotsTxt(canIndex, origin));
      if (canIndex && origin) writeFileSync(resolve(outDir, 'sitemap.xml'), sitemapXml(origin));
    },
  };
}

/**
 * Fills %COO_SITE_URL% in index.html from VITE_SITE_URL, else
 * VITE_SITE_ORIGIN (e.g. https://coo.example): link-preview crawlers want an
 * absolute og:image. Unset, the image URL stays relative.
 */
function siteUrl(env: Record<string, string>): Plugin {
  const url = siteUrlBase(env);
  return { name: 'coo-site-url', transformIndexHtml: (html) => html.replaceAll('%COO_SITE_URL%', url) };
}

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  if (command === 'build') {
    // Required VITE_* and dev-wallet checks (src/lib/buildEnv.ts).
    const devDefaults = allowDevDefaults(process.env.COO_ALLOW_DEV_DEFAULTS);
    const problems = buildEnvProblems(env, devDefaults);
    const csp = cspModeProblem(cspMode(process.env.COO_CSP), !devDefaults);
    if (csp) problems.push(csp);
    hstsIncludeSubDomains(process.env.COO_HSTS_INCLUDE_SUBDOMAINS); // refuses a value other than true/false
    if (problems.length) throw new Error(`coo web build refused:\n- ${problems.join('\n- ')}`);
    if (!devDefaults) for (const w of buildEnvWarnings(env)) console.warn(`coo web build: ${w}`);
  }
  return {
    plugins: [react(), securityHeaders(env), searchFiles(env), siteUrl(env)],
    server: { port, strictPort: true, host },
    preview: { port, host },
    // No source maps in the published site: nothing (error reporting, deploy) reads them.
    build: { target: 'es2022', sourcemap: false },
    test: { environment: 'node', include: ['src/**/*.test.ts'] },
  };
});

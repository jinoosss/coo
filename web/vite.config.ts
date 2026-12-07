/// <reference types="vitest/config" />
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

import { allowDevDefaults, buildEnvProblems, buildEnvWarnings, isPreviewBuild, missingBuildVars, siteUrlBase } from './src/lib/buildEnv';
import { applyCsp, applyHsts, buildPolicies, cspMode, cspModeProblem, hstsIncludeSubDomains } from './src/lib/csp';

const port = Number(process.env.COO_WEB_PORT ?? 5175);

/**
 * Writes the Content-Security-Policy of the site and of the claim pages into
 * dist/_headers (copied from public/), from the same VITE_RPC_URL /
 * VITE_KEEPER_URL the app is built with. COO_CSP=report-only at build time
 * relaxes it (see docs); COO_HSTS_INCLUDE_SUBDOMAINS=true extends HSTS to
 * every subdomain.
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
      const policies = buildPolicies({
        rpcUrl: env.VITE_RPC_URL || 'http://127.0.0.1:26657',
        keeperUrl: env.VITE_KEEPER_URL || 'http://127.0.0.1:8095',
      });
      const headers = applyCsp(readFileSync(file, 'utf8'), policies, cspMode(process.env.COO_CSP));
      writeFileSync(file, applyHsts(headers, hstsIncludeSubDomains(process.env.COO_HSTS_INCLUDE_SUBDOMAINS)));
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
    const preview = isPreviewBuild(process.env);
    const devDefaults = allowDevDefaults(process.env.COO_ALLOW_DEV_DEFAULTS);
    const problems = buildEnvProblems(env, preview || devDefaults);
    const csp = cspModeProblem(cspMode(process.env.COO_CSP), !preview && !devDefaults);
    if (csp) problems.push(csp);
    hstsIncludeSubDomains(process.env.COO_HSTS_INCLUDE_SUBDOMAINS); // refuses a value other than true/false
    if (problems.length) throw new Error(`coo web build refused:\n- ${problems.join('\n- ')}`);
    if (!preview && !devDefaults) for (const w of buildEnvWarnings(env)) console.warn(`coo web build: ${w}`);
    const missing = missingBuildVars(env);
    if (preview && missing.length) console.warn(`coo web preview build: ${missing.join(', ')} not set, using the local dev defaults.`);
  }
  return {
    plugins: [react(), securityHeaders(env), siteUrl(env)],
    server: { port, strictPort: true, host: true },
    preview: { port },
    // No source maps in the published site: nothing (error reporting, deploy) reads them.
    build: { target: 'es2022', sourcemap: false },
    test: { environment: 'node', include: ['src/**/*.test.ts'] },
  };
});

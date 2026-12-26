#!/usr/bin/env node
/**
 * One-command, self-standing entrypoint for agents and humans.
 *
 * Usage:
 *   node tools/scrape.mjs <url> [outDir] [--motion] [--transitions] [--max-auto 2] [--skip-structure]
 *
 * Runs the full pipeline automatically:
 *   1. fetch-structure.mjs  -> <outDir>/ref/          (stack verdict + stylesheets + root font)
 *   2. extract-page.mjs     -> <outDir>/home/         (1440x900 + mobile, 3D/Lottie/audio, shaders, bundled motion, sourcemaps)
 *   3. capture-motion.mjs   -> <outDir>/home/motion/  (when --motion is passed)
 *   4. validate-extraction  -> verifies extract quality
 *   5. port-brief.mjs       -> <outDir>/PORT-BRIEF.md (build rules, tokens, motion/3D inventory, OFF-LIMITS assets)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from '../lib/viewports.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, '..');

function slugFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return u.hostname.replace(/^www\./, '').replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'site';
  } catch {
    return 'site';
  }
}

function runTool(scriptName, args, { allowFail = false } = {}) {
  const scriptPath = path.join(__dirname, scriptName);
  console.log(`\n[scrape] → node ${scriptName} ${args.join(' ')}`);
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath, ...args], {
      stdio: 'inherit',
      env: process.env,
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0 && !allowFail) {
        reject(new Error(`${scriptName} exited with code ${code}`));
      } else {
        resolve(code ?? 0);
      }
    });
  });
}

export async function runScrapePipeline(argv = process.argv.slice(2)) {
  const { pos, opt } = parseArgs(argv);
  const [url, outArg] = pos;
  if (!url) {
    console.error('Usage: node tools/scrape.mjs <url> [outDir] [--motion] [--transitions] [--max-auto 2] [--skip-structure]');
    process.exit(1);
  }

  // Self-check dependencies so an agent gets an immediate actionable command if npm install wasn't run.
  if (!fs.existsSync(path.join(SKILL_ROOT, 'node_modules', 'playwright'))) {
    console.error(`[scrape] Playwright is not installed in ${SKILL_ROOT}. Run: npm install --prefix "${SKILL_ROOT}"`);
    process.exit(1);
  }

  const outRoot = path.resolve(outArg || path.join(process.cwd(), 'scraped', slugFromUrl(url)));
  const refDir = path.join(outRoot, 'ref');
  const pageDir = path.join(outRoot, 'home');
  const motionDir = path.join(pageDir, 'motion');
  const briefPath = path.join(outRoot, 'PORT-BRIEF.md');

  fs.mkdirSync(outRoot, { recursive: true });

  if (!opt['skip-structure']) {
    await runTool('fetch-structure.mjs', [url, refDir], { allowFail: true });
  }

  const extractArgs = [url, pageDir];
  if (opt.transitions) extractArgs.push('--transitions');
  await runTool('extract-page.mjs', extractArgs);

  if (opt.motion) {
    const motionArgs = [url, motionDir];
    if (opt.viewports && opt.viewports !== true) motionArgs.push('--viewports', String(opt.viewports));
    if (opt['max-auto'] && opt['max-auto'] !== true) motionArgs.push('--max-auto', String(opt['max-auto']));
    if (opt.config && opt.config !== true) motionArgs.push('--config', String(opt.config));
    await runTool('capture-motion.mjs', motionArgs, { allowFail: true });
  }

  await runTool('validate-extraction.mjs', [pageDir], { allowFail: true });

  const briefArgs = [pageDir, '--out', briefPath];
  if (fs.existsSync(refDir)) briefArgs.push('--ref', refDir);
  if (fs.existsSync(motionDir)) briefArgs.push('--motion', motionDir);
  await runTool('port-brief.mjs', briefArgs);

  console.log('\n========================================');
  console.log('[scrape] COMPLETE');
  console.log(`  Brief:       ${briefPath}`);
  console.log(`  Inspo index: ${path.join(pageDir, 'inspo-index.md')}`);
  console.log(`  Motion code: ${path.join(pageDir, 'motion-code.md')}`);
  console.log(`  Shaders:     ${path.join(pageDir, 'shaders', 'shaders-index.json')}`);
  console.log(`  Stacking:    ${path.join(pageDir, 'stacking-map.json')}`);
  console.log(`  Fonts:       ${path.join(pageDir, 'fonts-manifest.json')}`);
  if (fs.existsSync(path.join(pageDir, 'transitions', 'transitions-index.json'))) {
    console.log(`  Transitions: ${path.join(pageDir, 'transitions', 'transitions-index.json')}`);
  }
  if (fs.existsSync(path.join(pageDir, 'sourcemaps'))) {
    console.log(`  Sourcemaps:  ${path.join(pageDir, 'sourcemaps')}`);
  }
  console.log('========================================\n');

  return { outRoot, refDir, pageDir, motionDir, briefPath };
}

if (fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  await runScrapePipeline();
}

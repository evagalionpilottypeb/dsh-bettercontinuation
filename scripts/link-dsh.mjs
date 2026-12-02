#!/usr/bin/env node
/**
 * Link the DSH packages this package needs for building and testing.
 *
 * The runtime treats every `@deepseek-ai/*` import as a peer supplied by the
 * host, so a plain `npm install` does not provide them. Point this at a DSH
 * checkout and it creates the junctions a workspace install would have made:
 *
 *   node scripts/link-dsh.mjs E:\deepseek-harness
 *
 * The links live in the gitignored `node_modules`, so nothing is published.
 */

import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const checkout = process.argv[2]
if (checkout === undefined || checkout === '') {
  console.error('usage: node scripts/link-dsh.mjs <path-to-deepseek-harness>')
  process.exit(1)
}
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const source = resolve(checkout)

/** Package name → directory inside the checkout. */
const PACKAGES = {
  'cordis': 'vendor/cordis',
  'cosmokit': 'vendor/cosmokit',
  'schemastery': 'vendor/schemastery',
  'group': 'vendor/group',
  'timer': 'vendor/timer',
  'dsh-tools': 'packages/core/tools',
  'dsh-llm': 'packages/llm/llm',
  'dsh-agent': 'packages/core/agent',
  'dsh-session': 'packages/core/session',
  'dsh-jobs': 'packages/jobs/jobs',
  'dsh-system-prompt': 'packages/core/system-prompt',
}

const modules = join(root, 'node_modules')
const scope = join(modules, '@deepseek-ai')
mkdirSync(scope, { recursive: true })

let linked = 0
for (const [name, relative] of Object.entries(PACKAGES)) {
  const target = join(source, relative)
  if (!existsSync(target)) {
    console.warn(`skip ${name}: ${target} does not exist`)
    continue
  }
  const link = join(scope, name)
  if (existsSync(link)) rmSync(link, { recursive: true, force: true })
  symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir')
  linked += 1
}

const typesNode = join(source, 'node_modules', '@types', 'node')
if (existsSync(typesNode)) {
  const target = join(modules, '@types', 'node')
  mkdirSync(dirname(target), { recursive: true })
  if (existsSync(target)) rmSync(target, { recursive: true, force: true })
  symlinkSync(typesNode, target, process.platform === 'win32' ? 'junction' : 'dir')
  linked += 1
}

console.log(`linked ${linked} package(s) from ${source}`)

#!/usr/bin/env node
/**
 * Verify the package the way DSH will consume it after `dsh plugin add`:
 * manifest invariants, the bundle patch on disk, and a real bare-specifier
 * import through a throwaway `node_modules` layout.
 */

import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const failures = []

function check(label, condition, detail = '') {
  if (condition) {
    console.log(`  ok   ${label}`)
  } else {
    failures.push(`${label}${detail === '' ? '' : ` — ${detail}`}`)
    console.log(`  FAIL ${label}${detail === '' ? '' : ` — ${detail}`}`)
  }
}

const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

console.log('manifest')
check('name is dsh-bettercontinuation', manifest.name === 'dsh-bettercontinuation', manifest.name)
check('type is module', manifest.type === 'module')
check('main points at lib/index.js', manifest.main === 'lib/index.js')
check('types entry exists', existsSync(join(root, manifest.types ?? 'lib/types/index.d.ts')))
check('dsh.bundle.patch is declared', typeof manifest.dsh?.bundle?.patch === 'string')
const patchPath = manifest.dsh?.bundle?.patch
check('bundle patch exists', patchPath !== undefined && existsSync(join(root, patchPath)), patchPath)
check('locale en is exported', manifest.exports?.['./locale/*.json'] === './locale/*.json')
for (const required of ['lib', 'cordis.patch.yml', 'README.md', 'LICENSE']) {
  check(`files[] includes ${required}`, (manifest.files ?? []).includes(required))
}
check('engines.node is declared', typeof manifest.engines?.node === 'string')

console.log('bundle patch')
if (patchPath !== undefined && existsSync(join(root, patchPath))) {
  const text = readFileSync(join(root, patchPath), 'utf8')
  check('inserts one host row', /- insert:/.test(text) && /name:\s*'dsh-bettercontinuation'/.test(text))
  check('does not reference a missing file', !/name:\s*['"]\.\//.test(text))
}

console.log('built output')
for (const file of ['lib/index.js', 'lib/gate.js', 'lib/runtime.js', 'lib/tools.js']) {
  check(`${file} exists`, existsSync(join(root, file)))
}

console.log('as-installed import')
const staging = mkdtempSync(join(tmpdir(), 'bc-verify-'))
try {
  const linked = join(staging, 'node_modules', 'dsh-bettercontinuation')
  mkdirSync(dirname(linked), { recursive: true })
  symlinkSync(root, linked, process.platform === 'win32' ? 'junction' : 'dir')
  const probe = join(staging, 'probe.mjs')
  writeFileSync(probe, `
const mod = await import('dsh-bettercontinuation')
const out = {
  name: mod.name,
  inject: mod.inject,
  hasConfig: mod.Config !== undefined,
  hasApply: typeof mod.apply === 'function',
  defaultName: mod.default?.name,
}
console.log(JSON.stringify(out))
`)
  const output = execFileSync(process.execPath, [probe], { cwd: staging, encoding: 'utf8' }).trim()
  const shape = JSON.parse(output.split('\n').at(-1))
  check('name export', shape.name === 'bettercontinuation', String(shape.name))
  check('inject lists tools and systemPrompt', Array.isArray(shape.inject) && shape.inject.includes('tools') && shape.inject.includes('systemPrompt'), JSON.stringify(shape.inject))
  check('Config export', shape.hasConfig === true)
  check('apply export', shape.hasApply === true)
  check('default export mirrors the named one', shape.defaultName === 'bettercontinuation', String(shape.defaultName))
} finally {
  rmSync(staging, { recursive: true, force: true })
}

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`)
  process.exit(1)
}
console.log('\npackage verified')

// Electron 42 no longer downloads its binary from a postinstall hook, so a fresh
// clone had no Electron to run and electron-vite failed with "Electron uninstall".
// Run Electron's own installer after `npm install` instead.
// Skips quietly when Electron is absent, e.g. `npm install --omit=dev`.
import { existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'

const root        = join(dirname(fileURLToPath(import.meta.url)), '..')
const electronDir = join(root, 'node_modules', 'electron')
const installer   = join(electronDir, 'install.js')
const marker      = join(electronDir, 'path.txt')

if (!existsSync(installer)) {
  console.log('[install-electron] electron is not installed, skipping.')
  process.exit(0)
}

// path.txt is what electron-vite reads to find the binary.
if (existsSync(marker)) {
  console.log('[install-electron] Electron binary already present, skipping.')
  process.exit(0)
}

console.log('[install-electron] Downloading the Electron binary…')
execFileSync(process.execPath, [installer], { cwd: electronDir, stdio: 'inherit' })

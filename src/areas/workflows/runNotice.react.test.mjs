import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { setupDom, loadModule, mount } from '../../../scripts/react-test-env.mjs'

setupDom()
const React = createRequire(import.meta.url)('react')
const {
  collectPreflightWarnings, preflightWarningsForStep, preflightWarningsFromSteps, runErrorSummary,
} = loadModule('src/areas/workflows/runNoticeText.ts')
const RunNotice = loadModule('src/areas/workflows/RunNotice.tsx').default

const WARNING = 'View preflight warning: views differ in size (view 1 is 1024x1024, view 2 is 1280x1024); '
  + 'all views must have the same width and height'
const SIZE_ERROR = 'ValueError: Pixal3D MV connected images must have matching dimensions '
  + '(view 1 is 1024x1024, view 2 is 1280x1024)'
const TRACEBACK = 'Traceback (most recent call last):\n'
  + '  File "E:\\moldy\\extensions\\pixal3d\\generator.py", line 765, in generate\n'
  + '    validate_ordered_images(\n'
  + SIZE_ERROR

test('the preflight warning is read from the run record steps and added once', () => {
  const steps = [
    { name: 'Loading Multi-Image to 3D…', status: 'done' },
    { name: WARNING, status: 'error' },
  ]
  assert.deepEqual(preflightWarningsFromSteps(steps), [WARNING])

  // The job status step adds the warning once and ignores normal progress labels.
  let warnings = []
  warnings = collectPreflightWarnings(warnings, 'Submitting to model…')
  assert.deepEqual(warnings, [])
  warnings = collectPreflightWarnings(warnings, WARNING)
  warnings = collectPreflightWarnings(warnings, WARNING)
  assert.deepEqual(warnings, [WARNING])
})

test('a running run shows the preflight warning as soon as it is reported', async () => {
  const view = await mount(React.createElement(RunNotice, {
    status: 'running',
    warnings: [WARNING],
    error: TRACEBACK,
  }))
  const notice = view.container.querySelector('[role="alert"]')
  assert.ok(notice, 'the notice is visible while the run is still running')
  const rows = [...notice.querySelectorAll('[data-run-notice]')]
  assert.deepEqual(rows.map((row) => row.getAttribute('data-run-notice')), ['warning'])
  assert.equal(rows[0].textContent.trim(), WARNING)
  assert.ok(!notice.textContent.includes('matching dimensions'))
  await view.unmount()
})

test('a warning from the recorded steps stays when a later step replaces the current step', async () => {
  const recorded = [
    { name: 'Loading Multi-Image to 3D…', status: 'done' },
    { name: WARNING, status: 'done' },
    { name: 'Generating mesh…', status: 'running' },
  ]
  // The live job step is now a later progress label, not the warning.
  const warnings = preflightWarningsForStep(recorded, 'Generating mesh…')
  assert.deepEqual(warnings, [WARNING])

  const view = await mount(React.createElement(RunNotice, {
    status: 'running', warnings, error: undefined,
  }))
  const notice = view.container.querySelector('[role="alert"]')
  assert.ok(notice, 'the warning stays visible while a later step runs')
  const rows = [...notice.querySelectorAll('[data-run-notice]')]
  assert.deepEqual(rows.map((row) => row.getAttribute('data-run-notice')), ['warning'])
  assert.equal(rows[0].textContent.trim(), WARNING)
  await view.unmount()
})

test('the workflow window shows the preflight warning before the size error', async () => {
  assert.equal(runErrorSummary(TRACEBACK), SIZE_ERROR)
  const child = {
    steps: [
      { name: 'Loading Multi-Image to 3D…', status: 'done' },
      { name: WARNING, status: 'error' },
    ],
  }

  const view = await mount(React.createElement(RunNotice, {
    status: 'error',
    warnings: preflightWarningsFromSteps(child.steps),
    error: TRACEBACK,
  }))
  const notice = view.container.querySelector('[role="alert"]')
  assert.ok(notice, 'the error notice is rendered in the window')
  const rows = [...notice.querySelectorAll('[data-run-notice]')]
  assert.deepEqual(rows.map((row) => row.getAttribute('data-run-notice')), ['warning', 'error'])
  assert.equal(rows[0].textContent.trim(), WARNING)
  assert.equal(rows[1].textContent.trim(), SIZE_ERROR)
  assert.ok(notice.textContent.indexOf(WARNING) < notice.textContent.indexOf('matching dimensions'))
  await view.unmount()
})

test('no notice is rendered while running without warnings or without an error', async () => {
  const idle = await mount(React.createElement(RunNotice, {
    status: 'running', warnings: [], error: undefined,
  }))
  assert.equal(idle.container.querySelector('[role="alert"]'), null)
  await idle.unmount()

  const plain = await mount(React.createElement(RunNotice, {
    status: 'running', warnings: [], error: TRACEBACK,
  }))
  assert.equal(plain.container.querySelector('[role="alert"]'), null)
  await plain.unmount()
})

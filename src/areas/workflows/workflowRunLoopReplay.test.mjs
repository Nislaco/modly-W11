import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The loop replay is decided inside run(), so the test drives a real run of a
// While workflow against stubbed app services and counts what executes.
// Bundling follows workflowSceneRun.test.mjs: the store pulls in zustand and the
// shared stores, which the stubs below replace.

const dir = mkdtempSync(join(tmpdir(), 'modly-loop-replay-'))
const stub = (name, source) => { const path = join(dir, name); writeFileSync(path, source); return path }
const appStoreStub = stub('app.ts', `
export const appState: any = { apiUrl: 'http://modly.test', currentJob: null,
 setCurrentJob(value: any) { this.currentJob = value },
 updateCurrentJob(value: any) { this.currentJob = { ...(this.currentJob ?? {}), ...value } } }
export const useAppStore: any = (selector: any) => selector(appState)
useAppStore.getState = () => appState
`)
const axiosStub = stub('axios.ts', `
const axios: any = { create: () => ({}), put: async () => ({ data: {} }) }
export default axios; export type AxiosInstance = any
`)
const extStub = stub('ext.ts', `export const getWorkflowExtension = (id: string, all: any[]) => all.find((value) => value.id === id); export type WorkflowExtension = any`)
const notifyStub = stub('notify.ts', `export const showCompletionNotification = async () => {}; export const showRunErrorNotification = async () => {}`)
const aliases = new Map([
  ['axios', axiosStub], ['@shared/stores/appStore', appStoreStub],
  ['./mockExtensions', extStub], ['@shared/utils/notification', notifyStub],
])
const outfile = join(dir, 'store.cjs')
writeFileSync(outfile, (await build({
  entryPoints: [resolve('src/areas/workflows/workflowRunStore.ts')], bundle: true,
  platform: 'node', format: 'cjs', write: false,
  plugins: [{ name: 'aliases', setup(build) { build.onResolve({ filter: /.*/ }, (args) => aliases.has(args.path) ? { path: aliases.get(args.path) } : null) } }],
})).outputFiles[0].text)
const { useWorkflowRunStore } = createRequire(import.meta.url)(outfile)

// ─── Fixtures ────────────────────────────────────────────────────────────────

const node = (id, type, { x = 0, y = 0, width = 200, height = 100, data = {} } = {}) => ({
  id, type, position: { x, y }, measured: { width, height }, width, height,
  data: { enabled: true, params: {}, ...data },
})
const edge = (source, target) => ({ id: `${source}->${target}`, source, target })
const slotEdge = (source, target, slot) => ({ ...edge(source, target), targetHandle: `input-${slot}` })
const extension = (id, name) => ({ id, name, type: 'process', input: 'mesh', output: 'mesh', params: [] })

// The While frame spans (0,0)-(600,400). Its body is body-a and body-b; `gap`
// runs between them in execution order but sits outside the frame.
const whileWorkflow = (iterations = 2) => ({
  id: 'wf-loop', name: 'While Replay', description: '', createdAt: '', updatedAt: '',
  nodes: [
    node('load', 'meshNode', { x: -400, y: 0, data: { params: { source: 'file', filePath: '/workspace/in/a.glb' } } }),
    node('while-1', 'whileNode', { x: 0, y: 0, width: 600, height: 400, data: { iterations } }),
    node('body-a', 'extensionNode', { x: 20, y: 40, data: { extensionId: 'pack/a' } }),
    node('gap', 'extensionNode', { x: 20, y: 600, data: { extensionId: 'pack/gap' } }),
    node('body-b', 'extensionNode', { x: 300, y: 200, data: { extensionId: 'pack/b' } }),
  ],
  edges: [edge('load', 'body-a'), edge('body-a', 'gap'), edge('gap', 'body-b')],
})
const extensions = [
  extension('pack/a', 'A'), extension('pack/gap', 'Gap'), extension('pack/b', 'B'), extension('pack/c', 'C'),
]

// Same frame and the same non-body `gap` between the body nodes, but the body
// ends in a Wait: `body-a -> gap -> body-b -> wait-1 -> body-c`. Only body-a and
// body-b are inside the frame; body-c is the Wait's branch, which the runner hands
// to the user instead of looping.
const whileWaitWorkflow = () => ({
  id: 'wf-loop-wait', name: 'While Wait', description: '', createdAt: '', updatedAt: '',
  nodes: [
    node('load', 'meshNode', { x: -400, y: 0, data: { params: { source: 'file', filePath: '/workspace/in/a.glb' } } }),
    node('while-1', 'whileNode', { x: 0, y: 0, width: 600, height: 400, data: { iterations: 2 } }),
    node('wait-1', 'waitNode', { x: 700, y: 0 }),
    node('body-a', 'extensionNode', { x: 20, y: 40, data: { extensionId: 'pack/a' } }),
    node('gap', 'extensionNode', { x: 20, y: 600, data: { extensionId: 'pack/gap' } }),
    node('body-b', 'extensionNode', { x: 300, y: 200, data: { extensionId: 'pack/b' } }),
    node('body-c', 'extensionNode', { x: 700, y: 300, data: { extensionId: 'pack/c' } }),
  ],
  edges: [
    edge('load', 'body-a'), edge('body-a', 'gap'), edge('gap', 'body-b'),
    edge('body-b', 'wait-1'), edge('wait-1', 'body-c'),
  ],
})

/**
 * Wait for the run to park on a loop. `ready` guards a second pause: resuming is
 * asynchronous, so the status can still read 'paused' from the previous wait.
 */
const untilPaused = async (ready = () => true) => {
  for (let i = 0; i < 300; i++) {
    if (useWorkflowRunStore.getState().runState.status === 'paused' && ready()) return
    await new Promise((r) => setTimeout(r, 10))
  }
  assert.fail(`run never paused (status: ${useWorkflowRunStore.getState().runState.status})`)
}

/**
 * Stub the app services. Every extension execution appends its node id to `calls`
 * and its resolved input to `inputs`; `files` is what a For Each folder lists.
 */
const installAppStubs = (calls, { files = [], inputs = [], onRun } = {}) => {
  globalThis.window = {
    electron: {
      settings: { get: async () => ({ workspaceDir: '/workspace' }) },
      fs: {
        deleteDirectory: async () => ({ success: true }),
        listFiles: async () => files,
        readFileBase64: async () => { throw new Error('this run must not read files') },
      },
      extensions: {
        runProcess: async (_extId, input) => {
          calls.push(input.nodeId)
          inputs.push({ node: input.nodeId, filePath: input.filePath })
          onRun?.(input.nodeId, calls)
          return { success: true, result: { filePath: input.filePath } }
        },
      },
    },
  }
}

test('a While replay re-runs its body nodes and skips a non-body node that sorts between them', async () => {
  const calls = []
  installAppStubs(calls)

  const running = useWorkflowRunStore.getState().run(whileWorkflow(), extensions)
  await untilPaused()

  // Two passes so far: the whole pre-phase once, then only the body.
  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])
  assert.equal(useWorkflowRunStore.getState().activeNodeId, 'while-1')
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Loop finished/)

  useWorkflowRunStore.getState().continueWhile()
  await running

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'], 'Continue must not replay the body')
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')

  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(record.steps.map((step) => step.name), ['A', 'Gap', 'B', 'A', 'B'])
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

test('Retry on a finished While loop replays the body once more and skips the non-body node', async () => {
  const calls = []
  installAppStubs(calls)

  const running = useWorkflowRunStore.getState().run(whileWorkflow(), extensions)
  await untilPaused()
  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])

  // Retry re-enters the loop at its first body node instead of ending the run.
  useWorkflowRunStore.getState().retryWhile()
  await untilPaused(() => calls.length === 7)

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b', 'a', 'b'], 'Retry must replay the body only')
  assert.equal(useWorkflowRunStore.getState().activeNodeId, 'while-1')
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Loop finished/)

  useWorkflowRunStore.getState().continueWhile()
  await running

  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')
  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(record.steps.map((step) => step.name), ['A', 'Gap', 'B', 'A', 'B', 'A', 'B'])
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

test('a manual While runs the body once, Retry replays it and Continue ends the loop', async () => {
  const calls = []
  installAppStubs(calls)

  // `loop 0` is manual mode: the loop never advances on its own.
  const running = useWorkflowRunStore.getState().run(whileWorkflow(0), extensions)
  await untilPaused()

  assert.deepEqual(calls, ['a', 'gap', 'b'])
  assert.equal(useWorkflowRunStore.getState().activeNodeId, 'while-1')
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Loop finished/)
  assert.deepEqual(useWorkflowRunStore.getState().whileProgress['while-1'], { current: 1, total: null })

  // Retry replays the body only, and the loop counts that pass without an end total.
  useWorkflowRunStore.getState().retryWhile()
  await untilPaused(() => calls.length === 5)

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])
  assert.equal(useWorkflowRunStore.getState().activeNodeId, 'while-1')
  assert.deepEqual(useWorkflowRunStore.getState().whileProgress['while-1'], { current: 2, total: null })

  // Continue ends the manual loop without another replay.
  useWorkflowRunStore.getState().continueWhile()
  await running

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')
  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(record.steps.map((step) => step.name), ['A', 'Gap', 'B', 'A', 'B'])
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

test('a Wait inside a While body stops the run at the Wait and the replay still skips the non-body node', async () => {
  const calls = []
  installAppStubs(calls)

  const running = useWorkflowRunStore.getState().run(whileWaitWorkflow(), extensions)
  await untilPaused()

  // The loop replays before the handoff: body-a and body-b twice, `gap` once.
  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Loop finished/)

  // Continue ends the loop and hands the run to the Wait inside the frame.
  useWorkflowRunStore.getState().continueWhile()
  await running

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'], 'Continue past the loop must not replay the body')
  assert.equal(useWorkflowRunStore.getState().runState.status, 'paused')
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Pick a branch/)
  assert.equal(useWorkflowRunStore.getState().waitStates['wait-1'], 'pending')

  // The Wait's branch runs once, when the user continues it.
  await useWorkflowRunStore.getState().continueRun('wait-1')

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b', 'c'])
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')
  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(record.steps.map((step) => step.name), ['A', 'Gap', 'B', 'A', 'B', 'C'])
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

test('pausing a For Each loop stops it between files and Continue moves to the next file', async () => {
  const calls = []
  const inputs = []
  // Ask for the pause while the first pass runs, so the boundary is the one after it.
  installAppStubs(calls, {
    files: ['a.glb', 'b.glb'], inputs,
    onRun: (nodeId, done) => {
      if (nodeId === 'b' && done.length === 3) useWorkflowRunStore.getState().pauseWhile()
    },
  })

  const running = useWorkflowRunStore.getState().run(forEachWorkflow(), forEachExtensions)
  await untilPaused(() => calls.length === 3)

  // Stopped after the first file: nothing from the second pass has run.
  assert.deepEqual(calls, ['a', 'gap', 'b'])
  assert.equal(useWorkflowRunStore.getState().activeNodeId, 'each-1')
  assert.deepEqual(useWorkflowRunStore.getState().pausedGroup, ['each-1'])
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Paused/)
  assert.deepEqual(useWorkflowRunStore.getState().whileProgress['each-1'], { current: 1, total: 2 })

  // Continue advances to the next file and replays the body (plus body-b's own
  // input chain) but not `gap`, which is outside the loop.
  useWorkflowRunStore.getState().continueWhile()
  await running

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])
  assert.deepEqual(
    inputs.filter((call) => call.node === 'a').map((call) => call.filePath),
    ['/workspace/in/a.glb', '/workspace/in/b.glb'],
  )
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')
  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(
    record.steps.map((step) => step.name),
    ['forEachNode', 'A', 'Gap', 'B', 'forEachNode', 'A', 'B'],
  )
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

test('retrying a paused For Each replays the same file instead of moving on', async () => {
  const calls = []
  const inputs = []
  installAppStubs(calls, {
    files: ['a.glb', 'b.glb'], inputs,
    onRun: (nodeId, done) => {
      if (nodeId === 'b' && done.length === 3) useWorkflowRunStore.getState().pauseWhile()
    },
  })

  const running = useWorkflowRunStore.getState().run(forEachWorkflow(), forEachExtensions)
  await untilPaused(() => calls.length === 3)
  assert.deepEqual(calls, ['a', 'gap', 'b'])
  assert.deepEqual(useWorkflowRunStore.getState().whileProgress['each-1'], { current: 1, total: 2 })

  // Retry replays the body for a.glb again; only after that does the loop move on
  // to b.glb, and `gap` stays outside both replays.
  useWorkflowRunStore.getState().retryWhile()
  await running

  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b', 'a', 'b'])
  assert.deepEqual(
    inputs.filter((call) => call.node === 'a').map((call) => call.filePath),
    ['/workspace/in/a.glb', '/workspace/in/a.glb', '/workspace/in/b.glb'],
  )
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')
  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(
    record.steps.map((step) => step.name),
    ['forEachNode', 'A', 'Gap', 'B', 'forEachNode', 'A', 'B', 'forEachNode', 'A', 'B'],
  )
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

// Two iterators whose bodies merge into `body-c`, so both loops end at the same
// index: `each-1 -> body-a` and `each-2 -> body-b`, and both feed `body-c` together
// with the non-loop `gap` chain. Their combined body replays in lockstep.
const lockstepWorkflow = () => ({
  id: 'wf-lockstep', name: 'For Each Lockstep', description: '', createdAt: '', updatedAt: '',
  nodes: [
    node('each-1', 'forEachNode', { x: -400, y: 0, data: { params: { dir: '/workspace/in', mode: 'mesh' } } }),
    node('each-2', 'forEachNode', { x: -400, y: 300, data: { params: { dir: '/workspace/mesh', mode: 'mesh' } } }),
    node('load', 'meshNode', { x: -400, y: 600, data: { params: { source: 'file', filePath: '/workspace/in/gap.glb' } } }),
    node('body-a', 'extensionNode', { x: 0, y: 0, data: { extensionId: 'pack/a' } }),
    node('body-b', 'extensionNode', { x: 0, y: 300, data: { extensionId: 'pack/b' } }),
    node('gap', 'extensionNode', { x: 0, y: 600, data: { extensionId: 'pack/gap' } }),
    node('body-c', 'extensionNode', { x: 300, y: 300, data: { extensionId: 'pack/c' } }),
  ],
  edges: [
    slotEdge('each-1', 'body-a', 0), slotEdge('each-2', 'body-b', 0), slotEdge('load', 'gap', 0),
    slotEdge('body-a', 'body-c', 0), slotEdge('body-b', 'body-c', 1), slotEdge('gap', 'body-c', 2),
  ],
})

test('two For Each loops on one boundary pause together and replay their combined body', async () => {
  const calls = []
  const inputs = []
  installAppStubs(calls, {
    files: ['x.glb', 'y.glb'], inputs,
    onRun: (nodeId, done) => {
      if (nodeId === 'b' && done.length === 2) useWorkflowRunStore.getState().pauseWhile()
    },
  })

  const running = useWorkflowRunStore.getState().run(lockstepWorkflow(), extensions)
  await untilPaused(() => calls.length === 4)

  // The whole combined body ran once, including the shared `body-c`.
  assert.deepEqual(calls, ['a', 'b', 'gap', 'c'])
  assert.equal(useWorkflowRunStore.getState().activeNodeId, 'each-1')
  assert.deepEqual(useWorkflowRunStore.getState().pausedGroup, ['each-1', 'each-2'])
  assert.match(useWorkflowRunStore.getState().runState.blockStep, /Paused/)
  assert.deepEqual(useWorkflowRunStore.getState().whileProgress['each-1'], { current: 1, total: 2 })
  assert.deepEqual(useWorkflowRunStore.getState().whileProgress['each-2'], { current: 1, total: 2 })

  // Continue advances both files together and replays the union of the bodies, but
  // not `gap`, which neither iterator reaches.
  useWorkflowRunStore.getState().continueWhile()
  await running

  assert.deepEqual(calls, ['a', 'b', 'gap', 'c', 'a', 'b', 'c'])
  const fileFor = (nodeId) => inputs.filter((call) => call.node === nodeId).map((call) => call.filePath)
  assert.deepEqual(fileFor('a'), ['/workspace/in/x.glb', '/workspace/in/y.glb'])
  assert.deepEqual(fileFor('b'), ['/workspace/mesh/x.glb', '/workspace/mesh/y.glb'])
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')

  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(
    record.steps.map((step) => step.name),
    ['forEachNode', 'A', 'forEachNode', 'B', 'Gap', 'C', 'forEachNode', 'A', 'forEachNode', 'B', 'C'],
  )
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

// For Each body = what the iterator reaches: `body-a` and `body-b`. `gap` has its
// own source and merges into body-b, so it sorts between them in execution order
// without being reachable from the iterator.
const forEachWorkflow = () => ({
  id: 'wf-foreach', name: 'For Each Replay', description: '', createdAt: '', updatedAt: '',
  nodes: [
    node('each-1', 'forEachNode', { x: -400, y: 0, data: { params: { dir: '/workspace/in', mode: 'mesh' } } }),
    node('body-a', 'extensionNode', { x: 0, y: 0, data: { extensionId: 'pack/a' } }),
    node('load', 'meshNode', { x: 0, y: 300, data: { params: { source: 'file', filePath: '/workspace/in/gap.glb' } } }),
    node('gap', 'extensionNode', { x: 300, y: 300, data: { extensionId: 'pack/gap' } }),
    node('body-b', 'extensionNode', { x: 600, y: 0, data: { extensionId: 'pack/b' } }),
  ],
  edges: [
    slotEdge('each-1', 'body-a', 0), slotEdge('body-a', 'body-b', 0),
    slotEdge('load', 'gap', 0), slotEdge('gap', 'body-b', 1),
  ],
})
// body-b takes two mesh slots (and no single `input`) so its edges pin the
// execution order without changing how the other nodes resolve their input.
const forEachExtensions = [
  extension('pack/a', 'A'), extension('pack/gap', 'Gap'),
  { id: 'pack/b', name: 'B', type: 'process', inputs: ['mesh', 'mesh'], output: 'mesh', params: [] },
]

test('a For Each replay runs its body once per file and skips the non-body node between them', async () => {
  const calls = []
  const inputs = []
  installAppStubs(calls, { files: ['a.glb', 'b.glb'], inputs })

  await useWorkflowRunStore.getState().run(forEachWorkflow(), forEachExtensions)

  // body-a and body-b once per file; `gap` only in the first pass.
  assert.deepEqual(calls, ['a', 'gap', 'b', 'a', 'b'])
  assert.deepEqual(
    inputs.filter((call) => call.node === 'a').map((call) => call.filePath),
    ['/workspace/in/a.glb', '/workspace/in/b.glb'],
  )
  assert.equal(useWorkflowRunStore.getState().runState.status, 'done')

  const record = useWorkflowRunStore.getState().liveRecord
  assert.equal(record.status, 'done')
  assert.deepEqual(
    record.steps.map((step) => step.name),
    ['forEachNode', 'A', 'Gap', 'B', 'forEachNode', 'A', 'B'],
  )
  assert.ok(record.steps.every((step) => step.status === 'done'))
})

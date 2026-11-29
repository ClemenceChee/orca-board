// Orca Board as a sidebar panel: a compact lineage tree (coordinator → task → worker →
// sub-worker, with decision gates) for one run, plus its newest messages. Orca's components
// panels cannot frame a web page, so this draws the tree itself from what src/worker.ts reads
// from the board server's API. No build step: Orca compiles the JSX when the panel loads.
import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  Row,
  Select,
  set,
  Spinner,
  Stack,
  Text,
  Tree,
  type PanelContext
} from 'orca'
import { collectKeys, lineage, statusTone } from './lineage'
import type { BoardSnapshot } from './protocol'

/** The run the panel follows: a run id, or "active" for the run with the newest activity. */
const runChoice = atom('run', 'active', { persist: 'plugin' })
const snapshot = atom<BoardSnapshot | null>(null)
const stream = atom<{ connected: boolean; error: string | null }>({ connected: false, error: null })

async function refresh(): Promise<void> {
  set(snapshot, await plugin.request('board.snapshot', { run: read(runChoice) }))
}

async function follow(): Promise<void> {
  await refresh()
  await plugin.request('board.watch', { run: read(runChoice) })
}

function choose(value: unknown): void {
  const run = typeof value === 'string' ? value : String((value as { value?: string })?.value ?? 'active')
  set(runChoice, run || 'active')
  void follow()
}

export function setup(ctx: PanelContext): void {
  ctx.subscriptions.push(plugin.on('board.changed', () => void refresh()))
  ctx.subscriptions.push(plugin.on('board.stream', (payload) => set(stream, payload)))
  void follow()
}

export default function Panel() {
  const snap = read(snapshot)
  const choice = read(runChoice)
  const live = read(stream)
  if (snap === null) return <Spinner label="Loading the Orca Board" />
  if (!snap.ok) {
    return (
      <Stack gap="md">
        <Callout tone="danger" title="Orca Board server not reachable" icon="error">
          <Text size="sm">{snap.error}</Text>
        </Callout>
        <Text muted size="xs">
          Start it with `python3 server.py` (or the orca-board systemd unit), then retry.
        </Text>
        <Button icon="refresh" onPress={() => void follow()}>
          Retry
        </Button>
      </Stack>
    )
  }
  const run = snap.run
  const options = [
    { value: 'active', label: 'Most recently active run' },
    ...snap.runs.map((r) => ({ value: r.id, label: `${r.objective} (${r.id})` }))
  ]
  const items = lineage(snap)
  const counts = run ? Object.entries(run.taskCounts) : []
  return (
    <Stack gap="md">
      <Select label="Run" labelHidden value={choice} options={options} onChange={choose} />
      {run === null ? (
        <EmptyState title="No runs yet" description="Orca has no orchestration runs to show." icon="blocks" />
      ) : (
        <Stack gap="sm">
          <Row justify="between">
            <Text weight="semibold" truncate>
              {run.objective}
            </Text>
            <Badge tone={live.connected ? 'success' : 'neutral'}>{live.connected ? 'live' : 'idle'}</Badge>
          </Row>
          <Row gap="xs" wrap>
            {counts.map(([status, n]) => (
              <Badge key={status} tone={statusTone(status)}>
                {`${n} ${status}`}
              </Badge>
            ))}
            <Badge tone="accent">{`${run.activeWorkers} active`}</Badge>
            {run.pendingGates > 0 ? <Badge tone="warning">{`${run.pendingGates} gate open`}</Badge> : null}
          </Row>
          <Tree label="Lineage" items={items} defaultExpanded={collectKeys(items)} maxHeight="lg" />
          <List label="Latest messages">
            {snap.messages
              .slice()
              .reverse()
              .map((m) => (
                <ListItem
                  key={String(m.seq)}
                  title={m.subject || m.type}
                  description={`#${m.seq} ${m.type} · ${m.from} → ${m.to}`}
                />
              ))}
          </List>
          <KeyValue
            items={[
              { label: 'Run', value: run.id, code: true },
              { label: 'Server', value: snap.baseUrl, code: true },
              { label: 'Updated', value: snap.generatedAt }
            ]}
          />
        </Stack>
      )}
    </Stack>
  )
}

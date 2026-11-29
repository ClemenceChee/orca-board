// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. The worker reads the board servers in the Board sources setting: dev/mock_api.py (synthetic
// data, port 8519; a second copy with --port 8520) for the populated views, a closed port for errors.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  mock: { settings: { sources: 'Mock = http://127.0.0.1:8519' } },
  twoSources: { settings: { sources: 'Desktop = http://127.0.0.1:8519\nRemote = http://127.0.0.1:8520' } },
  oneDown: { settings: { sources: 'Desktop = http://127.0.0.1:8519\nRemote = http://127.0.0.1:9' } },
  unreachable: { settings: { sources: 'Mock = http://127.0.0.1:9' } }
})

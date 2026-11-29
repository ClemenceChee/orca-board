// `orca plugin check` renders the panel once per scenario, each with the worker on a fresh
// host. The worker reads the board server whose address is in storage: dev/mock_api.py
// (synthetic data, port 8519) for the populated view, and a closed port for the error view.
import { defineCheck } from 'orca/testing'

export default defineCheck({
  mock: { storage: { baseUrl: 'http://127.0.0.1:8519' } },
  unreachable: { storage: { baseUrl: 'http://127.0.0.1:9' } }
})

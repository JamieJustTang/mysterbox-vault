# MysterBox CLI protocol

All commands support `--json`. The CLI writes JSON results to stdout and diagnostics to stderr.

The first implementation uses a local Unix socket at:

```text
~/Library/Application Support/MysterBox/agent.sock
```

Stable error codes are `VAULT_LOCKED`, `PAIRING_REQUIRED`, `PERMISSION_DENIED`, `LEASE_EXPIRED`, `LEASE_REVOKED`, `REVISION_CONFLICT`, `CONVERSION_FAILED`, and `INVALID_REQUEST`.

`vault convert` requires an `export` lease. The input path must be the currently opened legacy `.vlt` file. The Broker writes the requested `.vlt2` atomically and leaves the legacy file unchanged.

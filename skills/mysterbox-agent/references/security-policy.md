# Secret handling policy

Treat passwords, TOTP values, notes, custom hidden fields, and attachment contents as secrets. Keep them in memory for the shortest practical period. Never print them, persist them in temporary files, or include them in status messages. Prefer an application action that uses a secret without returning it when the requested task allows that flow.

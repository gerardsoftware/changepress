---
"changepress": patch
---

## Improvements

### Identify unexpected command arguments

When you pass an unexpected argument after `--` to `add` or `version`, Changepress now names the
argument and exits with status 2. If your script checks for status 1, check for a nonzero status
instead.

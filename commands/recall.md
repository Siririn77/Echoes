---
description: Recall memories relevant to a topic
---

Search the persistent memory for: $ARGUMENTS

1. Call `memory(action="search", query="...", limit=10)`.
2. Call `memory(action="expand", ids=[...])` with all relevant IDs at once to read full text.
3. Summarize what memory says, flag conflicts with the current codebase, and do not invent details.

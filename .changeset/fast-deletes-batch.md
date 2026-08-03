---
"ponder": patch
---

Improved indexing performance by batching cached `context.db.delete()` operations during database flushes.

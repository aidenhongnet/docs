// Windows EMFILE shim for docusaurus dev/build.
// The `image-size` library opens image files in large `Promise.allSettled`
// batches while docusaurus scans static/. On Windows the per-process fd
// ceiling trips before those all settle; graceful-fs queues+retries fs calls
// on EMFILE, which fixes the hang.
// Preload via: NODE_OPTIONS="--require ./.docusaurus-shim.cjs" ...
require('graceful-fs').gracefulify(require('fs'));

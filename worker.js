// A module Worker that encodes: new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }).
// The messages are described at serveWorker() in avif-sequence.js.
import { serveWorker } from './avif-sequence.js';

serveWorker();

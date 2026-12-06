// Entry point of the ceph-drill Worker (https://drill.ceph-s3.ir). The code is in drill-api.js: sign-in, saved
// progress and the newsletter opt-in for /auth/* and /api/*; the drill host's routing (the roots go to the drill page,
// other book pages to book.ceph-s3.ir; drillHostRoute); the static assets otherwise. Every path but /assets/* and
// /figures/* reaches the Worker first (assets.run_worker_first in wrangler.jsonc).
import { handle } from './drill-api.js';

export default {
  fetch(request, env) { return handle(request, env); },
};

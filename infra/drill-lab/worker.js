// Entry point of the ceph-drill Worker (https://drill.ceph-s3.ir). The code is in drill-api.js: sign-in, saved
// progress and the newsletter opt-in for /auth/* and /api/* (assets.run_worker_first); the static site otherwise.
import { handle } from './drill-api.js';

export default {
  fetch(request, env) { return handle(request, env); },
};

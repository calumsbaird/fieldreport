// A static site on Workers with fieldreport: its routes, the request log and the cron jobs, then the site's assets.
import { withFieldreport } from "fieldreport";
import config from "../fieldreport.config.js";

export default withFieldreport(config, {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
});

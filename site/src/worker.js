// fieldreport.csbaird.com: the project site, running on fieldreport itself (feedback, suggested edits, reading depth,
// the visit behind each report, the generated privacy page). Static pages come from the assets binding.
import { withFieldreport } from "../../src/worker/index.js";
import config from "./fieldreport.config.js";

export default withFieldreport(config, {
  async fetch(request, env) {
    return env.ASSETS.fetch(request);
  },
});

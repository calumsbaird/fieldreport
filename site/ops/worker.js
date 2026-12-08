// The ops Worker: one inbox for every site that writes to the shared fieldreport database. Behind Cloudflare Access;
// the Worker checks the Access token itself as well, so a route that skips Access still gets nothing.
import { withFieldreport } from "../../src/worker/index.js";

export default withFieldreport({
  app: "ops",
  preset: "minimal",
  collect: { requests: false },
  privacy: { page: false },
  ui: { button: false },
  owner: { cookie: "fr_owner", domain: ".csbaird.com" },
  ops: { path: "/", apps: "*", accessTeam: "https://csbaird.cloudflareaccess.com", accessAud: "" /* set once the Access app exists */ },
});

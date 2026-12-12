import { defineConfig } from "../../src/config.js";

export default defineConfig({
  app: "fieldreport",
  preset: "minimal",
  // the site should use what it describes: suggested edits, the visit behind each report and reading depth
  // (reading asks for consent in the EU, EEA, UK and Switzerland, so visitors there see a banner)
  // one box for anything. The visit goes with every report; performance numbers are a box any reader can tick
  // (offerDetails: also where the region needs consent, for that one report)
  collect: { visit: "report", reading: true, telemetry: "off" },
  edits: { enabled: true, selector: "main" },
  snapshot: { enabled: true }, // no canvas here, so the screenshot box attaches a copy of the page
  reading: { root: "main", sections: "h2" },
  privacy: { siteName: "fieldreport", contact: "" },
  ui: { kinds: ["feedback"], icon: "bubble", title: "Send feedback", offerDetails: true },
  owner: { cookie: "fr_owner", domain: ".csbaird.com" },
  // open to anyone: per-visitor limits, daily caps and bot checks; load timing rides on the performance box
  guard: { enabled: true },
  timing: { enabled: true },
  ops: { path: "" }, // the all-sites inbox is a separate ops Worker, kept with the sites that use it
});

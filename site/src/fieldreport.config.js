import { defineConfig } from "../../src/config.js";

export default defineConfig({
  app: "fieldreport",
  preset: "minimal",
  // the site should use what it describes: suggested edits, the visit behind each report and reading depth
  // (reading asks for consent in the EU, EEA, UK and Switzerland, so visitors there see a banner)
  collect: { visit: true, reading: true },
  edits: { enabled: true, selector: "main" },
  snapshot: { enabled: true }, // no canvas here, so the screenshot box attaches a copy of the page
  reading: { root: "main", sections: "h2" },
  privacy: { siteName: "fieldreport", contact: "" },
  ui: { kinds: ["bug", "feature", "feedback"], icon: "bubble", title: "Send feedback" },
  owner: { cookie: "fr_owner", domain: ".csbaird.com" },
  ops: { path: "" }, // the all-sites inbox is a separate ops Worker, kept with the sites that use it
});

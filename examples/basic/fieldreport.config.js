import { defineConfig } from "fieldreport/config";

export default defineConfig({
  app: "example",
  preset: "standard",
  privacy: { siteName: "Example site", contact: "privacy@example.com" },
  ui: { kinds: ["bug", "feature", "feedback"], label: "" },
});

import type { StorybookConfig } from "@storybook/nextjs-vite";

// A static build only (`storybook:build`); it is not deployed to the cluster.
const config: StorybookConfig = {
  framework: { name: "@storybook/nextjs-vite", options: {} },
  stories: ["../stories/*.stories.tsx"],
  // project.json is telemetry metadata: the build time and, from the user's
  // ~/.storybook/settings.json, when they first ran Storybook. Without it the
  // static build is the same for the same sources (Chapter 4, S-05).
  core: { disableTelemetry: true, disableProjectJson: true },
};

export default config;

import type { StorybookConfig } from "@storybook/nextjs-vite";

// A static build only (`storybook:build`); it is not deployed to the cluster.
const config: StorybookConfig = {
  framework: { name: "@storybook/nextjs-vite", options: {} },
  stories: ["../stories/*.stories.tsx"],
  core: { disableTelemetry: true },
};

export default config;

import type { Meta, StoryObj } from "@storybook/nextjs-vite";
import { Button, Counter, Crumb, Footer, Heading, Nav } from "../components/index.ts";

// Fictional Acme Payments data only (README §4.2).
const meta: Meta = { title: "Portal/Basics" };
export default meta;

export const Headings: StoryObj = {
  render: () => (
    <>
      <Heading level={1}>Example Merchant</Heading>
      <Heading level={2}>Settlement summary — 2026-07</Heading>
    </>
  ),
};

export const CrumbStory: StoryObj = {
  name: "Crumb",
  render: () => <Crumb>Example Distributor › Example Agency › M001 · fee rate 1.50%</Crumb>,
};

export const NavStory: StoryObj = {
  name: "Nav",
  render: () => (
    <Nav>
      {"Period: "}<a href="#2026-06">2026-06</a><strong>2026-07</strong>{" "}{" · "}<a href="#all">all merchants</a>
    </Nav>
  ),
};

export const ButtonStory: StoryObj = {
  name: "Button",
  render: () => <p><Button href="#2026-07.csv" download="acme-statement-M001-2026-07.csv">Download settlement statement (CSV)</Button></p>,
};

export const CounterStory: StoryObj = {
  name: "Counter",
  render: () => (
    <Counter>
      This button has been pressed <strong>7</strong>{" times for this merchant,\n"}
      <strong>1,234</strong>{" times in total. "}<small>(Counted from the event log at 2026-07-31 00:00:00 UTC.)</small>
    </Counter>
  ),
};

export const FooterStory: StoryObj = {
  name: "Footer",
  render: () => <Footer>Acme Payments merchant portal · fictional data.</Footer>,
};

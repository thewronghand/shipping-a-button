import { beaconSource } from "@acme/kernel/presentation";

// Chapter 1's hover beacon, unchanged. It is emitted after the content it
// queries so that it runs once `.button` exists, even when this content is
// streamed in a hidden segment and moved into place afterwards.
export function Beacon() {
  return <script dangerouslySetInnerHTML={{ __html: beaconSource }} />;
}

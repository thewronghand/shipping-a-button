import { serve } from "@acme/kernel/http";
import { publisher } from "@acme/kernel/kafka";
import { interactionHandler, requireInteractionMethod } from "./handler.ts";

const events = await publisher("interactions");
serve(interactionHandler(events.publish), events.ready, events.stop, requireInteractionMethod, events.beginShutdown);

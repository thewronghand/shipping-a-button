import { randomUUID } from "node:crypto";
import type { ButtonPressed } from "@acme/kernel";
import { HttpError, requestPath, requireGet, writeResponse } from "@acme/kernel/http";
import type { Handler } from "@acme/kernel/http";

export function buttonHandler(statement: (mid: string, period: string) => Promise<Buffer>, publish: (event: ButtonPressed) => Promise<void>): Handler {
  return async (request, response) => {
    requireGet(request);
    const match = /^\/m\/(M\d{3})\/(\d{4}-\d{2})\.csv$/.exec(requestPath(request));
    if (!match) throw new HttpError(404, "not found");
    const [, merchant_id, period] = match;
    const bytes = await statement(merchant_id, period);
    const written = await writeResponse(response, 200, bytes, "text/csv; charset=utf-8", {
      "Content-Disposition": `attachment; filename="acme-statement-${merchant_id}-${period}.csv"`,
    });
    if (written) {
      await publish({ schema_version: 1, event_id: randomUUID(), type: "ButtonPressed", merchant_id, period, occurred_at: new Date().toISOString() });
    }
  };
}

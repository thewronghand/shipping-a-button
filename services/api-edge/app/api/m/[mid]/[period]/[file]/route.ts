import { HttpError } from "@acme/kernel/errors";
import { getJson, json, origins } from "../../../../edge.ts";

export const runtime = "edge";

// The front server admitted only /api/m/Mnnn/YYYY-MM/{summary,daily}.json.
export async function GET(_request: Request, { params }: { params: Promise<{ mid: string; period: string; file: string }> }): Promise<Response> {
  const { mid, period, file } = await params;
  return json(async () => {
    const name = /^(summary|daily)\.json$/.exec(file)?.[1];
    if (name === undefined) throw new HttpError(404, "not found");
    return getJson<unknown>(origins.settlement, `/internal/m/${mid}/${period}/${name}`);
  });
}

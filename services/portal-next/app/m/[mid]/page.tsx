import { Beacon } from "../../beacon.tsx";
import { admitted } from "../../request.ts";

// `/m/Mnnn/` and `/m/Mnnn/index.html`: the baseline meta-refresh page.
export default async function MerchantPage() {
  const { data } = await admitted("merchant");
  const target = data.periods.length ? `${data.periods.at(-1)}.html` : "../../";
  return (
    <>
      <meta httpEquiv="refresh" content={`0; url=${target}`} />
      <a href={target}>Continue</a>
      <Beacon />
    </>
  );
}

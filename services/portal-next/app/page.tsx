import { Crumb, DataTable, Heading } from "@acme/design-system/components";
import { Beacon } from "./beacon.tsx";
import { admitted } from "./request.ts";

const columns = [{ label: "Merchant" }, { label: "Agency" }, { label: "Distributor" }];

export default async function IndexPage() {
  const { data } = await admitted("index");
  return (
    <>
      <title>Acme Payments — Merchant Portal</title>
      <Heading level={1}>Acme Payments — Merchant Portal</Heading>
      <Crumb>Select your merchant account.</Crumb>
      <DataTable columns={columns} rows={data.merchants.map((m) => ({
        key: m.merchant_id,
        cells: [<a key="link" href={`m/${m.merchant_id}/`}>{m.merchant_name}</a>, m.agency_name, m.distributor_name],
      }))} />
      <Beacon />
    </>
  );
}

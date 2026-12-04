import { Beacon } from "./beacon.tsx";
import { admitted } from "./request.ts";

export default async function IndexPage() {
  const { data } = await admitted("index");
  return (
    <>
      <title>Acme Payments — Merchant Portal</title>
      <h1>Acme Payments — Merchant Portal</h1>
      <p className="crumb">Select your merchant account.</p>
      <table>
        <tbody>
          <tr><th>Merchant</th><th>Agency</th><th>Distributor</th></tr>
          {data.merchants.map((m) => (
            <tr key={m.merchant_id}><td><a href={`m/${m.merchant_id}/`}>{m.merchant_name}</a></td><td>{m.agency_name}</td><td>{m.distributor_name}</td></tr>
          ))}
        </tbody>
      </table>
      <Beacon />
    </>
  );
}

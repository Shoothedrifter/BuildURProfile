import SharedShowcase from "../../../SharedShowcase";

export const dynamic = "force-dynamic";
export const metadata = { referrer: "no-referrer" };

export default async function SharePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <SharedShowcase key={token} token={token} />;
}

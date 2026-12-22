import { useSyncExternalStore } from "react";
import HomePage from "../app/page";
import PaymentReturnPage from "../app/payment/return/page";
import StyleExperience from "../StyleExperience";
import ReleaseExperience from "../ReleaseExperience";
import SharedShowcase from "../SharedShowcase";

function subscribe(listener: () => void) {
  window.addEventListener("popstate", listener);
  return () => window.removeEventListener("popstate", listener);
}

export default function TestRouter() {
  const url = useSyncExternalStore(subscribe, () => location.href, () => location.href);
  const { pathname, searchParams } = new URL(url);
  const [, page, id] = pathname.split("/");
  if (page === "release") return <ReleaseExperience key={id} projectId={id} />;
  if (page === "style") return <StyleExperience key={id} styleResumeId={id} template={searchParams.get("template") ?? undefined} />;
  if (page === "share") return <SharedShowcase key={id} token={id} />;
  if (page === "payment") return <PaymentReturnPage />;
  return <HomePage />;
}

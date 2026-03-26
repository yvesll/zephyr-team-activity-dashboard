import { Suspense } from "react";

import { TriageDashboardPage } from "@/components/triage-dashboard-page";

export default function TriagePage() {
  return (
    <Suspense fallback={null}>
      <TriageDashboardPage />
    </Suspense>
  );
}

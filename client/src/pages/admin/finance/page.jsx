import { useSearchParams } from "react-router-dom";
import FinanceDashboard from "@/components/finance/finance-dashboard";

export default function FinancePage() {
  const [searchParams] = useSearchParams();
  const tab = searchParams.get("tab") || "overview";
  return (
    <div className="p-4 md:p-8">
      <FinanceDashboard initialTab={tab} />
    </div>
  );
}

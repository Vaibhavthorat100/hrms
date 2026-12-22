import { useParams } from 'react-router-dom';
import { PayrollRunReview } from "@/components/payroll/payroll-run-review";

export default function PayrollRunReviewPage() {
  const { id } = useParams();
  return <PayrollRunReview runId={id} />;
}

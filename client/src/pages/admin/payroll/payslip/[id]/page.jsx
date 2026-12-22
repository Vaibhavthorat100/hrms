import { useParams } from 'react-router-dom';
import PayslipView from '@/components/payroll/payslip-view';

export default function PayslipViewPage() {
  const { id } = useParams();
  return <PayslipView payslipId={id} />;
}

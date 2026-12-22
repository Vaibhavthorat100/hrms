import { useParams } from 'react-router-dom';
import EmployeeDetail from '@/components/payroll/employee-detail';

export default function EmployeeDetailPage() {
  const { id } = useParams();
  return <EmployeeDetail employeeId={id} />;
}

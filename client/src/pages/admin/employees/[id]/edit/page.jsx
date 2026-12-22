import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import EmployeeForm from '@/components/payroll/employee-form';

function formatDateInput(value) {
  if (!value) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toISOString().split('T')[0];
}

export default function EmployeeEditPage() {
  const { id } = useParams();
  const [employeeData, setEmployeeData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    let active = true;

    async function fetchEmployee() {
      try {
        setLoading(true);
        setError(null);
        const res = await fetch('/api/v1/admin/employees/' + id, {
          credentials: 'include',
        });
        const data = await res.json();
        if (!res.ok || !data?.employee) {
          throw new Error(data?.error || 'Employee not found');
        }

        const emp = data.employee;
        if (emp.personalDetails?.dateOfJoining) {
          emp.personalDetails.dateOfJoining = formatDateInput(emp.personalDetails.dateOfJoining);
        }
        if (emp.personalDetails?.dateOfBirth) {
          emp.personalDetails.dateOfBirth = formatDateInput(emp.personalDetails.dateOfBirth);
        }

        if (active) {
          setEmployeeData(emp);
        }
      } catch (err) {
        if (active) {
          setError(err.message || 'Failed to load employee');
        }
      } finally {
        if (active) {
          setLoading(false);
        }
      }
    }

    if (id) {
      fetchEmployee();
    } else {
      setLoading(false);
      setError('Employee not found');
    }

    return () => {
      active = false;
    };
  }, [id]);

  if (loading) {
    return <div className="p-8 text-center text-slate-500">Loading employee...</div>;
  }

  if (error || !employeeData) {
    return <div className="p-8 text-center text-red-500">{error || 'Employee not found'}</div>;
  }

  return <EmployeeForm employeeData={employeeData} isEdit={true} />;
}

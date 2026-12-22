// src/pages/admin/payroll/leaves/[id]/page.jsx
import { useParams } from "react-router-dom";
import LeaveForm from "@/components/payroll/leave-form";

export default function EditLeavePage() {
  const { id } = useParams();
  return <LeaveForm leaveId={id} />;
}

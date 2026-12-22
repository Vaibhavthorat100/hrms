import { useNavigate } from "react-router-dom";

import { useSession } from "@/app/SessionContext";
import EmployeeClaimsManager from "@/components/finance/employee-claims-manager";import { useEffect } from "react";

export default function EmployeeClaimsPage() {
    const { user, loading } = useSession();
    const navigate = useNavigate();

    useEffect(() => {
        if (!loading && (!user || !user.id)) {
            navigate("/login");
        }
    }, [user, loading, navigate]);

    if (loading || !user || !user.id) {
        return <div className="p-8 text-center text-slate-500 font-medium">Loading your claims...</div>;
    }

    return (
        <div className="p-6 md:p-8 max-w-7xl mx-auto">
            <EmployeeClaimsManager employeeId={user.id} />
        </div>
    );
}

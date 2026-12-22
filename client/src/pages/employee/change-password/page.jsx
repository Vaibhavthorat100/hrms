import { useNavigate } from "react-router-dom";

import { useEffect } from "react";
export default function ChangePasswordRedirect() {
  const navigate = useNavigate();

  useEffect(() => {
    // Change Password is now handled inside My Profile — redirect there
    navigate("/employee/profile", { replace: true });
  }, [navigate]);

  return null;
}

import { Link } from "react-router-dom";
import { useState, useEffect } from "react";
import { Plus, Search, Filter, MessageSquare, Clock, CheckCircle, XCircle, AlertCircle } from "lucide-react";
import CreateTicketModal from "@/components/modals/CreateTicketModal";
import { useSession } from "@/app/SessionContext"; // Assuming we have this
import { useLanguage } from "@/app/LanguageContext";
import { toast } from "sonner";

export default function HelpdeskPage() {
    const { user } = useSession(); // Corrected destructuring
    const { t } = useLanguage();
    const [tickets, setTickets] = useState([]);
    const [loading, setLoading] = useState(true);
    const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
    const [filterStatus, setFilterStatus] = useState("");

    const fetchTickets = async () => {
        try {
            setLoading(true);
            let url = `/api/v1/admin/helpdesk`;
            const params = new URLSearchParams();

            // If employee, filter by own ID (assuming backend handles role check or we filter here)
            // Ideally backend filters based on session/token, but we'll pass if needed or backend does it.
            // For now, let's just fetch all and assume backend filters for non-admins if implemented, 
            // or we filter client side if backend returns all (not secure but quick for prototype if roles vague).
            // Actually, let's pass employeeId if we are an employee
            if (user?.role === "employee") {
                params.append("employeeId", user.employeeId || user._id); // verify if employeeId is in session
            }
            if (filterStatus) params.append("status", filterStatus);

            if (params.toString()) url += `?${params.toString()}`;

            const res = await fetch(url);
            if (res.ok) {
                const data = await res.json();
                setTickets(data);
            }
        } catch (error) {
            console.error("Failed to fetch tickets", error);
            toast.error("Failed to load tickets");
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        if (user) {
            fetchTickets();
        }
    }, [user, filterStatus]);

    const getStatusColor = (status) => {
        switch (status) {
            case "Open": return "bg-blue-50 text-blue-700 border-blue-100";
            case "In Process": return "bg-yellow-50 text-yellow-700 border-yellow-100";
            case "Resolved": return "bg-green-50 text-green-700 border-green-100";
            case "Closed": return "bg-gray-50 text-gray-700 border-gray-100";
            default: return "bg-gray-50 text-gray-700 border-gray-100";
        }
    };

    const getPriorityIcon = (priority) => {
        switch (priority) {
            case "High": return <AlertCircle size={16} className="text-red-500" />;
            case "Medium": return <Clock size={16} className="text-yellow-500" />;
            case "Low": return <CheckCircle size={16} className="text-blue-500" />;
            default: return null;
        }
    };

    return (
        <div className="p-6 space-y-6">
            <div className="flex items-center justify-between">
                <div>
                    <h1 className="text-2xl font-bold text-slate-900">{t("hrHelpdesk")}</h1>
                    <p className="text-slate-500">{t("helpdeskSubtitle")}</p>
                </div>
                <button
                    onClick={() => setIsCreateModalOpen(true)}
                    className="flex items-center gap-2 px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-all font-medium shadow-sm hover:shadow-indigo-200"
                >
                    <Plus size={18} />
                    {t("raiseTicket")}
                </button>
            </div>

            <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex items-center gap-4">
                    <div className="relative flex-1 max-w-sm">
                        <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
                        <input type="text" placeholder={t("searchTickets")} className="w-full pl-10 pr-4 py-2 border border-slate-300 rounded-lg focus:ring-2 focus:ring-indigo-100 focus:border-indigo-500 outline-none" />
                    </div>
                    <div className="flex items-center gap-2">
                        <Filter size={18} className="text-slate-400" />
                        <select
                            value={filterStatus}
                            onChange={(e) => setFilterStatus(e.target.value)}
                            className="bg-transparent font-medium text-slate-700 outline-none cursor-pointer"
                        >
                            <option value="">{t("all")}</option>
                            <option value="Open">{t("open")}</option>
                            <option value="In Process">{t("inProcess")}</option>
                            <option value="Resolved">{t("resolved")}</option>
                            <option value="Closed">{t("closed")}</option>
                        </select>
                    </div>
                </div>

                <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm text-slate-600">
                        <thead className="bg-slate-50 text-slate-700 font-semibold border-b border-slate-200">
                            <tr>
                                <th className="px-6 py-3">{t("subject")}</th>
                                <th className="px-6 py-3">{t("category")}</th>
                                <th className="px-6 py-3">{t("priority")}</th>
                                <th className="px-6 py-3">{t("status")}</th>
                                <th className="px-6 py-3">{t("created")}</th>
                                <th className="px-6 py-3 text-right">{t("actions")}</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                            {loading ? (
                                <tr><td colSpan="6" className="p-8 text-center text-slate-500">{t("loading")}</td></tr>
                            ) : tickets.length === 0 ? (
                                <tr><td colSpan="6" className="p-8 text-center text-slate-500">{t("noTicketsFound")}</td></tr>
                            ) : (
                                tickets.map((ticket) => (
                                    <tr key={ticket._id} className="hover:bg-slate-50/50 transition-colors">
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-3">
                                                <div className="p-2 bg-indigo-50 rounded-lg text-indigo-600">
                                                    <MessageSquare size={16} />
                                                </div>
                                                <div className="font-semibold text-slate-900">{ticket.subject}</div>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">{ticket.category}</td>
                                        <td className="px-6 py-4">
                                            <div className="flex items-center gap-2">
                                                {getPriorityIcon(ticket.priority)}
                                                <span>{ticket.priority}</span>
                                            </div>
                                        </td>
                                        <td className="px-6 py-4">
                                            <span className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${getStatusColor(ticket.status)}`}>
                                                {ticket.status}
                                            </span>
                                        </td>
                                        <td className="px-6 py-4">{new Date(ticket.createdAt).toLocaleDateString()}</td>
                                        <td className="px-6 py-4 text-right">
                                            <Link
                                                to={`/helpdesk/${ticket._id}`}
                                                className="text-indigo-600 hover:text-indigo-700 font-medium text-sm transition-colors"
                                            >
                                                {t("viewDetails")}
                                            </Link>
                                        </td>
                                    </tr>
                                ))
                            )}
                        </tbody>
                    </table>
                </div>
            </div>

            <CreateTicketModal
                isOpen={isCreateModalOpen}
                onClose={() => setIsCreateModalOpen(false)}
                onSuccess={() => {
                    fetchTickets();
                    toast.success("Ticket raised successfully");
                }}
                employeeId={user?._id || user?.employeeId} // Pass correct ID
            />
        </div>
    );
}

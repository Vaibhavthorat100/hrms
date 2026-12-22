import { Link, Outlet, useLocation, useNavigate, useSearchParams } from "react-router-dom";

import { useState, useEffect, Suspense } from "react";import {
  Cog,
  Users,
  CreditCard,
  CheckSquare,
  BarChart3,
  Menu,
  X,
  Award,
  ChevronDown,
  Home,

  User,
  Shield,
  Calculator,
  FileText,
  List,
  Plus,
  Target,
  Calendar,
  LogOut,
  UserCheck,
  Eye,
  ShoppingCart,
  History,
  Banknote,
  Aperture,
  BanknoteArrowUp,
  CalculatorIcon,
  File,
  Building2,
  ShieldCheck,
  Contact,
  CalendarRange,
  Receipt,
  Clock,
  GitGraph,
  Settings2,
  Briefcase,
  Bell,
  Monitor,
  BookOpen,
  MessageSquare,
  ListTodo,
} from "lucide-react";import { useSession } from "@/app/SessionContext";
import { useLanguage } from "@/app/LanguageContext";import SetupWizard from "@/components/ui/SetupWizard";
import { Toaster } from "sonner";
import {
  Languages,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuLabel,
} from "@/components/ui/dropdown-menu";

function DashboardLayoutContent() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [openMenu, setOpenMenu] = useState(null);
  const [role, setRole] = useState(null);
  const [loadingRole, setLoadingRole] = useState(true);

  const { user, loading: isLoading, logout } = useSession();
  const { locale, changeLanguage, t } = useLanguage();
  const { pathname } = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  console.log("User From Layout: - ", user, "IsLoading: - ", isLoading);

  const [unreadCount, setUnreadCount] = useState(0);

  useEffect(() => {
    if (isLoading) {
      return;
    }

    if (user) {
      setRole(user.role);
      setLoadingRole(false);
      fetchUnreadNotifications();
    } else {
      // If session check finished but there is no user, stop loading and redirect
      setLoadingRole(false);
      if (pathname !== "/login") {
        navigate("/login");
      }
    }
  }, [user, isLoading, navigate, pathname]);

  // Poll for notifications every minute
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(fetchUnreadNotifications, 60000);
    return () => clearInterval(interval);
  }, [user]);

  const fetchUnreadNotifications = async () => {
    try {
      const res = await fetch('/api/v1/employee/notifications');
      const data = await res.json();
      if (data.success) {
        const unread = data.notifications.filter(n => !n.read).length;
        setUnreadCount(unread);
      }
    } catch (error) {
      console.error("Failed to fetch notifications", error);
    }
  };

  const toggleMenu = (menuName) => {
    setOpenMenu(openMenu === menuName ? null : menuName);
  };

  const isActive = (href) => {
    if (!pathname) return false;

    // Check if the link itself contains a query param (e.g., /ess?tab=timesheets)
    const hrefHasParams = href.includes('?');
    const [hrefPath, hrefQuery] = href.split('?');

    // 1. Exact Match (Path + Query Params if applicable)
    if (hrefHasParams) {
      const currentParams = searchParams.toString();
      const fullCurrentPath = currentParams ? `${pathname}?${currentParams}` : pathname;
      if (fullCurrentPath === href) return true;
    }

    // 2. Exact Path Match (No Query Params in Link)
    // Only highlight the base route (e.g. /ess) if there are NO query params in the current URL,
    // OR if the query param is exactly the default one for that page (none currently defined)
    if (!hrefHasParams && pathname === href) {
      // If the current URL has query params, do NOT highlight the generic parent link
      // This stops "/ess" from being highlighted when visiting "/ess?tab=timesheets"
      const hasQueryParams = Array.from(searchParams.keys()).length > 0;
      if (!hasQueryParams) {
        return true;
      }
    }

    // 3. Child Route Match (e.g., /finance matches /finance/expenses)
    // Only check this if the href doesn't have query params (we don't want /ess?tab=timesheets to match /ess?tab=timesheets/details)
    if (!hrefHasParams && pathname.startsWith(href + "/") && href !== "/") {
      return true;
    }

    return false;
  };

  // Helper to check if any child route is active (for parent menu highlighting)
  const isParentActive = (item) => {
    if (!pathname || !item.children) return false;
    // Check if any child is active
    return item.children.some(child => isActive(child.href));
  };

  const adminNavigation = [
    { name: t("dashboard"), href: "/admin/dashboard", icon: Home },
    {
      name: t("crmManagement"),
      href: "/admin/organization",
      icon: Cog,
      children: [
        { name: t("orgSettings"), href: "/admin/organization/org-settings", icon: Settings2 },
        { name: t("department"), href: "/admin/organization/department", icon: Building2 },
        { name: t("employee"), href: "/admin/organization/employeeType", icon: Contact },
        {
          name: t("attendanceThresholds"),
          href: "/admin/organization/attendance-thresholds",
          icon: Target,
        },
        { name: t("orgChart"), href: "/admin/organization/org-chart", icon: GitGraph },
      ],
    },
    { name: t("employeeDirectory"), href: "/admin/employees", icon: Users },
    {
      name: t("payrollManagement"),
      href: "/admin/payroll",
      icon: CreditCard,
      children: [
        {
          name: t("attendanceDirectory"),
          href: "/admin/attendance",
          icon: UserCheck,
        },
        {
          name: t("holidayManagement"),
          href: "/admin/holidays",
          icon: Calendar,
        },
        {
          name: t("shiftManagement"),
          href: "/admin/payroll/shifts",
          icon: Clock,
        },
        {
          name: t("rosterPlanning"),
          href: "/admin/payroll/roster",
          icon: CalendarRange,
        },
        {
          name: t("payslipGeneration"),
          href: "/admin/payroll/payslip",
          icon: FileText,
        },
        {
          name: t("payrollRun"),
          href: "/admin/payroll/run",
          icon: Banknote,
        },
        {
          name: t("salaryComponents"),
          href: "/admin/payroll/components",
          icon: CalculatorIcon,
        },
        {
          name: t("loansAdvances"),
          href: "/admin/payroll/loans",
          icon: BanknoteArrowUp,
        },
        {
          name: t("bonusIncentives"),
          href: "/admin/payroll/bonuses",
          icon: Award,
        },
        {
          name: t("settings"),
          href: "/admin/payroll/settings",
          icon: Shield,
        },
        {
          name: t("leaveManagement"),
          href: "/admin/payroll/leaves",
          icon: CalendarRange,
        },
        {
          name: t("leaveApprovals"),
          href: "/admin/payroll/leave-approvals",
          icon: CheckSquare,
        },
        {
          name: t("otApprovals"),
          href: "/admin/payroll/ot-approvals",
          icon: Clock,
        },
        {
          name: t("coApprovals"),
          href: "/admin/payroll/co-approvals",
          icon: CalendarRange,
        },
        {
          name: t("investmentReviews"),
          href: "/admin/payroll/investments",
          icon: ShieldCheck,
        },
        {
          name: t("talentManagement"),
          href: "/admin/talent",
          icon: Award,
        },
        {
          name: t("comparisonReports"),
          href: "/admin/payroll/reports/comparison",
          icon: BarChart3,
        },
      ],
    },
    {
      name: t("projectTracking"),
      href: "/admin/tasks/projects",
      icon: Briefcase,
      children: [
        { name: t("projects"), href: "/admin/tasks/projects", icon: Briefcase },
        { name: t("timesheetApprovals"), href: "/admin/tasks/approvals", icon: CheckSquare },
      ],
    },
    {
      name: t("recruitment"),
      href: "/admin/recruitment",
      icon: Briefcase,
      children: [
        { name: t("recruitmentHub"), href: "/admin/recruitment", icon: GitGraph },
        { name: t("applicantTrackingAts"), href: "/admin/recruitment/ats", icon: Users },
        { name: t("interviewScheduling"), href: "/admin/recruitment/interviews", icon: Calendar },
        { name: t("onboardingTracker"), href: "/admin/recruitment/onboarding", icon: UserCheck },
      ],
    },
    {
      name: t("financeAccounting"),
      href: "/admin/finance",
      icon: CreditCard,
      children: [
        { name: t("financeHub"), href: "/admin/finance", icon: GitGraph },
        { name: t("expenseClaims"), href: "/admin/finance/expenses", icon: Receipt },
        { name: t("generalLedger"), href: "/admin/finance/ledger", icon: History },
        { name: t("vendorManagement"), href: "/admin/finance/vendors", icon: Users },
      ],
    },
    {
      name: t("engagement"),
      href: "/employee/engagement",
      icon: Target,
      children: [
        { name: t("engagementHub"), href: "/employee/engagement", icon: BarChart3 },
        { name: t("socialFeed"), href: "/employee/engagement/feed", icon: GitGraph },
        { name: t("pulseSurveys"), href: "/admin/engagement/surveys", icon: MessageSquare },
      ],
    },
    {
      name: t("notifications"),
      href: "/admin/notifications",
      icon: Bell,
    },
    {
      name: t("assetManagement"),
      href: "/admin/assets",
      icon: Monitor,
    },
    {
      name: t("exitManagement"),
      href: "/admin/exit",
      icon: LogOut,
    },
    {
      name: t("activityLogs"),
      href: "/super-admin/audit-logs",
      icon: Clock,
    },
  ];

  // Employee navigation with only Dashboard and My Payslip
  let employeeNavigation = [
    { name: t("myPortal"), href: "/employee/dashboard", icon: Eye },
    { name: t("myTimesheet"), href: "/employee/timesheets", icon: ListTodo },
    {
      name: t("projectTracking"),
      href: "/employee/projects",
      icon: Briefcase,
      children: [
        { name: t("myTasks") || "My Tasks", href: "/employee/tasks/my-tasks", icon: ListTodo },
        { name: t("allProjects") || "All Projects", href: "/employee/projects", icon: Briefcase },
      ],
    },
    { name: t("myPayslip"), href: "/employee/my-payslip", icon: Receipt },
    { name: t("myLoans"), href: "/employee/loans", icon: BanknoteArrowUp },
    { name: t("myAttendance"), href: "/employee/attendance", icon: UserCheck },
    { name: t("myHolidays") || "My Holidays", href: "/employee/holidays", icon: Calendar },
    { name: t("myClaims") || "My Claims", href: "/employee/claims", icon: Receipt },
    { name: t("exitManagement"), href: "/employee/exit", icon: LogOut },
    { name: t("hrHelpdesk"), href: "/employee/helpdesk", icon: MessageSquare },
    { name: t("employeeHandbook"), href: "/employee/handbook", icon: BookOpen },
    {
      name: t("myEngagement"),
      href: "/employee/engagement",
      icon: Target,
      children: [
        { name: t("engagementHub"), href: "/employee/engagement", icon: BarChart3 },
        { name: t("socialFeed"), href: "/employee/engagement/feed", icon: GitGraph }
      ]
    },
  ];

  if (role === 'admin' || role === 'super_admin') {
    if (!employeeNavigation.some(item => item.href === '/admin/dashboard')) {
      employeeNavigation.unshift({ name: "Admin Panel", href: "/admin/dashboard", icon: Shield });
    }
  }

  // Attendance-only user navigation - minimal access
  const attendanceOnlyNavigation = [
    {
      name: t("attendanceDirectory"),
      href: "/admin/attendance",
      icon: UserCheck,
    },
  ];

  const superAdminNavigation = [
    { name: "Admin Dashboard", href: "/super-admin/dashboard", icon: Home },
    { name: "Client Approvals", href: "/super-admin/approvals", icon: Clock },
    { name: "Organizations", href: "/super-admin/organizations", icon: Building2 },
    { name: "System Logs", href: "/super-admin/audit-logs", icon: List },
  ];

  // Define mapping of permissions to navigation items
  // You can extend this map to include any other permissions and their corresponding routes
  const PERMISSION_NAV_MAP = {
    'view_departments': { name: t("department"), href: "/admin/organization/department", icon: Building2 },
    'manage_departments': { name: t("department"), href: "/admin/organization/department", icon: Building2 },
    'view_organizations': { name: t("organizations"), href: "/super-admin/organizations", icon: Building2 },
    'manage_permissions': { name: t("permissions"), href: "/admin/organization/permissions", icon: Shield },
    'manage_employees': { name: t("employeeDirectory"), href: "/admin/employees", icon: Users },
    'view_attendance': { name: t("attendanceDirectory"), href: "/admin/attendance", icon: UserCheck },
    // Example for the user's request:
    // 'add_product': { name: "Add Product", href: "/products/add", icon: Plus }, 
  };

  // Dynamically add items to employee navigation based on permissions
  if (role === 'employee' && user?.permissions?.length > 0) {
    user.permissions.forEach(permSlug => {
      const navItem = PERMISSION_NAV_MAP[permSlug];
      // Check if item exists and isn't already in the list
      if (navItem && !employeeNavigation.some(item => item.href === navItem.href)) {
        employeeNavigation.push(navItem);
      }
    });
  }

  let navigation = [];
  const isEmployeePath = pathname?.startsWith('/employee');

  if (role === "super_admin") {
    navigation = superAdminNavigation;
  } else if (role === "admin") {
    // If admin is visiting an employee page, show employee navigation
    navigation = isEmployeePath ? employeeNavigation : adminNavigation;
  } else if (role === "employee") {
    navigation = employeeNavigation;
  } else if (role === "attendance_only") {
    navigation = attendanceOnlyNavigation;
  } else {
    navigation = [];
  }

  console.log("Navigation :- ", navigation);

  const isAuthRoute =
    pathname?.startsWith("/auth") || pathname === "/login";
  if (isAuthRoute) {
    return <><Outlet /></>;
  }

  if (isLoading || loadingRole) {
    return (
      <div className="flex items-center justify-center h-screen text-slate-700 font-semibold">
        Loading dashboard...
      </div>
    );
  }

  if (!role) {
    return null;
  }

  return (
    <div className="min-h-screen bg-slate-50">
      <div
        className={`${
          sidebarOpen ? "translate-x-0" : "-translate-x-full"
        } fixed inset-y-0 left-0 z-50 w-80 bg-white shadow-xl border-r border-indigo-100 transition-transform duration-300 ease-in-out lg:translate-x-0 flex flex-col h-screen`}
      >
        <div className="flex-shrink-0 p-6 border-b border-indigo-50 bg-white">
          <div className="flex items-center space-x-3 justify-center">
            <Link
              to={
                role === "admin" ? "/admin/dashboard" :
                  role === "employee" ? "/employee/dashboard" :
                    role === 'attendance_only' ? '/payroll/attendance' :
                      '/dashboard'
              }
              className="flex items-center gap-2 hover:opacity-80 transition-opacity"
            >
              <img src="/name_logo.png" alt="EverPeople Logo" width={44} height={44} className="w-11 h-11 rounded-xl shrink-0 object-cover shadow-sm" />
              <span className="text-xl font-bold text-slate-900 tracking-tight">EverPeople</span>
            </Link>
          </div>
        </div>

        <nav className="flex-1 p-4 space-y-2 overflow-y-auto no-scrollbar">
          {navigation?.map((item) => (
            <div key={item.name} className="space-y-1">
              {item.children ? (
                <div>
                  <button
                    onClick={() => toggleMenu(item.name)}
                    className={`flex items-center w-full p-3 rounded-xl text-sm font-semibold transition-all duration-200 group ${isParentActive(item)
                      ? "bg-indigo-50 text-indigo-700 shadow-sm ring-1 ring-indigo-200"
                      : "text-slate-600 hover:bg-slate-50 hover:text-indigo-600"
                      }`}
                    aria-expanded={openMenu === item.name}
                  >
                    <div
                      className={`w-8 h-8 rounded-lg flex items-center justify-center mr-3 transition-colors ${isParentActive(item)
                        ? "bg-indigo-100 text-indigo-600"
                        : "bg-slate-100/50 text-slate-500 group-hover:bg-indigo-50 group-hover:text-indigo-600"
                        }`}
                    >
                      <item.icon className="h-4 w-4" />
                    </div>
                    <span className="flex-1 text-left">{item.name}</span>
                    <div
                      className={`transition-transform duration-200 ${openMenu === item.name ? "rotate-180" : ""
                        }`}
                    >
                      <ChevronDown className={`h-4 w-4 ${isParentActive(item) ? "text-indigo-600" : "text-slate-400 group-hover:text-indigo-500"}`} />
                    </div>
                  </button>

                  {openMenu === item.name && (
                    <div className="ml-4 pl-4 mt-2 space-y-1 border-l-2 border-slate-100">
                      {item.children.map((child) => (
                        <Link
                          key={child.name}
                          to={child.href}
                          className={`flex items-center p-2.5 rounded-lg text-sm font-medium transition-all duration-200 group ${isActive(child.href)
                            ? "bg-indigo-50 text-indigo-700"
                            : "text-slate-500 hover:bg-slate-50 hover:text-indigo-600"
                            }`}
                        >
                          {child.icon && (
                            <child.icon
                              className={`h-4 w-4 mr-3 ${isActive(child.href)
                                ? "text-indigo-600"
                                : "text-slate-400 group-hover:text-indigo-500"
                                }`}
                            />
                          )}
                          {child.name}
                        </Link>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <Link
                  to={item.href}
                  className={`flex items-center p-3 rounded-xl text-sm font-semibold transition-all duration-200 group ${isActive(item.href)
                    ? "bg-indigo-50 text-indigo-700 shadow-sm ring-1 ring-indigo-200"
                    : "text-slate-600 hover:bg-slate-50 hover:text-indigo-600"
                    }`}
                >
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center mr-3 transition-colors ${isActive(item.href)
                      ? "bg-indigo-100 text-indigo-600"
                      : "bg-slate-100/50 text-slate-500 group-hover:bg-indigo-50 group-hover:text-indigo-600"
                      }`}
                  >
                    <item.icon className="h-4 w-4" />
                  </div>
                  {item.name}
                </Link>
              )}
            </div>
          ))}
        </nav>

        <div className="flex-shrink-0 p-4 border-t border-slate-200 bg-slate-50/50">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-3">
              <div className="w-9 h-9 bg-gradient-to-br from-indigo-500 to-indigo-600 rounded-full flex items-center justify-center shadow-md shadow-indigo-200">
                <User className="w-5 h-5 text-white" />
              </div>
              <div>
                <p className="text-sm font-bold text-slate-900">
                  {user?.personalDetails?.firstName ||
                    (role === "admin" ? "Admin User" : "Employee User")}
                </p>
                <p className="text-xs text-indigo-600 font-medium capitalize bg-indigo-50 px-2 py-0.5 rounded-full w-fit mt-0.5">{role}</p>
              </div>
            </div>
            <button
              className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
              onClick={() => {
                logout();
                navigate("/login");
              }}
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      <div className="lg:ml-80">
        <header className="sticky top-0 z-40 bg-white/80 backdrop-blur-md shadow-sm border-b border-indigo-100">
          <div className="px-6 py-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center space-x-4">
                <button
                  onClick={() => setSidebarOpen(!sidebarOpen)}
                  className="lg:hidden p-2.5 rounded-xl text-slate-600 hover:bg-indigo-50 hover:text-indigo-600 transition-colors duration-200"
                  aria-label={sidebarOpen ? "Close sidebar" : "Open sidebar"}
                >
                  {sidebarOpen ? (
                    <X className="h-5 w-5" />
                  ) : (
                    <Menu className="h-5 w-5" />
                  )}
                </button>

                <div className="hidden md:flex flex-col items-start gap-1 ml-2">
                  <h2 className="text-xl font-bold text-slate-800 leading-none">
                    {{
                      '/': t("dashboard"),
                      '/employees': t("employeeManagement")
                    }[pathname] || (pathname || "").split('/').filter(Boolean).slice(-1)[0]?.split('-').map(word => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') || t("overview")}
                  </h2>
                  <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
                    <Calendar className="w-3.5 h-3.5" />
                    <span suppressHydrationWarning>
                      {new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex items-center space-x-4">
                <DropdownMenu>
                  <DropdownMenuTrigger className="p-2 text-slate-500 hover:text-indigo-600 hover:bg-indigo-50 rounded-full transition-colors flex items-center gap-2 outline-none">
                    <Languages className="w-5 h-5" />
                    <span className="text-xs font-bold uppercase">{locale}</span>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="w-40 bg-white border border-slate-200 shadow-xl rounded-xl p-1 mt-2">
                    <DropdownMenuItem onClick={() => changeLanguage("en")}>English</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => changeLanguage("hi")}>à¤¹à¤¿à¤‚à¤¦à¥€ (Hindi)</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => changeLanguage("mr")}>à¤®à¤°à¤¾à¤ à¥€ (Marathi)</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => changeLanguage("kn")}>à²•à²¨à³à²¨à²¡ (Kannada)</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => changeLanguage("ta")}>à®¤à®®à®¿à®´à¯ (Tamil)</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>

                <button
                  onClick={() => navigate('/employee/notifications')}
                  className="p-2 text-slate-400 hover:text-indigo-600 hover:bg-indigo-50 rounded-full transition-colors relative"
                  aria-label="Notifications"
                >
                  <Bell className={`w-5 h-5 ${unreadCount > 0 ? 'text-indigo-600' : ''}`} />
                  {unreadCount > 0 && (
                    <span className="absolute top-1.5 right-1.5 w-2 h-2 bg-red-500 rounded-full border border-white animate-pulse">
                      <span className="absolute inline-flex h-full w-full rounded-full bg-red-400 opacity-75 animate-ping"></span>
                    </span>
                  )}
                </button>

                <div className="flex items-center space-x-3 pl-4 border-l border-slate-200">
                  <DropdownMenu>
                    <DropdownMenuTrigger className="flex items-center space-x-3 outline-none group">
                      <div className="text-right hidden sm:block">
                        <p className="text-sm font-semibold text-slate-900 group-hover:text-indigo-600 transition-colors">
                          {t("welcome")},{" "}
                          {user?.personalDetails?.firstName ||
                            (role === "admin" ? "Admin" : "Employee")}
                        </p>
                        <p className="text-xs text-slate-500 capitalize">{role}</p>
                      </div>
                      <div className="w-10 h-10 bg-gradient-to-br from-indigo-500 to-indigo-600 rounded-full flex items-center justify-center shadow-md shadow-indigo-200 ring-2 ring-white group-hover:ring-indigo-100 transition-all">
                        <span className="text-white font-bold text-sm">
                          {user?.personalDetails?.firstName
                            ?.charAt(0)
                            ?.toUpperCase() || role?.charAt(0)?.toUpperCase()}
                        </span>
                      </div>
                      <ChevronDown className="w-4 h-4 text-slate-400 group-hover:text-indigo-500 transition-colors" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent className="w-56 bg-white border border-slate-200 shadow-xl rounded-xl p-1 mt-2">
                      <DropdownMenuLabel className="px-3 py-2 text-xs font-semibold text-slate-500 uppercase tracking-wider">
                        {t("myAccount")}
                      </DropdownMenuLabel>
                      <DropdownMenuSeparator className="-mx-1 my-1 border-t border-slate-100" />

                      <DropdownMenuItem onClick={() => navigate("/employee/profile")}>
                        <User className="w-4 h-4 mr-2 text-slate-500" />
                        {t("myProfile") || "My Profile"}
                      </DropdownMenuItem>

                      <DropdownMenuSeparator className="-mx-1 my-1 border-t border-slate-100" />
                      <DropdownMenuItem onClick={() => { logout(); navigate("/login"); }} className="text-red-600 hover:bg-red-50 hover:text-red-700">
                        <LogOut className="w-4 h-4 mr-2" />
                        {t("logout")}
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </div>
          </div>
        </header>

        <main className="bg-slate-50 min-h-[calc(100vh-80px)]"><Outlet /></main>
      </div>

      {sidebarOpen && (
        <div
          className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-40 lg:hidden transition-opacity duration-300"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      {/* First-login Setup Wizard â€” only shows for admin with no org yet */}
      {role === "admin" && (
        <SetupWizard user={user} onComplete={() => {}} />
      )}

      {/* Toast notifications */}
      <Toaster position="top-right" richColors closeButton />
    </div>
  );
}

export default function EmployeeLayout() {
  return (
    <Suspense fallback={<div className="flex h-screen w-full items-center justify-center font-bold text-slate-700">Loading Dashboard...</div>}>
      <DashboardLayoutContent />
    </Suspense>
  );
}

import { CalendarDays, CalendarPlus, LayoutDashboard } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

export function CommissionerPortalPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const activeSection = location.pathname === "/commissioner/create-season" ? "create-season" : "dashboard";
  const isDashboardActive = activeSection === "dashboard";
  const isCreateSeasonActive = activeSection === "create-season";

  return (
    <section className="section psl-page-section psl-commissioner-page">
      <div className="psl-commissioner-workspace">
        <nav aria-label="Commissioner portal sections" className="psl-commissioner-sidebar">
          <button
            aria-pressed={isDashboardActive}
            className={`psl-commissioner-sidebar-item${isDashboardActive ? " is-active" : ""}`}
            onClick={() => navigate("/commissioner")}
            type="button"
          >
            <LayoutDashboard aria-hidden="true" size={18} />
            <span>Dashboard</span>
          </button>
          <button
            aria-pressed={isCreateSeasonActive}
            className={`psl-commissioner-sidebar-item${isCreateSeasonActive ? " is-active" : ""}`}
            onClick={() => navigate("/commissioner/create-season")}
            type="button"
          >
            <CalendarPlus aria-hidden="true" size={18} />
            <span>Create a Season</span>
          </button>
          <button
            aria-pressed="false"
            className="psl-commissioner-sidebar-item"
            type="button"
          >
            <CalendarDays aria-hidden="true" size={18} />
            <span>Upcoming Seasons</span>
          </button>
          <button
            aria-pressed="false"
            className="psl-commissioner-sidebar-item"
            type="button"
          >
            <CalendarDays aria-hidden="true" size={18} />
            <span>Current Season</span>
          </button>
          <button
            aria-pressed="false"
            className="psl-commissioner-sidebar-item"
            type="button"
          >
            <CalendarDays aria-hidden="true" size={18} />
            <span>Completed Seasons</span>
          </button>
        </nav>

        <div className="psl-commissioner-content">
          <div className="psl-commissioner-focus">
            <div>
              <p className="heading">Section</p>
              <h2 className="title is-4">
                {isCreateSeasonActive ? "Create a Season" : "Dashboard"}
              </h2>
            </div>
            {isCreateSeasonActive ? (
              <CalendarPlus aria-hidden="true" size={24} />
            ) : (
              <LayoutDashboard aria-hidden="true" size={24} />
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

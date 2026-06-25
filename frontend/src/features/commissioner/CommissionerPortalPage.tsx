import { CalendarDays, CalendarPlus, LayoutDashboard } from "lucide-react";
import { useLocation, useNavigate } from "react-router-dom";

import { CreateSeasonForm } from "./CreateSeasonForm";
import { UpcomingSeasonsPage } from "./UpcomingSeasonsPage";

export function CommissionerPortalPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const activeSection =
    location.pathname === "/commissioner/create-season"
      ? "create-season"
      : location.pathname === "/commissioner/upcoming-seasons"
        ? "upcoming-seasons"
        : "dashboard";
  const isDashboardActive = activeSection === "dashboard";
  const isCreateSeasonActive = activeSection === "create-season";
  const isUpcomingSeasonsActive = activeSection === "upcoming-seasons";
  const sectionTitle =
    activeSection === "create-season"
      ? "Create a Season"
      : activeSection === "upcoming-seasons"
        ? "Commissioner Upcoming Seasons"
        : "Dashboard";

  return (
    <section className="section psl-page-section psl-commissioner-page">
      <div className="psl-commissioner-workspace">
        <nav aria-label="Commissioner portal sections" className="psl-commissioner-sidebar">
          <div className="psl-commissioner-sidebar-title">
            <p className="heading">Commissioner</p>
            <p className="title is-5">{sectionTitle}</p>
          </div>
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
            aria-pressed={isUpcomingSeasonsActive}
            className={`psl-commissioner-sidebar-item${isUpcomingSeasonsActive ? " is-active" : ""}`}
            onClick={() => navigate("/commissioner/upcoming-seasons")}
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
          {isUpcomingSeasonsActive ? (
            <UpcomingSeasonsPage />
          ) : isCreateSeasonActive ? (
            <CreateSeasonForm />
          ) : (
            <div className="psl-commissioner-focus">
              <div>
                <p className="heading">Section</p>
                <h2 className="title is-4">Dashboard</h2>
              </div>
              <LayoutDashboard aria-hidden="true" size={24} />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

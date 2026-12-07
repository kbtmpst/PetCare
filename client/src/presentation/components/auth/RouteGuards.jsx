import { Link, Navigate, useLocation } from "react-router-dom";
import { ShieldAlert } from "lucide-react";
import { useAuth } from "../../context/AuthContext.jsx";
import {
  canAccess,
  homePathFor,
} from "../../../business/services/accessService.js";
import PageHeader from "../ui/PageHeader.jsx";
import Card from "../ui/Card.jsx";

// Wraps every page that needs a login. Not logged in -> the login page (and back here afterwards).
export function RequireAuth({ children }) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === "loading") {
    return <p className="p-6 text-sm text-muted">Checking your login...</p>;
  }
  if (!user) return <Navigate to="/login" replace state={{ from: location }} />;
  return children;
}

// Wraps one page with the role rule from accessService. A role that may not open the page sees a message,
// not the page (and the page's code never runs, so it never asks the backend for anything).
export function RequireAccess({ path, children }) {
  const { user } = useAuth();
  if (!canAccess(user.role, path)) return <AccessDenied />;
  return children;
}

// The login and register pages: someone who is already logged in goes to their start page instead.
export function PublicOnly({ children }) {
  const { status, user } = useAuth();
  const location = useLocation();

  if (status === "loading")
    return <p className="p-6 text-sm text-muted">Checking your login...</p>;
  if (user) {
    const wanted = location.state?.from?.pathname;
    return (
      <Navigate
        to={
          wanted && canAccess(user.role, wanted)
            ? wanted
            : homePathFor(user.role)
        }
        replace
      />
    );
  }
  return children;
}

function AccessDenied() {
  return (
    <>
      <PageHeader title="Access denied" />
      <Card>
        <div className="flex flex-col items-start gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-md bg-red-50 text-red-700">
            <ShieldAlert size={20} />
          </span>
          <p className="text-sm text-muted">
            Your account does not have permission to open this page.
          </p>
          <Link
            to="/dashboard"
            className="text-sm font-medium text-sage-700 underline"
          >
            Back to the dashboard
          </Link>
        </div>
      </Card>
    </>
  );
}

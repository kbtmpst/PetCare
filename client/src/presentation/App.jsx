import { Navigate, Route, Routes } from "react-router-dom";
import Layout from "./components/layout/Layout.jsx";
import {
  PublicOnly,
  RequireAccess,
  RequireAuth,
} from "./components/auth/RouteGuards.jsx";
import { useAuth } from "./context/AuthContext.jsx";
import Login from "./pages/Login.jsx";
import Register from "./pages/Register.jsx";
import Profile from "./pages/Profile.jsx";
import CustomerHome from "./pages/CustomerHome.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Appointments from "./pages/Appointments.jsx";
import Pets from "./pages/Pets.jsx";
import Customers from "./pages/Customers.jsx";
import Services from "./pages/Services.jsx";
import Transactions from "./pages/Transactions.jsx";
import Analytics from "./pages/Analytics.jsx";

// /dashboard shows a different page depending on the role.
function DashboardByRole() {
  const { user } = useAuth();
  return user.role === "customer" ? <CustomerHome /> : <Dashboard />;
}

// Every page except login/register sits inside <RequireAuth>. Each page is also wrapped in <RequireAccess>,
// which uses the rules in business/services/accessService.js.
export default function App() {
  return (
    <Routes>
      <Route
        path="login"
        element={
          <PublicOnly>
            <Login />
          </PublicOnly>
        }
      />
      <Route
        path="register"
        element={
          <PublicOnly>
            <Register />
          </PublicOnly>
        }
      />

      <Route
        element={
          <RequireAuth>
            <Layout />
          </RequireAuth>
        }
      >
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route
          path="dashboard"
          element={
            <RequireAccess path="/dashboard">
              <DashboardByRole />
            </RequireAccess>
          }
        />
        <Route
          path="profile"
          element={
            <RequireAccess path="/profile">
              <Profile />
            </RequireAccess>
          }
        />

        <Route
          path="appointments"
          element={
            <RequireAccess path="/appointments">
              <Appointments />
            </RequireAccess>
          }
        />
        <Route
          path="pets"
          element={
            <RequireAccess path="/pets">
              <Pets />
            </RequireAccess>
          }
        />
        <Route
          path="customers"
          element={
            <RequireAccess path="/customers">
              <Customers />
            </RequireAccess>
          }
        />
        <Route
          path="services"
          element={
            <RequireAccess path="/services">
              <Services />
            </RequireAccess>
          }
        />
        <Route
          path="transactions"
          element={
            <RequireAccess path="/transactions">
              <Transactions />
            </RequireAccess>
          }
        />
        <Route
          path="analytics"
          element={
            <RequireAccess path="/analytics">
              <Analytics />
            </RequireAccess>
          }
        />

        <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Route>
    </Routes>
  );
}

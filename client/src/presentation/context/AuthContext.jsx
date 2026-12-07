import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import * as authService from "../../business/services/authService.js";
import { setUnauthorizedHandler } from "../../data/api/apiClient.js";

// Holds "who is logged in" for the whole app. Any component can read it with useAuth().
//   status:     "loading" while the saved login is being checked at start-up, then "ready"
//   user:       { id, email, role, fullName, customerId } or null
//   serverDown: true when the backend could not be reached at start-up
//   notice:     a message for the login page, for example "Your session has ended."
const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [state, setState] = useState({
    status: "loading",
    user: null,
    serverDown: false,
    notice: "",
  });

  // At start-up: if a login is saved in the browser, ask the backend whether it is still valid.
  useEffect(() => {
    let cancelled = false;
    authService.restoreSession().then((result) => {
      if (!cancelled)
        setState({
          status: "ready",
          user: result.user,
          serverDown: Boolean(result.serverDown),
          notice: "",
        });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // If the backend ever answers "not logged in" (for example the token expired), go back to the login page.
  useEffect(() => {
    setUnauthorizedHandler(() =>
      setState((current) => ({
        ...current,
        user: null,
        notice: "Your session has ended. Please log in again.",
      })),
    );
    return () => setUnauthorizedHandler(null);
  }, []);

  const login = useCallback(async (email, password) => {
    const result = await authService.login(email, password);
    if (result.ok)
      setState({
        status: "ready",
        user: result.user,
        serverDown: false,
        notice: "",
      });
    return result;
  }, []);

  const register = useCallback(async (fields) => {
    const result = await authService.register(fields);
    if (result.ok)
      setState({
        status: "ready",
        user: result.user,
        serverDown: false,
        notice: "",
      });
    return result;
  }, []);

  const logout = useCallback(() => {
    authService.logout();
    setState({ status: "ready", user: null, serverDown: false, notice: "" });
  }, []);

  const value = useMemo(
    () => ({ ...state, login, register, logout }),
    [state, login, register, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside <AuthProvider>.");
  return value;
}

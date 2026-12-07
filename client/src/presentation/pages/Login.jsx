import { useState } from "react";
import { Link } from "react-router-dom";
import { PawPrint } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import Button from "../components/ui/Button.jsx";
import FormField, { inputClass } from "../components/ui/FormField.jsx";

export default function Login() {
  const { login, notice, serverDown } = useAuth();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setErrors({});
    setMessage("");
    const result = await login(email, password);
    // On success the router moves on by itself (see PublicOnly), so only a failure needs handling here.
    if (!result.ok) {
      setErrors(result.errors);
      setMessage(result.message);
      setSubmitting(false);
    }
  }

  const banner =
    message ||
    notice ||
    (serverDown
      ? "Cannot reach the server. Please check that the PetCare backend is running."
      : "");

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-sage-600 text-white">
            <PawPrint size={26} />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight">PetCare</h1>
          <p className="text-sm text-muted">
            Log in to manage grooming appointments
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4 rounded-lg border border-line bg-white p-5 shadow-sm sm:p-6"
        >
          {banner && (
            <p
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {banner}
            </p>
          )}

          <FormField label="Email" htmlFor="email" error={errors.email}>
            <input
              id="email"
              type="email"
              autoComplete="username"
              autoFocus
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className={inputClass(Boolean(errors.email))}
            />
          </FormField>

          <FormField
            label="Password"
            htmlFor="password"
            error={errors.password}
          >
            <input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className={inputClass(Boolean(errors.password))}
            />
          </FormField>

          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Logging in..." : "Log in"}
          </Button>
        </form>

        <p className="mt-4 text-center text-sm text-muted">
          New customer?{" "}
          <Link to="/register" className="font-medium text-sage-700 underline">
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}

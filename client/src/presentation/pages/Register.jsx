import { useState } from "react";
import { Link } from "react-router-dom";
import { PawPrint } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import Button from "../components/ui/Button.jsx";
import FormField, { inputClass } from "../components/ui/FormField.jsx";

const EMPTY = {
  firstName: "",
  lastName: "",
  email: "",
  contactNumber: "",
  address: "",
  password: "",
  confirmPassword: "",
};

// Customer self-registration. The backend always creates a "customer" account (a role can never be chosen here).
export default function Register() {
  const { register } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const set = (name) => (event) =>
    setForm((current) => ({ ...current, [name]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setErrors({});
    setMessage("");
    const result = await register(form);
    if (!result.ok) {
      setErrors(result.errors);
      setMessage(result.message);
      setSubmitting(false);
    }
  }

  const field = (name, label, props = {}) => (
    <FormField
      label={label}
      htmlFor={name}
      required={props.required}
      error={errors[name]}
    >
      <input
        id={name}
        value={form[name]}
        onChange={set(name)}
        className={inputClass(Boolean(errors[name]))}
        {...props}
      />
    </FormField>
  );

  return (
    <div className="flex min-h-screen items-center justify-center bg-canvas p-4">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center gap-2 text-center">
          <span className="flex h-12 w-12 items-center justify-center rounded-lg bg-sage-600 text-white">
            <PawPrint size={26} />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight">
            Create your account
          </h1>
          <p className="text-sm text-muted">
            For pet owners. Staff accounts are created by the shop.
          </p>
        </div>

        <form
          onSubmit={handleSubmit}
          noValidate
          className="space-y-4 rounded-lg border border-line bg-white p-5 shadow-sm sm:p-6"
        >
          {message && (
            <p
              role="alert"
              className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
            >
              {message}
            </p>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            {field("firstName", "First name", {
              required: true,
              autoComplete: "given-name",
            })}
            {field("lastName", "Last name", {
              required: true,
              autoComplete: "family-name",
            })}
          </div>
          {field("email", "Email", {
            required: true,
            type: "email",
            autoComplete: "username",
          })}
          {field("contactNumber", "Contact number", {
            required: true,
            type: "tel",
            autoComplete: "tel",
          })}
          {field("address", "Address (optional)", {
            autoComplete: "street-address",
          })}
          {field("password", "Password", {
            required: true,
            type: "password",
            autoComplete: "new-password",
          })}
          <p className="-mt-2 text-xs text-muted">
            At least 8 characters, with a letter and a number.
          </p>
          {field("confirmPassword", "Confirm password", {
            required: true,
            type: "password",
            autoComplete: "new-password",
          })}

          <Button type="submit" className="w-full" disabled={submitting}>
            {submitting ? "Creating account..." : "Create account"}
          </Button>
        </form>

        <p className="mt-4 text-center text-sm text-muted">
          Already have an account?{" "}
          <Link to="/login" className="font-medium text-sage-700 underline">
            Log in
          </Link>
        </p>
      </div>
    </div>
  );
}

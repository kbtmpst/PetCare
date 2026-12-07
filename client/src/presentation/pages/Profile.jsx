import { useEffect, useState } from "react";
import { useAuth } from "../context/AuthContext.jsx";
import * as authService from "../../business/services/authService.js";
import { roleLabel } from "../../business/services/accessService.js";
import {
  getMyCustomerRecord,
  updateCustomer,
} from "../../business/services/customerApiService.js";
import { formatShortDate } from "../../business/utils/format.js";
import PageHeader from "../components/ui/PageHeader.jsx";
import Card from "../components/ui/Card.jsx";
import Button from "../components/ui/Button.jsx";
import FormField, { inputClass } from "../components/ui/FormField.jsx";
import NoticeBanner from "../components/ui/NoticeBanner.jsx";
import CustomerFormModal from "../components/customers/CustomerFormModal.jsx";

const EMPTY = { currentPassword: "", newPassword: "", confirmPassword: "" };
const SAVE_FAILED_MESSAGE =
  "Something went wrong while saving. Please try again.";

// Every role can see their own account details and change their own password (the backend checks the current one).
// A customer also sees "My customer details": their own customer record (phone, address, ...), which they can edit.
// The backend allows a customer to read and change ONLY their own record.
export default function Profile() {
  const { user } = useAuth();
  const [form, setForm] = useState(EMPTY);
  const [errors, setErrors] = useState({});
  const [notice, setNotice] = useState(null);
  const [submitting, setSubmitting] = useState(false);

  // ---- "My customer details" (customers only) ----
  const isCustomer = user.role === "customer";
  const hasCustomerProfile = Number.isInteger(user.customerId); // customerId is null when no customer record is linked
  const [myRecord, setMyRecord] = useState(null);
  const [myLoading, setMyLoading] = useState(isCustomer && hasCustomerProfile);
  const [myLoadError, setMyLoadError] = useState("");
  const [showEditForm, setShowEditForm] = useState(false);

  async function loadMyRecord() {
    setMyLoading(true);
    setMyLoadError("");
    try {
      setMyRecord(await getMyCustomerRecord(user.customerId));
    } catch (error) {
      // The messages of ApiError are written for users. Anything else gets a generic message.
      setMyLoadError(
        error?.name === "ApiError"
          ? error.message
          : "Could not load your details. Please try again.",
      );
    }
    setMyLoading(false);
  }

  useEffect(() => {
    if (isCustomer && hasCustomerProfile) loadMyRecord();
  }, [user.customerId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Called by the form. Returns the result so the form can show its error messages.
  async function saveMyDetails(formValues) {
    let result;
    try {
      result = await updateCustomer(user.customerId, formValues);
    } catch {
      return { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
    }
    if (!result.ok) return result;

    setMyRecord(result.customer);
    setNotice({ type: "success", text: "Your customer details were updated." });
    setShowEditForm(false);
    return result;
  }

  const set = (name) => (event) =>
    setForm((current) => ({ ...current, [name]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setErrors({});
    const result = await authService.changePassword(
      form.currentPassword,
      form.newPassword,
      form.confirmPassword,
    );
    if (result.ok) {
      setForm(EMPTY);
      setNotice({ type: "success", text: "Your password was changed." });
    } else {
      setErrors(result.errors);
      setNotice({ type: "error", text: result.message });
    }
    setSubmitting(false);
  }

  const field = (name, label) => (
    <FormField label={label} htmlFor={name} required error={errors[name]}>
      <input
        id={name}
        type="password"
        autoComplete={
          name === "currentPassword" ? "current-password" : "new-password"
        }
        value={form[name]}
        onChange={set(name)}
        className={inputClass(Boolean(errors[name]))}
      />
    </FormField>
  );

  return (
    <>
      <PageHeader
        title="My profile"
        subtitle="Your account details and password"
      />
      <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Account">
          <dl className="space-y-3 text-sm">
            <div>
              <dt className="text-muted">Name</dt>
              <dd className="font-medium">{user.fullName || "-"}</dd>
            </div>
            <div>
              <dt className="text-muted">Email</dt>
              <dd className="font-medium">{user.email}</dd>
            </div>
            <div>
              <dt className="text-muted">Role</dt>
              <dd className="font-medium">{roleLabel(user.role)}</dd>
            </div>
          </dl>
        </Card>

        {isCustomer && (
          <Card
            title="My customer details"
            action={
              myRecord && (
                <Button
                  variant="secondary"
                  onClick={() => setShowEditForm(true)}
                >
                  Edit details
                </Button>
              )
            }
          >
            {!hasCustomerProfile ||
            (!myLoading && !myLoadError && !myRecord) ? (
              <p className="text-sm text-muted">
                No customer profile is linked to this account yet.
              </p>
            ) : myLoading ? (
              <p className="text-sm text-muted">Loading your details...</p>
            ) : myLoadError ? (
              <div className="space-y-3">
                <p className="text-sm text-red-700" role="alert">
                  {myLoadError}
                </p>
                <Button variant="secondary" onClick={loadMyRecord}>
                  Try again
                </Button>
              </div>
            ) : (
              <>
                <dl className="space-y-3 text-sm">
                  <div>
                    <dt className="text-muted">Name</dt>
                    <dd className="font-medium">{myRecord.fullName}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Contact number</dt>
                    <dd className="font-medium">{myRecord.contactNumber}</dd>
                  </div>
                  <div>
                    <dt className="text-muted">Contact email</dt>
                    <dd className="font-medium">
                      {myRecord.email || "Not provided"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Address</dt>
                    <dd className="font-medium">
                      {myRecord.address || "Not provided"}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted">Date registered</dt>
                    <dd className="font-medium">
                      {formatShortDate(myRecord.dateRegistered)}
                    </dd>
                  </div>
                </dl>
                <p className="mt-4 text-xs text-muted">
                  This is your contact record. Your login email is shown under
                  Account and is separate. Your name in the top bar updates the
                  next time you log in.
                </p>
              </>
            )}
          </Card>
        )}

        <Card title="Change password">
          <form onSubmit={handleSubmit} noValidate className="space-y-4">
            {field("currentPassword", "Current password")}
            {field("newPassword", "New password")}
            {field("confirmPassword", "Confirm new password")}
            <Button type="submit" disabled={submitting}>
              {submitting ? "Saving..." : "Change password"}
            </Button>
          </form>
        </Card>
      </div>

      {showEditForm && myRecord && (
        <CustomerFormModal
          customer={myRecord}
          title="Edit My Details"
          onSave={saveMyDetails}
          onClose={() => setShowEditForm(false)}
        />
      )}
    </>
  );
}

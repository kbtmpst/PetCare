import { PawPrint } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import Card from "../components/ui/Card.jsx";

// The customer's start page. For now it only greets them: their pets and appointments pages are the next batches.
export default function CustomerHome() {
  const { user } = useAuth();
  return (
    <>
      <PageHeader
        title={`Welcome, ${user.fullName || "friend"}`}
        subtitle="Your account details"
      />
      <Card>
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-md bg-sage-100 text-sage-700">
            <PawPrint size={20} />
          </span>
          <p className="text-sm text-muted">
            You are logged in as a customer. Your pets and appointments will
            appear here in the next update.
          </p>
        </div>
      </Card>
    </>
  );
}

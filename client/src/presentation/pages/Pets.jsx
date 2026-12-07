import { useEffect, useState } from "react";
import { Bird, Cat, Dog, PawPrint, Plus } from "lucide-react";
import { useAuth } from "../context/AuthContext.jsx";
import PageHeader from "../components/ui/PageHeader.jsx";
import StatCard from "../components/ui/StatCard.jsx";
import Button from "../components/ui/Button.jsx";
import NoticeBanner from "../components/ui/NoticeBanner.jsx";
import PetFilters from "../components/pets/PetFilters.jsx";
import PetTable from "../components/pets/PetTable.jsx";
import PetFormModal from "../components/pets/PetFormModal.jsx";
import PetDetailsModal from "../components/pets/PetDetailsModal.jsx";
import {
  createPet,
  filterPets,
  getOwnerOptions,
  getPetList,
  getPetSummary,
  updatePet,
} from "../../business/services/petApiService.js";
import { PET_SPECIES } from "../../business/validators/petValidator.js";

const NO_FILTERS = { search: "", species: "" };
const SAVE_FAILED_MESSAGE =
  "Something went wrong while saving. Please try again.";

// This page is reachable by admin, staff and customers (App.jsx guards it). The backend still checks every request:
// admin and staff see and manage every pet; a customer only sees and manages their OWN pets.
export default function Pets() {
  // Who is asking. The business layer uses it to decide which pets and owners to load.
  const { user } = useAuth();
  const viewer = { role: user.role, customerId: user.customerId };
  const isStaff = user.role === "admin" || user.role === "staff";
  const isCustomer = !isStaff; // a customer: their own pets only, and they are always the owner
  const hasCustomerProfile = Number.isInteger(user.customerId); // customerId is null when no customer record is linked

  // ---- STATE: everything this page needs to remember --------------------------------------------
  const [pets, setPets] = useState([]); // the full list from the business layer (each pet includes its owner's name)
  const [owners, setOwners] = useState([]); // the customers for the form's Owner dropdown
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [filters, setFilters] = useState(NO_FILTERS);

  const [showForm, setShowForm] = useState(false); // is the add/edit form open?
  const [editingPet, setEditingPet] = useState(null); // null = adding a new pet
  const [selectedId, setSelectedId] = useState(null); // which pet's details are open
  const [notice, setNotice] = useState(null); // { type: "success" | "error", text } message banner
  // Set when a change WAS saved but the list could not be read again: { savedText, retryFailed }.
  // It stays on the screen (with a Retry button) until the list has been loaded again.
  const [refreshProblem, setRefreshProblem] = useState(null);
  const [retryingRefresh, setRetryingRefresh] = useState(false); // true while "Retry" is loading the list

  // ---- Load data when the page opens (and again when "Try again" is clicked) --------------------
  async function loadPets() {
    setLoading(true);
    setLoadError("");
    try {
      const [petList, ownerList] = await Promise.all([
        getPetList(viewer),
        getOwnerOptions(viewer),
      ]);
      setPets(petList);
      setOwners(ownerList);
    } catch (error) {
      // The messages of ApiError are written for users ("Cannot reach the server..."). Anything else is generic.
      setLoadError(
        error?.name === "ApiError"
          ? error.message
          : "Could not load pets. Please try again.",
      );
    }
    setLoading(false);
  }

  useEffect(() => {
    loadPets();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Helpers ----------------------------------------------------------------------------------

  // After every change we read the list again. If only that refresh fails, the change itself WAS saved.
  // The page says so and offers a Retry button (see retryRefresh below) instead of reporting a failed save.
  async function refreshAfterChange(successText) {
    try {
      setPets(await getPetList(viewer));
      setRefreshProblem(null);
      setNotice({ type: "success", text: successText });
    } catch {
      setNotice(null);
      setRefreshProblem({ savedText: successText, retryFailed: false });
    }
  }

  // The Retry button: reads the pet list again. If it works, the list is updated and the warning goes away.
  // If it fails again, the warning stays (with an extra sentence) so the user can try once more.
  async function retryRefresh() {
    if (retryingRefresh) return; // ignore a second click while the first retry is still running
    setRetryingRefresh(true);
    try {
      const freshList = await getPetList(viewer);
      setPets(freshList);
      setNotice({
        type: "success",
        text: `${refreshProblem.savedText} The pet list is now up to date.`,
      });
      setRefreshProblem(null);
    } catch {
      setRefreshProblem((current) => ({ ...current, retryFailed: true }));
    }
    setRetryingRefresh(false);
  }

  function openNewForm() {
    setEditingPet(null);
    setShowForm(true);
  }

  function openEditForm(pet) {
    setSelectedId(null); // close the details window if it was open
    setEditingPet(pet);
    setShowForm(true);
  }

  function closeForm() {
    setShowForm(false);
    setEditingPet(null);
  }

  // ---- Actions: the page asks the business layer to do the work, then shows the result ----------

  // Called by the form. Returns the result so the form can show error messages.
  // Note: when a pet gets a new owner, its existing appointments stay with the owner they were booked under
  // (that is the backend's rule), so there is nothing extra to tell the user here.
  async function handleSave(form) {
    const isEditing = Boolean(editingPet);
    // A customer is always the owner of their own pets. The form already locks the owner, and this makes sure that
    // no other owner can ever be sent from here (the backend refuses it too). Admin and staff choose freely.
    const formToSave = isCustomer
      ? { ...form, customerId: user.customerId }
      : form;

    let result;
    try {
      result = isEditing
        ? await updatePet(editingPet.id, formToSave)
        : await createPet(formToSave);
    } catch {
      return { ok: false, errors: { general: SAVE_FAILED_MESSAGE } };
    }
    if (!result.ok) return result;

    await refreshAfterChange(
      `Pet ${result.pet.id} ${isEditing ? "updated" : "added"}.`,
    );
    closeForm();
    return result;
  }

  // ---- Loading and error screens ----------------------------------------------------------------
  if (loading) return <p className="text-sm text-muted">Loading pets...</p>;
  if (loadError) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-red-700" role="alert">
          {loadError}
        </p>
        <Button variant="secondary" onClick={loadPets}>
          Try again
        </Button>
      </div>
    );
  }

  // ---- Values worked out from state on every render ---------------------------------------------
  const summary = getPetSummary(pets);
  const visiblePets = filterPets(pets, filters);
  const hasFilters = filters.search !== "" || filters.species !== "";
  const selectedPet = pets.find((pet) => pet.id === selectedId);

  let emptyMessage = "No pets match your search or filters.";
  if (pets.length === 0) {
    if (isCustomer && !hasCustomerProfile)
      emptyMessage = "No customer profile is linked to this account yet.";
    else if (isCustomer)
      emptyMessage = "No pets yet. Click “Add Pet” to register your first one.";
    else
      emptyMessage = "No pets yet. Click “Add Pet” to register the first one.";
  }

  return (
    <>
      <PageHeader
        title="Pets"
        subtitle={
          isCustomer
            ? "Your registered pets."
            : "Manage registered pets and their owners."
        }
      >
        {/* A customer without a linked customer profile has no owner to register pets under. */}
        {(!isCustomer || hasCustomerProfile) && (
          <Button onClick={openNewForm} className="w-full sm:w-auto">
            <Plus size={18} />
            Add Pet
          </Button>
        )}
      </PageHeader>

      <NoticeBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* The change was saved, but the list could not be loaded again. This stays until Retry works. */}
      {refreshProblem && (
        <div
          role="status"
          className="mb-4 flex flex-col gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between"
        >
          <p>
            {refreshProblem.savedText} The change was saved successfully, but
            the pet list could not be refreshed, so what you see may be out of
            date.
            {refreshProblem.retryFailed &&
              " The list still could not be loaded. Please check your connection and try again."}
          </p>
          <Button
            variant="secondary"
            onClick={retryRefresh}
            disabled={retryingRefresh}
            className="shrink-0"
          >
            {retryingRefresh ? "Retrying..." : "Retry"}
          </Button>
        </div>
      )}

      {/* Summary cards: 2 columns on phones, tablets and laptops, 4 columns on desktop. */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        <StatCard
          icon={PawPrint}
          label="Total Pets"
          value={summary.total}
          hint="All registered pets"
        />
        <StatCard icon={Dog} label="Dogs" value={summary.dogs} />
        <StatCard icon={Cat} label="Cats" value={summary.cats} />
        <StatCard
          icon={Bird}
          label="Other Animals"
          value={summary.other}
          hint="Rabbits, birds and more"
        />
      </div>

      <div className="mt-4 space-y-4 sm:mt-6">
        <PetFilters
          filters={filters}
          speciesOptions={PET_SPECIES}
          hasFilters={hasFilters}
          onChange={setFilters}
          onReset={() => setFilters(NO_FILTERS)}
        />

        <p className="text-sm text-muted">
          Showing {visiblePets.length} of {pets.length} pets
        </p>

        <PetTable
          pets={visiblePets}
          emptyMessage={emptyMessage}
          onView={(pet) => setSelectedId(pet.id)}
          onEdit={openEditForm}
        />
      </div>

      {/* Pop-ups. Each one is only on the screen while its state says it should be. */}
      {showForm && (
        <PetFormModal
          pet={editingPet}
          owners={owners}
          lockOwner={isCustomer}
          onSave={handleSave}
          onClose={closeForm}
        />
      )}

      {selectedPet && (
        <PetDetailsModal
          pet={selectedPet}
          onClose={() => setSelectedId(null)}
          onEdit={openEditForm}
        />
      )}
    </>
  );
}

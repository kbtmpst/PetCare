// BUSINESS LAYER: the dashboard's rules and calculations, using the REAL backend.
// The dashboard is for admin and staff (customers see CustomerHome instead). It reads FIVE sources, once each,
// all sent together:
//   appointments, pets, customers   -> the appointment lists (with pet and owner names) and the two count cards
//   transactions                    -> revenue (see revenue.js: only PAID transactions count)
//   services                        -> the current service names for the Popular Services chart
// If any request fails, the error is thrown to the page. Nothing is hidden or guessed.
//
// The two charts do NOT have their own numbers. They come from calculateAnalytics() in analyticsService.js,
// the same calculation the Analytics page uses, so the Dashboard and Analytics can never disagree:
//   Monthly Revenue  = PAID transactions only (pending and refunded are left out), by the month they were paid.
//   Popular Services = non-cancelled appointments grouped by serviceId, using each service's current name.
// Both cover the last 6 months (the 5 months before this one, plus this month up to today).
// The revenue cards use the same revenue.js functions. Revenue is never taken from appointment prices.
// It does not draw anything (that is the presentation layer's job).
import * as appointmentApiRepository from "../../data/repositories/appointmentApiRepository.js";
import * as petApiRepository from "../../data/repositories/petApiRepository.js";
import * as customerApiRepository from "../../data/repositories/customerApiRepository.js";
import * as serviceApiRepository from "../../data/repositories/serviceApiRepository.js";
import * as transactionApiService from "./transactionApiService.js";
import { calculateAnalytics, resolveDateRange } from "./analyticsService.js";
import { revenueOnDate, sumRevenue } from "../utils/revenue.js";
import { toISODate } from "../utils/format.js";

// How many rows the "Upcoming" and "Recent" lists show.
const LIST_LIMIT = 5;

// How many months the charts cover, and how many bars the Popular Services chart shows.
const CHART_MONTHS = 6;
const POPULAR_LIMIT = 5;

// An appointment that is still going to happen.
const OPEN_STATUSES = ["Pending", "Confirmed", "In Progress"];
const isOpen = (status) => OPEN_STATUSES.includes(status);

// The date range of the charts: the 1st of the month (CHART_MONTHS - 1) months ago, up to today.
// A range this long is always split into months by analyticsService, so the revenue chart gets 6 bars.
function getChartRange() {
  const now = new Date();
  const start = toISODate(
    new Date(now.getFullYear(), now.getMonth() - (CHART_MONTHS - 1), 1),
  );
  return resolveDateRange({ preset: "custom", start, end: toISODate(now) })
    .range;
}

// The appointment with the pet and owner added (the same names and fallbacks as the Appointments page):
//   owner = the owner the appointment was BOOKED with (appointment.customerId), "Unknown owner" if not found
//   pet   = "Pet #id" if the pet cannot be found
function toDashboardAppointment(appointment, pets, customers) {
  const pet = pets.find((item) => item.id === appointment.petId);
  const owner = customers.find((item) => item.id === appointment.customerId);
  return {
    ...appointment,
    pet: pet ? pet.name : `Pet #${appointment.petId}`,
    breed: pet ? pet.breed : "",
    species: pet ? pet.species : "",
    customer: owner ? `${owner.firstName} ${owner.lastName}` : "Unknown owner",
    service: appointment.service || "Unknown",
  };
}

export async function getDashboardData() {
  const [rawAppointments, pets, customers, transactions, services] =
    await Promise.all([
      appointmentApiRepository.getAppointments(),
      petApiRepository.getPets(),
      customerApiRepository.getCustomers(),
      transactionApiService.getTransactions(),
      serviceApiRepository.getServices(),
    ]);

  const appointments = rawAppointments.map((appointment) =>
    toDashboardAppointment(appointment, pets, customers),
  );
  const analytics = calculateAnalytics(
    { appointments: rawAppointments, transactions, customers, services },
    getChartRange(),
  );

  const today = toISODate();

  // Today's appointments, earliest first.
  const schedule = appointments
    .filter((appointment) => appointment.date === today)
    .sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);

  // Upcoming: still going to happen (Pending, Confirmed or In Progress) on a LATER day. Soonest first.
  const upcoming = appointments
    .filter(
      (appointment) => appointment.date > today && isOpen(appointment.status),
    )
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.time.localeCompare(b.time) ||
        a.id - b.id,
    )
    .slice(0, LIST_LIMIT);

  // Recent: appointments from days BEFORE today, whatever their status. Newest first.
  const recent = appointments
    .filter((appointment) => appointment.date < today)
    .sort(
      (a, b) =>
        b.date.localeCompare(a.date) ||
        b.time.localeCompare(a.time) ||
        a.id - b.id,
    )
    .slice(0, LIST_LIMIT);

  // Business rule: cancelled appointments do not count as "today's appointments".
  const active = schedule.filter(
    (appointment) => appointment.status !== "Cancelled",
  );
  const completedToday = schedule.filter(
    (appointment) => appointment.status === "Completed",
  );

  // Chart data in the shape the charts expect. The month label is the short name ("Nov").
  const monthlyRevenue = analytics.revenueTrend.map((bucket) => ({
    month: bucket.label.split(" ")[0],
    revenue: bucket.value,
  }));
  const popularServices = analytics.popularServices
    .slice(0, POPULAR_LIMIT)
    .map((service) => ({ name: service.name, count: service.value }));

  return {
    stats: {
      todayAppointments: active.length,
      todayCancelled: schedule.length - active.length,
      pendingAppointments: appointments.filter((a) => a.status === "Pending")
        .length,
      completedToday: completedToday.length,
      totalCustomers: customers.length,
      totalPets: pets.length,
      // Revenue comes from PAID transactions (see revenue.js), not from appointment prices.
      todayRevenue: revenueOnDate(transactions, today),
      totalRevenue: sumRevenue(transactions),
    },
    schedule,
    upcoming,
    recent,
    monthlyRevenue,
    popularServices,
    // false = the page shows "no data yet" instead of an empty chart
    hasRevenue: analytics.has.revenue,
    hasPopularServices: analytics.has.popularServices,
  };
}

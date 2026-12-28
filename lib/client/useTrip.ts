"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorText } from "@/lib/client/api";
import type { TripView } from "@/lib/client/trip";

/** How often a trip is read again while it is looked at: others add bills to it. */
const REFRESH_MS = 30_000;

/** One trip, read again now and then and when the person comes back to the page. */
export function useTrip(tripId: string) {
  const [trip, setTrip] = useState<TripView | null>(null);
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    try {
      setTrip((await api<{ trip: TripView }>(`/api/trips/${tripId}`)).trip);
      setError("");
    } catch (e) {
      setError(errorText(e));
    }
  }, [tripId]);

  useEffect(() => {
    void reload();
    const again = () => {
      if (document.visibilityState === "visible") void reload();
    };
    const timer = window.setInterval(again, REFRESH_MS);
    window.addEventListener("focus", again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", again);
    };
  }, [reload]);

  // A failed refresh in the background keeps the trip on screen.
  return { trip, error: trip ? "" : error, reload };
}

import { useState, type FormEvent } from "react";
import { PROVIDERS, money, nightsBetween, time } from "./model";
import type { ProviderId, TripDetails, Workflow } from "./types";

export type TripInput = {
  destination: string;
  startDate: string;
  endDate: string;
  budgetMinor: number;
  details: TripDetails;
};

export function TripForm({
  disabled,
  workflows,
  onCreate,
  onOpen,
}: {
  disabled: boolean;
  workflows: Workflow[];
  onCreate: (input: TripInput) => void;
  onOpen: (id: string) => void;
}) {
  const [destination, setDestination] = useState("Goa");
  const [startDate, setStartDate] = useState("2027-01-20");
  const [endDate, setEndDate] = useState("2027-01-23");
  const [travellers, setTravellers] = useState("2");
  const [budget, setBudget] = useState("35000");
  const [preference, setPreference] = useState<TripDetails["preference"]>("recommended");
  const [included, setIncluded] = useState<ProviderId[]>(PROVIDERS.map((item) => item.id));
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");

  function submit(event: FormEvent) {
    event.preventDefault();
    const count = Number(travellers);
    const rupees = Number(budget);
    if (!startDate || !endDate || !(nightsBetween(startDate, endDate) > 0)) return setError("The return date must be after the departure date.");
    if (!Number.isInteger(count) || count < 1 || count > 8) return setError("Choose between 1 and 8 travellers.");
    if (!Number.isFinite(rupees) || rupees <= 0 || rupees > 10_000_000) return setError("Enter a budget greater than zero.");
    if (included.length === 0) return setError("Include at least one service.");
    setError("");
    onCreate({
      destination,
      startDate,
      endDate,
      budgetMinor: Math.round(rupees * 100),
      details: {
        travellers: count,
        preference,
        included: PROVIDERS.map((item) => item.id).filter((id) => included.includes(id)),
        notes: notes.trim(),
      },
    });
  }

  return (
    <div className="split">
      <section className="card" aria-labelledby="trip-heading">
        <h2 id="trip-heading">Plan a trip</h2>
        <p className="muted">The simulated providers serve Goa. Nothing is booked until you accept each provider's terms.</p>
        <form className="form" onSubmit={submit} onChange={() => setError("")} noValidate>
          <label>
            Destination
            <select name="destination" value={destination} onChange={(event) => setDestination(event.target.value)}>
              <option value="Goa">Goa</option>
            </select>
          </label>
          <label>
            Travellers
            <input name="travellers" type="number" min={1} max={8} value={travellers} onChange={(event) => setTravellers(event.target.value)} />
          </label>
          <label>
            Departure date
            <input name="startDate" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} />
          </label>
          <label>
            Return date
            <input name="endDate" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} />
          </label>
          <label>
            Budget (₹)
            <input name="budget" type="number" min={1} step={1} value={budget} onChange={(event) => setBudget(event.target.value)} />
          </label>
          <label>
            Preference
            <select name="preference" value={preference} onChange={(event) => setPreference(event.target.value as TripDetails["preference"])}>
              <option value="recommended">Recommended options</option>
              <option value="cheapest">Lowest price</option>
            </select>
          </label>
          <fieldset className="wide">
            <legend>Include</legend>
            {PROVIDERS.map((provider) => (
              <label key={provider.id} className="check">
                <input
                  type="checkbox"
                  checked={included.includes(provider.id)}
                  onChange={(event) =>
                    setIncluded((current) => (event.target.checked ? [...current, provider.id] : current.filter((id) => id !== provider.id)))
                  }
                />
                {provider.kind}
              </label>
            ))}
          </fieldset>
          <label className="wide">
            Trip notes
            <input name="notes" maxLength={120} value={notes} placeholder="Optional, stays in this browser" onChange={(event) => setNotes(event.target.value)} />
          </label>
          {error && (
            <p className="error wide" role="alert">
              {error}
            </p>
          )}
          <div className="wide">
            <button type="submit" className="primary" disabled={disabled}>
              Create trip
            </button>
          </div>
        </form>
      </section>
      <section className="card" aria-labelledby="saved-heading">
        <h2 id="saved-heading">Your trips</h2>
        {workflows.length === 0 ? (
          <p className="muted">Trips you create appear here and survive a reload.</p>
        ) : (
          <ul className="plain saved">
            {[...workflows].reverse().map((workflow) => (
              <li key={workflow.id}>
                <div>
                  <strong>
                    {workflow.destination}, {workflow.startDate} to {workflow.endDate}
                  </strong>
                  <div className="muted small">
                    {money(workflow.confirmedTotalMinor)} confirmed of {money(workflow.budgetMinor)} · {time(workflow.createdAt)}
                  </div>
                </div>
                <button type="button" disabled={disabled} onClick={() => onOpen(workflow.id)}>
                  Open
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

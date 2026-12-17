import type { ReactNode } from "react";
import { formatDate } from "@/lib/format";
import type { WorkedExample } from "@/lib/worked-example";

const years = (start: number, end: number | null, now: string) => `${start} to ${end ?? now}`;

// One person followed from the hidden facts to the answer key, in four steps, two by two on a
// wide screen and one under another on a phone. The list already numbers the steps for a screen
// reader, so the printed number is hidden from it.
export function WorkedExampleView({ example }: { example: WorkedExample }) {
  const { person, seats, workHistory, note, brief } = example;
  const newest = seats.at(-1);
  const lastRow = workHistory.at(-1);
  if (!newest || !lastRow) throw new Error(`The worked example of person ${person.id} has no seats or no work history`);
  const firstName = person.name.split(" ")[0];
  // The seat the profile still shows as current, as the hidden facts have it.
  const shownSeat = seats.find((seat) => seat.company === lastRow.company && seat.startYear === lastRow.startYear);

  return (
    <ol className="mt-8 grid gap-4 md:grid-cols-2">
      <Step number={1} title="Hidden fact">
        <p>Made in code from the seed. {firstName}&apos;s seats:</p>
        <ul className="mt-2 space-y-1.5">
          {seats.map((seat) => (
            <li key={`${seat.company} ${seat.startYear}`} className={seat === newest ? "font-medium text-foreground" : ""}>
              {seat.level}, {seat.function}: {seat.company} ({seat.industry}), {years(seat.startYear, seat.endYear, "now")}
            </li>
          ))}
        </ul>
      </Step>
      <Step number={2} title="Visible record">
        <p>
          The profile is stale: it misses seat {seats.length}.
          {shownSeat && shownSeat.endYear !== null && ` It still shows the job ${firstName} left in ${shownSeat.endYear} as current.`}
        </p>
        <p className="mt-2 font-medium text-foreground">{person.headline}</p>
        <ul className="mt-1 space-y-1.5">
          {workHistory.map((row) => (
            <li key={`${row.company} ${row.startYear}`}>
              {row.title}, {row.company}, {years(row.startYear, row.endYear, "present")}
            </li>
          ))}
        </ul>
      </Step>
      <Step number={3} title="Note">
        <p>
          The plan gave this {note.kind === "call" ? "call summary" : "note"} of {formatDate(note.writtenOn)} the facts{" "}
          <code className="text-xs">{note.facts.join(", ")}</code> (seat {seats.length} is the newest), and DeepSeek wrote
          it:
        </p>
        <blockquote className="mt-2 border-l-2 border-primary/40 pl-3 whitespace-pre-line wrap-break-word">{note.chunk}</blockquote>
        <p className="mt-2">The first line is the chunk&apos;s context line, added in code.</p>
      </Step>
      <Step number={4} title="Answer key">
        <p>
          Brief {brief.id}, &ldquo;{brief.sentence}&rdquo;, is this rule over hidden facts:
        </p>
        <pre className="mt-2 overflow-x-auto rounded-md bg-muted p-2 text-xs">{JSON.stringify(brief.rule, null, 2)}</pre>
        <p className="mt-2">
          Seat {seats.length} meets it, so {firstName} is one of the {example.answerKeySize} people in its answer key. The
          note plays no part in that: it is only how a search can find {firstName}.
        </p>
      </Step>
    </ol>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="rounded-lg border p-4 text-sm leading-6 text-muted-foreground">
      <p aria-hidden="true" className="text-xs font-medium text-primary tabular-nums">{String(number).padStart(2, "0")}</p>
      <h3 className="mt-1 font-semibold text-foreground">{title}</h3>
      <div className="mt-2">{children}</div>
    </li>
  );
}
